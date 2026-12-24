import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EventsGateway } from '../../events/events.gateway';
import { CreateSubmissionDto } from './dto/create-submission.dto';
import { RunCustomCodeDto } from './dto/run-custom-code.dto';
import { GradeSubmissionDto } from './dto/grade-submission.dto';
import { Role, SubmissionStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';

@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService,
    private readonly notificationsService: NotificationsService,
    private readonly eventsGateway: EventsGateway,
  ) {}

  /**
   * Đánh dấu bài đã vào hàng đợi. Chỉ đổi khi vẫn còn PENDING để không ghi đè
   * kết quả nếu webhook chấm xong trước khi lệnh này chạy.
   */
  private async markInQueue(submissionId: string) {
    await this.prisma.submission.updateMany({
      where: { id: submissionId, status: SubmissionStatus.PENDING },
      data: { status: SubmissionStatus.IN_QUEUE },
    });
  }

  async findAll(userId: string, userRole: Role, problemId?: string) {
    if (userRole === Role.STUDENT) {
      const activeContest = await this.prisma.contestSession.findFirst({
        where: {
          student_id: userId,
          contest: {
            start_time: { lte: new Date() },
            end_time: { gte: new Date() },
          },
        },
        select: { id: true },
      });
      if (activeContest) {
        throw new ForbiddenException(
          'Không thể xem lịch sử bài nộp trong thời gian kỳ thi.',
        );
      }
    }

    type SubmissionListRow = {
      id: string;
      problem_id: string;
      problem: { id: string; title: string };
      user_id: string;
      user: {
        id: string;
        email: string;
        username?: string | null;
        full_name?: string | null;
        student_code?: string | null;
      };
      language: string;
      language_version?: string | null;
      status: SubmissionStatus;
      score: number;
      instructor_score: number | null;
      instructor_feedback: string | null;
      graded_by: string | null;
      graded_at: Date | null;
      execution_time: number | null;
      memory_used: number | null;
      source_code: string;
      created_at: Date;
    };

    const where: {
      user_id?: string;
      problem_id?: string;
      OR?: Array<{ contest_id: { in: string[] } } | { homework_id: { in: string[] } }>;
    } = {};
    if (userRole !== Role.INSTRUCTOR) {
      where.user_id = userId;
    }
    if (problemId) {
      where.problem_id = problemId;
    }

    let instructorScope:
      | {
          managedClassIds: string[];
          contestIds: Set<string>;
          contestById: Map<string, { start_time: Date; end_time: Date; class_id: string | null }>;
          homeworkIds: Set<string>;
          homeworkById: Map<string, { created_at: Date; deadline: Date; class_id: string }>;
          enrolledUserIds: Set<string>;
          contestClassUserIds: Map<string, Set<string>>;
        }
      | null = null;

    if (userRole === Role.INSTRUCTOR) {
      const managedClasses = this.prisma.class
        ? await this.prisma.class.findMany({
            where: { admin_id: userId },
            select: { id: true },
          })
        : [];
      const managedClassIds = managedClasses.map((c: { id: string }) => c.id);

      const contests = this.prisma.contest
        ? await this.prisma.contest.findMany({
            where: {
              OR: [
                { instructor_id: userId },
                ...(managedClassIds.length > 0
                  ? [{ class_id: { in: managedClassIds } }]
                  : []),
              ],
            },
            select: {
              id: true,
              start_time: true,
              end_time: true,
              class_id: true,
            },
          })
        : [];

      const homeworks = this.prisma.homework
        ? await this.prisma.homework.findMany({
            where: {
              class_id: { in: managedClassIds },
            },
            select: {
              id: true,
              created_at: true,
              deadline: true,
              class_id: true,
            },
          })
        : [];

      const contestIds = contests.map((c: { id: string }) => c.id);
      const homeworkIds = homeworks.map((h: { id: string }) => h.id);
      if (contestIds.length > 0 || homeworkIds.length > 0) {
        where.OR = [
          ...(contestIds.length > 0 ? [{ contest_id: { in: contestIds } }] : []),
          ...(homeworkIds.length > 0 ? [{ homework_id: { in: homeworkIds } }] : []),
        ];
      } else {
        where.OR = [{ contest_id: { in: [] } }, { homework_id: { in: [] } }];
      }

      const contestClassIds = [
        ...new Set(
          contests
            .map((c: { class_id: string | null }) => c.class_id)
            .filter((classId: string | null): classId is string => !!classId),
        ),
      ];
      const classScopeIds = [...new Set([...managedClassIds, ...contestClassIds])];
      const classStudents = classScopeIds.length > 0 && this.prisma.classStudent
        ? await this.prisma.classStudent.findMany({
            where: { class_id: { in: classScopeIds } },
            select: { class_id: true, student_id: true },
          })
        : [];
      const contestClassUserIds = new Map<string, Set<string>>();
      for (const enrollment of classStudents as Array<{ class_id: string; student_id: string }>) {
        if (!contestClassUserIds.has(enrollment.class_id)) {
          contestClassUserIds.set(enrollment.class_id, new Set<string>());
        }
        contestClassUserIds.get(enrollment.class_id)!.add(enrollment.student_id);
      }

      instructorScope = {
        managedClassIds,
        contestIds: new Set(contestIds),
        contestById: new Map(
          contests.map((c: { id: string; start_time: Date; end_time: Date; class_id: string | null }) => [
            c.id,
            { start_time: c.start_time, end_time: c.end_time, class_id: c.class_id },
          ]),
        ),
        homeworkIds: new Set(homeworkIds),
        homeworkById: new Map(
          homeworks.map((h: { id: string; created_at: Date; deadline: Date; class_id: string }) => [
            h.id,
            { created_at: h.created_at, deadline: h.deadline, class_id: h.class_id },
          ]),
        ),
        enrolledUserIds: new Set(classStudents.map((e: { student_id: string }) => e.student_id)),
        contestClassUserIds,
      };
    }

    const submissions = (await this.prisma.submission.findMany({
      where,
      orderBy: { created_at: 'desc' },
      include: {
        problem: { select: { id: true, title: true } },
        user: {
          select: {
            id: true,
            email: true,
            username: true,
            full_name: true,
            student_code: true,
          },
        },
        contest: {
          select: {
            id: true,
            start_time: true,
            end_time: true,
            class_id: true,
          },
        },
        homework: {
          select: {
            id: true,
            created_at: true,
            deadline: true,
            class_id: true,
          },
        },
      },
    })) as unknown as SubmissionListRow[];

    const scopedSubmissions = instructorScope
      ? submissions.filter((submission) => {
          const row = submission as SubmissionListRow & {
            contest_id?: string | null;
            homework_id?: string | null;
            contest?: { id: string; start_time: Date; end_time: Date; class_id: string | null };
            homework?: { id: string; created_at: Date; deadline: Date; class_id: string };
          };

          if (row.contest_id) {
            const contest = instructorScope.contestById.get(row.contest_id);
            if (!contest) return false;
            const submittedAt = row.created_at.getTime();
            if (
              submittedAt < contest.start_time.getTime() ||
              submittedAt > contest.end_time.getTime()
            ) return false;
            if (contest.class_id) {
              return instructorScope.contestClassUserIds.get(contest.class_id)?.has(row.user_id) ?? false;
            }
            return true;
          }

          if (row.homework_id) {
            const homework = instructorScope.homeworkById.get(row.homework_id);
            if (!homework) return false;
            const submittedAt = row.created_at.getTime();
            return (
              submittedAt >= homework.created_at.getTime() &&
              submittedAt <= homework.deadline.getTime() &&
              instructorScope.enrolledUserIds.has(row.user_id)
            );
          }

          return false;
        })
      : submissions;

    return scopedSubmissions.map((submission) => ({
      id: submission.id,
      problem_id: submission.problem_id,
      problem_title: submission.problem.title,
      user_id: submission.user_id,
      username: submission.user.username ?? submission.user.email.split('@')[0],
      full_name: submission.user.full_name,
      student_code: submission.user.student_code,
      language: submission.language,
      language_version: submission.language_version,
      status: submission.status,
      score: submission.score,
      instructor_score: submission.instructor_score,
      instructor_feedback: submission.instructor_feedback,
      graded_by: submission.graded_by,
      graded_at: submission.graded_at,
      execution_time: submission.execution_time,
      memory_used: submission.memory_used,
      source_code: submission.source_code,
      created_at: submission.created_at,
    }));
  }

  async findOne(id: string, userId: string, userRole: Role) {
    if (userRole === Role.STUDENT) {
      const activeContest = await this.prisma.contestSession.findFirst({
        where: {
          student_id: userId,
          contest: {
            start_time: { lte: new Date() },
            end_time: { gte: new Date() },
          },
        },
        select: { id: true },
      });
      if (activeContest) {
        throw new ForbiddenException(
          'Không thể xem lịch sử bài nộp trong thời gian kỳ thi.',
        );
      }
    }

    const submission = await this.prisma.submission.findUnique({
      where: { id },
      include: {
        problem: {
          select: {
            id: true,
            title: true,
            difficulty: true,
            time_limit: true,
            memory_limit: true,
            test_cases: {
              select: {
                id: true,
                input: true,
                expected_output: true,
                is_hidden: true,
              },
            },
          },
        },
        user: {
          select: { id: true, email: true, username: true, full_name: true, student_code: true },
        },
        contest: {
          select: {
            id: true,
            start_time: true,
            end_time: true,
            class_id: true,
            instructor_id: true,
          },
        },
        homework: {
          select: {
            id: true,
            created_at: true,
            deadline: true,
            class_id: true,
            class: { select: { admin_id: true } },
          },
        },
        test_results: {
          orderBy: { testcase_index: 'asc' },
          select: {
            id: true,
            testcase_index: true,
            status: true,
            execution_time: true,
            memory_used: true,
            actual_output: true,
          },
        },
      },
    });

    if (!submission) {
      throw new NotFoundException('Không tìm thấy bài nộp.');
    }

    if (userRole === Role.INSTRUCTOR) {
      if (submission.contest_id && submission.contest) {
        const contest = submission.contest;
        const submittedAt = submission.created_at.getTime();
        if (
          submittedAt < contest.start_time.getTime() ||
          submittedAt > contest.end_time.getTime()
        ) {
          throw new ForbiddenException('Bài nộp nằm ngoài thời gian cuộc thi.');
        }

        let ownsContest = contest.instructor_id === userId;
        if (!ownsContest && contest.class_id) {
          const managedClass = await this.prisma.class.findUnique({
            where: { id: contest.class_id },
            select: { admin_id: true },
          });
          ownsContest = managedClass?.admin_id === userId;
        }
        if (!ownsContest) {
          throw new ForbiddenException('Bài nộp không thuộc phạm vi giảng viên.');
        }
      } else if (submission.homework_id && submission.homework) {
        const homework = submission.homework;
        const submittedAt = submission.created_at.getTime();
        const ownsHomework = homework.class.admin_id === userId;
        if (
          !ownsHomework ||
          submittedAt < homework.created_at.getTime() ||
          submittedAt > homework.deadline.getTime()
        ) {
          throw new ForbiddenException('Bài nộp không thuộc bài tập lớp còn hiệu lực.');
        }
      } else {
        throw new ForbiddenException('Bài nộp tự do không thuộc phạm vi quản lý.');
      }
    }

    if (userRole !== Role.INSTRUCTOR && submission.user_id !== userId) {
      throw new ForbiddenException('Bạn không có quyền xem bài nộp này.');
    }

    const isInstructor = userRole === Role.INSTRUCTOR;
    const testCases = submission.problem.test_cases || [];

    const enrichedTestResults = submission.test_results.map((tr) => {
      const tc = testCases[tr.testcase_index] ?? testCases[0];
      const isHidden = tc?.is_hidden ?? false;
      const canView = isInstructor || !isHidden;

      return {
        id: tr.id,
        testcase_index: tr.testcase_index,
        status: tr.status,
        execution_time: tr.execution_time,
        memory_used: tr.memory_used,
        is_hidden: isHidden,
        input: canView ? tc?.input : undefined,
        expected_output: canView ? tc?.expected_output : undefined,
        actual_output: canView ? tr.actual_output : undefined,
      };
    });

    return {
      id: submission.id,
      problem_id: submission.problem_id,
      problem_title: submission.problem.title,
      problem_difficulty: submission.problem.difficulty,
      user_id: submission.user_id,
      username: submission.user.username ?? submission.user.email.split('@')[0],
      full_name: submission.user.full_name,
      student_code: submission.user.student_code,
      email: submission.user.email,
      language: submission.language,
      language_version: submission.language_version,
      status: submission.status,
      score: submission.score,
      instructor_score: submission.instructor_score,
      instructor_feedback: submission.instructor_feedback,
      graded_by: submission.graded_by,
      graded_at: submission.graded_at,
      execution_time: submission.execution_time,
      memory_used: submission.memory_used,
      source_code: submission.source_code,
      created_at: submission.created_at,
      updated_at: submission.updated_at,
      test_results: enrichedTestResults,
    };
  }

  async submitCode(userId: string, createSubmissionDto: CreateSubmissionDto) {
    const {
      problem_id,
      language,
      source_code,
      contest_id,
      homework_id,
    }: CreateSubmissionDto = createSubmissionDto;

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('Không tìm thấy người dùng');

    // B1: Kiểm tra problem_id có tồn tại
    type SubmissionProblem = {
      id: string;
      allowed_languages: string[];
      contests: Array<{
        contest_id: string;
        contest: {
          id: string;
          start_time: Date;
          end_time: Date;
          is_private: boolean;
          class_id: string | null;
        };
      }>;
      time_limit: number;
      memory_limit: number;
      test_cases: Array<{
        id: string;
        input: string;
        expected_output: string;
        is_hidden: boolean;
      }>;
    };

    const problem = (await this.prisma.problem.findUnique({
      where: { id: problem_id },
      include: {
        test_cases: true,
        contests: {
          include: {
            contest: {
              select: {
                id: true,
                start_time: true,
                end_time: true,
                is_private: true,
                class_id: true,
              },
            },
          },
        },
      },
    })) as unknown as SubmissionProblem | null;

    if (!problem) {
      throw new NotFoundException('Không tìm thấy bài tập với mã cung cấp.');
    }

    // KIỂM TRA NGÔN NGỮ ĐƯỢC PHÉP (Allowed Languages & Versions Validation)
    if (problem.allowed_languages && problem.allowed_languages.length > 0) {
      const candidate = (
        createSubmissionDto.language_version || language
      ).toUpperCase();
      const baseLang = language.toUpperCase();
      const isAllowed = problem.allowed_languages.some((allowed) => {
        const u = allowed.toUpperCase();
        return (
          u === candidate ||
          u === baseLang ||
          (candidate.startsWith(u) && u.length >= 2)
        );
      });

      if (!isAllowed) {
        throw new BadRequestException(
          `Bài tập này không cho phép sử dụng ngôn ngữ / phiên bản "${createSubmissionDto.language_version || language}". Các ngôn ngữ được chấp nhận: ${problem.allowed_languages.join(', ')}`,
        );
      }
    }

    // RÀNG BUỘC BÀI TẬP LỚP: bài tập đã hết hạn thì sinh viên không được nộp nữa.
    if (user.role === 'STUDENT' && homework_id) {
      const homework = await this.prisma.homework.findUnique({
        where: { id: homework_id },
        select: { deadline: true },
      });
      if (homework && homework.deadline.getTime() < Date.now()) {
        throw new ForbiddenException(
          'Bài tập đã hết hạn và đã đóng, bạn không thể nộp bài nữa.',
        );
      }
    }

    // RÀNG BUỘC KỲ THI: Chỉ áp dụng khi sinh viên nộp bài TRONG PHÒNG THI (có contest_id).
    // Nếu không có contest_id, bài nộp là luyện tập tự do — không bị chặn bởi kỳ thi cũ.
    if (user.role === 'STUDENT' && contest_id) {
      const now = new Date();

      // Tìm kỳ thi mà client chỉ định
      const targetContestEntry = problem.contests.find(
        (cp) => cp.contest_id === contest_id,
      );

      if (!targetContestEntry) {
        throw new BadRequestException(
          'Bài tập này không thuộc kỳ thi đã chỉ định.',
        );
      }

      const contest = targetContestEntry.contest;

      // 1. Kiểm tra Private Contest: sinh viên phải thuộc lớp liên kết
      if (contest.is_private && contest.class_id) {
        const enrollment = await this.prisma.classStudent.findUnique({
          where: {
            class_id_student_id: {
              class_id: contest.class_id,
              student_id: userId,
            },
          },
        });
        if (!enrollment) {
          throw new ForbiddenException(
            'Bạn không có quyền nộp bài cho kỳ thi thuộc lớp học này.',
          );
        }
      }

      // 2. Kiểm tra Thời gian thi
      if (now < contest.start_time) {
        throw new BadRequestException(
          'Kỳ thi chưa bắt đầu, không thể nộp bài.',
        );
      }
      if (now > contest.end_time) {
        throw new BadRequestException('Kỳ thi đã kết thúc, không thể nộp bài.');
      }

      // 3. Kiểm tra cấm thi (Anti-cheat)
      const session = await this.prisma.contestSession.findUnique({
        where: {
          contest_id_student_id: {
            contest_id: contest.id,
            student_id: userId,
          },
        },
      });
      const isDisqualified = session?.is_disqualified;
      if (isDisqualified) {
        throw new ForbiddenException(
          'Bạn đã bị truất quyền thi cử do vi phạm quy chế (gian lận).',
        );
      }
    }

    // B2: Tạo bản ghi Submission mới với status mặc định PENDING
    const submission = await this.prisma.submission.create({
      data: {
        user_id: userId,
        problem_id: problem.id,
        contest_id: contest_id ?? null,
        homework_id: homework_id ?? null,
        language,
        language_version: createSubmissionDto.language_version || null,
        source_code,
        status: SubmissionStatus.PENDING,
      },
    });

    // B3: Tạo payload gửi vào Queue
    const payload = {
      is_custom: false,
      submission_id: submission.id,
      problem_id: problem.id,
      language,
      language_version: createSubmissionDto.language_version || undefined,
      source_code,
      time_limit: problem.time_limit,
      memory_limit: problem.memory_limit,
      test_cases: problem.test_cases,
    };

    // B4: Gọi hàm publishJudgeJob của QueueService
    const dispatched = await this.queueService.publishJudgeJob(payload);

    if (dispatched) {
      await this.markInQueue(submission.id);
    } else {
      // Không chấm ngoài sandbox: bài nộp giữ PENDING, JudgeRequeueService sẽ gửi lại vào hàng đợi.
      this.logger.warn(
        `[Judge] Queue publish failed for ${submission.id}; will be retried by requeue job.`,
      );
    }

    // B5: Trả về cho frontend
    return {
      success: true,
      submission_id: submission.id,
      total_test_cases: problem.test_cases.length,
      message: 'Code has been submitted and is pending execution.',
    };
  }

  async runCustomCode(userId: string, dto: RunCustomCodeDto) {
    const { language, source_code, custom_input = '' } = dto;
    const sessionId = randomUUID();
    // Gắn phiên chạy thử với người tạo, để chỉ họ vào được phòng nhận kết quả.
    this.eventsGateway.registerCustomRunSession(sessionId, userId);

    this.logger.log(
      `[CustomRun] User ${userId} — session=${sessionId}, lang=${language}`,
    );

    try {
      const payload = {
        is_custom: true, // Cờ quan trọng: Webhook sẽ skip toàn bộ logic DB
        session_id: sessionId, // Frontend join room custom_run_<session_id> để nhận kết quả
        user_id: userId,
        language,
        language_version: dto.language_version,
        source_code,
        custom_input,
      };

      const dispatched = await this.queueService.publishJudgeJob(payload);

      if (!dispatched) {
        throw new ServiceUnavailableException(
          'Hệ thống chấm đang bận, vui lòng thử chạy lại sau ít phút.',
        );
      }

      return {
        success: true,
        session_id: sessionId,
        message:
          'Custom run job queued. Listen for result via Socket.io room: custom_run_' +
          sessionId,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(
        `[CustomRun] Failed to queue job for session=${sessionId}: ${message}`,
        stack,
      );
      throw error;
    }
  }

  async gradeSubmission(
    id: string,
    instructorId: string,
    dto: GradeSubmissionDto,
  ) {
    const submission = await this.prisma.submission.findUnique({
      where: { id },
      include: {
        problem: { select: { id: true, title: true } },
      },
    });

    if (!submission) {
      throw new NotFoundException('Không tìm thấy bài nộp.');
    }

    const updated = await this.prisma.submission.update({
      where: { id },
      data: {
        instructor_score: dto.instructor_score,
        instructor_feedback: dto.instructor_feedback?.trim() || null,
        graded_by: instructorId,
        graded_at: new Date(),
      },
    });

    // Tạo thông báo cho sinh viên
    await this.notificationsService.createNotification({
      userId: submission.user_id,
      type: 'submission_graded',
      title: `📝 Bài nộp đã được chấm: ${submission.problem.title}`,
      body: `Giảng viên đã chấm ${dto.instructor_score} điểm cho bài nộp của bạn.${dto.instructor_feedback ? ` Nhận xét: "${dto.instructor_feedback}"` : ''}`,
      link: `/student/problem/${submission.problem_id}`,
    });

    // Bắn realtime websocket tới sinh viên
    this.eventsGateway.server
      ?.to(`user_${submission.user_id}`)
      .emit('submission_graded', {
        submission_id: id,
        problem_id: submission.problem_id,
        instructor_score: updated.instructor_score,
        instructor_feedback: updated.instructor_feedback,
        graded_at: updated.graded_at,
      });

    return updated;
  }

  async rejudgeSubmission(id: string, _instructorId: string) {
    void _instructorId;
    const submission = await this.prisma.submission.findUnique({
      where: { id },
      include: {
        problem: {
          include: { test_cases: true },
        },
      },
    });

    if (!submission) {
      throw new NotFoundException('Không tìm thấy bài nộp.');
    }

    // Reset kết quả bài nộp về PENDING
    const updated = await this.prisma.submission.update({
      where: { id },
      data: {
        status: SubmissionStatus.PENDING,
        score: 0,
        execution_time: null,
        memory_used: null,
      },
    });

    // Xóa kết quả testcase cũ
    await this.prisma.submissionTestResult.deleteMany({
      where: { submission_id: id },
    });

    const dispatched = await this.queueService.publishJudgeJob({
      is_custom: false,
      submission_id: submission.id,
      problem_id: submission.problem_id,
      source_code: submission.source_code,
      language: submission.language,
      time_limit: submission.problem.time_limit,
      memory_limit: submission.problem.memory_limit,
      test_cases: submission.problem.test_cases,
    });

    if (dispatched) {
      await this.markInQueue(id);
    } else {
      this.logger.warn(
        `[Judge] Queue publish failed while rejudging ${id}; will be retried by requeue job.`,
      );
    }

    // Phát socket update
    this.eventsGateway.emitSubmissionUpdate(id, {
      submission_id: id,
      status: 'PENDING',
    });

    return {
      success: true,
      message: 'Bài nộp đã được đưa vào hàng đợi để chấm lại.',
      submission: updated,
    };
  }

  async rejudgeProblem(problemId: string, instructorId: string) {
    const problem = await this.prisma.problem.findUnique({
      where: { id: problemId },
      include: {
        test_cases: true,
        submissions: { select: { id: true } },
      },
    });

    if (!problem) {
      throw new NotFoundException('Không tìm thấy bài toán.');
    }

    let rejudgeCount = 0;
    for (const sub of problem.submissions) {
      await this.rejudgeSubmission(sub.id, instructorId);
      rejudgeCount++;
    }

    return {
      success: true,
      message: `Đã đưa ${rejudgeCount} bài nộp của bài toán vào hàng đợi chấm lại.`,
      count: rejudgeCount,
    };
  }
}
