// 0008 — đồng ý của người đại diện và hồ sơ mở rộng của học viên (IND-EDU-001/002/008).
// - `consent_records`: ai (người đại diện đã liên kết với học viên — khoá ngoại ghép tới student_guardians) đồng ý việc gì, lúc nào,
//   thu hồi lúc nào. Ghi chỉ thêm; thu hồi = đặt `revoked_at`. Mỗi (học viên, người đại diện, mục đích) có tối đa một bản đang hiệu lực.
// - `student_profiles`: dữ liệu ngoài mức tối thiểu (liên hệ, địa chỉ, ghi chú). Không có trường giấy tờ/sinh trắc/định vị (IND-EDU-008).
//   Mặc định riêng tư: `published=false`; công bố cần `published_child_assent` (CHECK ở đây, kiểm đồng ý người đại diện ở src/consent.ts).
// - `students.status` thêm 'pending': học viên < 16 chưa có người đại diện liên kết thì chưa kích hoạt; mặc định mới là 'pending'.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    ALTER TABLE students DROP CONSTRAINT students_status_check;
    ALTER TABLE students ADD CONSTRAINT students_status_check CHECK (status IN ('pending', 'active', 'inactive'));
    ALTER TABLE students ALTER COLUMN status SET DEFAULT 'pending';
    CREATE TABLE student_profiles (
      student_id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      contact_phone text CHECK (contact_phone IS NULL OR length(contact_phone) BETWEEN 6 AND 20),
      address text CHECK (address IS NULL OR length(address) <= 500),
      notes text CHECK (notes IS NULL OR length(notes) <= 2000),
      published boolean NOT NULL DEFAULT false,
      published_child_assent boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (NOT published OR published_child_assent),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id) ON DELETE CASCADE
    );
    CREATE TABLE consent_records (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      student_id uuid NOT NULL,
      guardian_id uuid NOT NULL,
      purpose text NOT NULL CHECK (purpose IN ('extended_data', 'publish')),
      granted_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      recorded_by uuid NOT NULL REFERENCES users (id),
      CHECK (revoked_at IS NULL OR revoked_at >= granted_at),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id),
      FOREIGN KEY (student_id, guardian_id) REFERENCES student_guardians (student_id, guardian_id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX consent_active ON consent_records (student_id, guardian_id, purpose) WHERE revoked_at IS NULL;
    CREATE INDEX consent_student ON consent_records (tenant_id, student_id);
  `.execute(db);
  for (const t of ["student_profiles", "consent_records"]) {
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
    DROP TABLE consent_records;
    DROP TABLE student_profiles;
    ALTER TABLE students ALTER COLUMN status SET DEFAULT 'active';
    UPDATE students SET status = 'inactive' WHERE status = 'pending';
    ALTER TABLE students DROP CONSTRAINT students_status_check;
    ALTER TABLE students ADD CONSTRAINT students_status_check CHECK (status IN ('active', 'inactive'));
  `.execute(db);
}
