// Giao dịch lệch (F-005; hợp đồng §6; SPEC S-002): liệt kê, gán tay vào phiếu (một hoặc tách nhiều phiếu), đánh dấu hoàn tiền
// ngoài hệ thống / bỏ qua. Mọi thao tác ghi người làm (`resolved_by`, `actor` của bút toán) và ghi chú. Một mục lệch chỉ xử lý được
// MỘT lần (khoá dòng, kiểm lại `open`); phiếu được khoá theo thứ tự id nên hai lần gán đồng thời không deadlock hay ghi có đôi.
import { sql } from "kysely";
import type { ExceptionReason, Tx } from "./db.ts";
import { creditedTo, markPaid } from "./invoicing.ts";
import { postEntry } from "./ledger.ts";
import { dayLocked } from "./reconciliation.ts";

export type ExceptionStatus = "open" | "assigned" | "refunded_offline" | "ignored";
export const EXCEPTION_STATUSES: readonly ExceptionStatus[] = [
  "open",
  "assigned",
  "refunded_offline",
  "ignored",
];
export const EXCEPTION_REASONS: readonly ExceptionReason[] = [
  "underpaid",
  "overpaid",
  "no_code",
  "unknown_code",
  "multiple_codes",
  "already_paid",
  "possible_duplicate",
];

export class ExceptionError extends Error {
  readonly code: "not_found" | "invalid_state" | "invalid_input" | "period_locked";
  constructor(code: ExceptionError["code"]) {
    super(code);
    this.code = code;
  }
}

export interface ExceptionItem {
  id: string;
  bank_tx_id: string;
  reason: ExceptionReason;
  status: ExceptionStatus;
  amount_vnd: number;
  content: string;
  transaction_day: string; // YYYY-MM-DD theo giờ Việt Nam
  invoice_id: string | null;
  note: string | null;
}

export async function listExceptions(
  tx: Tx,
  filter: { status?: ExceptionStatus; reason?: ExceptionReason },
): Promise<ExceptionItem[]> {
  let q = tx
    .selectFrom("payment_exceptions as e")
    .innerJoin("bank_transactions as b", (j) =>
      j.onRef("b.id", "=", "e.bank_tx_id").onRef("b.tenant_id", "=", "e.tenant_id"),
    )
    .select([
      "e.id",
      "e.bank_tx_id",
      "e.reason",
      "e.status",
      "b.amount_vnd",
      "b.content",
      sql<string>`(b.occurred_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text`.as("transaction_day"),
      "e.invoice_id",
      "e.note",
    ])
    .orderBy("b.occurred_at", "desc")
    .orderBy("e.id")
    .limit(1000);
  if (filter.status) q = q.where("e.status", "=", filter.status);
  if (filter.reason) q = q.where("e.reason", "=", filter.reason);
  const rows = await q.execute();
  return rows.map((r) => ({ ...r, amount_vnd: r.amount_vnd ?? 0, content: r.content ?? "" }));
}

export interface Allocation {
  invoiceId: string;
  amountVnd: number;
}

async function openException(tx: Tx, id: string) {
  // Khoá advisory dùng chung theo tenant (cùng khoá với trigger INSERT giao dịch): `closeDay` lấy khoá độc quyền nên không thể chốt
  // ngày giữa lúc ta kiểm `dayLocked` và lúc ghi bút toán — nếu ngày vừa khoá thì ta chờ rồi thấy `period_locked`.
  await sql`SELECT pg_advisory_xact_lock_shared(hashtextextended('recon:' || current_setting('app.tenant_id'), 0))`.execute(
    tx,
  );
  const e = await tx
    .selectFrom("payment_exceptions")
    .select(["id", "bank_tx_id", "status"])
    .where("id", "=", id)
    .forUpdate()
    .executeTakeFirst();
  if (!e) throw new ExceptionError("not_found");
  if (e.status !== "open") throw new ExceptionError("invalid_state");
  // Ngày đối soát của giao dịch đã khoá → không đổi số của ngày đó (S-008); xử lý bằng bút toán điều chỉnh ở ngày mở.
  const day = await tx
    .selectFrom("bank_transactions")
    .select("recon_day")
    .where("id", "=", e.bank_tx_id)
    .executeTakeFirstOrThrow();
  if (day.recon_day && (await dayLocked(tx, day.recon_day))) throw new ExceptionError("period_locked");
  return e;
}

// Gán tay: ghi `credit` (nguồn `manual`, tham chiếu = id mục lệch; tách nhiều phiếu thì thêm hậu tố #n) và đóng phiếu khi tổng ghi có
// ≥ số tiền phiếu. Tổng phân bổ phải đúng bằng số tiền giao dịch (không để dư/thiếu tiền không có chủ). Phiếu phải còn `unpaid`.
export async function assignException(
  tx: Tx,
  id: string,
  actor: string,
  allocations: Allocation[],
  note: string | null,
): Promise<"assigned"> {
  if (allocations.length < 1 || allocations.length > 50) throw new ExceptionError("invalid_input");
  if (new Set(allocations.map((a) => a.invoiceId)).size !== allocations.length)
    throw new ExceptionError("invalid_input");
  if (allocations.some((a) => !Number.isSafeInteger(a.amountVnd) || a.amountVnd < 1))
    throw new ExceptionError("invalid_input");
  if (note !== null && (note.length > 2000 || note.includes("\u0000")))
    throw new ExceptionError("invalid_input");
  const ex = await openException(tx, id);
  const bank = await tx
    .selectFrom("bank_transactions")
    .select(["amount_vnd", "direction"])
    .where("id", "=", ex.bank_tx_id)
    .executeTakeFirstOrThrow();
  if (bank.direction !== "in" || bank.amount_vnd === null) throw new ExceptionError("invalid_state");
  const total = allocations.reduce((n, a) => n + a.amountVnd, 0);
  if (!Number.isSafeInteger(total) || total !== bank.amount_vnd) throw new ExceptionError("invalid_input");

  const ids = allocations.map((a) => a.invoiceId).sort();
  const invoices = await tx
    .selectFrom("invoices")
    .select(["id", "student_id", "amount_vnd", "status"])
    .where("id", "in", ids)
    .orderBy("id")
    .forUpdate()
    .execute();
  if (invoices.length !== ids.length) throw new ExceptionError("not_found");
  if (invoices.some((i) => i.status !== "unpaid")) throw new ExceptionError("invalid_state");
  const byId = new Map(invoices.map((i) => [i.id, i]));

  for (const [n, a] of allocations.entries()) {
    const inv = byId.get(a.invoiceId);
    if (!inv) throw new ExceptionError("not_found");
    await postEntry(tx, {
      studentId: inv.student_id,
      kind: "credit",
      amountVnd: a.amountVnd,
      source: "manual",
      sourceRef: allocations.length === 1 ? id : `${id}#${n + 1}`,
      invoiceId: inv.id,
      actor,
    });
  }
  for (const inv of invoices) {
    if ((await creditedTo(tx, inv.id)) >= inv.amount_vnd) await markPaid(tx, inv.id);
  }
  await tx
    .updateTable("payment_exceptions")
    .set({ status: "assigned", resolved_by: actor, resolved_at: sql<Date>`now()`, note })
    .where("id", "=", id)
    .execute();
  await tx
    .updateTable("bank_transactions")
    .set({ match_status: "matched" })
    .where("id", "=", ex.bank_tx_id)
    .execute();
  return "assigned";
}

// Đánh dấu đã hoàn tiền ngoài hệ thống hoặc bỏ qua (không phải tiền học phí). Bắt buộc ghi chú để lại lý do.
export async function resolveException(
  tx: Tx,
  id: string,
  actor: string,
  outcome: "refunded_offline" | "ignored",
  note: string,
): Promise<ExceptionStatus> {
  if (note.trim().length < 1 || note.length > 2000 || note.includes("\u0000"))
    throw new ExceptionError("invalid_input");
  const ex = await openException(tx, id);
  await tx
    .updateTable("payment_exceptions")
    .set({ status: outcome, resolved_by: actor, resolved_at: sql<Date>`now()`, note: note.trim() })
    .where("id", "=", id)
    .execute();
  await tx
    .updateTable("bank_transactions")
    .set({ match_status: "ignored" })
    .where("id", "=", ex.bank_tx_id)
    .execute();
  return outcome;
}
