// API điểm danh (hợp đồng §9). Quản lý: mọi lớp + thêm ngày học. Giáo viên: chỉ lớp mình đang dạy vào ngày của buổi. Vai khác: 403.

import {
  ATTENDANCE_STATUSES,
  AttendanceError,
  addSessions,
  isDay,
  listSessions,
  MAX_MARKS,
  MAX_SESSIONS_PER_REQUEST,
  type Mark,
  markAttendance,
  sessionDetail,
} from "./attendance.ts";
import { requireRole } from "./authz.ts";
import { UUID_RE, withTenant } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";

const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

function mapErr(err: unknown): never {
  if (err instanceof AttendanceError) {
    if (err.code === "invalid_state") throw new HttpError(409, "invalid_state");
    throw invalid();
  }
  throw err;
}

// Đường dẫn `classId/ngày`: id lạ hoặc ngày sai định dạng → 404 (như mọi id không tồn tại).
function target(id: string): [string, string] {
  const [classId = "", day = ""] = id.split("/");
  if (!UUID_RE.test(classId) || !isDay(day)) throw notFound();
  return [classId, day];
}

function parseMarks(v: unknown): Mark[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_MARKS) throw invalid();
  return v.map((m: unknown) => {
    const o = m as Record<string, unknown> | null;
    const status = ATTENDANCE_STATUSES.find((s) => s === o?.status);
    if (!o || typeof o.student_id !== "string" || !UUID_RE.test(o.student_id) || !status) throw invalid();
    return { student_id: o.student_id, status };
  });
}

const getSessions: AuthedHandler = async ({ db, today }, req, who) => {
  requireRole(who, "manager", "teacher");
  const q = new URL(req.url ?? "/", "http://localhost").searchParams;
  const from = q.get("from") ?? today();
  const to = q.get("to") ?? from;
  const classId = q.get("class_id") ?? undefined;
  if (!isDay(from) || !isDay(to) || (classId !== undefined && !UUID_RE.test(classId))) throw invalid();
  try {
    const items = await withTenant(db, who.tenantId, (tx) => listSessions(tx, who, { from, to, classId }));
    return [200, { items }];
  } catch (err) {
    return mapErr(err);
  }
};

const getSession: AuthedHandler = async ({ db, today }, _req, who, id) => {
  requireRole(who, "manager", "teacher");
  const [classId, day] = target(id);
  const found = await withTenant(db, who.tenantId, (tx) => sessionDetail(tx, who, classId, day, today()));
  if (!found) throw notFound();
  return [200, found];
};

const postAttendance: AuthedHandler = async ({ db, today }, req, who, id) => {
  requireRole(who, "manager", "teacher");
  const [classId, day] = target(id);
  const marks = parseMarks((await readJson(req)).marks);
  try {
    const found = await withTenant(db, who.tenantId, (tx) =>
      markAttendance(tx, who, classId, day, marks, today()),
    );
    if (!found) throw notFound();
    return [200, found];
  } catch (err) {
    return mapErr(err);
  }
};

const postSessions: AuthedHandler = async ({ db }, req, who, id) => {
  requireRole(who, "manager");
  if (!UUID_RE.test(id)) throw notFound();
  const dates = (await readJson(req)).dates;
  if (!Array.isArray(dates) || dates.length < 1 || dates.length > MAX_SESSIONS_PER_REQUEST) throw invalid();
  if (!dates.every(isDay)) throw invalid();
  const r = await withTenant(db, who.tenantId, (tx) => addSessions(tx, id, dates as string[]));
  if (!r) throw notFound();
  return [200, r];
};

export function attendanceRoute(method: string, path: string): [AuthedHandler, string] | null {
  if (method === "GET" && path === "/v1/sessions") return [getSessions, ""];
  let m = /^\/v1\/classes\/([^/]+)\/sessions$/.exec(path);
  if (method === "POST" && m?.[1]) return [postSessions, m[1]];
  m = /^\/v1\/classes\/([^/]+)\/sessions\/([^/]+)$/.exec(path);
  if (method === "GET" && m?.[1] && m[2]) return [getSession, `${m[1]}/${m[2]}`];
  m = /^\/v1\/classes\/([^/]+)\/sessions\/([^/]+)\/attendance$/.exec(path);
  if (method === "POST" && m?.[1] && m[2]) return [postAttendance, `${m[1]}/${m[2]}`];
  return null;
}
