// Chấm công giáo viên (F-006; hợp đồng §11). Công = buổi học đã diễn ra mà QUẢN LÝ xác nhận do giáo viên nào dạy. Điều kiện xác nhận: buổi
// không ở tương lai (giờ VN) và đã có ít nhất một dòng điểm danh (bằng chứng buổi học có diễn ra). Mặc định giáo viên = người được phân công
// lớp đó vào ngày của buổi; có 0 hoặc ≥ 2 người được phân công thì phải chỉ rõ `teacher_id` (dạy thay cũng chỉ rõ). Mỗi buổi một bản ghi;
// đổi người dạy = bỏ xác nhận rồi xác nhận lại (không ghi đè ngầm).
import { sql } from "kysely";
import type { Principal } from "./auth.ts";
import type { Tx } from "./db.ts";

export const MAX_TIMESHEET_DAYS = 93;

export class TimesheetError extends Error {
  readonly code: "not_found" | "invalid_input" | "invalid_state";
  constructor(code: TimesheetError["code"]) {
    super(code);
    this.code = code;
  }
}

const dayDiff = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export function checkRange(from: string, to: string): void {
  const d = dayDiff(from, to);
  if (d < 0 || d >= MAX_TIMESHEET_DAYS) throw new TimesheetError("invalid_input");
}

export interface PendingSession {
  class_id: string;
  class_name: string;
  session_date: string;
  marked: number;
  teachers: { teacher_id: string; full_name: string }[]; // người được phân công vào ngày đó (gợi ý khi xác nhận)
}

// Buổi đã qua, đã điểm danh, chưa xác nhận — hàng chờ của quản lý.
export async function pendingSessions(
  tx: Tx,
  from: string,
  to: string,
  today: string,
): Promise<PendingSession[]> {
  checkRange(from, to);
  const end = to < today ? to : today;
  const r = await sql<PendingSession>`
    SELECT cs.class_id, c.name AS class_name, cs.session_date::text AS session_date,
      (SELECT count(*)::int FROM attendance a WHERE a.class_id = cs.class_id AND a.session_date = cs.session_date) AS marked,
      COALESCE((SELECT json_agg(json_build_object('teacher_id', t.id, 'full_name', t.full_name) ORDER BY t.full_name, t.id)
        FROM class_assignments ca JOIN teachers t ON t.id = ca.teacher_id
        WHERE ca.class_id = cs.class_id AND t.active AND ca.from_date <= cs.session_date
          AND (ca.to_date IS NULL OR ca.to_date >= cs.session_date)), '[]'::json) AS teachers
    FROM class_sessions cs JOIN classes c ON c.id = cs.class_id
    WHERE cs.session_date BETWEEN ${from}::date AND ${end}::date
      AND NOT EXISTS (SELECT 1 FROM teaching_records tr WHERE tr.class_id = cs.class_id AND tr.session_date = cs.session_date)
      AND EXISTS (SELECT 1 FROM attendance a WHERE a.class_id = cs.class_id AND a.session_date = cs.session_date)
    ORDER BY cs.session_date, c.name, cs.class_id
    LIMIT 1000`.execute(tx);
  return r.rows;
}

export interface Confirmed {
  class_id: string;
  session_date: string;
  teacher_id: string;
  teacher_name: string;
  confirmed_at: string;
}

async function record(tx: Tx, classId: string, day: string): Promise<Confirmed | undefined> {
  const r = await sql<Confirmed>`
    SELECT tr.class_id, tr.session_date::text AS session_date, tr.teacher_id, t.full_name AS teacher_name,
      to_char(tr.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS confirmed_at
    FROM teaching_records tr JOIN teachers t ON t.id = tr.teacher_id
    WHERE tr.class_id = ${classId}::uuid AND tr.session_date = ${day}::date`.execute(tx);
  return r.rows[0];
}

export async function confirmSession(
  tx: Tx,
  who: Principal,
  classId: string,
  day: string,
  teacherId: string | undefined,
  today: string,
): Promise<Confirmed> {
  const s = await tx
    .selectFrom("class_sessions")
    .select("session_date")
    .where("class_id", "=", classId)
    .where("session_date", "=", day)
    .executeTakeFirst();
  if (!s) throw new TimesheetError("not_found");
  if (day > today) throw new TimesheetError("invalid_state");
  const marked = await tx
    .selectFrom("attendance")
    .select("student_id")
    .where("class_id", "=", classId)
    .where("session_date", "=", day)
    .limit(1)
    .executeTakeFirst();
  if (!marked) throw new TimesheetError("invalid_state");
  let teacher = teacherId;
  if (teacher === undefined) {
    const assigned = await sql<{ id: string }>`
      SELECT t.id FROM class_assignments ca JOIN teachers t ON t.id = ca.teacher_id
      WHERE ca.class_id = ${classId}::uuid AND t.active AND ca.from_date <= ${day}::date
        AND (ca.to_date IS NULL OR ca.to_date >= ${day}::date)`.execute(tx);
    if (assigned.rows.length !== 1) throw new TimesheetError("invalid_input");
    teacher = (assigned.rows[0] as { id: string }).id;
  } else {
    const t = await tx.selectFrom("teachers").select("active").where("id", "=", teacher).executeTakeFirst();
    if (!t?.active) throw new TimesheetError("invalid_input");
  }
  const inserted = await tx
    .insertInto("teaching_records")
    .values({ class_id: classId, session_date: day, teacher_id: teacher, confirmed_by: who.userId })
    .onConflict((oc) => oc.columns(["class_id", "session_date"]).doNothing())
    .returning("teacher_id")
    .executeTakeFirst();
  const row = (await record(tx, classId, day)) as Confirmed;
  // Đã xác nhận trước đó: cùng giáo viên → lũy đẳng; khác giáo viên → phải bỏ xác nhận trước.
  if (!inserted && row.teacher_id !== teacher) throw new TimesheetError("invalid_state");
  return row;
}

export async function unconfirmSession(tx: Tx, classId: string, day: string): Promise<void> {
  const gone = await tx
    .deleteFrom("teaching_records")
    .where("class_id", "=", classId)
    .where("session_date", "=", day)
    .returning("class_id")
    .executeTakeFirst();
  if (!gone) throw new TimesheetError("not_found");
}

export interface TeacherSheet {
  teacher_id: string;
  teacher_name: string;
  count: number;
  sessions: { class_id: string; class_name: string; session_date: string }[];
}

// Bảng công theo giáo viên trong khoảng ngày. Giáo viên chỉ thấy công của chính mình (`teachers.user_id`).
export async function timesheet(
  tx: Tx,
  who: Principal,
  range: { from: string; to: string; teacherId?: string | undefined },
): Promise<TeacherSheet[]> {
  checkRange(range.from, range.to);
  let q = tx
    .selectFrom("teaching_records as tr")
    .innerJoin("teachers as t", "t.id", "tr.teacher_id")
    .innerJoin("classes as c", "c.id", "tr.class_id")
    .select([
      "t.id as teacher_id",
      "t.full_name as teacher_name",
      "tr.class_id",
      "c.name as class_name",
      "tr.session_date",
    ])
    .where("tr.session_date", ">=", range.from)
    .where("tr.session_date", "<=", range.to);
  if (who.role === "teacher") q = q.where("t.user_id", "=", who.userId);
  if (range.teacherId) q = q.where("t.id", "=", range.teacherId);
  const rows = await q
    .orderBy("t.full_name")
    .orderBy("t.id")
    .orderBy("tr.session_date")
    .orderBy("c.name")
    .limit(5000)
    .execute();
  const out = new Map<string, TeacherSheet>();
  for (const r of rows) {
    let sheet = out.get(r.teacher_id);
    if (!sheet) {
      sheet = { teacher_id: r.teacher_id, teacher_name: r.teacher_name, count: 0, sessions: [] };
      out.set(r.teacher_id, sheet);
    }
    sheet.sessions.push({ class_id: r.class_id, class_name: r.class_name, session_date: r.session_date });
    sheet.count += 1;
  }
  return [...out.values()];
}
