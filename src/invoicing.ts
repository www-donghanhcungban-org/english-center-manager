// Sinh phiếu thu theo kỳ, hủy phiếu (SPEC S-001, S-004; hợp đồng §3–§4, §8.9–§8.10).
// Lũy đẳng nhờ unique (tenant, enrollment, period): chạy lại hoặc chạy song song không tạo phiếu thứ hai — bên đến sau thấy
// xung đột và tính vào `skipped`. Mỗi phiếu mới ghi đúng một bút toán ghi nợ trong CÙNG transaction.
import { sql } from "kysely";
import type { Db, Tx } from "./db.ts";
import { withTenant } from "./db.ts";
import { postEntry } from "./ledger.ts";
import { generatePaymentCode } from "./payment-code.ts";
import {
  type Attendance,
  computeInvoice,
  type Discount,
  isPeriod,
  periodBounds,
  type TuitionRule,
} from "./tuition/index.ts";

export class InvoicingError extends Error {
  readonly code: "invalid_input" | "invalid_state" | "not_found";
  constructor(code: InvoicingError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export interface GenerateResult {
  created: number;
  skipped: number;
}

// Luật học phí lưu ở lớp dạng JSON snake_case (`amount_vnd`) — đổi sang kiểu của engine, từ chối dạng lạ.
export function ruleFromJson(v: unknown): TuitionRule {
  const r = v as { type?: string; amount_vnd?: number; total_vnd?: number; months?: number } | null;
  switch (r?.type) {
    case "monthly":
    case "per_session":
      return { type: r.type, amountVnd: Number(r.amount_vnd) };
    case "course":
      return { type: "course", totalVnd: Number(r.total_vnd), months: Number(r.months) };
    default:
      throw new InvoicingError("invalid_input", "luật học phí của lớp không hợp lệ");
  }
}

export async function generateInvoices(
  db: Db,
  tenantId: string,
  input: { period: string; classId?: string; actor?: string | null },
): Promise<GenerateResult> {
  if (!isPeriod(input.period)) throw new InvoicingError("invalid_input", "kỳ phải dạng YYYY-MM");
  const { first, last } = periodBounds(input.period);
  return withTenant(db, tenantId, async (tx) => {
    let q = tx
      .selectFrom("enrollments as e")
      .innerJoin("classes as c", "c.id", "e.class_id")
      .innerJoin("students as s", "s.id", "e.student_id")
      .select([
        "e.id as enrollment_id",
        "e.student_id",
        "e.class_id",
        "e.start_date",
        "e.end_date",
        "c.tuition_rule",
      ])
      .where("s.status", "=", "active")
      .where("e.start_date", "<=", last)
      .where((eb) => eb.or([eb("e.end_date", "is", null), eb("e.end_date", ">=", first)]))
      .orderBy("e.id");
    if (input.classId) q = q.where("e.class_id", "=", input.classId);
    const enrollments = await q.execute();
    let created = 0;
    let skipped = 0;
    const sessionsByClass = new Map<string, string[]>();
    for (const e of enrollments) {
      let sessions = sessionsByClass.get(e.class_id);
      if (!sessions) {
        const rows = await tx
          .selectFrom("class_sessions")
          .select("session_date")
          .where("class_id", "=", e.class_id)
          .execute();
        sessions = rows.map((r) => r.session_date);
        sessionsByClass.set(e.class_id, sessions);
      }
      const discounts: Discount[] = (
        await tx
          .selectFrom("enrollment_discounts")
          .select(["kind", "value"])
          .where("enrollment_id", "=", e.enrollment_id)
          .execute()
      ).map((d) => ({ kind: d.kind, value: d.value }));
      const rule = ruleFromJson(e.tuition_rule);
      const result = computeInvoice({
        rule,
        period: input.period,
        startDate: e.start_date,
        endDate: e.end_date,
        sessions,
        discounts,
        // Theo buổi: vắng có phép báo trước ≥ 24 giờ (điểm danh `excused_notice`) không tính phí; buổi chưa điểm danh hoặc vắng không phép vẫn tính.
        ...(rule.type === "per_session"
          ? { attendance: await attendanceInPeriod(tx, e.class_id, e.student_id, first, last) }
          : {}),
      });
      if (result.kind === "skip") {
        if (result.reason === "not_enrolled") continue;
        skipped += 1;
        if (result.reason === "zero_amount") {
          await tx
            .insertInto("invoice_exemptions")
            .values({
              enrollment_id: e.enrollment_id,
              period: input.period,
              reason: "zero_amount",
              discount_vnd: result.discountVnd ?? 0,
            })
            .onConflict((oc) => oc.columns(["tenant_id", "enrollment_id", "period"]).doNothing())
            .execute();
        }
        continue;
      }
      const row = await tx
        .insertInto("invoices")
        .values({
          student_id: e.student_id,
          enrollment_id: e.enrollment_id,
          period: input.period,
          amount_vnd: result.amountVnd,
          payment_code: await freshCode(tx),
          created_by: input.actor ?? null,
        })
        .onConflict((oc) => oc.columns(["tenant_id", "enrollment_id", "period"]).doNothing())
        .returning("id")
        .executeTakeFirst();
      if (!row) {
        skipped += 1; // đã có phiếu kỳ này (kể cả phiếu void: hợp đồng §8.9)
        continue;
      }
      await postEntry(tx, {
        studentId: e.student_id,
        kind: "debit",
        amountVnd: result.amountVnd,
        source: "invoice",
        sourceRef: row.id,
        invoiceId: row.id,
        actor: input.actor ?? null,
      });
      created += 1;
    }
    return { created, skipped };
  });
}

async function attendanceInPeriod(
  tx: Tx,
  classId: string,
  studentId: string,
  first: string,
  last: string,
): Promise<Record<string, Attendance>> {
  const rows = await tx
    .selectFrom("attendance")
    .select(["session_date", "status"])
    .where("class_id", "=", classId)
    .where("student_id", "=", studentId)
    .where("session_date", ">=", first)
    .where("session_date", "<=", last)
    .execute();
  return Object.fromEntries(rows.map((r) => [r.session_date, r.status]));
}

async function freshCode(tx: Tx): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = generatePaymentCode();
    const hit = await tx
      .selectFrom("invoices")
      .select("id")
      .where("payment_code", "=", code)
      .executeTakeFirst();
    if (!hit) return code;
  }
  throw new Error("không sinh được mã thanh toán duy nhất");
}

// Hủy phiếu chưa thu bằng bút toán đảo. Đã `paid` → invalid_state. Đã `void` → trả lại `void` (không đảo lần hai).
export async function voidInvoice(tx: Tx, invoiceId: string, actor: string | null): Promise<"void"> {
  const inv = await sql<{ id: string; student_id: string; amount_vnd: number; status: string }>`
    SELECT id, student_id, amount_vnd, status FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`.execute(
    tx,
  );
  const row = inv.rows[0];
  if (!row) throw new InvoicingError("not_found", "không có phiếu");
  if (row.status === "paid") throw new InvoicingError("invalid_state", "phiếu đã thu không hủy được");
  if (row.status === "void") return "void";
  await tx.updateTable("invoices").set({ status: "void" }).where("id", "=", invoiceId).execute();
  await postEntry(tx, {
    studentId: row.student_id,
    kind: "reversal",
    amountVnd: row.amount_vnd,
    source: "invoice",
    sourceRef: invoiceId,
    invoiceId,
    actor,
  });
  return "void";
}

// Tổng ghi có đã vào một phiếu (bộ khớp, gán tay). Số còn phải thu = amount_vnd − creditedTo (gán thiếu để lại phiếu `unpaid` đã thu một phần).
export async function creditedTo(tx: Tx, invoiceId: string): Promise<number> {
  const r = await sql<{ s: number }>`
    SELECT COALESCE(SUM(amount_vnd), 0)::bigint AS s FROM ledger_entries
    WHERE invoice_id = ${invoiceId}::uuid AND kind = 'credit'`.execute(tx);
  return r.rows[0]?.s ?? 0;
}

// Dành cho bộ khớp (T-012): đóng phiếu `unpaid` → `paid`; trả false nếu phiếu không còn `unpaid`.
export async function markPaid(tx: Tx, invoiceId: string): Promise<boolean> {
  const r = await tx
    .updateTable("invoices")
    .set({ status: "paid" })
    .where("id", "=", invoiceId)
    .where("status", "=", "unpaid")
    .returning("id")
    .executeTakeFirst();
  return r !== undefined;
}
