// Bộ khớp giao dịch ngân hàng với phiếu thu (F-004; D-005; SPEC S-001, S-002, S-006, S-009). Nguyên tắc: không bao giờ đoán khi là
// tiền thật — chỉ tự gạch khi ĐÚNG MỘT mã hợp lệ (ký tự kiểm đúng), phiếu có thật và còn chưa thu, số tiền bằng đúng số đồng;
// mọi ca còn lại thành mục lệch cho kế toán. An toàn khi chạy lại và đồng thời: khoá dòng giao dịch (`FOR UPDATE`) rồi kiểm lại
// `pending`; khoá dòng phiếu trước khi ghi có nên hai giao dịch khác nhau cho cùng một phiếu chỉ gạch được một (giao dịch sau
// → `already_paid`); bút toán có tham chiếu = id bản ghi giao dịch (duy nhất) nên không thể ghi có hai lần cho một giao dịch.
import { sql } from "kysely";
import { type Db, type ExceptionReason, type Tx, withTenant } from "./db.ts";
import { creditedTo, markPaid } from "./invoicing.ts";
import { postEntry } from "./ledger.ts";
import { isValidPaymentCode } from "./payment-code.ts";

export type MatchOutcome =
  | { status: "matched"; invoiceId: string; studentId: string }
  | { status: "exception"; reason: ExceptionReason }
  | { status: "skipped" };

export interface ExtractedCodes {
  codes: string[]; // mã hợp lệ (đúng dạng + ký tự kiểm), chuẩn hoá chữ hoa, không trùng, theo thứ tự xuất hiện
  malformed: number; // số ứng viên `HP`+7 ký tự nhưng sai dạng/ký tự kiểm
}

// Ngân hàng hay bỏ dấu, bỏ khoảng trắng, đổi chữ hoa/thường → tìm mã ở BẤT KỲ vị trí nào của nội dung (đã in hoa).
// Crockford: O → 0, I/L → 1 (bảng chữ của mã không có I, L, O, U nên không gây nhập nhằng). Sau một mã hợp lệ nhảy qua đủ 9 ký tự
// để phần thân mã (có thể chứa "HP") không sinh ứng viên chồng lấn.
export function extractPaymentCodes(content: string): ExtractedCodes {
  const text = content.toUpperCase();
  const codes: string[] = [];
  let malformed = 0;
  for (let i = text.indexOf("HP"); i !== -1; i = text.indexOf("HP", i + 1)) {
    const cand = text.slice(i, i + 9);
    if (!/^HP[0-9A-Z]{7}$/.test(cand)) continue;
    const norm = `HP${cand.slice(2).replace(/O/g, "0").replace(/[IL]/g, "1")}`;
    if (isValidPaymentCode(norm)) {
      if (!codes.includes(norm)) codes.push(norm);
      i += 8; // vòng for cộng thêm 1
    } else {
      malformed += 1;
    }
  }
  return { codes, malformed };
}

interface TxRow {
  id: string;
  provider_tx_id: string | null;
  reference_code: string | null;
  amount_vnd: number | null;
  content: string | null;
  direction: "in" | "out" | null;
  occurred_at: Date | null;
  received_at: Date;
  match_status: string;
}

async function raise(
  tx: Tx,
  bankTxId: string,
  reason: ExceptionReason,
  invoiceId?: string,
): Promise<MatchOutcome> {
  await tx
    .insertInto("payment_exceptions")
    .values({ bank_tx_id: bankTxId, reason, invoice_id: invoiceId ?? null })
    .execute();
  await tx
    .updateTable("bank_transactions")
    .set({ match_status: "exception" })
    .where("id", "=", bankTxId)
    .execute();
  return { status: "exception", reason };
}

// Giao dịch khác (cùng mã tham chiếu ngân hàng + số tiền + ngày giờ VN) đến TRƯỚC giao dịch này → nghi trùng chéo nguồn (S-009).
// So sánh thứ tự ngay trong SQL (timestamptz có độ chính xác micro giây, Date của JS thì không).
async function earlierTwin(tx: Tx, t: TxRow): Promise<boolean> {
  if (!t.reference_code) return false;
  const r = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM bank_transactions t
    JOIN bank_transactions o ON o.id <> t.id AND o.direction = 'in' AND o.match_status <> 'invalid'
      AND o.reference_code = t.reference_code AND o.amount_vnd = t.amount_vnd
      AND (o.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (t.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
      AND (o.received_at, o.id) < (t.received_at, t.id)
    WHERE t.id = ${t.id}::uuid`.execute(tx);
  return (r.rows[0]?.n ?? 0) > 0;
}

// Khớp một giao dịch trong transaction của người gọi (đã ở ngữ cảnh tenant). Không `pending` → bỏ qua.
export async function matchInTx(tx: Tx, bankTxId: string): Promise<MatchOutcome> {
  const t = (await tx
    .selectFrom("bank_transactions")
    .select([
      "id",
      "provider_tx_id",
      "reference_code",
      "amount_vnd",
      "content",
      "direction",
      "occurred_at",
      "received_at",
      "match_status",
    ])
    .where("id", "=", bankTxId)
    .forUpdate()
    .executeTakeFirst()) as TxRow | undefined;
  if (t?.match_status !== "pending" || t.direction !== "in" || t.amount_vnd === null) {
    return { status: "skipped" };
  }
  if (await earlierTwin(tx, t)) return raise(tx, t.id, "possible_duplicate");

  const { codes, malformed } = extractPaymentCodes(t.content ?? "");
  if (codes.length === 0) return raise(tx, t.id, malformed > 0 ? "unknown_code" : "no_code");
  if (codes.length > 1) return raise(tx, t.id, "multiple_codes");

  const invoice = await tx
    .selectFrom("invoices")
    .select(["id", "student_id", "amount_vnd", "status"])
    .where("payment_code", "=", codes[0] as string)
    .forUpdate()
    .executeTakeFirst();
  if (!invoice) return raise(tx, t.id, "unknown_code");
  if (invoice.status !== "unpaid") return raise(tx, t.id, "already_paid", invoice.id); // paid hoặc void (hợp đồng §5)
  // So với SỐ CÒN PHẢI THU, không phải số gốc: phiếu đã gán tay một phần (vẫn `unpaid`) chỉ còn thiếu phần chênh.
  const outstanding = invoice.amount_vnd - (await creditedTo(tx, invoice.id));
  if (outstanding <= 0) return raise(tx, t.id, "already_paid", invoice.id);
  if (t.amount_vnd < outstanding) return raise(tx, t.id, "underpaid", invoice.id);
  if (t.amount_vnd > outstanding) return raise(tx, t.id, "overpaid", invoice.id);

  await postEntry(tx, {
    studentId: invoice.student_id,
    kind: "credit",
    amountVnd: t.amount_vnd,
    source: "bank_tx",
    sourceRef: t.id, // hợp đồng §7.2: id bản ghi giao dịch ngân hàng — duy nhất, một giao dịch tối đa một credit
    invoiceId: invoice.id,
  });
  if (!(await markPaid(tx, invoice.id))) throw new Error("phiếu đã bị khoá nhưng không còn unpaid"); // không thể xảy ra: đang giữ khoá dòng
  await tx.updateTable("bank_transactions").set({ match_status: "matched" }).where("id", "=", t.id).execute();
  return { status: "matched", invoiceId: invoice.id, studentId: invoice.student_id };
}

export function matchTransaction(db: Db, tenantId: string, bankTxId: string): Promise<MatchOutcome> {
  return withTenant(db, tenantId, (tx) => matchInTx(tx, bankTxId));
}

// Quét các giao dịch còn `pending` (cũ trước) — dùng khi khớp lúc nhận bị lỗi, hoặc sau khi nhập sao kê. Trả số giao dịch đã xử lý.
export async function matchPending(db: Db, tenantId: string, limit = 100): Promise<number> {
  const ids = await withTenant(db, tenantId, (tx) =>
    tx
      .selectFrom("bank_transactions")
      .select("id")
      .where("match_status", "=", "pending")
      .orderBy("received_at")
      .orderBy("id")
      .limit(limit)
      .execute(),
  );
  let done = 0;
  for (const { id } of ids) {
    const r = await matchTransaction(db, tenantId, id);
    if (r.status !== "skipped") done += 1;
  }
  return done;
}
