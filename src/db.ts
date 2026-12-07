// Kết nối và ngữ cảnh tenant. Mọi truy vấn dữ liệu nghiệp vụ chạy qua `withTenant`: vai trò `app_rw` (không sở hữu bảng,
// chịu RLS) + `app.tenant_id` đặt bằng SET LOCAL trong transaction — hết transaction là hết ngữ cảnh, kết nối trả về pool
// không mang tenant cũ. Thiếu ngữ cảnh → hàm `app.current_tenant()` ném lỗi (đóng an toàn).
import { type Generated, Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";

export type ExceptionReason =
  | "underpaid"
  | "overpaid"
  | "no_code"
  | "unknown_code"
  | "multiple_codes"
  | "already_paid"
  | "possible_duplicate";
export type AttendanceStatus = "present" | "excused_notice" | "absent";
export type Role = "manager" | "accountant" | "teacher" | "parent";

export interface Database {
  tenants: { id: string; name: string; created_at: Generated<Date> };
  users: {
    id: string;
    tenant_id: string;
    email: string;
    password_hash: string;
    role: Role;
    created_at: Generated<Date>;
  };
  sessions: {
    token_hash: string;
    user_id: string;
    tenant_id: string;
    expires_at: Date;
    created_at: Generated<Date>;
  };
  notes: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    body: string;
    created_by: string;
    created_at: Generated<Date>;
  };
  branches: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    name: string;
    active: Generated<boolean>;
    created_at: Generated<Date>;
  };
  courses: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    name: string;
    active: Generated<boolean>;
    created_at: Generated<Date>;
  };
  teachers: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    user_id: string | null;
    full_name: string;
    active: Generated<boolean>;
    created_at: Generated<Date>;
  };
  classes: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    branch_id: string;
    course_id: string | null;
    name: string;
    tuition_rule: unknown;
    active: Generated<boolean>;
    created_at: Generated<Date>;
  };
  class_assignments: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    class_id: string;
    teacher_id: string;
    from_date: string;
    to_date: string | null;
    created_at: Generated<Date>;
  };
  student_profiles: {
    student_id: string;
    tenant_id: Generated<string>;
    contact_phone: string | null;
    address: string | null;
    notes: string | null;
    published: Generated<boolean>;
    published_child_assent: Generated<boolean>;
    updated_at: Generated<Date>;
  };
  consent_records: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    student_id: string;
    guardian_id: string;
    purpose: "extended_data" | "publish";
    granted_at: Generated<Date>;
    revoked_at: Date | null;
    recorded_by: string;
  };
  ledger_entries: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    student_id: string;
    invoice_id: string | null;
    kind: "debit" | "credit" | "reversal";
    amount_vnd: number;
    source: "invoice" | "bank_tx" | "manual";
    source_ref: string;
    actor: string | null;
    at: Generated<Date>;
  };
  invoices: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    student_id: string;
    enrollment_id: string;
    period: string;
    amount_vnd: number;
    payment_code: string;
    status: Generated<"unpaid" | "paid" | "void">;
    created_by: string | null;
    created_at: Generated<Date>;
  };
  invoice_exemptions: {
    tenant_id: Generated<string>;
    enrollment_id: string;
    period: string;
    reason: string;
    discount_vnd: Generated<number>;
    created_at: Generated<Date>;
  };
  enrollment_discounts: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    enrollment_id: string;
    kind: "percent" | "amount";
    value: number;
    label: string;
    created_at: Generated<Date>;
  };
  bank_accounts: {
    id: Generated<string>;
    tenant_id: string;
    provider: Generated<"sepay">;
    account_number: string;
    bank_bin: string | null;
    gateway: string | null;
    verification_code: string;
    verified_at: Date | null;
    created_at: Generated<Date>;
  };
  bank_transactions: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    provider: Generated<"sepay">;
    source: Generated<"webhook" | "statement_import" | "sepay_pull">;
    provider_tx_id: string | null;
    reference_code: string | null;
    account_number: string | null;
    direction: "in" | "out" | null;
    amount_vnd: number | null;
    content: string | null;
    occurred_at: Date | null;
    raw_body: string;
    body_sha256: string;
    match_status: Generated<"pending" | "matched" | "exception" | "ignored" | "invalid">;
    received_at: Generated<Date>;
    recon_day: Generated<string | null>;
  };
  reconciliation_days: {
    tenant_id: Generated<string>;
    day: string;
    totals: unknown;
    computed_at: Generated<Date>;
    locked_at: Date | null;
    locked_by: string | null;
  };
  payment_exceptions: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    bank_tx_id: string;
    invoice_id: string | null;
    reason: ExceptionReason;
    status: Generated<"open" | "assigned" | "refunded_offline" | "ignored">;
    resolved_by: string | null;
    resolved_at: Date | null;
    note: string | null;
    created_at: Generated<Date>;
  };
  class_sessions: { class_id: string; tenant_id: Generated<string>; session_date: string };
  teacher_rates: {
    tenant_id: Generated<string>;
    teacher_id: string;
    effective_from: string;
    rate_vnd: number;
    created_by: string;
    created_at: Generated<Date>;
  };
  payroll_adjustments: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    period: string;
    teacher_id: string;
    kind: "allowance" | "deduction";
    label: string;
    amount_vnd: number;
    created_by: string;
    created_at: Generated<Date>;
  };
  payroll_periods: {
    tenant_id: Generated<string>;
    period: string;
    locked_at: Generated<Date>;
    locked_by: string;
  };
  payroll_lines: {
    tenant_id: Generated<string>;
    period: string;
    teacher_id: string;
    teacher_name: string;
    sessions: number;
    base_vnd: number;
    allowance_vnd: number;
    deduction_vnd: number;
    net_vnd: number;
    detail: unknown;
  };
  teaching_records: {
    tenant_id: Generated<string>;
    class_id: string;
    session_date: string;
    teacher_id: string;
    confirmed_by: string;
    confirmed_at: Generated<Date>;
  };
  attendance: {
    tenant_id: Generated<string>;
    class_id: string;
    session_date: string;
    student_id: string;
    status: AttendanceStatus;
    marked_by: string;
    marked_at: Generated<Date>;
  };
  students: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    branch_id: string;
    full_name: string;
    birth_date: string;
    status: Generated<"pending" | "active" | "inactive">;
    created_at: Generated<Date>;
  };
  guardians: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    user_id: string | null;
    full_name: string;
    phone: string | null;
    created_at: Generated<Date>;
  };
  student_guardians: {
    student_id: string;
    guardian_id: string;
    tenant_id: Generated<string>;
    relationship: Generated<string>;
    created_at: Generated<Date>;
  };
  enrollments: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    student_id: string;
    class_id: string;
    start_date: string;
    end_date: string | null;
    created_at: Generated<Date>;
  };
  jobs: {
    id: Generated<string>;
    tenant_id: Generated<string>;
    kind: string;
    idempotency_key: string;
    payload: unknown;
    status: Generated<"queued" | "running" | "done" | "failed">;
    attempts: Generated<number>;
    locked_by: string | null;
    locked_until: Date | null;
    lease_token: string | null;
    last_error: string | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  job_effects: {
    job_id: string;
    tenant_id: Generated<string>;
    effect: string;
    created_at: Generated<Date>;
  };
}

export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;

// Giới hạn thời gian (AUD-DATA-008): DB treo/đầy kết nối → request lỗi nhanh thay vì treo tới timeout của proxy.
// `connectMs`: mở kết nối mới VÀ chờ kết nối rảnh của pool; `statementMs`: `statement_timeout` của phiên cho mọi truy vấn
// ứng dụng (migration tự đặt `SET LOCAL statement_timeout` riêng, ghi đè trong transaction của nó).
export interface Timeouts {
  connectMs: number;
  statementMs: number;
}

export const DEFAULT_TIMEOUTS: Timeouts = { connectMs: 5_000, statementMs: 15_000 };
const MAX_MS = 2_147_483_647;

function positiveMs(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  // 0 với `pg` nghĩa là KHÔNG giới hạn — không cho tắt giới hạn qua env một cách vô tình. Trần 2³¹−1: lớn hơn thì
  // timer Node tràn thành 1 ms và Postgres từ chối `statement_timeout` — mọi kết nối hỏng mà `/healthz` vẫn xanh.
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1 || n > MAX_MS) {
    throw new Error(`${key} phải là số nguyên mili giây trong 1…${MAX_MS}`);
  }
  return n;
}

// Ghi đè qua env: PG_CONNECT_TIMEOUT_MS, PG_STATEMENT_TIMEOUT_MS (giá trị sai → ném lỗi lúc khởi động).
export function timeoutsFromEnv(env: NodeJS.ProcessEnv = process.env): Timeouts {
  return {
    connectMs: positiveMs(env, "PG_CONNECT_TIMEOUT_MS", DEFAULT_TIMEOUTS.connectMs),
    statementMs: positiveMs(env, "PG_STATEMENT_TIMEOUT_MS", DEFAULT_TIMEOUTS.statementMs),
  };
}

// bigint (oid 20) → number: tiền là số nguyên đồng ≤ 2^53−1; giá trị vượt giới hạn an toàn thì lỗi (không làm tròn âm thầm).
export function parseInt8(v: string): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`bigint ngoài giới hạn số nguyên an toàn: ${v}`);
  return n;
}

export function createDb(url: string, max = 10, timeouts: Timeouts = timeoutsFromEnv()): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max,
    connectionTimeoutMillis: timeouts.connectMs,
    statement_timeout: timeouts.statementMs,
    // DATE (oid 1082) giữ nguyên chuỗi 'YYYY-MM-DD' — không để pg đổi sang Date theo múi giờ máy (ngày học, kỳ học phí).
    types: {
      getTypeParser: ((oid: number, format?: "text" | "binary") =>
        oid === 1082
          ? (v: string) => v
          : oid === 20
            ? parseInt8
            : pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser,
    },
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(tenantId)) {
    throw new Error("tenant_id không hợp lệ");
  }
  return db.transaction().execute(async (tx) => {
    await sql`SET LOCAL ROLE app_rw`.execute(tx);
    await sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`.execute(tx);
    return fn(tx);
  });
}
