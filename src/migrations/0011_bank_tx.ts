// 0011 — tài khoản ngân hàng của trung tâm và giao dịch ngân hàng nhận qua webhook SePay (SPEC §4, S-005, S-006).
// - `bank_accounts`: số tài khoản → trung tâm (tra TRƯỚC khi có ngữ cảnh tenant, như `users`: không RLS, app_rw không có quyền).
// - `bank_transactions`: bản thô lưu bền nguyên byte (`raw_body`) trước khi trả HTTP 200. unique (tenant, provider, provider_tx_id)
//   → gửi lại/đồng thời cùng id chỉ có một dòng. Payload sai nhưng chữ ký đúng và tài khoản đã biết vẫn được lưu
//   (`match_status = 'invalid'`, dedupe theo sha256 thân) để điều tra. app_rw chỉ INSERT: bản thô bất biến; T-012 cấp thêm
//   quyền đổi `match_status`.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    CREATE TABLE bank_accounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES tenants (id),
      provider text NOT NULL DEFAULT 'sepay' CHECK (provider IN ('sepay')),
      account_number text NOT NULL CHECK (length(account_number) BETWEEN 1 AND 64),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (provider, account_number)
    );
    CREATE INDEX bank_accounts_tenant ON bank_accounts (tenant_id);
    CREATE TABLE bank_transactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants (id),
      provider text NOT NULL DEFAULT 'sepay' CHECK (provider IN ('sepay')),
      source text NOT NULL DEFAULT 'webhook' CHECK (source IN ('webhook', 'statement_import', 'sepay_pull')),
      provider_tx_id text CHECK (provider_tx_id IS NULL OR provider_tx_id ~ '^[0-9]{1,18}$'),
      reference_code text,
      account_number text,
      direction text CHECK (direction IN ('in', 'out')),
      amount_vnd bigint CHECK (amount_vnd > 0 AND amount_vnd <= 9007199254740991),
      content text,
      occurred_at timestamptz,
      raw_body text NOT NULL,
      body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
      match_status text NOT NULL DEFAULT 'pending'
        CHECK (match_status IN ('pending', 'matched', 'exception', 'ignored', 'invalid')),
      received_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, id),
      UNIQUE (tenant_id, provider, provider_tx_id),
      CHECK ((match_status = 'invalid') = (amount_vnd IS NULL))
    );
    CREATE UNIQUE INDEX bank_transactions_invalid_body
      ON bank_transactions (tenant_id, body_sha256) WHERE provider_tx_id IS NULL;
    CREATE INDEX bank_transactions_cross_source
      ON bank_transactions (tenant_id, reference_code, amount_vnd, ((occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date));
    CREATE INDEX bank_transactions_status ON bank_transactions (tenant_id, match_status, received_at);
    ALTER TABLE bank_transactions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE bank_transactions FORCE ROW LEVEL SECURITY;
    CREATE POLICY bank_transactions_tenant ON bank_transactions
      USING (tenant_id = app.current_tenant())
      WITH CHECK (tenant_id = app.current_tenant());
    GRANT SELECT, INSERT ON bank_transactions TO app_rw;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    SET LOCAL statement_timeout = '60s';
    DROP TABLE bank_transactions;
    DROP TABLE bank_accounts;
  `.execute(db);
}
