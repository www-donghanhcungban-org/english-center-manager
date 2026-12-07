// 0013 — đối soát ngày và khoá ngày (SPEC S-008; hợp đồng §6, §8.7).
// - `bank_transactions.recon_day`: ngày đối soát = ngày giờ Việt Nam của giao dịch; nếu ngày đó ĐÃ KHOÁ thì dồn sang ngày mở gần nhất
//   sau đó (giao dịch đến muộn không làm đổi số của ngày đã khoá, cũng không "biến mất" khỏi mọi báo cáo). Đặt bằng trigger
//   lúc INSERT (mọi nguồn: webhook, sao kê). Trigger lấy khoá advisory dùng chung theo tenant; `close` lấy khoá độc quyền →
//   khoá ngày chờ các INSERT đang chạy xong, INSERT sau đó thấy ngày đã khoá.
// - `reconciliation_days`: bản tính tổng của ngày; khi `locked_at` có giá trị thì bất biến (trigger chặn UPDATE) và không xoá được.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE reconciliation_days (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      day date NOT NULL,
      totals jsonb NOT NULL,
      computed_at timestamptz NOT NULL DEFAULT now(),
      locked_at timestamptz,
      locked_by uuid REFERENCES users (id),
      PRIMARY KEY (tenant_id, day),
      CHECK ((locked_at IS NULL) = (locked_by IS NULL))
    );
    ALTER TABLE reconciliation_days ENABLE ROW LEVEL SECURITY;
    ALTER TABLE reconciliation_days FORCE ROW LEVEL SECURITY;
    CREATE POLICY reconciliation_days_tenant ON reconciliation_days
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT ON reconciliation_days TO app_rw;
    GRANT UPDATE (totals, computed_at, locked_at, locked_by) ON reconciliation_days TO app_rw;
    CREATE FUNCTION app.reconciliation_day_frozen() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      IF OLD.locked_at IS NOT NULL THEN
        RAISE EXCEPTION 'ngày % đã khoá, không sửa được', OLD.day USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END $f$;
    CREATE TRIGGER reconciliation_days_frozen BEFORE UPDATE ON reconciliation_days
      FOR EACH ROW EXECUTE FUNCTION app.reconciliation_day_frozen();
    ALTER TABLE bank_transactions ADD COLUMN recon_day date;
    CREATE FUNCTION app.bank_tx_recon_day() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE d date;
    BEGIN
      IF NEW.occurred_at IS NULL OR NEW.amount_vnd IS NULL THEN
        RETURN NEW;
      END IF;
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('recon:' || NEW.tenant_id::text, 0));
      d := (NEW.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
      WHILE EXISTS (SELECT 1 FROM reconciliation_days r
                    WHERE r.tenant_id = NEW.tenant_id AND r.day = d AND r.locked_at IS NOT NULL) LOOP
        d := d + 1;
      END LOOP;
      NEW.recon_day := d;
      RETURN NEW;
    END $f$;
    CREATE TRIGGER bank_tx_recon_day BEFORE INSERT ON bank_transactions
      FOR EACH ROW EXECUTE FUNCTION app.bank_tx_recon_day();
    UPDATE bank_transactions SET recon_day = (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
      WHERE occurred_at IS NOT NULL AND amount_vnd IS NOT NULL;
    CREATE INDEX bank_transactions_recon_day ON bank_transactions (tenant_id, recon_day);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    DROP TRIGGER bank_tx_recon_day ON bank_transactions;
    DROP FUNCTION app.bank_tx_recon_day();
    DROP INDEX bank_transactions_recon_day;
    ALTER TABLE bank_transactions DROP COLUMN recon_day;
    DROP TABLE reconciliation_days;
    DROP FUNCTION app.reconciliation_day_frozen();
  `.execute(db);
}
