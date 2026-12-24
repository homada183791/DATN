ALTER TABLE "submissions"
ADD COLUMN "contest_id" TEXT,
ADD COLUMN "homework_id" TEXT;

ALTER TABLE "contests"
ADD COLUMN "instructor_id" TEXT;

ALTER TABLE "submissions"
ADD CONSTRAINT "submissions_contest_id_fkey"
FOREIGN KEY ("contest_id") REFERENCES "contests"("id")
ON DELETE SET NULL ON UPDATE CASCADE,
ADD CONSTRAINT "submissions_homework_id_fkey"
FOREIGN KEY ("homework_id") REFERENCES "homeworks"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "contests"
ADD CONSTRAINT "contests_instructor_id_fkey"
FOREIGN KEY ("instructor_id") REFERENCES "users"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "submissions_contest_id_idx" ON "submissions"("contest_id");
CREATE INDEX "submissions_homework_id_idx" ON "submissions"("homework_id");
