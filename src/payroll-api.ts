// API lương giáo viên (hợp đồng §12). Quản lý: đơn giá, phụ cấp/khấu trừ, khoá kỳ. Giáo viên: chỉ xem dòng của mình ở kỳ đã khoá.

import { isDay } from "./attendance.ts";
import { requireRole } from "./authz.ts";
import { UUID_RE, withTenant } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";
import { isPayPeriod } from "./payroll/engine.ts";
import {
  addAdjustment,
  addRate,
  getPayroll,
  listRates,
  lockPeriod,
  PayrollError,
  removeAdjustment,
} from "./payroll/index.ts";
import { hasControlChars } from "./text.ts";

const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

function mapErr(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof PayrollError) {
    if (err.code === "not_found") throw notFound();
    if (err.code === "invalid_state") throw new HttpError(409, "invalid_state");
    if (err.code === "period_locked") throw new HttpError(409, "period_locked");
    throw invalid();
  }
  const code = (err as { code?: string }).code;
  if (code === "55000") throw new HttpError(409, "period_locked");
  if (code === "23505") throw new HttpError(409, "conflict");
  if (code === "23503") throw invalid();
  throw err;
}

const period = (v: string): string => {
  if (!isPayPeriod(v)) throw notFound();
  return v;
};
const uuid = (v: unknown): string => {
  if (typeof v !== "string" || !UUID_RE.test(v)) throw invalid();
  return v;
};
const positiveInt = (v: unknown, max: number): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > max) throw invalid();
  return v;
};

const postRate: AuthedHandler = async ({ db }, req, who, id) => {
  requireRole(who, "manager");
  if (!UUID_RE.test(id)) throw notFound();
  const body = await readJson(req);
  const rate = positiveInt(body.rate_vnd, 100_000_000);
  const from = body.effective_from;
  if (!isDay(from)) throw invalid();
  try {
    const created = await withTenant(db, who.tenantId, (tx) => addRate(tx, who, id, rate, from));
    return [created ? 201 : 200, { effective_from: from, rate_vnd: rate }];
  } catch (err) {
    return mapErr(err);
  }
};

const getRates: AuthedHandler = async ({ db }, _req, who, id) => {
  requireRole(who, "manager");
  if (!UUID_RE.test(id)) throw notFound();
  try {
    return [200, { items: await withTenant(db, who.tenantId, (tx) => listRates(tx, id)) }];
  } catch (err) {
    return mapErr(err);
  }
};

const getPay: AuthedHandler = async ({ db }, _req, who, p) => {
  requireRole(who, "manager", "teacher");
  const per = period(p);
  try {
    return [200, await withTenant(db, who.tenantId, (tx) => getPayroll(tx, who, per))];
  } catch (err) {
    return mapErr(err);
  }
};

const postAdjustment: AuthedHandler = async ({ db }, req, who, p) => {
  requireRole(who, "manager");
  const per = period(p);
  const body = await readJson(req);
  const kind: "allowance" | "deduction" | null =
    body.kind === "allowance" ? "allowance" : body.kind === "deduction" ? "deduction" : null;
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!kind || label.length < 1 || label.length > 200 || hasControlChars(label)) throw invalid();
  const a = {
    teacherId: uuid(body.teacher_id),
    kind,
    label,
    amountVnd: positiveInt(body.amount_vnd, 1_000_000_000),
  };
  try {
    return [201, { id: await withTenant(db, who.tenantId, (tx) => addAdjustment(tx, who, per, a)) }];
  } catch (err) {
    return mapErr(err);
  }
};

const postRemoveAdjustment: AuthedHandler = async ({ db }, _req, who, id) => {
  requireRole(who, "manager");
  const [p = "", adj = ""] = id.split("/");
  const per = period(p);
  if (!UUID_RE.test(adj)) throw notFound();
  try {
    await withTenant(db, who.tenantId, (tx) => removeAdjustment(tx, per, adj));
    return [200, { status: "removed" }];
  } catch (err) {
    return mapErr(err);
  }
};

const postLock: AuthedHandler = async ({ db, today }, _req, who, p) => {
  requireRole(who, "manager");
  const per = period(p);
  try {
    return [200, await withTenant(db, who.tenantId, (tx) => lockPeriod(tx, who, per, today()))];
  } catch (err) {
    return mapErr(err);
  }
};

export function payrollRoute(method: string, path: string): [AuthedHandler, string] | null {
  let m = /^\/v1\/teachers\/([^/]+)\/rates$/.exec(path);
  if (m?.[1]) return method === "POST" ? [postRate, m[1]] : method === "GET" ? [getRates, m[1]] : null;
  m = /^\/v1\/payroll\/([^/]+)$/.exec(path);
  if (method === "GET" && m?.[1]) return [getPay, m[1]];
  m = /^\/v1\/payroll\/([^/]+)\/adjustments$/.exec(path);
  if (method === "POST" && m?.[1]) return [postAdjustment, m[1]];
  m = /^\/v1\/payroll\/([^/]+)\/adjustments\/([^/]+)\/remove$/.exec(path);
  if (method === "POST" && m?.[1] && m[2]) return [postRemoveAdjustment, `${m[1]}/${m[2]}`];
  m = /^\/v1\/payroll\/([^/]+)\/lock$/.exec(path);
  if (method === "POST" && m?.[1]) return [postLock, m[1]];
  return null;
}
