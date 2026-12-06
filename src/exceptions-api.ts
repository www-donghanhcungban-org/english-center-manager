// API giao dịch lệch (hợp đồng §6): chỉ quản lý/kế toán. Mã lỗi: 422 invalid_input, 404 not_found, 409 invalid_state.
import { requireRole } from "./authz.ts";
import { withTenant } from "./db.ts";
import {
  type Allocation,
  assignException,
  EXCEPTION_REASONS,
  EXCEPTION_STATUSES,
  ExceptionError,
  type ExceptionStatus,
  listExceptions,
  resolveException,
} from "./exceptions.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

function mapErr(err: unknown): never {
  if (err instanceof ExceptionError) {
    if (err.code === "invalid_input") throw invalid();
    if (err.code === "invalid_state") throw new HttpError(409, "invalid_state");
    if (err.code === "period_locked") throw new HttpError(409, "period_locked");
    throw notFound();
  }
  throw err;
}

const getList: AuthedHandler = async ({ db }, req, who) => {
  requireRole(who, "manager", "accountant");
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  const status = q.get("status");
  const reason = q.get("reason");
  if (status !== null && !(EXCEPTION_STATUSES as readonly string[]).includes(status)) throw invalid();
  if (reason !== null && !(EXCEPTION_REASONS as readonly string[]).includes(reason)) throw invalid();
  const items = await withTenant(db, who.tenantId, (tx) =>
    listExceptions(tx, {
      ...(status ? { status: status as ExceptionStatus } : {}),
      ...(reason ? { reason: reason as (typeof EXCEPTION_REASONS)[number] } : {}),
    }),
  );
  return [200, { items }];
};

// `{invoice_id, note?}` gán cả giao dịch cho một phiếu; `{allocations:[{invoice_id, amount_vnd}], note?}` tách cho nhiều phiếu.
function allocationsOf(body: Record<string, unknown>): Allocation[] {
  if (body.allocations !== undefined) {
    if (body.invoice_id !== undefined || !Array.isArray(body.allocations)) throw invalid();
    return body.allocations.map((a: unknown) => {
      const o = (a ?? {}) as Record<string, unknown>;
      if (typeof o.invoice_id !== "string" || !UUID.test(o.invoice_id)) throw invalid();
      if (typeof o.amount_vnd !== "number") throw invalid();
      return { invoiceId: o.invoice_id, amountVnd: o.amount_vnd };
    });
  }
  if (typeof body.invoice_id !== "string" || !UUID.test(body.invoice_id)) throw invalid();
  return [{ invoiceId: body.invoice_id, amountVnd: -1 }]; // số tiền = toàn bộ giao dịch, điền ở handler
}

const postAssign: AuthedHandler = async ({ db }, req, who, id) => {
  requireRole(who, "manager", "accountant");
  if (!UUID.test(id)) throw notFound();
  const body = await readJson(req);
  const note = body.note === undefined || body.note === null ? null : body.note;
  if (note !== null && typeof note !== "string") throw invalid();
  const allocations = allocationsOf(body);
  try {
    const status = await withTenant(db, who.tenantId, async (tx) => {
      let list = allocations;
      if (body.allocations === undefined) {
        const row = await tx
          .selectFrom("payment_exceptions as e")
          .innerJoin("bank_transactions as b", (j) =>
            j.onRef("b.id", "=", "e.bank_tx_id").onRef("b.tenant_id", "=", "e.tenant_id"),
          )
          .select("b.amount_vnd")
          .where("e.id", "=", id)
          .executeTakeFirst();
        if (!row) throw new ExceptionError("not_found");
        if (row.amount_vnd === null) throw new ExceptionError("invalid_state");
        list = [{ invoiceId: (allocations[0] as Allocation).invoiceId, amountVnd: row.amount_vnd }];
      }
      return assignException(tx, id, who.userId, list, note === null ? null : note.trim() || null);
    });
    return [200, { status }];
  } catch (err) {
    return mapErr(err);
  }
};

const postResolve: AuthedHandler = async ({ db }, req, who, id) => {
  requireRole(who, "manager", "accountant");
  if (!UUID.test(id)) throw notFound();
  const body = await readJson(req);
  if (body.outcome !== "refunded_offline" && body.outcome !== "ignored") throw invalid();
  if (typeof body.note !== "string") throw invalid();
  const { outcome, note } = body as { outcome: "refunded_offline" | "ignored"; note: string };
  try {
    const status = await withTenant(db, who.tenantId, (tx) =>
      resolveException(tx, id, who.userId, outcome, note),
    );
    return [200, { status }];
  } catch (err) {
    return mapErr(err);
  }
};

export function exceptionsRoute(method: string, path: string): [AuthedHandler, string] | null {
  if (method === "GET" && path === "/v1/payment-exceptions") return [getList, ""];
  const m = /^\/v1\/payment-exceptions\/([^/]+)\/(assign|resolve)$/.exec(path);
  if (method === "POST" && m?.[1]) return [m[2] === "assign" ? postAssign : postResolve, m[1]];
  return null;
}
