// Phân quyền (IND-EDU-004). Hai lớp, cả hai kiểm ở server:
//  1. vai trò — `requireRole` (sai vai → 403);
//  2. quan hệ — truy vấn đã lọc theo người gọi: giáo viên chỉ thấy lớp mình trong khoảng phân công và học viên đang học lớp đó;
//     phụ huynh chỉ thấy con mình. Ngoài phạm vi = không có dòng = 404 (không lộ tồn tại).
// Ngày hiệu lực do người gọi truyền vào (không đọc đồng hồ ở đây) để test và nghiệp vụ tái hiện được.
// Cô lập giữa trung tâm vẫn do RLS của `withTenant`; lớp này chỉ thu hẹp thêm trong một trung tâm.
import { type SelectQueryBuilder, sql } from "kysely";
import type { Principal } from "./auth.ts";
import type { Database, Role, Tx } from "./db.ts";

export class Forbidden extends Error {
  constructor() {
    super("forbidden");
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkDay(day: string): string {
  if (!DAY_RE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw new Error("ngày phải dạng YYYY-MM-DD hợp lệ");
  }
  return day;
}

export function requireRole(who: Principal, ...allowed: Role[]): void {
  if (!allowed.includes(who.role)) {
    throw new Forbidden();
  }
}

// Giáo viên đang được phân công `classRef` (cột lớp) tại `day`.
function teacherAssigned(who: Principal, classRef: string, day: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM class_assignments ca JOIN teachers t ON t.id = ca.teacher_id
    WHERE ca.class_id = ${sql.ref(classRef)} AND t.user_id = ${who.userId}::uuid AND t.active
      AND ca.from_date <= ${day}::date AND (ca.to_date IS NULL OR ca.to_date >= ${day}::date))`;
}

// Như `teacherAssigned` nhưng ngày lấy từ một CỘT của truy vấn (danh sách buổi học nhiều ngày), không phải một tham số.
export function teacherAssignedOnDate(who: Principal, classRef: string, dayRef: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM class_assignments ca JOIN teachers t ON t.id = ca.teacher_id
    WHERE ca.class_id = ${sql.ref(classRef)} AND t.user_id = ${who.userId}::uuid AND t.active
      AND ca.from_date <= ${sql.ref(dayRef)} AND (ca.to_date IS NULL OR ca.to_date >= ${sql.ref(dayRef)}))`;
}

// Học viên của người gọi: các con của phụ huynh này.
function parentOf(who: Principal, studentRef: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
    WHERE sg.student_id = ${sql.ref(studentRef)} AND g.user_id = ${who.userId}::uuid)`;
}

type StudentQuery = SelectQueryBuilder<Database, "students", object>;
type ClassQuery = SelectQueryBuilder<Database, "classes", object>;

export function visibleStudents(tx: Tx, who: Principal, day: string): StudentQuery {
  const d = checkDay(day);
  const base = tx.selectFrom("students");
  switch (who.role) {
    case "manager":
    case "accountant":
      return base;
    case "teacher":
      return base.where(sql<boolean>`EXISTS (
        SELECT 1 FROM enrollments e
        WHERE e.student_id = students.id
          AND e.start_date <= ${d}::date AND (e.end_date IS NULL OR e.end_date >= ${d}::date)
          AND ${teacherAssigned(who, "e.class_id", d)})`);
    case "parent":
      return base.where(parentOf(who, "students.id"));
  }
}

export function visibleClasses(tx: Tx, who: Principal, day: string): ClassQuery {
  const d = checkDay(day);
  const base = tx.selectFrom("classes");
  switch (who.role) {
    case "manager":
    case "accountant":
      return base;
    case "teacher":
      return base.where(teacherAssigned(who, "classes.id", d));
    case "parent":
      return base.where(sql<boolean>`EXISTS (
        SELECT 1 FROM enrollments e
        WHERE e.class_id = classes.id
          AND e.start_date <= ${d}::date AND (e.end_date IS NULL OR e.end_date >= ${d}::date)
          AND ${parentOf(who, "e.student_id")})`);
  }
}

export async function canAccessStudent(
  tx: Tx,
  who: Principal,
  studentId: string,
  day: string,
): Promise<boolean> {
  const row = await visibleStudents(tx, who, day)
    .select("students.id")
    .where("students.id", "=", studentId)
    .executeTakeFirst();
  return row !== undefined;
}

export async function canAccessClass(tx: Tx, who: Principal, classId: string, day: string): Promise<boolean> {
  const row = await visibleClasses(tx, who, day)
    .select("classes.id")
    .where("classes.id", "=", classId)
    .executeTakeFirst();
  return row !== undefined;
}
