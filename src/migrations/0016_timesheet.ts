// 0016 — chấm công giáo viên (F-006, F-007): một buổi học đã diễn ra được quản lý XÁC NHẬN là do giáo viên nào dạy (có thể khác giáo viên
// được phân công: dạy thay). Mỗi buổi tối đa một bản ghi. Đây là đầu vào duy nhất của bảng lương (T-019): không xác nhận thì không có công.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE teaching_records (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      class_id uuid NOT NULL,
      session_date date NOT NULL,
      teacher_id uuid NOT NULL,
      confirmed_by uuid NOT NULL REFERENCES users (id),
      confirmed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (class_id, session_date),
      FOREIGN KEY (class_id, session_date) REFERENCES class_sessions (class_id, session_date),
      FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id)
    );
    CREATE INDEX teaching_records_teacher ON teaching_records (tenant_id, teacher_id, session_date);
    ALTER TABLE teaching_records ENABLE ROW LEVEL SECURITY;
    ALTER TABLE teaching_records FORCE ROW LEVEL SECURITY;
    CREATE POLICY teaching_records_tenant ON teaching_records
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT, DELETE ON teaching_records TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    DROP TABLE teaching_records;
  `.execute(db);
}
