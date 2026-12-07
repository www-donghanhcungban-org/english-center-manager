// API kế toán (F-003; hợp đồng §3 giảm giá, §4 học phí và công nợ, §7 phân quyền): sinh phiếu, xem/hủy phiếu, sổ công nợ,
// công nợ theo tuổi nợ. Phiếu và sinh phiếu: quản lý/kế toán. Sổ công nợ: quản lý/kế toán, phụ huynh chỉ của con mình (404 nếu khác).
import { sql } from "kysely";
import { requireRole, visibleStudents } from "./authz.ts";
import { withTenant } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";
import { generateInvoices, InvoicingError, voidInvoice } from "./invoicing.ts";
import { balance, entries } from "./ledger.ts";
import { isPeriod, periodBounds } from "./tuition/index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

function mapInvoicing(err: unknown): never {
  if (err instanceof InvoicingError) {
    if (err.code === "invalid_input") throw invalid();
    if (err.code === "invalid_state") throw new HttpError(409, "invalid_state");
    throw notFound();
  }
  throw err;
}

const postDiscount: AuthedHandler = async ({ db }, req, who, id) => {
  requireRole(who, "manager");
  if (!UUID.test(id)) throw notFound();
  const body = await readJson(req);
  const { kind, value, label } = body;
  if (kind !== "percent" && kind !== "amount") throw invalid();
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalid();
  if (typeof label !== "string" || label.trim().length < 1 || label.trim().length > 200) throw invalid();
  const out = await withTenant(db, who.tenantId, async (tx) => {
    const e = await tx
      .selectFrom("enrollments")
      .select("id")
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (!e) throw notFound();
    if (kind === "percent") {
      const sum = await sql<{ s: number }>`
        SELECT COALESCE(SUM(value), 0)::bigint AS s FROM enrollment_discounts WHERE enrollment_id = ${id}::uuid AND kind = 'percent'`.execute(
        tx,
      );
      if (Number(sum.rows[0]?.s ?? 0) + value > 100) throw invalid(); // tổng % không vượt 100 (§8.1)
    }
    return tx
      .insertInto("enrollment_discounts")
      .values({ enrollment_id: id, kind, value, label: label.trim() })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  return [201, { id: out.id }];
};

const postGenerate: AuthedHandler = async ({ db }, req, who) => {
  requireRole(who, "manager", "accountant");
  const body = await readJson(req);
  if (typeof body.period !== "string" || !isPeriod(body.period)) throw invalid();
  if (body.class_id !== undefined && (typeof body.class_id !== "string" || !UUID.test(body.class_id)))
    throw invalid();
  try {
    const r = await generateInvoices(db, who.tenantId, {
      period: body.period,
      ...(typeof body.class_id === "string" ? { classId: body.class_id } : {}),
      actor: who.userId,
    });
    return [200, r];
  } catch (err) {
    return mapInvoicing(err);
  }
};

const STATUSES = ["unpaid", "paid", "void"] as const;

const listInvoices: AuthedHandler = async ({ db }, req, who) => {
  requireRole(who, "manager", "accountant");
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  const studentId = q.get("student_id");
  const period = q.get("period");
  const status = q.get("status");
  if (studentId !== null && !UUID.test(studentId)) throw invalid();
  if (period !== null && !isPeriod(period)) throw invalid();
  if (status !== null && !(STATUSES as readonly string[]).includes(status)) throw invalid();
  const items = await withTenant(db, who.tenantId, (tx) => {
    let query = tx
      .selectFrom("invoices")
      .select(["id", "student_id", "enrollment_id", "period", "amount_vnd", "status", "payment_code"])
      .orderBy("period", "desc")
      .orderBy("id")
      .limit(1000);
    if (studentId) query = query.where("student_id", "=", studentId);
    if (period) query = query.where("period", "=", period);
    if (status) query = query.where("status", "=", status as (typeof STATUSES)[number]);
    return query.execute();
  });
  return [200, { items }];
};

const postVoid: AuthedHandler = async ({ db }, _req, who, id) => {
  requireRole(who, "manager", "accountant");
  if (!UUID.test(id)) throw notFound();
  try {
    const status = await withTenant(db, who.tenantId, (tx) => voidInvoice(tx, id, who.userId));
    return [200, { status }];
  } catch (err) {
    return mapInvoicing(err);
  }
};

const getLedger: AuthedHandler = async ({ db, today }, _req, who, id) => {
  if (who.role === "teacher") throw new HttpError(403, "forbidden");
  if (!UUID.test(id)) throw notFound();
  const out = await withTenant(db, who.tenantId, async (tx) => {
    const visible = await visibleStudents(tx, who, today())
      .select("students.id")
      .where("students.id", "=", id)
      .executeTakeFirst();
    if (!visible) return null; // ngoài phạm vi (kể cả của trung tâm khác) → 404
    const [bal, list] = await Promise.all([balance(tx, id), entries(tx, id)]);
    return {
      balance_vnd: bal,
      entries: list.map((e) => ({
        kind: e.kind,
        amount_vnd: e.amount_vnd,
        source: e.source,
        source_ref: e.source_ref,
        invoice_id: e.invoice_id,
      })),
    };
  });
  if (!out) throw notFound();
  return [200, out];
};

// Tuổi nợ: số ngày kể từ ngày cuối của kỳ đến hôm nay (kỳ chưa kết thúc = 0, chưa đến hạn). Chỉ tính phiếu `unpaid`.
export const AGING_BUCKETS = ["current", "1-30", "31-60", "61-90", "90+"] as const;
export function agingBucket(daysOverdue: number): (typeof AGING_BUCKETS)[number] {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "1-30";
  if (daysOverdue <= 60) return "31-60";
  if (daysOverdue <= 90) return "61-90";
  return "90+";
}

export function daysOverdue(period: string, today: string): number {
  const last = Date.parse(`${periodBounds(period).last}T00:00:00Z`);
  return Math.max(0, Math.floor((Date.parse(`${today}T00:00:00Z`) - last) / 86_400_000));
}

const getReceivables: AuthedHandler = async ({ db, today }, _req, who) => {
  requireRole(who, "manager", "accountant");
  const t = today();
  const rows = await withTenant(db, who.tenantId, (tx) =>
    tx
      .selectFrom("invoices as i")
      .innerJoin("students as s", "s.id", "i.student_id")
      .select([
        "i.student_id",
        "s.full_name",
        "i.period",
        // Số còn phải thu = amount_vnd − tổng credit đã gán (gán thiếu để lại phiếu `unpaid` đã thu một phần,
        // xem invoicing.ts:creditedTo). Dùng subquery tương quan thay vì gọi creditedTo từng phiếu (tránh N+1,
        // AUD-CODE-001/AUD-PERF-003); cần `ledger_entries(invoice_id)` có index (AUD-DATA-002) để không chậm ở quy mô M.
        sql<number>`i.amount_vnd - COALESCE((
          SELECT SUM(le.amount_vnd)::bigint FROM ledger_entries le
          WHERE le.invoice_id = i.id AND le.kind = 'credit'
        ), 0)`.as("outstanding_vnd"),
      ])
      .where("i.status", "=", "unpaid")
      .execute(),
  );
  const buckets = new Map(AGING_BUCKETS.map((b) => [b, { bucket: b, count: 0, total_vnd: 0 }]));
  const perStudent = new Map<
    string,
    { student_id: string; full_name: string; unpaid_vnd: number; oldest_period: string; days_overdue: number }
  >();
  for (const r of rows) {
    const days = daysOverdue(r.period, t);
    const b = buckets.get(agingBucket(days));
    if (b) {
      b.count += 1;
      b.total_vnd += r.outstanding_vnd;
    }
    const s = perStudent.get(r.student_id);
    if (!s) {
      perStudent.set(r.student_id, {
        student_id: r.student_id,
        full_name: r.full_name,
        unpaid_vnd: r.outstanding_vnd,
        oldest_period: r.period,
        days_overdue: days,
      });
    } else {
      s.unpaid_vnd += r.outstanding_vnd;
      if (r.period < s.oldest_period) s.oldest_period = r.period;
      s.days_overdue = Math.max(s.days_overdue, days);
    }
  }
  const items = [...perStudent.values()].sort(
    (a, b) =>
      b.days_overdue - a.days_overdue ||
      b.unpaid_vnd - a.unpaid_vnd ||
      a.student_id.localeCompare(b.student_id),
  );
  const buckList = AGING_BUCKETS.map(
    (b) => buckets.get(b) as { bucket: string; count: number; total_vnd: number },
  );
  return [
    200,
    {
      as_of: t,
      total_vnd: items.reduce((n, i) => n + i.unpaid_vnd, 0),
      buckets: buckList,
      items: items.slice(0, 1000),
    },
  ];
};

export function billingRoute(method: string, path: string): [AuthedHandler, string] | null {
  const table: [string, RegExp, AuthedHandler][] = [
    ["POST", /^\/v1\/enrollments\/([^/]+)\/discounts$/, postDiscount],
    ["POST", /^\/v1\/invoices\/generate$/, postGenerate],
    ["GET", /^\/v1\/invoices$/, listInvoices],
    ["POST", /^\/v1\/invoices\/([^/]+)\/void$/, postVoid],
    ["GET", /^\/v1\/students\/([^/]+)\/ledger$/, getLedger],
    ["GET", /^\/v1\/receivables$/, getReceivables],
  ];
  for (const [m, re, h] of table) {
    const hit = m === method ? re.exec(path) : null;
    if (hit) return [h, hit[1] ?? ""];
  }
  return null;
}
