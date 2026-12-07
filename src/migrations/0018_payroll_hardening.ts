// 0018 — siết bất biến của lương sau review độc lập T-019 (0017 không sửa tại chỗ).
// - Trigger đóng băng kỳ nay chặn cả UPDATE (kiểm kỳ cũ và kỳ mới) trên `teaching_records` và `payroll_adjustments`: vai chủ DB
//   không đổi được giáo viên/ngày của buổi đã nằm trong kỳ khoá.
// - `payroll_lines`, `payroll_periods`: UPDATE/DELETE/TRUNCATE đều bị chặn bằng trigger (như sổ công nợ 0009), không chỉ dựa vào grant.
// - `teacher_rates`: cho sửa SỐ TIỀN của đơn giá đã khai nhầm (cùng ngày hiệu lực) khi chưa có kỳ nào từ tháng đó trở đi bị khoá —
//   kỳ đã khoá giữ đơn giá trong ảnh chụp nên không bị ảnh hưởng, nhưng vẫn từ chối để mọi đồng truy được về đơn giá hiện có.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    CREATE OR REPLACE FUNCTION app.payroll_period_frozen() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE t uuid; periods text[];
    BEGIN
      IF TG_OP = 'DELETE' THEN t := OLD.tenant_id; ELSE t := NEW.tenant_id; END IF;
      IF TG_TABLE_NAME = 'teaching_records' THEN
        periods := ARRAY[]::text[];
        IF TG_OP <> 'INSERT' THEN periods := periods || to_char(OLD.session_date, 'YYYY-MM'); END IF;
        IF TG_OP <> 'DELETE' THEN periods := periods || to_char(NEW.session_date, 'YYYY-MM'); END IF;
      ELSE
        periods := ARRAY[]::text[];
        IF TG_OP <> 'INSERT' THEN periods := periods || OLD.period; END IF;
        IF TG_OP <> 'DELETE' THEN periods := periods || NEW.period; END IF;
      END IF;
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('payroll:' || t::text, 0));
      IF EXISTS (SELECT 1 FROM payroll_periods x WHERE x.tenant_id = t AND x.period = ANY (periods)) THEN
        RAISE EXCEPTION 'kỳ lương đã khoá, không đổi công/phụ cấp của kỳ đó' USING ERRCODE = '55000';
      END IF;
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END $f$;
    DROP TRIGGER teaching_records_frozen ON teaching_records;
    CREATE TRIGGER teaching_records_frozen BEFORE INSERT OR UPDATE OR DELETE ON teaching_records
      FOR EACH ROW EXECUTE FUNCTION app.payroll_period_frozen();
    DROP TRIGGER payroll_adjustments_frozen ON payroll_adjustments;
    CREATE TRIGGER payroll_adjustments_frozen BEFORE INSERT OR UPDATE OR DELETE ON payroll_adjustments
      FOR EACH ROW EXECUTE FUNCTION app.payroll_period_frozen();

    CREATE FUNCTION app.payroll_snapshot_immutable() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      RAISE EXCEPTION 'bảng lương đã khoá chỉ thêm, không sửa/xoá' USING ERRCODE = '55000';
    END $f$;
    CREATE TRIGGER payroll_lines_immutable BEFORE UPDATE OR DELETE ON payroll_lines
      FOR EACH ROW EXECUTE FUNCTION app.payroll_snapshot_immutable();
    CREATE TRIGGER payroll_lines_no_truncate BEFORE TRUNCATE ON payroll_lines
      FOR EACH STATEMENT EXECUTE FUNCTION app.payroll_snapshot_immutable();
    CREATE TRIGGER payroll_periods_immutable BEFORE UPDATE OR DELETE ON payroll_periods
      FOR EACH ROW EXECUTE FUNCTION app.payroll_snapshot_immutable();
    CREATE TRIGGER payroll_periods_no_truncate BEFORE TRUNCATE ON payroll_periods
      FOR EACH STATEMENT EXECUTE FUNCTION app.payroll_snapshot_immutable();

    CREATE FUNCTION app.teacher_rate_edit() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      IF NEW.teacher_id <> OLD.teacher_id OR NEW.effective_from <> OLD.effective_from OR NEW.tenant_id <> OLD.tenant_id THEN
        RAISE EXCEPTION 'chỉ sửa được số tiền của đơn giá' USING ERRCODE = '55000';
      END IF;
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('payroll:' || OLD.tenant_id::text, 0));
      IF EXISTS (SELECT 1 FROM payroll_periods x WHERE x.tenant_id = OLD.tenant_id
                 AND x.period >= to_char(OLD.effective_from, 'YYYY-MM')) THEN
        RAISE EXCEPTION 'đơn giá đã có thể được dùng trong kỳ lương đã khoá' USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END $f$;
    CREATE TRIGGER teacher_rates_edit BEFORE UPDATE ON teacher_rates
      FOR EACH ROW EXECUTE FUNCTION app.teacher_rate_edit();
    GRANT UPDATE (rate_vnd) ON teacher_rates TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    REVOKE UPDATE (rate_vnd) ON teacher_rates FROM app_rw;
    DROP TRIGGER teacher_rates_edit ON teacher_rates;
    DROP FUNCTION app.teacher_rate_edit();
    DROP TRIGGER payroll_periods_no_truncate ON payroll_periods;
    DROP TRIGGER payroll_periods_immutable ON payroll_periods;
    DROP TRIGGER payroll_lines_no_truncate ON payroll_lines;
    DROP TRIGGER payroll_lines_immutable ON payroll_lines;
    DROP FUNCTION app.payroll_snapshot_immutable();
    DROP TRIGGER payroll_adjustments_frozen ON payroll_adjustments;
    DROP TRIGGER teaching_records_frozen ON teaching_records;
    CREATE OR REPLACE FUNCTION app.payroll_period_frozen() RETURNS trigger LANGUAGE plpgsql AS $f$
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
}
