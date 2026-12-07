// 0012 — mục lệch thanh toán và quyền cập nhật trạng thái giao dịch cho bộ khớp (SPEC §4, S-002; D-005).
// - `payment_exceptions`: một mục MỞ cho mỗi giao dịch (unique một phần). app_rw INSERT và chỉ đổi cột xử lý (status, người xử lý,
//   ghi chú); lý do, giao dịch, phiếu liên quan là bất biến.
// - `bank_transactions.match_status`: app_rw được đổi đúng cột này; trigger chỉ cho đi theo luồng
//   pending → matched | exception, exception → matched | ignored. `matched`/`ignored`/`invalid` là cuối.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE payment_exceptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      bank_tx_id uuid NOT NULL,
      invoice_id uuid,
      reason text NOT NULL CHECK (reason IN ('underpaid', 'overpaid', 'no_code', 'unknown_code', 'multiple_codes',
                                             'already_paid', 'invoice_void', 'possible_duplicate')),
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'refunded_offline', 'ignored')),
      resolved_by uuid REFERENCES users (id),
      resolved_at timestamptz,
      note text CHECK (note IS NULL OR length(note) <= 2000),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id),
      CHECK ((status = 'open') = (resolved_at IS NULL)),
      FOREIGN KEY (tenant_id, bank_tx_id) REFERENCES bank_transactions (tenant_id, id),
      FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
    );
    CREATE UNIQUE INDEX payment_exceptions_one_open ON payment_exceptions (tenant_id, bank_tx_id) WHERE status = 'open';
    CREATE INDEX payment_exceptions_list ON payment_exceptions (tenant_id, status, reason, created_at);
    ALTER TABLE payment_exceptions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE payment_exceptions FORCE ROW LEVEL SECURITY;
    CREATE POLICY payment_exceptions_tenant ON payment_exceptions
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT ON payment_exceptions TO app_rw;
    GRANT UPDATE (status, resolved_by, resolved_at, note) ON payment_exceptions TO app_rw;
    CREATE FUNCTION app.bank_tx_status_flow() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      IF NEW.match_status <> OLD.match_status AND NOT (
           (OLD.match_status = 'pending' AND NEW.match_status IN ('matched', 'exception')) OR
           (OLD.match_status = 'exception' AND NEW.match_status IN ('matched', 'ignored'))) THEN
        RAISE EXCEPTION 'giao dịch % không đổi trạng thái được từ % sang %', OLD.id, OLD.match_status, NEW.match_status
          USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END $f$;
    CREATE TRIGGER bank_tx_status_flow BEFORE UPDATE OF match_status ON bank_transactions
      FOR EACH ROW EXECUTE FUNCTION app.bank_tx_status_flow();
    GRANT UPDATE (match_status) ON bank_transactions TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    REVOKE UPDATE (match_status) ON bank_transactions FROM app_rw;
    DROP TRIGGER bank_tx_status_flow ON bank_transactions;
    DROP FUNCTION app.bank_tx_status_flow();
    DROP TABLE payment_exceptions;
  `.execute(db);
}
