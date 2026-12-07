// 0014 — điểm danh học viên theo buổi (F-006; hợp đồng §9). Buổi học đã có ở `class_sessions` (0006): điểm danh tham chiếu (lớp, ngày).
// Ba trạng thái trùng engine học phí (src/tuition/engine.ts): present · excused_notice (vắng có phép, báo trước ≥ 24 giờ — không tính phí
// theo buổi) · absent (vắng không phép — vẫn tính). Mỗi (buổi, học viên) tối đa một dòng; sửa lại là cập nhật (ghi người sửa + giờ).
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE attendance (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      class_id uuid NOT NULL,
      session_date date NOT NULL,
      student_id uuid NOT NULL,
      status text NOT NULL CHECK (status IN ('present', 'excused_notice', 'absent')),
      marked_by uuid NOT NULL REFERENCES users (id),
      marked_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (class_id, session_date, student_id),
      FOREIGN KEY (class_id, session_date) REFERENCES class_sessions (class_id, session_date),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id)
    );
    CREATE INDEX attendance_student ON attendance (tenant_id, student_id, session_date);
    ALTER TABLE attendance ENABLE ROW LEVEL SECURITY;
    ALTER TABLE attendance FORCE ROW LEVEL SECURITY;
    CREATE POLICY attendance_tenant ON attendance
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT ON attendance TO app_rw;
    GRANT UPDATE (status, marked_by, marked_at) ON attendance TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    DROP TABLE attendance;
  `.execute(db);
}
