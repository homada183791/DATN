UPDATE "submissions" s
SET "contest_id" = (
  SELECT cp."contest_id"
  FROM "contest_problems" cp
  JOIN "contests" c ON c."id" = cp."contest_id"
  WHERE cp."problem_id" = s."problem_id"
    AND s."created_at" >= c."start_time"
    AND s."created_at" <= c."end_time"
    AND (
      c."is_private" = false
      OR (
        c."class_id" IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM "class_students" cs
          WHERE cs."class_id" = c."class_id"
            AND cs."student_id" = s."user_id"
        )
      )
    )
  ORDER BY c."created_at" DESC
  LIMIT 1
)
WHERE s."contest_id" IS NULL;

UPDATE "submissions" s
SET "homework_id" = (
  SELECT h."id"
  FROM "homeworks" h
  JOIN "class_students" cs ON cs."class_id" = h."class_id"
  WHERE cs."student_id" = s."user_id"
    AND s."created_at" >= h."created_at"
    AND s."created_at" <= h."deadline"
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(h."tasks"::jsonb) task
      WHERE COALESCE(task->>'problem_id', task->>'id') = s."problem_id"
    )
  ORDER BY h."deadline" DESC
  LIMIT 1
)
WHERE s."homework_id" IS NULL
  AND s."contest_id" IS NULL;
