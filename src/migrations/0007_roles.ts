// 0007 — vai trò người dùng và phân công giáo viên theo thời gian (IND-EDU-004).
// - `users.role`: manager | accountant | teacher | parent. Người đã có (trước migration này) là người dựng trung tâm → manager.
// - `class_assignments`: giáo viên dạy lớp trong khoảng [from_date, to_date]; thay cho `classes.teacher_id` (một nguồn sự thật,
//   và quyền "chỉ lớp mình trong thời gian phân công" cần khoảng thời gian). Cột cũ chưa có mã nào dùng → bỏ.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    ALTER TABLE users ADD COLUMN role text NOT NULL DEFAULT 'manager'
      CHECK (role IN ('manager', 'accountant', 'teacher', 'parent'));
    ALTER TABLE users ALTER COLUMN role DROP DEFAULT;
    ALTER TABLE classes DROP COLUMN teacher_id;
    CREATE TABLE class_assignments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      class_id uuid NOT NULL,
      teacher_id uuid NOT NULL,
      from_date date NOT NULL,
      to_date date,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (to_date IS NULL OR to_date >= from_date),
      UNIQUE (class_id, teacher_id, from_date),
      FOREIGN KEY (tenant_id, class_id) REFERENCES classes (tenant_id, id) ON DELETE CASCADE,
      FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id)
    );
    CREATE INDEX class_assignments_teacher ON class_assignments (tenant_id, teacher_id);
    ALTER TABLE class_assignments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE class_assignments FORCE ROW LEVEL SECURITY;
    CREATE POLICY class_assignments_tenant ON class_assignments
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT, UPDATE, DELETE ON class_assignments TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    DROP TABLE class_assignments;
    ALTER TABLE classes ADD COLUMN teacher_id uuid;
    ALTER TABLE classes ADD FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id);
    ALTER TABLE users DROP COLUMN role;
  `.execute(db);
}
