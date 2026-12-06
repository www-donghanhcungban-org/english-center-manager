// Điểm danh học viên theo buổi (F-006; hợp đồng §9). Ai được điểm danh: quản lý (mọi lớp) và giáo viên ĐANG được phân công lớp đó vào
// ngày của buổi học (src/authz.ts) — ngoài phạm vi = không thấy lớp = 404, không lộ tồn tại. Danh sách (roster) = học viên có ghi danh
// hiệu lực vào ngày đó. Không điểm danh buổi ở tương lai (theo ngày Việt Nam của người gọi). Ba trạng thái trùng engine học phí.
import { sql } from "kysely";
import type { Principal } from "./auth.ts";
import { canAccessClass, teacherAssignedOnDate } from "./authz.ts";
import type { AttendanceStatus, Tx } from "./db.ts";

export const ATTENDANCE_STATUSES: readonly AttendanceStatus[] = ["present", "excused_notice", "absent"];
export const MAX_MARKS = 200;
export const MAX_SESSIONS_PER_REQUEST = 400;
export const MAX_RANGE_DAYS = 62;

export class AttendanceError extends Error {
  readonly code: "not_found" | "invalid_input" | "invalid_state";
  constructor(code: AttendanceError["code"]) {
    super(code);
    this.code = code;
  }
}

export function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  // Năm < 1900 bị từ chối: JS nhận năm 0000 nhưng Postgres thì không (lỗi 500 thay vì 422).
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= "1900-01-01";
}

export const dayDiff = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export interface RosterRow {
  student_id: string;
  full_name: string;
  status: AttendanceStatus | null;
}

export interface SessionDetail {
  class_id: string;
  class_name: string;
  session_date: string;
  editable: boolean; // false khi buổi còn ở tương lai
  roster: RosterRow[];
}

export interface SessionSummary {
  class_id: string;
  class_name: string;
  session_date: string;
  enrolled: number;
  marked: number;
}

async function roster(tx: Tx, classId: string, day: string): Promise<RosterRow[]> {
  const r = await sql<RosterRow>`
    SELECT s.id AS student_id, s.full_name, a.status
    FROM students s
    LEFT JOIN attendance a ON a.student_id = s.id AND a.class_id = ${classId}::uuid AND a.session_date = ${day}::date
    WHERE EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = ${classId}::uuid AND e.student_id = s.id
      AND e.start_date <= ${day}::date AND (e.end_date IS NULL OR e.end_date >= ${day}::date))
    ORDER BY s.full_name, s.id`.execute(tx);
  return r.rows;
}

// Buổi học + danh sách điểm danh; `null` khi lớp ngoài phạm vi của người gọi hoặc lớp không có buổi ngày đó.
export async function sessionDetail(
  tx: Tx,
  who: Principal,
  classId: string,
  day: string,
  today: string,
): Promise<SessionDetail | null> {
  if (!(await canAccessClass(tx, who, classId, day))) return null;
  const s = await tx
    .selectFrom("class_sessions")
    .innerJoin("classes", "classes.id", "class_sessions.class_id")
    .select(["classes.name", "class_sessions.session_date"])
    .where("class_sessions.class_id", "=", classId)
    .where("class_sessions.session_date", "=", day)
    .executeTakeFirst();
  if (!s) return null;
  return {
    class_id: classId,
    class_name: s.name,
    session_date: day,
    editable: day <= today,
    roster: await roster(tx, classId, day),
  };
}

export interface Mark {
  student_id: string;
  status: AttendanceStatus;
}

// Ghi (hoặc sửa) điểm danh. Toàn bộ hoặc không gì cả: một học viên ngoài danh sách thì từ chối cả lô. Gửi lại y nguyên không đổi dòng nào
// (không đổi người/giờ ghi). Trả về buổi sau khi ghi; `null` khi ngoài phạm vi.
export async function markAttendance(
  tx: Tx,
  who: Principal,
  classId: string,
  day: string,
  marks: Mark[],
  today: string,
): Promise<SessionDetail | null> {
  const before = await sessionDetail(tx, who, classId, day, today);
  if (!before) return null;
  if (!before.editable) throw new AttendanceError("invalid_state");
  const inRoster = new Set(before.roster.map((r) => r.student_id));
  const seen = new Set<string>();
  for (const m of marks) {
    if (!inRoster.has(m.student_id) || seen.has(m.student_id)) throw new AttendanceError("invalid_input");
    seen.add(m.student_id);
  }
  for (const m of marks) {
    await tx
      .insertInto("attendance")
      .values({
        class_id: classId,
        session_date: day,
        student_id: m.student_id,
        status: m.status,
        marked_by: who.userId,
      })
      .onConflict((oc) =>
        oc
          .columns(["class_id", "session_date", "student_id"])
          .doUpdateSet((eb) => ({
            status: eb.ref("excluded.status"),
            marked_by: who.userId,
            marked_at: sql<Date>`now()`,
          }))
          .where("attendance.status", "<>", sql<AttendanceStatus>`excluded.status`),
      )
      .execute();
  }
  return sessionDetail(tx, who, classId, day, today);
}

// Buổi học trong khoảng ngày (gồm hai đầu), mỗi dòng kèm sĩ số và số em đã điểm danh. Giáo viên chỉ thấy buổi của lớp mình ĐANG dạy vào
// ngày của buổi đó.
export async function listSessions(
  tx: Tx,
  who: Principal,
  range: { from: string; to: string; classId?: string | undefined },
): Promise<SessionSummary[]> {
  if (dayDiff(range.from, range.to) < 0 || dayDiff(range.from, range.to) >= MAX_RANGE_DAYS) {
    throw new AttendanceError("invalid_input");
  }
  let q = tx
    .selectFrom("class_sessions as cs")
    .innerJoin("classes as c", "c.id", "cs.class_id")
    .select([
      "cs.class_id",
      "c.name as class_name",
      "cs.session_date",
      sql<number>`(SELECT count(*)::int FROM enrollments e WHERE e.class_id = cs.class_id
        AND e.start_date <= cs.session_date AND (e.end_date IS NULL OR e.end_date >= cs.session_date))`.as(
        "enrolled",
      ),
      sql<number>`(SELECT count(*)::int FROM attendance a WHERE a.class_id = cs.class_id
        AND a.session_date = cs.session_date)`.as("marked"),
    ])
    .where("cs.session_date", ">=", range.from)
    .where("cs.session_date", "<=", range.to);
  if (range.classId) q = q.where("cs.class_id", "=", range.classId);
  if (who.role === "teacher") q = q.where(teacherAssignedOnDate(who, "cs.class_id", "cs.session_date"));
  return q.orderBy("cs.session_date").orderBy("c.name").orderBy("cs.class_id").limit(1000).execute();
}

// Thêm ngày học vào lớp (quản lý). Idempotent: ngày đã có thì bỏ qua. `null` khi lớp không tồn tại.
export async function addSessions(
  tx: Tx,
  classId: string,
  dates: string[],
): Promise<{ created: number; skipped: number } | null> {
  const c = await tx.selectFrom("classes").select("id").where("id", "=", classId).executeTakeFirst();
  if (!c) return null;
  const unique = [...new Set(dates)];
  const inserted = await tx
    .insertInto("class_sessions")
    .values(unique.map((d) => ({ class_id: classId, session_date: d })))
    .onConflict((oc) => oc.columns(["class_id", "session_date"]).doNothing())
    .returning("session_date")
    .execute();
  return { created: inserted.length, skipped: unique.length - inserted.length };
}
