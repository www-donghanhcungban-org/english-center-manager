// 0010 — phiếu thu học phí, giảm giá theo ghi danh, nhật ký miễn (SPEC §4).
// - `invoices`: unique (tenant, enrollment, period) → sinh lại cùng kỳ không tạo phiếu thứ hai (kể cả song song);
//   unique (tenant, payment_code); amount_vnd > 0 (phiếu 0 đ không được sinh — ghi `invoice_exemptions`).
// - `status`: unpaid → paid | void (trigger chặn đổi tiếp từ paid/void). Hủy phiếu không xoá phiếu: ghi bút toán đảo, đặt void.
// - `ledger_entries.invoice_id` có khoá ngoại ghép từ đây.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE invoices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      student_id uuid NOT NULL,
      enrollment_id uuid NOT NULL,
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
      amount_vnd bigint NOT NULL CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991),
      payment_code text NOT NULL CHECK (payment_code ~ '^HP[0-9A-HJKMNP-TV-Z]{7}$'),
      status text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'void')),
      created_by uuid REFERENCES users (id),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, enrollment_id, period),
      UNIQUE (tenant_id, payment_code),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id),
      FOREIGN KEY (tenant_id, enrollment_id) REFERENCES enrollments (tenant_id, id)
    );
    CREATE INDEX invoices_student ON invoices (tenant_id, student_id, period);
    CREATE INDEX invoices_status ON invoices (tenant_id, status, period);
    CREATE TABLE invoice_exemptions (
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      enrollment_id uuid NOT NULL,
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
      reason text NOT NULL,
      discount_vnd bigint NOT NULL DEFAULT 0 CHECK (discount_vnd >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, enrollment_id, period),
      FOREIGN KEY (tenant_id, enrollment_id) REFERENCES enrollments (tenant_id, id)
    );
    CREATE TABLE enrollment_discounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      enrollment_id uuid NOT NULL,
      kind text NOT NULL CHECK (kind IN ('percent', 'amount')),
      value bigint NOT NULL CHECK (value >= 0 AND value <= 9007199254740991),
      label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 200),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (kind <> 'percent' OR value <= 100),
      FOREIGN KEY (tenant_id, enrollment_id) REFERENCES enrollments (tenant_id, id)
    );
    CREATE INDEX enrollment_discounts_enrollment ON enrollment_discounts (tenant_id, enrollment_id);
    CREATE FUNCTION app.invoice_status_flow() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      IF OLD.status <> 'unpaid' AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'phiếu % không đổi trạng thái được từ %', OLD.id, OLD.status USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END $f$;
    CREATE TRIGGER invoices_status_flow BEFORE UPDATE OF status ON invoices
      FOR EACH ROW EXECUTE FUNCTION app.invoice_status_flow();
    ALTER TABLE ledger_entries ADD CONSTRAINT ledger_invoice_fk
      FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id);
  `.execute(db);
  for (const t of ["invoices", "invoice_exemptions", "enrollment_discounts"]) {
    await sql`
      SET LOCAL lock_timeout = '5s';
      ALTER TABLE ${sql.table(t)} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ${sql.table(t)} FORCE ROW LEVEL SECURITY;
      CREATE POLICY ${sql.id(`${t}_tenant`)} ON ${sql.table(t)}
        USING (tenant_id = app.current_tenant())
        WITH CHECK (tenant_id = app.current_tenant());
    `.execute(db);
  }
  // Phiếu: app_rw chỉ INSERT và đổi `status`; số tiền, mã, kỳ là bất biến sau khi sinh.
  await sql`
    GRANT SELECT, INSERT ON invoices TO app_rw;
    GRANT UPDATE (status) ON invoices TO app_rw;
    GRANT SELECT, INSERT ON invoice_exemptions TO app_rw;
    GRANT SELECT, INSERT ON enrollment_discounts TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    ALTER TABLE ledger_entries DROP CONSTRAINT ledger_invoice_fk;
    DROP TABLE enrollment_discounts;
    DROP TABLE invoice_exemptions;
    DROP TABLE invoices;
    DROP FUNCTION app.invoice_status_flow();
  `.execute(db);
}
