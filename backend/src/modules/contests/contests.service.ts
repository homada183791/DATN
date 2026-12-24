import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsGateway } from '../../events/events.gateway';
import { CreateContestDto } from './dto/create-contest.dto';
import { UpdateContestDto } from './dto/update-contest.dto';
import { AddProblemDto } from './dto/add-problem.dto';
import type { ViolationReason } from './dto/report-violation.dto';
import { randomInt } from 'crypto';

const DEFAULT_MAX_CHEAT_WARNINGS = 3;
const LOCKDOWN_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Tạo mã giám thị ngẫu nhiên (6 ký tự, bỏ các ký tự dễ nhầm như 0/O, 1/I) */
function generateLockdownCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += LOCKDOWN_CODE_CHARS[randomInt(LOCKDOWN_CODE_CHARS.length)];
  }
  return code;
}

function getErrorCode(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code;
  }
}

/** Ẩn mã lockdown khỏi dữ liệu trả cho sinh viên */
function withoutLockdownCode<T extends { lockdown_code?: string | null }>(
  contest: T,
): Omit<T, 'lockdown_code'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { lockdown_code, ...rest } = contest;
  return rest;
}

@Injectable()
export class ContestsService {
  private readonly logger = new Logger(ContestsService.name);
  /** Chống dò mã lockdown: key = contest:student → số lần sai và thời điểm hết khóa */
  private readonly lockdownAttempts = new Map<
    string,
    { count: number; lockedUntil: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventsGateway: EventsGateway,
  ) {}

  async create(createContestDto: CreateContestDto, instructorId?: string) {
    return this.prisma.contest.create({
      data: {
        title: createContestDto.title,
        description: createContestDto.description,
        start_time: new Date(createContestDto.start_time),
        end_time: new Date(createContestDto.end_time),
        is_private: createContestDto.is_private,
        class_id: createContestDto.class_id,
        instructor_id: instructorId,
        max_cheat_warnings:
          createContestDto.max_cheat_warnings ?? DEFAULT_MAX_CHEAT_WARNINGS,
        lockdown_enabled: createContestDto.lockdown_enabled ?? false,
        lockdown_code: createContestDto.lockdown_enabled
          ? (createContestDto.lockdown_code?.toUpperCase() ??
            generateLockdownCode())
          : null,
      },
    });
  }

  async findAll(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Không tìm thấy người dùng');

    if (user.role === 'INSTRUCTOR') {
      return this.prisma.contest.findMany({
        orderBy: { created_at: 'desc' },
        include: {
          class: { select: { name: true, subject: true } },
          _count: {
            select: { problems: true, contest_sessions: true },
          },
        },
      });
    }

    // STUDENT: Chỉ thấy Public hoặc Private thuộc lớp đã tham gia
    const enrolledClasses = await this.prisma.classStudent.findMany({
      where: { student_id: userId },
      select: { class_id: true },
    });
    const classIds = enrolledClasses.map((c) => c.class_id);

    const contests = await this.prisma.contest.findMany({
      where: {
        OR: [
          { is_private: false },
          { is_private: true, class_id: { in: classIds } },
        ],
      },
      orderBy: { created_at: 'desc' },
      include: {
        class: { select: { name: true, subject: true } },
        _count: {
          select: { problems: true, contest_sessions: true },
        },
      },
    });

    // Đánh dấu kỳ thi mà sinh viên này đã đăng ký (có ContestSession) để giữ trạng thái sau khi tải lại trang
    const mySessions = await this.prisma.contestSession.findMany({
      where: {
        student_id: userId,
        contest_id: { in: contests.map((c) => c.id) },
      },
      select: { contest_id: true },
    });
    const registeredIds = new Set(mySessions.map((s) => s.contest_id));
    return contests.map((c) => ({
      ...withoutLockdownCode(c),
      is_registered: registeredIds.has(c.id),
    }));
  }

  async findOne(id: string, role?: string) {
    const contest = await this.prisma.contest.findUnique({
      where: { id },
      include: {
        problems: {
          include: {
            problem: {
              select: {
                id: true,
                title: true,
                difficulty: true,
              },
            },
          },
        },
      },
    });

    if (!contest) {
      throw new NotFoundException('Không tìm thấy kỳ thi');
    }

    // Mã lockdown chỉ giảng viên được xem
    return role === 'INSTRUCTOR' ? contest : withoutLockdownCode(contest);
  }

  async update(id: string, updateContestDto: UpdateContestDto) {
    const contest = await this.prisma.contest.findUnique({ where: { id } });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    const updateData = { ...updateContestDto } as Record<string, any>;
    if (updateContestDto.start_time)
      updateData.start_time = new Date(updateContestDto.start_time);
    if (updateContestDto.end_time)
      updateData.end_time = new Date(updateContestDto.end_time);

    // Lockdown: tắt → xóa mã; bật → dùng mã được gửi lên, mã cũ, hoặc tự tạo mã mới
    if (updateContestDto.lockdown_enabled === false) {
      updateData.lockdown_code = null;
    } else if (updateContestDto.lockdown_enabled === true) {
      updateData.lockdown_code =
        updateContestDto.lockdown_code?.toUpperCase() ??
        contest.lockdown_code ??
        generateLockdownCode();
    } else {
      delete updateData.lockdown_code;
    }

    return this.prisma.contest.update({
      where: { id },
      data: updateData,
    });
  }

  async remove(id: string) {
    const contest = await this.prisma.contest.findUnique({ where: { id } });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    return this.prisma.contest.delete({
      where: { id },
    });
  }

  async addProblem(contestId: string, addProblemDto: AddProblemDto) {
    const { problem_id } = addProblemDto;

    // Check contest
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    // Check problem
    const problem = await this.prisma.problem.findUnique({
      where: { id: problem_id },
    });
    if (!problem) throw new NotFoundException('Không tìm thấy bài tập');

    // Check if already exists
    const existing = await this.prisma.contestProblem.findUnique({
      where: {
        contest_id_problem_id: {
          contest_id: contestId,
          problem_id: problem_id,
        },
      },
    });

    if (existing) {
      throw new ConflictException('Bài tập này đã tồn tại trong kỳ thi');
    }

    return this.prisma.contestProblem.create({
      data: {
        contest_id: contestId,
        problem_id: problem_id,
      },
    });
  }

  async removeProblem(contestId: string, problemId: string) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    const entry = await this.prisma.contestProblem.findUnique({
      where: {
        contest_id_problem_id: { contest_id: contestId, problem_id: problemId },
      },
    });
    if (!entry)
      throw new NotFoundException('Bài tập này không tồn tại trong kỳ thi');

    return this.prisma.contestProblem.delete({
      where: {
        contest_id_problem_id: { contest_id: contestId, problem_id: problemId },
      },
    });
  }

  async joinContest(contestId: string, studentId: string) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    // Upsert: nếu đã có session thì không tạo mới (idempotent)
    let session: Awaited<ReturnType<typeof this.prisma.contestSession.upsert>>;
    try {
      session = await this.prisma.contestSession.upsert({
        where: {
          contest_id_student_id: {
            contest_id: contestId,
            student_id: studentId,
          },
        },
        update: {}, // Không thay đổi gì nếu đã tồn tại
        create: {
          contest_id: contestId,
          student_id: studentId,
          cheat_warnings: 0,
          is_disqualified: false,
        },
      });
    } catch (err) {
      if (getErrorCode(err) !== 'P2002') throw err;

      const existing = await this.prisma.contestSession.findUnique({
        where: {
          contest_id_student_id: {
            contest_id: contestId,
            student_id: studentId,
          },
        },
      });
      if (!existing) throw err;
      session = existing;
    }
    return {
      success: true,
      session_id: session.id,
      cheat_warnings: session.cheat_warnings,
      is_disqualified: session.is_disqualified,
      max_warnings: contest.max_cheat_warnings,
      lockdown_enabled: contest.lockdown_enabled,
      end_time: contest.end_time,
    };
  }

  /** Sinh viên nhập mã giám thị để thoát lockdown sớm */
  verifyLockdownCode(contestId: string, studentId: string, code: string) {
    return this.checkLockdownCode(contestId, studentId, code);
  }

  private async checkLockdownCode(
    contestId: string,
    studentId: string,
    code: string,
  ) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
      select: { lockdown_enabled: true, lockdown_code: true },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');
    if (!contest.lockdown_enabled || !contest.lockdown_code) {
      throw new BadRequestException('Kỳ thi này không bật chế độ lockdown');
    }

    const key = `${contestId}:${studentId}`;
    const now = Date.now();
    const attempt = this.lockdownAttempts.get(key);
    if (attempt && attempt.lockedUntil > now) {
      throw new BadRequestException(
        'Nhập sai quá nhiều lần. Vui lòng thử lại sau ít phút.',
      );
    }

    const valid =
      (code ?? '').trim().toUpperCase() === contest.lockdown_code.toUpperCase();
    if (valid) {
      this.lockdownAttempts.delete(key);
      return { valid: true };
    }

    const count = (attempt?.count ?? 0) + 1;
    this.lockdownAttempts.set(
      key,
      count >= 5
        ? { count: 0, lockedUntil: now + 2 * 60 * 1000 }
        : { count, lockedUntil: 0 },
    );
    return { valid: false };
  }

  /**
   * Màn hình giám sát của giảng viên: mọi sinh viên đã vào kỳ thi, kèm số lần cảnh báo
   * và lần vi phạm gần nhất (lý do, giờ). Sắp xếp người vi phạm nhiều lên đầu.
   */
  async getSessions(contestId: string) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
      select: { id: true, max_cheat_warnings: true },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    const [sessions, lastViolations] = await Promise.all([
      this.prisma.contestSession.findMany({
        where: { contest_id: contestId },
        include: {
          student: { select: { id: true, email: true, username: true, full_name: true, student_code: true } },
        },
        orderBy: [{ cheat_warnings: 'desc' }, { updated_at: 'desc' }],
      }),
      this.prisma.contestViolation.findMany({
        where: { contest_id: contestId },
        orderBy: { created_at: 'desc' },
        distinct: ['student_id'],
        select: { student_id: true, reason: true, created_at: true },
      }),
    ]);
    const lastByStudent = new Map(lastViolations.map((v) => [v.student_id, v]));

    return {
      max_warnings: contest.max_cheat_warnings,
      sessions: sessions.map((s) => {
        const last = lastByStudent.get(s.student_id);
        return {
          student_id: s.student_id,
          username: s.student.username ?? s.student.email.split('@')[0],
          full_name: s.student.full_name ?? null,
          student_code: s.student.student_code ?? null,
          email: s.student.email,
          cheat_warnings: s.cheat_warnings,
          is_disqualified: s.is_disqualified,
          updated_at: s.updated_at,
          last_violation: last ? { reason: last.reason, at: last.created_at } : null,
        };
      }),
    };
  }

  /** Nhật ký vi phạm của kỳ thi (mới nhất trước), có thể lọc theo một sinh viên. */
  async getViolations(contestId: string, studentId?: string, limit = 200) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
      select: { id: true },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');
    const rows = await this.prisma.contestViolation.findMany({
      where: { contest_id: contestId, ...(studentId ? { student_id: studentId } : {}) },
      orderBy: { created_at: 'desc' },
      take: Math.min(Math.max(limit, 1), 500),
      include: { student: { select: { email: true, username: true } } },
    });
    return rows.map((v) => ({
      id: v.id,
      student_id: v.student_id,
      username: v.student.username ?? v.student.email.split('@')[0],
      reason: v.reason,
      problem_id: v.problem_id,
      warnings_after: v.warnings_after,
      at: v.created_at,
    }));
  }

  /** Cấp lại quyền thi tiếp: đưa số lần rời màn hình về 0 và bỏ trạng thái bị loại */
  async resetCheatWarnings(contestId: string, studentId: string) {
    const session = await this.prisma.contestSession.findUnique({
      where: {
        contest_id_student_id: { contest_id: contestId, student_id: studentId },
      },
      include: { student: { select: { email: true, username: true } } },
    });
    if (!session) {
      throw new NotFoundException('Sinh viên chưa tham gia kỳ thi này');
    }

    await this.prisma.contestSession.update({
      where: { id: session.id },
      data: { cheat_warnings: 0, is_disqualified: false },
    });

    // Báo cho màn hình giám sát (các instructor đang mở) gỡ sinh viên khỏi danh sách
    this.eventsGateway.emitAdminDashboardUpdate(contestId, {
      student_id: studentId,
      username: session.student.username ?? session.student.email.split('@')[0],
      email: session.student.email,
      cheat_warnings: 0,
      is_disqualified: false,
      at: new Date().toISOString(),
    });

    return { success: true, cheat_warnings: 0, is_disqualified: false };
  }

  async reportCheatWarning(
    contestId: string,
    studentId: string,
    detail: { reason?: ViolationReason; problem_id?: string } = {},
  ) {
    const reason: ViolationReason = detail.reason ?? 'OTHER';
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    // Chế độ Lockdown không giám sát rời màn hình → bỏ qua cảnh báo
    if (contest.lockdown_enabled) {
      return {
        success: true,
        cheat_warnings: 0,
        is_disqualified: false,
        max_warnings: contest.max_cheat_warnings,
      };
    }

    const existingSession = await this.prisma.contestSession.findUnique({
      where: {
        contest_id_student_id: { contest_id: contestId, student_id: studentId },
      },
    });
    if (existingSession?.is_disqualified) {
      return {
        success: true,
        cheat_warnings: existingSession.cheat_warnings,
        is_disqualified: true,
        max_warnings: contest.max_cheat_warnings,
      };
    }

    const maxWarnings = contest.max_cheat_warnings;
    const nextWarningCount = Math.min(
      (existingSession?.cheat_warnings ?? 0) + 1,
      maxWarnings,
    );
    const isDisqualified = nextWarningCount >= maxWarnings;

    const session = await this.prisma.contestSession.upsert({
      where: {
        contest_id_student_id: { contest_id: contestId, student_id: studentId },
      },
      update: {
        cheat_warnings: nextWarningCount,
        is_disqualified: isDisqualified,
      },
      create: {
        contest_id: contestId,
        student_id: studentId,
        cheat_warnings: nextWarningCount,
        is_disqualified: isDisqualified,
      },
      include: { student: { select: { email: true, username: true } } },
    });

    // Lưu từng lần vi phạm để xem lại sau kỳ thi; lỗi ghi nhật ký không chặn việc cảnh báo.
    const violation = await this.prisma.contestViolation
      .create({
        data: {
          contest_id: contestId,
          student_id: studentId,
          reason,
          problem_id: detail.problem_id ?? null,
          warnings_after: session.cheat_warnings,
        },
      })
      .catch(() => null);

    this.eventsGateway.emitAdminDashboardUpdate(contestId, {
      student_id: studentId,
      username: session.student.username ?? session.student.email.split('@')[0],
      email: session.student.email,
      cheat_warnings: session.cheat_warnings,
      is_disqualified: isDisqualified,
      reason,
      problem_id: detail.problem_id ?? null,
      violation_id: violation?.id ?? null,
      at: (violation?.created_at ?? new Date()).toISOString(),
    });

    return {
      success: true,
      cheat_warnings: session.cheat_warnings,
      is_disqualified: isDisqualified,
      max_warnings: contest.max_cheat_warnings,
    };
  }

  /**
   * Tự động cập nhật ELO cho các kỳ thi vừa kết thúc (chạy mỗi phút).
   * Mỗi kỳ thi chỉ được cập nhật đúng một lần nhờ cờ is_elo_calculated.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async autoCalculateElo() {
    const contests = await this.prisma.contest.findMany({
      where: { end_time: { lte: new Date() }, is_elo_calculated: false },
      select: { id: true },
    });
    for (const c of contests) {
      try {
        await this.calculateElo(c.id);
      } catch (err) {
        this.logger.error(
          `[ELO] Không thể tự động cập nhật ELO cho contest ${c.id}: ${(err as Error).message}`,
        );
      }
    }
  }

  async calculateElo(contestId: string) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');
    if (contest.end_time > new Date()) {
      throw new BadRequestException(
        'Kỳ thi chưa kết thúc, không thể tính ELO.',
      );
    }

    // "Chiếm" kỳ thi: chỉ một tiến trình được phép tính ELO, tránh cộng/trừ hai lần
    const claimed = await this.prisma.contest.updateMany({
      where: { id: contestId, is_elo_calculated: false },
      data: { is_elo_calculated: true },
    });
    if (claimed.count === 0) {
      return { message: 'ELO của kỳ thi này đã được cập nhật trước đó.' };
    }

    try {
      return await this.runEloCalculation(contestId);
    } catch (err) {
      // Lỗi thì mở lại để lần chạy sau thử lại
      await this.prisma.contest.update({
        where: { id: contestId },
        data: { is_elo_calculated: false },
      });
      throw err;
    }
  }

  private async runEloCalculation(contestId: string) {
    const contest = await this.prisma.contest.findUnique({
      where: { id: contestId },
    });
    if (!contest) throw new NotFoundException('Không tìm thấy kỳ thi');

    const now = new Date();
    if (contest.end_time > now) {
      throw new BadRequestException(
        'Kỳ thi chưa kết thúc, không thể tính ELO.',
      );
    }

    // Lấy Leaderboard: tổng điểm cao nhất mỗi sinh viên trong kỳ thi
    const contestProblems = await this.prisma.contestProblem.findMany({
      where: { contest_id: contestId },
      select: { problem_id: true },
    });
    const problemIds = contestProblems.map((cp) => cp.problem_id);

    if (problemIds.length === 0) {
      throw new BadRequestException('Kỳ thi không có bài tập nào.');
    }

    // Sử dụng groupBy để CSDL lấy điểm cao nhất mỗi bài của từng user, tránh Memory Leak
    const groupedSubmissions = await this.prisma.submission.groupBy({
      by: ['user_id', 'problem_id'],
      where: {
        problem_id: { in: problemIds },
        created_at: { gte: contest.start_time, lte: contest.end_time },
      },
      _max: {
        score: true,
      },
    });

    // Lấy thông tin user (do groupBy không hỗ trợ include)
    const userIds = [...new Set(groupedSubmissions.map((g) => g.user_id))];
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, elo_rating: true, email: true },
    });
    const userMap = new Map(users.map((u) => [u.id, u]));

    // Gom tổng điểm mỗi sinh viên
    const bestScoreMap = new Map<
      string,
      {
        user: { id: string; elo_rating: number; email: string };
        totalScore: number;
      }
    >();
    for (const group of groupedSubmissions) {
      const uid = group.user_id;
      const maxScore = group._max.score || 0;

      if (!bestScoreMap.has(uid)) {
        bestScoreMap.set(uid, { user: userMap.get(uid)!, totalScore: 0 });
      }

      bestScoreMap.get(uid)!.totalScore += maxScore;
    }

    // Sắp xếp theo tổng điểm giảm dần (Leaderboard)
    const leaderboard = Array.from(bestScoreMap.values()).sort(
      (a, b) => b.totalScore - a.totalScore,
    );

    if (leaderboard.length < 2) {
      return {
        message: 'Không đủ sinh viên để tính ELO (cần ít nhất 2 người).',
      };
    }

    // Thuật toán Multiplayer ELO
    // Mỗi người được so sánh với ELO trung bình của toàn bộ người dưới họ và trên họ
    const K = 32; // Hệ số K (càng cao ELO thay đổi càng mạnh)
    const N = leaderboard.length;
    const eloChanges: { userId: string; delta: number; newElo: number }[] = [];

    for (let i = 0; i < N; i++) {
      const player = leaderboard[i];
      const currentElo = player.user.elo_rating;
      let totalDelta = 0;

      for (let j = 0; j < N; j++) {
        if (i === j) continue;
        const opponent = leaderboard[j];
        const opponentElo = opponent.user.elo_rating;

        // Xác suất thắng dự kiến theo công thức Elo
        const expectedScore =
          1 / (1 + Math.pow(10, (opponentElo - currentElo) / 400));

        // Kết quả thực tế
        let actualScore = 0.5; // Hòa
        if (player.totalScore > opponent.totalScore) {
          actualScore = 1; // Thắng
        } else if (player.totalScore < opponent.totalScore) {
          actualScore = 0; // Thua
        }

        totalDelta += K * (actualScore - expectedScore);
      }

      // Chia trung bình delta theo số đối thủ
      const avgDelta = totalDelta / (N - 1);
      const newElo = Math.max(0, Math.round(currentElo + avgDelta));

      eloChanges.push({
        userId: player.user.id,
        delta: Math.round(avgDelta),
        newElo,
      });
    }

    // Cập nhật đồng loạt bằng Prisma Transaction
    await this.prisma.$transaction(
      eloChanges.map((change) =>
        this.prisma.user.update({
          where: { id: change.userId },
          data: { elo_rating: change.newElo },
        }),
      ),
    );

    this.logger.log(
      `[ELO] Contest ${contestId}: Updated ELO for ${eloChanges.length} players.`,
    );

    return {
      success: true,
      contest_id: contestId,
      results: eloChanges.map((c, idx) => ({
        rank: idx + 1,
        user_id: c.userId,
        elo_delta: c.delta,
        new_elo: c.newElo,
      })),
    };
  }
}