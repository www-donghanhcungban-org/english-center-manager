// Đối soát ngày (F-005; SPEC S-008; hợp đồng §6, §8.7). Ngày = ngày giờ Việt Nam (`bank_transactions.recon_day`, xem migration 0013).
// Bất biến: total_in = tự gạch + gán tay + lệch đang mở + lệch đã xử lý khác (khớp từng đồng). Ngày đã khoá trả bản tính đã đóng băng.
import { sql } from "kysely";
import { type Db, type Tx, withTenant } from "./db.ts";
import { matchPending } from "./matching.ts";
import { claim, complete, enqueue, fail } from "./worker.ts";

export interface Totals {
  total_in_vnd: number;
  auto_matched_vnd: number;
  manually_assigned_vnd: number;
  open_exceptions_vnd: number;
  resolved_other_vnd: number;
}
export interface DayReport extends Totals {
  day: string;
  locked: boolean;
}

export class ReconciliationError extends Error {
  readonly code: "invalid_input" | "invalid_state";
  constructor(code: ReconciliationError["code"]) {
    super(code);
    this.code = code;
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDay(v: string): boolean {
  if (!DAY_RE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v; // loại 2027-02-30 (Date tự dồn sang tháng sau)
}

// Giao dịch tiền VÀO có `recon_day = day`. Chưa khớp (pending) tính vào "lệch đang mở" để không thiếu đồng nào.
export async function computeTotals(tx: Tx, day: string): Promise<Totals> {
  const r = await sql<Record<string, number>>`
    SELECT COALESCE(SUM(b.amount_vnd), 0)::bigint AS total,
      COALESCE(SUM(b.amount_vnd) FILTER (WHERE e.id IS NULL AND b.match_status = 'matched'), 0)::bigint AS auto,
      COALESCE(SUM(b.amount_vnd) FILTER (WHERE e.status = 'assigned'), 0)::bigint AS manual,
      COALESCE(SUM(b.amount_vnd) FILTER (WHERE e.status = 'open' OR (e.id IS NULL AND b.match_status = 'pending')), 0)::bigint AS open,
      COALESCE(SUM(b.amount_vnd) FILTER (WHERE e.status IN ('refunded_offline', 'ignored')), 0)::bigint AS other
    FROM bank_transactions b
    LEFT JOIN payment_exceptions e ON e.tenant_id = b.tenant_id AND e.bank_tx_id = b.id
    WHERE b.recon_day = ${day}::date AND b.direction = 'in' AND b.amount_vnd IS NOT NULL`.execute(tx);
  const row = r.rows[0] ?? {};
  const t: Totals = {
    total_in_vnd: Number(row.total ?? 0),
    auto_matched_vnd: Number(row.auto ?? 0),
    manually_assigned_vnd: Number(row.manual ?? 0),
    open_exceptions_vnd: Number(row.open ?? 0),
    resolved_other_vnd: Number(row.other ?? 0),
  };
  const sum = t.auto_matched_vnd + t.manually_assigned_vnd + t.open_exceptions_vnd + t.resolved_other_vnd;
  if (sum !== t.total_in_vnd) throw new Error(`đối soát ngày ${day} không khớp: ${sum} ≠ ${t.total_in_vnd}`); // chốt chặn, không được xảy ra
  return t;
}

export async function dayLocked(tx: Tx, day: string): Promise<boolean> {
  const r = await tx
    .selectFrom("reconciliation_days")
    .select("locked_at")
    .where("day", "=", day)
    .executeTakeFirst();
  return r?.locked_at != null;
}

export async function getReport(tx: Tx, day: string): Promise<DayReport> {
  const frozen = await tx
    .selectFrom("reconciliation_days")
    .select(["totals", "locked_at"])
    .where("day", "=", day)
    .executeTakeFirst();
  if (frozen?.locked_at) return { day, ...(frozen.totals as Totals), locked: true };
  return { day, ...(await computeTotals(tx, day)), locked: false };
}

// Khoá ngày: quét khớp bù trước, từ chối nếu còn giao dịch chưa khớp được (lỗi hệ thống tạm), rồi đóng băng số liệu.
// Lệch còn mở vẫn được khoá (hợp đồng §8.6) — sau đó chỉ xử lý được bằng bút toán điều chỉnh vào ngày mở.
export async function closeDay(
  db: Db,
  tenantId: string,
  day: string,
  actor: string,
  today: string,
): Promise<{ locked: true }> {
  if (!isDay(day) || day > today) throw new ReconciliationError("invalid_input");
  for (let i = 0; i < 20; i++) if ((await matchPending(db, tenantId, 200)) < 200) break;
  return withTenant(db, tenantId, async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`recon:${tenantId}`}, 0))`.execute(tx); // chờ các INSERT giao dịch đang chạy
    if (await dayLocked(tx, day)) return { locked: true } as const;
    const pending = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM bank_transactions
      WHERE recon_day = ${day}::date AND direction = 'in' AND match_status = 'pending'`.execute(tx);
    if ((pending.rows[0]?.n ?? 0) > 0) throw new ReconciliationError("invalid_state");
    const totals = JSON.stringify(await computeTotals(tx, day));
    await sql`
      INSERT INTO reconciliation_days (day, totals, locked_at, locked_by)
      VALUES (${day}::date, ${totals}::jsonb, now(), ${actor}::uuid)
      ON CONFLICT (tenant_id, day) DO UPDATE
        SET totals = EXCLUDED.totals, computed_at = now(), locked_at = EXCLUDED.locked_at, locked_by = EXCLUDED.locked_by`.execute(
      tx,
    );
    return { locked: true } as const;
  });
}

// --- Job định kỳ (worker): sau nửa đêm giờ VN, mỗi ngày đã qua có giao dịch được quét khớp bù và lưu bản tính (chưa khoá) ---
export const RECONCILE_KIND = "reconcile_day";

export async function scheduleReconciliation(db: Db, tenantId: string, today: string): Promise<number> {
  const days = await withTenant(db, tenantId, async (tx) => {
    const r = await sql<{ d: string }>`
      SELECT DISTINCT b.recon_day::text AS d FROM bank_transactions b
      LEFT JOIN reconciliation_days r ON r.tenant_id = b.tenant_id AND r.day = b.recon_day
      WHERE b.recon_day < ${today}::date AND b.direction = 'in' AND r.locked_at IS NULL
      ORDER BY d`.execute(tx);
    return r.rows.map((x) => x.d);
  });
  for (const d of days) await enqueue(db, tenantId, RECONCILE_KIND, d, { day: d });
  return days.length;
}

export async function runReconciliationJobs(db: Db, tenantId: string, workerId: string): Promise<string[]> {
  const done: string[] = [];
  for (;;) {
    const job = await claim(db, tenantId, RECONCILE_KIND, workerId, 60_000);
    if (!job) return done;
    const day = (job.payload as { day?: string } | null)?.day;
    try {
      if (!day || !isDay(day)) throw new Error("payload sai");
      await matchPending(db, tenantId, 500);
      await withTenant(db, tenantId, async (tx) => {
        if (await dayLocked(tx, day)) return;
        const totals = JSON.stringify(await computeTotals(tx, day));
        await sql`
          INSERT INTO reconciliation_days (day, totals) VALUES (${day}::date, ${totals}::jsonb)
          ON CONFLICT (tenant_id, day) DO UPDATE SET totals = EXCLUDED.totals, computed_at = now()
          WHERE reconciliation_days.locked_at IS NULL`.execute(tx);
      });
      await complete(db, tenantId, job, `reconciled:${day}`);
      done.push(day);
    } catch (err) {
      await fail(db, tenantId, job, err instanceof Error ? err.message : "lỗi");
    }
  }
}
