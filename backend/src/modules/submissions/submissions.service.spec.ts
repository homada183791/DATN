import { Test, TestingModule } from '@nestjs/testing';
import { SubmissionsService } from './submissions.service';
import { PrismaService } from '../../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EventsGateway } from '../../events/events.gateway';
import { BadRequestException } from '@nestjs/common';
import { Language, Role } from '@prisma/client';

describe('SubmissionsService - Language Restriction Tests', () => {
  let service: SubmissionsService;
  let prisma: any;
  let queueService: any;

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'user-1', role: 'STUDENT' }),
      },
      problem: {
        findUnique: jest.fn(),
      },
      submission: {
        create: jest.fn().mockResolvedValue({ id: 'sub-1', status: 'PENDING' }),
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      class: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
      },
      classStudent: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      contest: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      homework: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };

    queueService = {
      publishJudgeJob: jest.fn().mockReturnValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubmissionsService,
        { provide: PrismaService, useValue: prisma },
        { provide: QueueService, useValue: queueService },
        {
          provide: NotificationsService,
          useValue: { createNotification: jest.fn() },
        },
        {
          provide: EventsGateway,
          useValue: { emitSubmissionUpdate: jest.fn(), server: { to: jest.fn().mockReturnThis(), emit: jest.fn() } },
        },
      ],
    }).compile();

    service = module.get<SubmissionsService>(SubmissionsService);
  });

  it('returns submitter full name and student code in the submissions list', async () => {
    prisma.contest.findMany.mockResolvedValue([
      {
        id: 'contest-1',
        start_time: new Date('2025-12-31T00:00:00Z'),
        end_time: new Date('2026-01-02T00:00:00Z'),
        class_id: null,
      },
    ]);
    prisma.submission.findMany.mockResolvedValue([
      {
        id: 'sub-1',
        problem_id: 'problem-1',
        contest_id: 'contest-1',
        homework_id: null,
        contest: {
          id: 'contest-1',
          start_time: new Date('2025-12-31T00:00:00Z'),
          end_time: new Date('2026-01-02T00:00:00Z'),
          class_id: null,
        },
        homework: null,
        problem: { id: 'problem-1', title: 'Two Sum' },
        user_id: 'student-1',
        user: {
          id: 'student-1',
          email: 'student@example.com',
          username: 'student',
          full_name: 'Nguyen Van A',
          student_code: '23123456',
        },
        language: 'PYTHON',
        status: 'ACCEPTED',
        score: 100,
        instructor_score: null,
        instructor_feedback: null,
        graded_by: null,
        graded_at: null,
        execution_time: 10,
        memory_used: 32,
        source_code: 'print(1)',
        created_at: new Date('2026-01-01T00:00:00Z'),
      },
    ]);

    const result = await service.findAll('instructor-1', Role.INSTRUCTOR);

    expect(result[0]).toEqual(
      expect.objectContaining({
        full_name: 'Nguyen Van A',
        student_code: '23123456',
      }),
    );
    expect(prisma.submission.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          user: {
            select: expect.objectContaining({
              full_name: true,
              student_code: true,
            }),
          },
        }),
      }),
    );
  });

  it('should reject submission if language is not in problem allowed_languages', async () => {
    prisma.problem.findUnique.mockResolvedValue({
      id: 'prob-cpp-only',
      allowed_languages: ['CPP11', 'CPP17', 'CPP20'],
      contests: [],
      time_limit: 1000,
      memory_limit: 256,
      test_cases: [],
    });

    await expect(
      service.submitCode('user-1', {
        problem_id: 'prob-cpp-only',
        language: Language.PYTHON,
        language_version: 'PYTHON3_11',
        source_code: 'print("hello")',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('should accept submission if language_version is in problem allowed_languages', async () => {
    prisma.problem.findUnique.mockResolvedValue({
      id: 'prob-cpp-only',
      allowed_languages: ['CPP11', 'CPP17', 'CPP20'],
      contests: [],
      time_limit: 1000,
      memory_limit: 256,
      test_cases: [],
    });

    const result = await service.submitCode('user-1', {
      problem_id: 'prob-cpp-only',
      language: Language.CPP,
      language_version: 'CPP17',
      source_code: '#include <iostream>\nint main(){ return 0; }',
    });

    expect(result).toHaveProperty('submission_id', 'sub-1');
    expect(prisma.submission.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          language: Language.CPP,
          language_version: 'CPP17',
        }),
      }),
    );
  });

  it('should accept any language if problem allowed_languages is empty', async () => {
    prisma.problem.findUnique.mockResolvedValue({
      id: 'prob-all-languages',
      allowed_languages: [],
      contests: [],
      time_limit: 1000,
      memory_limit: 256,
      test_cases: [],
    });

    const result = await service.submitCode('user-1', {
      problem_id: 'prob-all-languages',
      language: Language.PYTHON,
      language_version: 'PYTHON3_11',
      source_code: 'print(1+1)',
    });

    expect(result).toHaveProperty('submission_id', 'sub-1');
  });
});
