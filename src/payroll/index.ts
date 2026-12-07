// Bảng lương giáo viên (F-007; D-018). Nháp tính tại chỗ từ buổi đã xác nhận (src/timesheet.ts) × đơn giá có hiệu lực theo ngày buổi; khoá
// kỳ = chụp ảnh bất biến vào `payroll_lines` (chỉ INSERT). Sau khoá, buổi/phụ cấp của tháng đó không đổi được (trigger, 409 period_locked);
// điều chỉnh là dòng phụ cấp/khấu trừ ở kỳ mở kế tiếp. Chỉ khoá được tháng đã trôi qua hết (giờ VN) và chỉ khi mọi buổi đã có đơn giá và
// không ai có lương ròng âm — cách hiểu chặt hơn, thay vì trả thiếu/sai rồi sửa sau.
import { sql } from "kysely";
import type { Principal } from "./../auth.ts";
import type { Tx } from "./../db.ts";
import { pendingSessions } from "../timesheet.ts";
import { computePay, periodRange } from "./engine.ts";

export class PayrollError extends Error {
  readonly code: "not_found" | "invalid_input" | "invalid_state" | "period_locked";
  constructor(code: PayrollError["code"]) {
    super(code);
    this.code = code;
  }
}

export interface PaySession {
  class_id: string;
  class_name: string;
  session_date: string;
  rate_vnd: number | null;
}
export interface PayAdjustment {
  id: string;
  kind: "allowance" | "deduction";
  label: string;
  amount_vnd: number;
}
export interface PayrollItem {
  teacher_id: string;
  teacher_name: string;
  sessions: number;
  unpriced_sessions: number;
  base_vnd: number;
  allowance_vnd: number;
  deduction_vnd: number;
  net_vnd: number;
  adjustments: PayAdjustment[];
  detail: PaySession[];
}
export interface Payroll {
  period: string;
  status: "draft" | "locked";
  locked_at: string | null;
  total_net_vnd: number;
  items: PayrollItem[];
}

const lockKey = (tenantId: string) => sql`hashtextextended(${`payroll:${tenantId}`}, 0)`;

async function lockedAt(tx: Tx, period: string): Promise<string | null> {
  const r = await tx
    .selectFrom("payroll_periods")
    .select("locked_at")
    .where("period", "=", period)
    .executeTakeFirst();
  return r ? r.locked_at.toISOString() : null;
}

// Bản nháp: tính lại từ dữ liệu sống.
export async function computeDraft(tx: Tx, period: string): Promise<PayrollItem[]> {
  const { first, last } = periodRange(period);
  const sessions = await sql<{ teacher_id: string; teacher_name: string } & PaySession>`
    SELECT tr.teacher_id, t.full_name AS teacher_name, tr.class_id, c.name AS class_name, tr.session_date::text AS session_date,
      (SELECT r.rate_vnd FROM teacher_rates r WHERE r.teacher_id = tr.teacher_id AND r.effective_from <= tr.session_date
        ORDER BY r.effective_from DESC LIMIT 1) AS rate_vnd
    FROM teaching_records tr JOIN teachers t ON t.id = tr.teacher_id JOIN classes c ON c.id = tr.class_id
    WHERE tr.session_date BETWEEN ${first}::date AND ${last}::date
    ORDER BY t.full_name, t.id, tr.session_date, c.name, tr.class_id`.execute(tx);
  const adjustments = await sql<{ teacher_id: string; teacher_name: string } & PayAdjustment>`
    SELECT a.teacher_id, t.full_name AS teacher_name, a.id, a.kind, a.label, a.amount_vnd
    FROM payroll_adjustments a JOIN teachers t ON t.id = a.teacher_id
    WHERE a.period = ${period}
    ORDER BY t.full_name, t.id, a.created_at, a.id`.execute(tx);
  const by = new Map<string, { name: string; sessions: PaySession[]; adjustments: PayAdjustment[] }>();
  const slot = (id: string, name: string) => {
    let s = by.get(id);
    if (!s) {
      s = { name, sessions: [], adjustments: [] };
      by.set(id, s);
    }
    return s;
  };
  for (const r of sessions.rows) {
    slot(r.teacher_id, r.teacher_name).sessions.push({
      class_id: r.class_id,
      class_name: r.class_name,
      session_date: r.session_date,
      rate_vnd: r.rate_vnd === null ? null : Number(r.rate_vnd),
    });
  }
  for (const r of adjustments.rows) {
    slot(r.teacher_id, r.teacher_name).adjustments.push({
      id: r.id,
      kind: r.kind,
      label: r.label,
      amount_vnd: Number(r.amount_vnd),
    });
  }
  const items = [...by.entries()].map(([teacher_id, s]): PayrollItem => {
    const line = computePay({
      sessionRates: s.sessions.map((x) => x.rate_vnd),
      allowances: s.adjustments.filter((a) => a.kind === "allowance").map((a) => a.amount_vnd),
      deductions: s.adjustments.filter((a) => a.kind === "deduction").map((a) => a.amount_vnd),
    });
    return {
      teacher_id,
      teacher_name: s.name,
      sessions: line.sessions,
      unpriced_sessions: line.unpriced,
      base_vnd: line.baseVnd,
      allowance_vnd: line.allowanceVnd,
      deduction_vnd: line.deductionVnd,
      net_vnd: line.netVnd,
      adjustments: s.adjustments,
      detail: s.sessions,
    };
  });
  return sortItems(items);
}

// Một thứ tự duy nhất cho bản nháp và bản khoá (không phụ thuộc collation của CSDL): tên theo tiếng Việt, rồi id.
const sortItems = (items: PayrollItem[]): PayrollItem[] =>
  items.sort(
    (a, b) => a.teacher_name.localeCompare(b.teacher_name, "vi") || a.teacher_id.localeCompare(b.teacher_id),
  );

async function snapshot(tx: Tx, period: string): Promise<PayrollItem[]> {
  const rows = await tx
    .selectFrom("payroll_lines")
    .select([
      "teacher_id",
      "teacher_name",
      "sessions",
      "base_vnd",
      "allowance_vnd",
      "deduction_vnd",
      "net_vnd",
      "detail",
    ])
    .where("period", "=", period)
    .execute();
  return sortItems(
    rows.map((r) => {
      const d = r.detail as { sessions: PaySession[]; adjustments: PayAdjustment[] };
      return {
        teacher_id: r.teacher_id,
        teacher_name: r.teacher_name,
        sessions: r.sessions,
        unpriced_sessions: 0,
        base_vnd: r.base_vnd,
        allowance_vnd: r.allowance_vnd,
        deduction_vnd: r.deduction_vnd,
        net_vnd: r.net_vnd,
        adjustments: d.adjustments,
        detail: d.sessions,
      };
    }),
  );
}

// Quản lý: bản nháp hoặc bản đã khoá. Giáo viên: chỉ dòng của mình và chỉ khi kỳ đã khoá (kỳ nháp = 404).
export async function getPayroll(tx: Tx, who: Principal, period: string): Promise<Payroll> {
  const locked = await lockedAt(tx, period);
  if (who.role === "teacher" && !locked) throw new PayrollError("not_found");
  let items = locked ? await snapshot(tx, period) : await computeDraft(tx, period);
  if (who.role === "teacher") {
    const mine = await tx.selectFrom("teachers").select("id").where("user_id", "=", who.userId).execute();
    const ids = new Set(mine.map((m) => m.id));
    items = items.filter((i) => ids.has(i.teacher_id));
  }
  return {
    period,
    status: locked ? "locked" : "draft",
    locked_at: locked,
    total_net_vnd: items.reduce((n, i) => n + i.net_vnd, 0),
    items,
  };
}

export async function lockPeriod(
  tx: Tx,
  who: Principal,
  period: string,
  today: string,
): Promise<{ status: "locked"; locked_at: string }> {
  await sql`SELECT pg_advisory_xact_lock(${lockKey(who.tenantId)})`.execute(tx);
  const already = await lockedAt(tx, period);
  if (already) return { status: "locked", locked_at: already }; // lũy đẳng
  if (period >= today.slice(0, 7)) throw new PayrollError("invalid_state"); // chỉ khoá tháng đã trôi qua hết
  const items = await computeDraft(tx, period);
  if (items.length === 0 || items.some((i) => i.unpriced_sessions > 0 || i.net_vnd < 0)) {
    throw new PayrollError("invalid_state"); // kỳ rỗng, buổi thiếu đơn giá hoặc lương âm
  }
  // Còn buổi đã điểm danh mà chưa xác nhận công: khoá bây giờ là trả thiếu giáo viên rồi không sửa được nữa (D-018: từ chối thay vì trả thiếu).
  const { first, last } = periodRange(period);
  if ((await pendingSessions(tx, first, last, today)).length > 0) throw new PayrollError("invalid_state");
  const head = await tx
    .insertInto("payroll_periods")
    .values({ period, locked_by: who.userId })
    .returning("locked_at")
    .executeTakeFirstOrThrow();
  for (const i of items) {
    await tx
      .insertInto("payroll_lines")
      .values({
        period,
        teacher_id: i.teacher_id,
        teacher_name: i.teacher_name,
        sessions: i.sessions,
        base_vnd: i.base_vnd,
        allowance_vnd: i.allowance_vnd,
        deduction_vnd: i.deduction_vnd,
        net_vnd: i.net_vnd,
        detail: JSON.stringify({ sessions: i.detail, adjustments: i.adjustments }),
      })
      .execute();
  }
  return { status: "locked", locked_at: head.locked_at.toISOString() };
}

// Khai đơn giá. Cùng `effective_from` đã có → thay SỐ TIỀN (sửa khai nhầm) khi chưa kỳ nào từ tháng đó trở đi bị khoá (trigger → 55000);
// trả `true` khi tạo mới, `false` khi thay.
export async function addRate(
  tx: Tx,
  who: Principal,
  teacherId: string,
  rateVnd: number,
  effectiveFrom: string,
): Promise<boolean> {
  const t = await tx.selectFrom("teachers").select("id").where("id", "=", teacherId).executeTakeFirst();
  if (!t) throw new PayrollError("not_found");
  const r = await tx
    .insertInto("teacher_rates")
    .values({
      teacher_id: teacherId,
      effective_from: effectiveFrom,
      rate_vnd: rateVnd,
      created_by: who.userId,
    })
    .onConflict((oc) =>
      oc
        .columns(["teacher_id", "effective_from"])
        .doUpdateSet({ rate_vnd: rateVnd })
        .where("teacher_rates.rate_vnd", "<>", rateVnd),
    )
    .returning(sql<boolean>`(xmax = 0)`.as("created"))
    .executeTakeFirst();
  return r?.created ?? false; // không đổi gì (cùng số tiền) → 200
}

export async function listRates(
  tx: Tx,
  teacherId: string,
): Promise<{ effective_from: string; rate_vnd: number }[]> {
  const t = await tx.selectFrom("teachers").select("id").where("id", "=", teacherId).executeTakeFirst();
  if (!t) throw new PayrollError("not_found");
  return tx
    .selectFrom("teacher_rates")
    .select(["effective_from", "rate_vnd"])
    .where("teacher_id", "=", teacherId)
    .orderBy("effective_from")
    .execute();
}

export async function addAdjustment(
  tx: Tx,
  who: Principal,
  period: string,
  a: { teacherId: string; kind: "allowance" | "deduction"; label: string; amountVnd: number },
): Promise<string> {
  const t = await tx.selectFrom("teachers").select("id").where("id", "=", a.teacherId).executeTakeFirst();
  if (!t) throw new PayrollError("invalid_input");
  const row = await tx
    .insertInto("payroll_adjustments")
    .values({
      period,
      teacher_id: a.teacherId,
      kind: a.kind,
      label: a.label,
      amount_vnd: a.amountVnd,
      created_by: who.userId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function removeAdjustment(tx: Tx, period: string, id: string): Promise<void> {
  const gone = await tx
    .deleteFrom("payroll_adjustments")
    .where("id", "=", id)
    .where("period", "=", period)
    .returning("id")
    .executeTakeFirst();
  if (!gone) throw new PayrollError("not_found");
}
