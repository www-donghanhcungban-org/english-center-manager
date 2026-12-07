// 0006 — danh mục (F-001): cơ sở, khoá học, lớp, buổi học, học viên, phụ huynh, giáo viên, ghi danh.
// Mọi bảng: `tenant_id` mặc định từ ngữ cảnh, RLS ENABLE + FORCE. Khoá ngoại giữa các bảng là khoá ghép
// (tenant_id, id) nên một dòng không thể trỏ sang dòng của trung tâm khác kể cả khi mã ứng dụng sai.
import { type Kysely, sql } from "kysely";

const TABLES = [
  "branches",
  "courses",
  "teachers",
  "classes",
  "class_sessions",
  "students",
  "guardians",
  "student_guardians",
  "enrollments",
] as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE branches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE TABLE courses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE TABLE teachers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      user_id uuid REFERENCES users (id),
      full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 200),
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE UNIQUE INDEX teachers_user ON teachers (user_id) WHERE user_id IS NOT NULL;
    CREATE TABLE classes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      branch_id uuid NOT NULL,
      course_id uuid,
      teacher_id uuid,
      name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
      tuition_rule jsonb NOT NULL CHECK (jsonb_typeof(tuition_rule) = 'object'),
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
      FOREIGN KEY (tenant_id, course_id) REFERENCES courses (tenant_id, id),
      FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id)
    );
    CREATE INDEX classes_branch ON classes (tenant_id, branch_id);
    CREATE TABLE class_sessions (
      class_id uuid NOT NULL,
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      session_date date NOT NULL,
      PRIMARY KEY (class_id, session_date),
      FOREIGN KEY (tenant_id, class_id) REFERENCES classes (tenant_id, id) ON DELETE CASCADE
    );
    CREATE TABLE students (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      branch_id uuid NOT NULL,
      full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 200),
      birth_date date NOT NULL CHECK (birth_date > DATE '1900-01-01'),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id),
      FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
    );
    CREATE INDEX students_branch ON students (tenant_id, branch_id);
    CREATE TABLE guardians (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      user_id uuid REFERENCES users (id),
      full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 200),
      phone text CHECK (phone IS NULL OR length(phone) BETWEEN 6 AND 20),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id)
    );
    CREATE UNIQUE INDEX guardians_user ON guardians (user_id) WHERE user_id IS NOT NULL;
    CREATE TABLE student_guardians (
      student_id uuid NOT NULL,
      guardian_id uuid NOT NULL,
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      relationship text NOT NULL DEFAULT 'parent' CHECK (length(btrim(relationship)) BETWEEN 1 AND 50),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (student_id, guardian_id),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id) ON DELETE CASCADE,
      FOREIGN KEY (tenant_id, guardian_id) REFERENCES guardians (tenant_id, id) ON DELETE CASCADE
    );
    CREATE INDEX student_guardians_guardian ON student_guardians (tenant_id, guardian_id);
    CREATE TABLE enrollments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      student_id uuid NOT NULL,
      class_id uuid NOT NULL,
      start_date date NOT NULL,
      end_date date,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (end_date IS NULL OR end_date >= start_date),
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, student_id, class_id, start_date),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id),
      FOREIGN KEY (tenant_id, class_id) REFERENCES classes (tenant_id, id)
    );
    CREATE INDEX enrollments_class ON enrollments (tenant_id, class_id);
    CREATE INDEX enrollments_student ON enrollments (tenant_id, student_id);
  `.execute(db);
  for (const t of TABLES) {
    await sql`
      SET LOCAL lock_timeout = '5s';
      ALTER TABLE ${sql.table(t)} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ${sql.table(t)} FORCE ROW LEVEL SECURITY;
      CREATE POLICY ${sql.id(`${t}_tenant`)} ON ${sql.table(t)}
        USING (tenant_id = app.current_tenant())
        WITH CHECK (tenant_id = app.current_tenant());
      GRANT SELECT, INSERT, UPDATE, DELETE ON ${sql.table(t)} TO app_rw;
    `.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    DROP TABLE enrollments;
    DROP TABLE student_guardians;
    DROP TABLE guardians;
    DROP TABLE students;
    DROP TABLE class_sessions;
    DROP TABLE classes;
    DROP TABLE teachers;
    DROP TABLE courses;
    DROP TABLE branches;
  `.execute(db);
}
