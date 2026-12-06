// 0009 — sổ công nợ học viên, chỉ thêm (D-003).
// - Tiền là số nguyên đồng (bigint > 0); dấu do `kind` quyết định: số dư = Σdebit − Σcredit − Σreversal.
// - Chỉ INSERT: `app_rw` không có UPDATE/DELETE/TRUNCATE, và trigger chặn cả vai chủ bảng (sửa sổ phải bằng bút toán đảo).
// - `source_ref` luôn có; unique (tenant, kind, source, source_ref): một phiếu chỉ ghi nợ/đảo một lần, một giao dịch ngân hàng chỉ ghi có một lần.
// - `invoice_id` chưa có khoá ngoại ở đây (bảng phiếu ở 0010 sẽ thêm).
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE ledger_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      student_id uuid NOT NULL,
      invoice_id uuid,
      kind text NOT NULL CHECK (kind IN ('debit', 'credit', 'reversal')),
      amount_vnd bigint NOT NULL CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991),
      source text NOT NULL CHECK (source IN ('invoice', 'bank_tx', 'manual')),
      source_ref text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 200),
      actor uuid REFERENCES users (id),
      at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, kind, source, source_ref),
      FOREIGN KEY (tenant_id, student_id) REFERENCES students (tenant_id, id)
    );
    CREATE INDEX ledger_student ON ledger_entries (tenant_id, student_id, at);
    CREATE FUNCTION app.ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN
      RAISE EXCEPTION 'sổ công nợ chỉ thêm, không sửa/xoá — dùng bút toán đảo' USING ERRCODE = '55000';
    END $f$;
    CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON ledger_entries
      FOR EACH ROW EXECUTE FUNCTION app.ledger_append_only();
    CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger_entries
      FOR EACH STATEMENT EXECUTE FUNCTION app.ledger_append_only();
    ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE ledger_entries FORCE ROW LEVEL SECURITY;
    CREATE POLICY ledger_entries_tenant ON ledger_entries
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT ON ledger_entries TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    DROP TABLE ledger_entries;
    DROP FUNCTION app.ledger_append_only();
  `.execute(db);
}
