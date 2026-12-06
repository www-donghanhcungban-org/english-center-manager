// 0017 — lương giáo viên (F-007; D-018; hợp đồng §12).
// - `teacher_rates`: đơn giá theo buổi, có hiệu lực từ ngày; chỉ thêm (đổi giá = dòng mới với ngày hiệu lực mới), không sửa/xoá.
// - `payroll_adjustments`: phụ cấp/khấu trừ của một kỳ (YYYY-MM). Sau khi kỳ khoá không thêm/xoá được (trigger).
// - `payroll_periods` + `payroll_lines`: kỳ ĐÃ KHOÁ và ảnh chụp bất biến của nó (app_rw chỉ INSERT, không UPDATE/DELETE).
// - Trigger trên `teaching_records` và `payroll_adjustments`: kỳ của buổi/dòng đã khoá thì không INSERT/DELETE (ERRCODE 55000).
//   Cả trigger lẫn thao tác khoá dùng chung khoá advisory theo tenant (trigger: shared; khoá kỳ: exclusive) nên ảnh chụp không bao giờ
//   lệch với dữ liệu đang được ghi song song.
import { type Kysely, sql } from "kysely";

const TABLES = ["teacher_rates", "payroll_adjustments", "payroll_periods", "payroll_lines"] as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE teacher_rates (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      teacher_id uuid NOT NULL,
      effective_from date NOT NULL,
      rate_vnd bigint NOT NULL CHECK (rate_vnd > 0 AND rate_vnd <= 100000000),
      created_by uuid NOT NULL REFERENCES users (id),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (teacher_id, effective_from),
      FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id)
    );
    CREATE TABLE payroll_adjustments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
      teacher_id uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('allowance', 'deduction')),
      label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 200),
      amount_vnd bigint NOT NULL CHECK (amount_vnd > 0 AND amount_vnd <= 1000000000),
      created_by uuid NOT NULL REFERENCES users (id),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id)
    );
    CREATE INDEX payroll_adjustments_period ON payroll_adjustments (tenant_id, period);
    CREATE TABLE payroll_periods (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
      locked_at timestamptz NOT NULL DEFAULT now(),
      locked_by uuid NOT NULL REFERENCES users (id),
      PRIMARY KEY (tenant_id, period)
    );
    CREATE TABLE payroll_lines (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      period text NOT NULL,
      teacher_id uuid NOT NULL,
      teacher_name text NOT NULL,
      sessions integer NOT NULL CHECK (sessions >= 0),
      base_vnd bigint NOT NULL CHECK (base_vnd >= 0),
      allowance_vnd bigint NOT NULL CHECK (allowance_vnd >= 0),
      deduction_vnd bigint NOT NULL CHECK (deduction_vnd >= 0),
      net_vnd bigint NOT NULL CHECK (net_vnd >= 0 AND net_vnd = base_vnd + allowance_vnd - deduction_vnd),
      detail jsonb NOT NULL,
      PRIMARY KEY (tenant_id, period, teacher_id),
      FOREIGN KEY (tenant_id, period) REFERENCES payroll_periods (tenant_id, period),
      FOREIGN KEY (tenant_id, teacher_id) REFERENCES teachers (tenant_id, id)
    );
    CREATE FUNCTION app.payroll_period_frozen() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE p text; t uuid;
    BEGIN
      IF TG_OP = 'DELETE' THEN t := OLD.tenant_id; ELSE t := NEW.tenant_id; END IF;
      IF TG_TABLE_NAME = 'teaching_records' THEN
        p := to_char(CASE WHEN TG_OP = 'DELETE' THEN OLD.session_date ELSE NEW.session_date END, 'YYYY-MM');
      ELSE
        p := CASE WHEN TG_OP = 'DELETE' THEN OLD.period ELSE NEW.period END;
      END IF;
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('payroll:' || t::text, 0));
      IF EXISTS (SELECT 1 FROM payroll_periods x WHERE x.tenant_id = t AND x.period = p) THEN
        RAISE EXCEPTION 'kỳ lương % đã khoá', p USING ERRCODE = '55000';
      END IF;
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END $f$;
    CREATE TRIGGER teaching_records_frozen BEFORE INSERT OR DELETE ON teaching_records
      FOR EACH ROW EXECUTE FUNCTION app.payroll_period_frozen();
    CREATE TRIGGER payroll_adjustments_frozen BEFORE INSERT OR DELETE ON payroll_adjustments
      FOR EACH ROW EXECUTE FUNCTION app.payroll_period_frozen();
  `.execute(db);
  for (const t of TABLES) {
    await sql`
      SET LOCAL lock_timeout = '5s';
      ALTER TABLE ${sql.table(t)} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ${sql.table(t)} FORCE ROW LEVEL SECURITY;
      CREATE POLICY ${sql.id(`${t}_tenant`)} ON ${sql.table(t)}
        USING (tenant_id = app.current_tenant())
        WITH CHECK (tenant_id = app.current_tenant());
      GRANT SELECT, INSERT ON ${sql.table(t)} TO app_rw;
    `.execute(db);
  }
  await sql`GRANT DELETE ON payroll_adjustments TO app_rw`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    DROP TRIGGER payroll_adjustments_frozen ON payroll_adjustments;
    DROP TRIGGER teaching_records_frozen ON teaching_records;
    DROP FUNCTION app.payroll_period_frozen();
    DROP TABLE payroll_lines;
    DROP TABLE payroll_periods;
    DROP TABLE payroll_adjustments;
    DROP TABLE teacher_rates;
  `.execute(db);
}
