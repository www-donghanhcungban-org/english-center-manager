// Sổ công nợ học viên (D-003): chỉ thêm; số dư dẫn xuất = Σdebit − Σcredit − Σreversal; tiền là số nguyên đồng.
// Ghi qua `postEntry` (kiểm số tiền, lũy đẳng theo (kind, source, source_ref)). Không có hàm sửa/xoá — sai thì ghi bút toán đảo.
import { sql } from "kysely";
import type { Tx } from "./db.ts";

export type EntryKind = "debit" | "credit" | "reversal";
export type EntrySource = "invoice" | "bank_tx" | "manual";

export class LedgerError extends Error {}

export interface NewEntry {
  studentId: string;
  kind: EntryKind;
  amountVnd: number;
  source: EntrySource;
  sourceRef: string;
  invoiceId?: string | null;
  actor?: string | null;
}

export interface Entry {
  id: string;
  kind: EntryKind;
  amount_vnd: number;
  source: EntrySource;
  source_ref: string;
  invoice_id: string | null;
  at: Date;
}

export function assertMoney(v: number): void {
  if (!Number.isSafeInteger(v) || v <= 0) {
    throw new LedgerError("số tiền phải là số nguyên đồng dương, không vượt 2^53−1");
  }
}

// Trả `created: false` nếu bút toán cùng (kind, source, source_ref) đã có — gọi lại không ghi hai lần.
export async function postEntry(tx: Tx, e: NewEntry): Promise<{ id: string; created: boolean }> {
  assertMoney(e.amountVnd);
  if (e.sourceRef.length < 1 || e.sourceRef.length > 200)
    throw new LedgerError("source_ref bắt buộc (1–200 ký tự)");
  const row = await tx
    .insertInto("ledger_entries")
    .values({
      student_id: e.studentId,
      invoice_id: e.invoiceId ?? null,
      kind: e.kind,
      amount_vnd: e.amountVnd,
      source: e.source,
      source_ref: e.sourceRef,
      actor: e.actor ?? null,
    })
    .onConflict((oc) => oc.columns(["tenant_id", "kind", "source", "source_ref"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (row) return { id: row.id, created: true };
  const existing = await tx
    .selectFrom("ledger_entries")
    .select("id")
    .where("kind", "=", e.kind)
    .where("source", "=", e.source)
    .where("source_ref", "=", e.sourceRef)
    .executeTakeFirstOrThrow();
  return { id: existing.id, created: false };
}

// Số dư = số còn nợ. Cộng trong DB bằng bigint (không qua số thực).
export async function balance(tx: Tx, studentId: string): Promise<number> {
  const r = await sql<{ b: number }>`
    SELECT COALESCE(SUM(CASE kind WHEN 'debit' THEN amount_vnd ELSE -amount_vnd END), 0)::bigint AS b
    FROM ledger_entries WHERE student_id = ${studentId}::uuid`.execute(tx);
  return Number(r.rows[0]?.b ?? 0);
}

export async function entries(tx: Tx, studentId: string): Promise<Entry[]> {
  return tx
    .selectFrom("ledger_entries")
    .select(["id", "kind", "amount_vnd", "source", "source_ref", "invoice_id", "at"])
    .where("student_id", "=", studentId)
    .orderBy("at")
    .orderBy("id")
    .limit(1000)
    .execute();
}

// Bất biến toàn trung tâm: tổng số dư mọi học viên = Σdebit − Σcredit − Σreversal của toàn sổ.
export async function checkInvariant(tx: Tx): Promise<{ ok: boolean; total: number; sumOfBalances: number }> {
  const t = await sql<{ total: number }>`
    SELECT COALESCE(SUM(CASE kind WHEN 'debit' THEN amount_vnd ELSE -amount_vnd END), 0)::bigint AS total FROM ledger_entries`.execute(
    tx,
  );
  const b = await sql<{ s: number }>`
    SELECT COALESCE(SUM(bal), 0)::bigint AS s FROM (
      SELECT SUM(CASE kind WHEN 'debit' THEN amount_vnd ELSE -amount_vnd END) AS bal FROM ledger_entries GROUP BY student_id) x`.execute(
    tx,
  );
  const total = Number(t.rows[0]?.total ?? 0);
  const sumOfBalances = Number(b.rows[0]?.s ?? 0);
  return { ok: total === sumOfBalances, total, sumOfBalances };
}
