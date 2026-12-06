// API chấm công (hợp đồng §11): quản lý xác nhận/bỏ xác nhận buổi đã dạy và xem hàng chờ; giáo viên xem công của chính mình.

import { isDay } from "./attendance.ts";
import { requireRole } from "./authz.ts";
import { UUID_RE, withTenant } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";
import { confirmSession, pendingSessions, TimesheetError, timesheet, unconfirmSession } from "./timesheet.ts";

const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

function mapErr(err: unknown): never {
  if (err instanceof TimesheetError) {
    if (err.code === "not_found") throw notFound();
    if (err.code === "invalid_state") throw new HttpError(409, "invalid_state");
    throw invalid();
  }
  if ((err as { code?: string }).code === "23503") throw invalid(); // teacher_id không tồn tại
  if ((err as { code?: string }).code === "55000") throw new HttpError(409, "period_locked"); // kỳ lương đã khoá (trigger 0017)
  throw err;
}

function target(id: string): [string, string] {
  const [classId = "", day = ""] = id.split("/");
  if (!UUID_RE.test(classId) || !isDay(day)) throw notFound();
  return [classId, day];
}

function range(
  req: { url?: string | undefined },
  today: string,
  defaultFrom: string,
): { from: string; to: string; teacherId?: string } {
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  const from = q.get("from") ?? defaultFrom;
  const to = q.get("to") ?? today;
  const teacherId = q.get("teacher_id") ?? undefined;
  if (!isDay(from) || !isDay(to) || (teacherId !== undefined && !UUID_RE.test(teacherId))) throw invalid();
  return teacherId === undefined ? { from, to } : { from, to, teacherId };
}

const monthStart = (today: string) => `${today.slice(0, 7)}-01`;

const getPending: AuthedHandler = async ({ db, today }, req, who) => {
  requireRole(who, "manager");
  const d = today();
  const r = range(req, d, monthStart(d));
  try {
    return [200, { items: await withTenant(db, who.tenantId, (tx) => pendingSessions(tx, r.from, r.to, d)) }];
  } catch (err) {
    return mapErr(err);
  }
};

const getTimesheet: AuthedHandler = async ({ db, today }, req, who) => {
  requireRole(who, "manager", "teacher");
  const d = today();
  const r = range(req, d, monthStart(d));
  try {
    return [200, { items: await withTenant(db, who.tenantId, (tx) => timesheet(tx, who, r)) }];
  } catch (err) {
    return mapErr(err);
  }
};

const postConfirm: AuthedHandler = async ({ db, today }, req, who, id) => {
  requireRole(who, "manager");
  const [classId, day] = target(id);
  const body = await readJson(req);
  const t = body.teacher_id;
  if (t !== undefined && (typeof t !== "string" || !UUID_RE.test(t))) throw invalid();
  try {
    return [
      200,
      await withTenant(db, who.tenantId, (tx) =>
        confirmSession(tx, who, classId, day, t as string | undefined, today()),
      ),
    ];
  } catch (err) {
    return mapErr(err);
  }
};

const postUnconfirm: AuthedHandler = async ({ db }, _req, who, id) => {
  requireRole(who, "manager");
  const [classId, day] = target(id);
  try {
    await withTenant(db, who.tenantId, (tx) => unconfirmSession(tx, classId, day));
    return [200, { status: "unconfirmed" }];
  } catch (err) {
    return mapErr(err);
  }
};

export function timesheetRoute(method: string, path: string): [AuthedHandler, string] | null {
  if (method === "GET" && path === "/v1/timesheet") return [getTimesheet, ""];
  if (method === "GET" && path === "/v1/timesheet/pending") return [getPending, ""];
  const m = /^\/v1\/classes\/([^/]+)\/sessions\/([^/]+)\/(confirm|unconfirm)$/.exec(path);
  if (method === "POST" && m?.[1] && m[2])
    return [m[3] === "confirm" ? postConfirm : postUnconfirm, `${m[1]}/${m[2]}`];
  return null;
}
