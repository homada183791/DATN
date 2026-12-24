import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateClassDto } from './dto/create-class.dto';
import { UpdateClassDto } from './dto/update-class.dto';
import { AddStudentDto } from './dto/add-student.dto';
import { UploadRosterDto } from './dto/upload-roster.dto';

interface HomeworkTask {
  id?: unknown;
  problem_id?: unknown;
  title?: unknown;
  points?: unknown;
}

@Injectable()
export class ClassesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createClassDto: CreateClassDto, adminId: string) {
    const inviteCode = Math.random().toString(36).substring(2, 8).toUpperCase();
    return this.prisma.class.create({
      data: {
        name: createClassDto.name,
        subject: createClassDto.subject?.trim(),
        description: createClassDto.description,
        semester: createClassDto.semester,
        invite_code: inviteCode,
        is_public: createClassDto.is_public ?? false,
        admin_id: adminId,
      },
    });
  }

  async findAll() {
    return this.prisma.class.findMany({
      include: {
        admin: {
          select: { id: true, email: true, username: true, full_name: true },
        },
        students: {
          include: {
            student: {
              select: {
                id: true,
                email: true,
                username: true,
                elo_rating: true,
                _count: {
                  select: {
                    submissions: true,
                  },
                },
              },
            },
          },
        },
        homeworks: {
          select: { id: true },
        },
        contests: {
          select: { id: true },
        },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  async findOne(id: string) {
    const cls = await this.prisma.class.findUnique({
      where: { id },
      include: {
        admin: {
          select: { id: true, email: true, username: true, full_name: true },
        },
        students: {
          include: {
            student: {
              select: {
                id: true,
                email: true,
                username: true,
                full_name: true,
                student_code: true,
                elo_rating: true,
                created_at: true,
                _count: {
                  select: {
                    submissions: true,
                  },
                },
              },
            },
          },
          orderBy: { joined_at: 'asc' },
        },
        homeworks: {
          orderBy: { deadline: 'asc' },
        },
        contests: {
          select: { id: true, title: true, start_time: true, end_time: true },
        },
      },
    });
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học');
    return cls;
  }

  async update(
    id: string,
    updateClassDto: UpdateClassDto,
    instructorId: string,
  ) {
    const cls = await this.findOne(id);
    if (cls.admin_id !== instructorId) {
      throw new ForbiddenException('Bạn không có quyền chỉnh sửa lớp học này.');
    }
    return this.prisma.class.update({
      where: { id },
      data: updateClassDto,
    });
  }

  async remove(id: string, instructorId: string) {
    const cls = await this.findOne(id);
    if (cls.admin_id !== instructorId) {
      throw new ForbiddenException('Bạn không có quyền xóa lớp học này.');
    }
    return this.prisma.class.delete({
      where: { id },
    });
  }

  async addStudent(
    classId: string,
    addStudentDto: AddStudentDto,
    instructorId: string,
  ) {
    const cls = await this.findOne(classId);
    if (cls.admin_id !== instructorId) {
      throw new ForbiddenException(
        'Bạn không có quyền thêm sinh viên vào lớp học này.',
      );
    }

    if (
      !addStudentDto.email &&
      !addStudentDto.student_id &&
      !addStudentDto.student_code
    ) {
      throw new BadRequestException(
        'Vui lòng cung cấp email hoặc MSSV của sinh viên',
      );
    }

    const user = await this.prisma.user.findFirst({
      where: addStudentDto.email
        ? {
            email: {
              equals: addStudentDto.email.trim().toLowerCase(),
              mode: 'insensitive',
            },
          }
        : addStudentDto.student_code
          ? { student_code: addStudentDto.student_code.trim() }
          : { id: addStudentDto.student_id },
    });
    if (!user) {
      throw new NotFoundException(
        'Không tìm thấy tài khoản sinh viên với thông tin đã cung cấp',
      );
    }

    const existing = await this.prisma.classStudent.findUnique({
      where: {
        class_id_student_id: {
          class_id: classId,
          student_id: user.id,
        },
      },
    });

    if (existing) throw new ConflictException('Sinh viên đã nằm trong lớp này');

    return this.prisma.classStudent.create({
      data: {
        class_id: classId,
        student_id: user.id,
      },
    });
  }

  async removeStudent(
    classId: string,
    studentId: string,
    instructorId?: string,
  ) {
    const cls = await this.findOne(classId);
    // Chỉ kiểm tra quyền sở hữu khi kick sinh viên (instructorId được truyền).
    // Sinh viên tự rời lớp (từ endpoint /leave) không truyền instructorId.
    if (instructorId && cls.admin_id !== instructorId) {
      throw new ForbiddenException(
        'Bạn không có quyền xóa sinh viên khỏi lớp học này.',
      );
    }
    return this.prisma.classStudent.delete({
      where: {
        class_id_student_id: {
          class_id: classId,
          student_id: studentId,
        },
      },
    });
  }

  async joinStudent(classId: string, studentId: string, code?: string) {
    const cls = await this.findOne(classId);
    if (!cls.is_public) {
      if (
        !code ||
        code.trim().toUpperCase() !== cls.invite_code.toUpperCase()
      ) {
        throw new ForbiddenException(
          'Lớp học này ở chế độ Riêng tư (Private). Bạn cần nhập đúng Mã tham gia (Enrollment Code) để vào lớp hoặc được Giảng viên mời vào danh sách.',
        );
      }
    }
    const existing = await this.prisma.classStudent.findUnique({
      where: {
        class_id_student_id: { class_id: classId, student_id: studentId },
      },
    });
    if (existing) throw new ConflictException('Sinh viên đã nằm trong lớp này');

    await this.assertInRoster(classId, studentId);

    return this.prisma.classStudent.create({
      data: { class_id: classId, student_id: studentId },
    });
  }

  /**
   * Nếu lớp đã có danh sách MSSV (giảng viên tải lên), chỉ sinh viên có MSSV nằm trong
   * danh sách mới được tham gia; ngược lại không duyệt.
   */
  private async assertInRoster(classId: string, studentId: string) {
    const rosterCount = await this.prisma.classRosterEntry.count({
      where: { class_id: classId },
    });
    if (!rosterCount) return;

    const user = await this.prisma.user.findUnique({
      where: { id: studentId },
      select: { student_code: true },
    });
    if (!user?.student_code) {
      throw new ForbiddenException(
        'Bạn không có trong danh sách lớp nên chưa được tham gia. Vui lòng liên hệ giảng viên.',
      );
    }
    const entry = await this.prisma.classRosterEntry.findUnique({
      where: {
        class_id_student_code: {
          class_id: classId,
          student_code: user.student_code,
        },
      },
    });
    if (!entry) {
      throw new ForbiddenException(
        'Bạn không có trong danh sách lớp nên chưa được tham gia. Vui lòng liên hệ giảng viên.',
      );
    }
  }

  private async assertOwner(classId: string, instructorId: string) {
    const cls = await this.findOne(classId);
    if (cls.admin_id !== instructorId) {
      throw new ForbiddenException('Bạn không có quyền quản lý danh sách của lớp học này.');
    }
  }

  /** Tải lên (thay thế toàn bộ) danh sách MSSV của lớp */
  async uploadRoster(classId: string, dto: UploadRosterDto, instructorId: string) {
    await this.assertOwner(classId, instructorId);

    const codes = [
      ...new Set(dto.codes.map((c) => String(c).trim()).filter((c) => /^\d{8}$/.test(c))),
    ];
    if (codes.length === 0) {
      throw new BadRequestException('Không có MSSV hợp lệ (8 chữ số) trong danh sách.');
    }

    await this.prisma.$transaction([
      this.prisma.classRosterEntry.deleteMany({ where: { class_id: classId } }),
      this.prisma.classRosterEntry.createMany({
        data: codes.map((student_code) => ({ class_id: classId, student_code })),
        skipDuplicates: true,
      }),
    ]);
    return this.getRoster(classId, instructorId);
  }

  async getRoster(classId: string, instructorId: string) {
    await this.assertOwner(classId, instructorId);
    const entries = await this.prisma.classRosterEntry.findMany({
      where: { class_id: classId },
      select: { student_code: true, created_at: true },
    });
    if (entries.length === 0) {
      return { count: 0, joined_count: 0, uploaded_at: null as Date | null, students: [] };
    }
    const joinedStudents = await this.prisma.classStudent.findMany({
      where: {
        class_id: classId,
        student: { student_code: { in: entries.map((e) => e.student_code) } },
      },
      select: { student: { select: { student_code: true } } },
    });
    const joinedCodes = new Set(joinedStudents.map((student) => student.student.student_code));
    return {
      count: entries.length,
      joined_count: joinedCodes.size,
      uploaded_at: entries[0].created_at,
      students: entries.map(({ student_code }) => ({
        student_code,
        joined: joinedCodes.has(student_code),
      })),
    };
  }

  /** Xóa danh sách → lớp quay về chế độ nhận sinh viên bình thường */
  async clearRoster(classId: string, instructorId: string) {
    await this.assertOwner(classId, instructorId);
    await this.prisma.classRosterEntry.deleteMany({ where: { class_id: classId } });
    return { count: 0, joined_count: 0, uploaded_at: null, students: [] };
  }

  async joinByCode(inviteCode: string, studentId: string) {
    const cls = await this.prisma.class.findUnique({
      where: { invite_code: inviteCode.trim().toUpperCase() },
    });
    if (!cls)
      throw new NotFoundException(`Không tìm thấy lớp với mã "${inviteCode}".`);
    return this.joinStudent(cls.id, studentId, inviteCode);
  }

  async getGradebook(classId: string, instructorId?: string) {
    const cls = await this.prisma.class.findUnique({
      where: { id: classId },
      include: {
        students: {
          include: {
            student: {
              select: {
                id: true,
                email: true,
                username: true,
                full_name: true,
                student_code: true,
              },
            },
          },
          orderBy: { joined_at: 'asc' },
        },
        homeworks: {
          orderBy: { deadline: 'asc' },
        },
      },
    });

    if (!cls) {
      throw new NotFoundException('Không tìm thấy lớp học.');
    }

    if (instructorId && cls.admin_id !== instructorId) {
      throw new ForbiddenException(
        'Bạn không có quyền xem sổ điểm của lớp này.',
      );
    }

    // Lấy tất cả problem_ids từ các bài tập về nhà của lớp
    const allTaskProblems: Array<{
      homework_id: string;
      homework_title: string;
      task_id: string;
      problem_id?: string;
      title: string;
      points: number;
    }> = [];

    const homeworkColumns = cls.homeworks.map((hw) => {
      const tasks: unknown[] = Array.isArray(hw.tasks) ? hw.tasks : [];
      const parsedTasks = tasks.map((t, idx) => {
        const task =
          typeof t === 'object' && t !== null
            ? (t as unknown as HomeworkTask)
            : {};
        const rawTaskId =
          typeof task.id === 'string' && task.id ? task.id : undefined;
        const rawProblemId =
          typeof task.problem_id === 'string' && task.problem_id
            ? task.problem_id
            : undefined;
        const taskId = rawTaskId || `task_${idx}`;
        const problemId =
          rawProblemId ||
          (rawTaskId && rawTaskId.includes('-') ? rawTaskId : undefined);
        const taskInfo = {
          task_id: taskId,
          problem_id: problemId,
          title:
            typeof task.title === 'string' && task.title
              ? task.title
              : `Bài ${idx + 1}`,
          points:
            typeof task.points === 'number' && Number.isFinite(task.points)
              ? task.points
              : 10,
        };
        allTaskProblems.push({
          homework_id: hw.id,
          homework_title: hw.title,
          ...taskInfo,
        });
        return taskInfo;
      });

      return {
        homework_id: hw.id,
        homework_title: hw.title,
        deadline: hw.deadline,
        tasks: parsedTasks,
      };
    });

    // Lấy tất cả submissions của các sinh viên trong lớp cho các bài toán này
    const studentIds = cls.students.map((s) => s.student.id);
    const problemIds = allTaskProblems
      .map((t) => t.problem_id)
      .filter((pid): pid is string => Boolean(pid));

    const submissions =
      problemIds.length > 0 && studentIds.length > 0
        ? await this.prisma.submission.findMany({
            where: {
              user_id: { in: studentIds },
              problem_id: { in: problemIds },
              homework_id: { in: cls.homeworks.map((hw) => hw.id) },
              OR: cls.homeworks.map((hw) => ({
                homework_id: hw.id,
                created_at: {
                  gte: hw.created_at,
                  lte: hw.deadline,
                },
              })),
            },
            orderBy: { created_at: 'desc' },
            select: {
              id: true,
              user_id: true,
              problem_id: true,
              homework_id: true,
              status: true,
              score: true,
              instructor_score: true,
              instructor_feedback: true,
              created_at: true,
            },
          })
        : [];

    const homeworkWindows = new Map(
      cls.homeworks.map((hw) => [
        hw.id,
        { createdAt: hw.created_at, deadline: hw.deadline },
      ]),
    );

    // Map sinh viên với kết quả từng bài tập
    const studentGrades = cls.students.map((entry) => {
      const st = entry.student;
      let completedTasks = 0;
      let totalAssignedScore = 0;
      let totalEarnedScore = 0;

      const grades = allTaskProblems.map((task) => {
        totalAssignedScore += task.points;
        const homeworkWindow = homeworkWindows.get(task.homework_id);
        const studentSubs = task.problem_id
          ? submissions.filter(
              (s) =>
                s.user_id === st.id &&
                s.problem_id === task.problem_id &&
                s.homework_id === task.homework_id &&
                !!homeworkWindow &&
                s.created_at >= homeworkWindow.createdAt &&
                s.created_at <= homeworkWindow.deadline,
            )
          : [];

        // Tìm bài nộp tốt nhất (ACCEPTED ưu tiên hàng đầu, hoặc điểm cao nhất)
        const acSub = studentSubs.find((s) => s.status === 'ACCEPTED');
        const bestSub = acSub || studentSubs[0] || null;

        const isAccepted = bestSub?.status === 'ACCEPTED';
        if (isAccepted) completedTasks++;

        // Lần nộp gần nhất (submissions đã sắp xếp mới → cũ)
        const latestSub = studentSubs[0] || null;

        let effectiveScore = 0;
        if (
          latestSub &&
          latestSub.instructor_score !== null &&
          latestSub.instructor_score !== undefined
        ) {
          // Giảng viên đã chấm lần nộp gần nhất → ưu tiên điểm này
          effectiveScore = (latestSub.instructor_score / 10) * task.points;
        } else if (bestSub) {
          if (
            bestSub.instructor_score !== null &&
            bestSub.instructor_score !== undefined
          ) {
            effectiveScore = (bestSub.instructor_score / 10) * task.points;
          } else if (isAccepted) {
            effectiveScore = task.points;
          } else {
            effectiveScore = ((bestSub.score || 0) / 100) * task.points;
          }
        }
        totalEarnedScore += effectiveScore;

        return {
          homework_id: task.homework_id,
          homework_title: task.homework_title,
          task_id: task.task_id,
          problem_id: task.problem_id,
          task_title: task.title,
          points: task.points,
          status: bestSub ? bestSub.status : 'NOT_SUBMITTED',
          score: bestSub ? bestSub.score : 0,
          instructor_score: bestSub ? bestSub.instructor_score : null,
          instructor_feedback: bestSub ? bestSub.instructor_feedback : null,
          submission_id: bestSub ? bestSub.id : null,
          submitted_at: bestSub ? bestSub.created_at : null,
          earned_score: Math.round(effectiveScore * 100) / 100,
          latest_submission_id: latestSub ? latestSub.id : null,
          latest_status: latestSub ? latestSub.status : null,
          latest_instructor_score: latestSub
            ? latestSub.instructor_score
            : null,
          latest_instructor_feedback: latestSub
            ? latestSub.instructor_feedback
            : null,
          latest_submitted_at: latestSub ? latestSub.created_at : null,
        };
      });

      const totalTasks = allTaskProblems.length;
      const completionRate =
        totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
      const finalScore =
        totalAssignedScore > 0
          ? Math.round((totalEarnedScore / totalAssignedScore) * 100) / 10
          : 0;

      return {
        id: st.id,
        email: st.email,
        username: st.username,
        full_name: st.full_name,
        student_code: st.student_code,
        summary: {
          total_tasks: totalTasks,
          completed_tasks: completedTasks,
          completion_rate: completionRate,
          final_score: finalScore,
        },
        grades,
      };
    });

    return {
      class_id: cls.id,
      class_name: cls.name,
      total_students: cls.students.length,
      total_homeworks: cls.homeworks.length,
      homework_columns: homeworkColumns,
      students: studentGrades,
    };
  }
}