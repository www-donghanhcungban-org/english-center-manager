// API đối soát và nhập sao kê (hợp đồng §6): chỉ quản lý/kế toán.
import { requireRole } from "./authz.ts";
import { withTenant } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";
import { closeDay, getReport, isDay, ReconciliationError } from "./reconciliation.ts";
import {
  importStatement,
  MAX_STATEMENT_BYTES,
  parseStatementCsv,
  parseStatementItems,
  StatementError,
} from "./statement-import.ts";

const invalid = () => new HttpError(422, "invalid_input");

function mapErr(err: unknown): never {
  if (err instanceof StatementError) throw invalid();
  if (err instanceof ReconciliationError) {
    if (err.code === "invalid_state") throw new HttpError(409, "invalid_state");
    throw invalid();
  }
  throw err;
}

const getDay: AuthedHandler = async ({ db }, _req, who, day) => {
  requireRole(who, "manager", "accountant");
  if (!isDay(day)) throw invalid();
  return [200, await withTenant(db, who.tenantId, (tx) => getReport(tx, day))];
};

const postClose: AuthedHandler = async ({ db, today }, _req, who, day) => {
  requireRole(who, "manager", "accountant");
  if (!isDay(day)) throw invalid();
  try {
    return [200, await closeDay(db, who.tenantId, day, who.userId, today())];
  } catch (err) {
    return mapErr(err);
  }
};

// `{items:[…]}` (JSON, hợp đồng) hoặc `{csv:"…"}` (cùng tên cột) — đúng một trong hai.
const postImport: AuthedHandler = async ({ db }, req, who) => {
  requireRole(who, "manager", "accountant");
  const body = await readJson(req, MAX_STATEMENT_BYTES);
  try {
    if ((body.items === undefined) === (body.csv === undefined)) throw new StatementError();
    const rows =
      body.items !== undefined
        ? parseStatementItems(body.items)
        : typeof body.csv === "string"
          ? parseStatementCsv(body.csv)
          : [];
    if (rows.length === 0) throw new StatementError();
    return [200, await importStatement(db, who.tenantId, rows)];
  } catch (err) {
    return mapErr(err);
  }
};

export function reconciliationRoute(method: string, path: string): [AuthedHandler, string] | null {
  const day = /^\/v1\/reconciliation\/([^/]+)$/.exec(path);
  if (method === "GET" && day?.[1]) return [getDay, day[1]];
  const close = /^\/v1\/reconciliation\/([^/]+)\/close$/.exec(path);
  if (method === "POST" && close?.[1]) return [postClose, close[1]];
  if (method === "POST" && path === "/v1/bank-transactions/import") return [postImport, ""];
  return null;
}
