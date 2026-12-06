// Nhập sao kê ngân hàng để bù giao dịch bị lỡ webhook (S-009; hợp đồng §6, §8.3). Mỗi dòng đi qua đúng bộ khớp như webhook.
// Dòng trùng giao dịch đã có (cùng mã tham chiếu, số tiền, ngày giờ VN) → `skipped`; webhook về muộn trùng với dòng đã nhập → bộ khớp
// tạo mục lệch `possible_duplicate`, không ghi có lần hai. Toàn bộ yêu cầu hợp lệ hoặc bị từ chối cả (không nhập nửa chừng vì lỗi đầu vào).
import { createHash } from "node:crypto";
import { sql } from "kysely";
import { CsvError, parseCsv } from "./csv.ts";
import { type Db, withTenant } from "./db.ts";
import { matchTransaction } from "./matching.ts";
import { parseVnTime } from "./sepay/webhook.ts";
import { hasControlChars } from "./text.ts";

export const MAX_STATEMENT_ROWS = 2000;
export const MAX_STATEMENT_BYTES = 1024 * 1024;

export class StatementError extends Error {
  readonly code: "invalid_input";
  constructor() {
    super("invalid_input");
    this.code = "invalid_input";
  }
}

export interface StatementRow {
  referenceCode: string;
  transactionDate: string;
  accountNumber: string;
  amountVnd: number;
  content: string;
  transferType: "in" | "out";
}

const str = (v: unknown, min: number, max: number): string => {
  if (typeof v !== "string" || v.length < min || v.length > max || hasControlChars(v))
    throw new StatementError();
  return v;
};

function rowOf(o: Record<string, unknown>): StatementRow {
  const amount =
    typeof o.amount_vnd === "string" && /^[0-9]{1,15}$/.test(o.amount_vnd)
      ? Number(o.amount_vnd)
      : o.amount_vnd;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 1) throw new StatementError();
  const type = o.transfer_type === undefined || o.transfer_type === "" ? "in" : o.transfer_type;
  if (type !== "in" && type !== "out") throw new StatementError();
  const date = str(o.transaction_date, 19, 19);
  if (!parseVnTime(date)) throw new StatementError();
  return {
    referenceCode: str(o.reference_code, 1, 100),
    transactionDate: date,
    accountNumber: str(o.account_number, 1, 64),
    amountVnd: amount,
    content: o.content === undefined ? "" : str(o.content, 0, 1000),
    transferType: type,
  };
}

export function parseStatementItems(items: unknown): StatementRow[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_STATEMENT_ROWS)
    throw new StatementError();
  return items.map((i) => {
    if (!i || typeof i !== "object" || Array.isArray(i)) throw new StatementError();
    return rowOf(i as Record<string, unknown>);
  });
}

// CSV: dòng đầu là tên cột `reference_code,transaction_date,account_number,amount_vnd,content,transfer_type` (content, transfer_type có thể thiếu).
export function parseStatementCsv(text: string): StatementRow[] {
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch (e) {
    if (e instanceof CsvError) throw new StatementError();
    throw e;
  }
  const [head, ...body] = rows;
  if (!head || body.length < 1 || body.length > MAX_STATEMENT_ROWS) throw new StatementError();
  const names = head.map((h) => h.trim());
  for (const need of ["reference_code", "transaction_date", "account_number", "amount_vnd"]) {
    if (!names.includes(need)) throw new StatementError();
  }
  return body.map((cells) => {
    if (cells.length !== names.length) throw new StatementError();
    return rowOf(
      Object.fromEntries(
        names.map((n, i) => [
          n,
          (cells[i] ?? "").trim() === "" && n !== "content" ? undefined : (cells[i] ?? ""),
        ]),
      ),
    );
  });
}

export interface ImportResult {
  created: number;
  skipped: number;
  flagged: number;
}

export async function importStatement(db: Db, tenantId: string, rows: StatementRow[]): Promise<ImportResult> {
  const accounts = [...new Set(rows.map((r) => r.accountNumber))];
  const known = await db
    .selectFrom("bank_accounts")
    .select("account_number")
    .where("tenant_id", "=", tenantId)
    .where("provider", "=", "sepay")
    .where("account_number", "in", accounts)
    .execute();
  if (known.length !== accounts.length) throw new StatementError(); // tài khoản không thuộc trung tâm này

  let skipped = 0;
  const fresh = await withTenant(db, tenantId, async (tx) => {
    // Hai lần nhập đồng thời không cùng tạo một dòng: tuần tự hoá theo trung tâm.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`import:${tenantId}`}, 0))`.execute(tx);
    const ids: string[] = [];
    for (const r of rows) {
      const at = parseVnTime(r.transactionDate) as Date;
      const dup = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM bank_transactions
        WHERE reference_code = ${r.referenceCode} AND amount_vnd = ${r.amountVnd}
          AND (occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (${at.toISOString()}::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`.execute(
        tx,
      );
      if ((dup.rows[0]?.n ?? 0) > 0) {
        skipped += 1;
        continue;
      }
      const raw = JSON.stringify({
        reference_code: r.referenceCode,
        transaction_date: r.transactionDate,
        account_number: r.accountNumber,
        amount_vnd: r.amountVnd,
        content: r.content,
        transfer_type: r.transferType,
      });
      const ins = await sql<{ id: string }>`
        INSERT INTO bank_transactions (source, reference_code, account_number, direction, amount_vnd, content, occurred_at,
                                       raw_body, body_sha256, match_status)
        VALUES ('statement_import', ${r.referenceCode}, ${r.accountNumber}, ${r.transferType}, ${r.amountVnd}, ${r.content},
                ${at.toISOString()}::timestamptz, ${raw}, ${createHash("sha256").update(raw).digest("hex")},
                ${r.transferType === "in" ? "pending" : "ignored"})
        RETURNING id`.execute(tx);
      const id = ins.rows[0]?.id;
      if (id && r.transferType === "in") ids.push(id);
    }
    return ids;
  });
  const created = rows.length - skipped; // gồm cả dòng tiền ra (chỉ lưu) và dòng thành mục lệch
  let flagged = 0;
  for (const id of fresh) {
    const out = await matchTransaction(db, tenantId, id);
    if (out.status === "exception") flagged += 1;
  }
  return { created, skipped, flagged };
}
