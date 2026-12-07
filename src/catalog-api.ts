// API danh mục (F-001, hợp đồng docs/api/API-CONTRACT-thu-hoc-phi.md §3): chi nhánh, giáo viên, lớp, học viên, phụ huynh, ghi danh,
// nhập CSV học viên. Ghi: chỉ quản lý (403 cho vai khác). Đọc: lọc theo quan hệ của người gọi (src/authz.ts) — ngoài phạm vi = 404.
import { sql } from "kysely";
import { requireRole, visibleClasses, visibleStudents } from "./authz.ts";
import { activateStudent, ConsentError } from "./consent.ts";
import { CsvError, parseCsv } from "./csv.ts";
import { type Db, UUID_RE, withTenant } from "./db.ts";
import { type ApiResult, type AuthedHandler, HttpError, readJson } from "./http.ts";
import { hasControlChars } from "./text.ts";

type Result = ApiResult;
type Handler = AuthedHandler;

export const MAX_IMPORT_BYTES = 1024 * 1024;
export const MAX_IMPORT_ROWS = 2000;
const MAX_SESSIONS = 400;

const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

function str(v: unknown, max: number): string {
  if (typeof v !== "string") throw invalid();
  const t = v.trim();
  if (t.length < 1 || t.length > max || hasControlChars(t)) throw invalid();
  return t;
}

function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  // Năm < 1900 bị từ chối: JS nhận năm 0000 nhưng Postgres thì không (lỗi 500 thay vì 422).
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= "1900-01-01";
}

function day(v: unknown): string {
  if (!isDay(v)) throw invalid();
  return v;
}

function uuid(v: unknown): string {
  if (typeof v !== "string" || !UUID_RE.test(v)) throw invalid();
  return v;
}

function money(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw invalid();
  return v;
}

export function parseTuitionRule(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw invalid();
  const r = v as Record<string, unknown>;
  switch (r.type) {
    case "monthly":
    case "per_session":
      return { type: r.type, amount_vnd: money(r.amount_vnd) };
    case "course": {
      const months = r.months;
      if (typeof months !== "number" || !Number.isSafeInteger(months) || months < 1 || months > 120)
        throw invalid();
      return { type: "course", total_vnd: money(r.total_vnd), months };
    }
    default:
      throw invalid();
  }
}

function pathId(id: string): string {
  if (!UUID_RE.test(id)) throw notFound();
  return id;
}

function guard<T>(fn: () => Promise<T>): Promise<T> {
  return fn().catch((err: unknown) => {
    if (err instanceof ConsentError) {
      throw new HttpError(
        err.code === "invalid_input" ? 422 : 409,
        err.code === "invalid_input" ? "invalid_input" : "invalid_state",
      );
    }
    throw err;
  });
}

// Lỗi ràng buộc Postgres → mã HTTP: trùng (23505) → 409; khoá ngoại (23503) → 404 (đối tượng được tham chiếu không thuộc trung tâm).
function mapDbError(err: unknown): never {
  const code = (err as { code?: string }).code;
  if (code === "23505") throw new HttpError(409, "conflict");
  if (code === "23503") throw notFound();
  throw err;
}

// `users` không cấp cho `app_rw` (đăng nhập chạy bằng vai chủ bảng) — tra bằng kết nối thường, luôn kèm tenant_id.
async function userOf(db: Db, tenantId: string, userId: string) {
  return db
    .selectFrom("users")
    .select(["email", "role"])
    .where("id", "=", userId)
    .where("tenant_id", "=", tenantId)
    .executeTakeFirst();
}

const postBranch: Handler = async ({ db }, req, who) => {
  requireRole(who, "manager");
  const name = str((await readJson(req)).name, 200);
  const row = await withTenant(db, who.tenantId, (tx) =>
    tx.insertInto("branches").values({ name }).returning("id").executeTakeFirstOrThrow(),
  );
  return [201, { id: row.id }];
};

const listBranches: Handler = async ({ db }, _req, who) => {
  const items = await withTenant(db, who.tenantId, (tx) =>
    tx.selectFrom("branches").select(["id", "name", "active"]).orderBy("name").limit(1000).execute(),
  );
  return [200, { items }];
};

const postTeacher: Handler = async ({ db }, req, who) => {
  requireRole(who, "manager");
  const body = await readJson(req);
  const fullName = str(body.full_name, 200);
  const userId = body.user_id === undefined ? null : uuid(body.user_id);
  try {
    if (userId) {
      const u = await userOf(db, who.tenantId, userId);
      if (u?.role !== "teacher") throw invalid();
    }
    const row = await withTenant(db, who.tenantId, (tx) =>
      tx
        .insertInto("teachers")
        .values({ full_name: fullName, user_id: userId })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    return [201, { id: row.id }];
  } catch (err) {
    return mapDbError(err);
  }
};

const listTeachers: Handler = async ({ db }, _req, who) => {
  requireRole(who, "manager", "accountant");
  const items = await withTenant(db, who.tenantId, (tx) =>
    tx
      .selectFrom("teachers")
      .select(["id", "full_name", "active"])
      .orderBy("full_name")
      .limit(1000)
      .execute(),
  );
  return [200, { items }];
};

const postClass: Handler = async ({ db, today }, req, who) => {
  requireRole(who, "manager");
  const body = await readJson(req);
  const name = str(body.name, 200);
  const branchId = uuid(body.branch_id);
  const rule = parseTuitionRule(body.tuition_rule);
  const sessionsIn = body.sessions ?? [];
  if (!Array.isArray(sessionsIn) || sessionsIn.length > MAX_SESSIONS) throw invalid();
  const sessions = [...new Set(sessionsIn.map(day))].sort();
  const teacherId = body.teacher_id === undefined || body.teacher_id === null ? null : uuid(body.teacher_id);
  const from = body.teacher_from === undefined ? (sessions[0] ?? today()) : day(body.teacher_from);
  try {
    const row = await withTenant(db, who.tenantId, async (tx) => {
      const c = await tx
        .insertInto("classes")
        .values({ branch_id: branchId, name, tuition_rule: JSON.stringify(rule) })
        .returning("id")
        .executeTakeFirstOrThrow();
      if (sessions.length > 0) {
        await tx
          .insertInto("class_sessions")
          .values(sessions.map((d) => ({ class_id: c.id, session_date: d })))
          .execute();
      }
      if (teacherId) {
        await tx
          .insertInto("class_assignments")
          .values({ class_id: c.id, teacher_id: teacherId, from_date: from })
          .execute();
      }
      return c;
    });
    return [201, { id: row.id }];
  } catch (err) {
    return mapDbError(err);
  }
};

const classColumns = [
  "classes.id",
  "classes.branch_id",
  "classes.name",
  "classes.tuition_rule",
  "classes.active",
] as const;

const listClasses: Handler = async ({ db, today }, _req, who) => {
  const items = await withTenant(db, who.tenantId, (tx) =>
    visibleClasses(tx, who, today()).select(classColumns).orderBy("classes.name").limit(1000).execute(),
  );
  return [200, { items }];
};

const getClass: Handler = async ({ db, today }, _req, who, id) => {
  const found = await withTenant(db, who.tenantId, async (tx) => {
    const c = await visibleClasses(tx, who, today())
      .select(classColumns)
      .where("classes.id", "=", pathId(id))
      .executeTakeFirst();
    if (!c) return null;
    const sessions = await tx
      .selectFrom("class_sessions")
      .select("session_date")
      .where("class_id", "=", c.id)
      .orderBy("session_date")
      .execute();
    return { ...c, sessions: sessions.map((s) => s.session_date) };
  });
  if (!found) throw notFound();
  return [200, found];
};

const studentColumns = [
  "students.id",
  "students.full_name",
  "students.birth_date",
  "students.branch_id",
  "students.status",
] as const;

const listStudents: Handler = async ({ db, today }, _req, who) => {
  const items = await withTenant(db, who.tenantId, (tx) =>
    visibleStudents(tx, who, today())
      .select(studentColumns)
      .orderBy("students.full_name")
      .orderBy("students.id")
      .limit(1000)
      .execute(),
  );
  return [200, { items }];
};

const getStudent: Handler = async ({ db, today }, _req, who, id) => {
  const s = await withTenant(db, who.tenantId, (tx) =>
    visibleStudents(tx, who, today())
      .select(studentColumns)
      .where("students.id", "=", pathId(id))
      .executeTakeFirst(),
  );
  if (!s) throw notFound();
  return [200, s];
};

function birthDate(v: unknown, today: string): string {
  const d = day(v);
  if (d > today || d < "1900-01-02") throw invalid();
  return d;
}

const postStudent: Handler = async ({ db, today }, req, who) => {
  requireRole(who, "manager");
  const body = await readJson(req);
  const fullName = str(body.full_name, 200);
  const branchId = uuid(body.branch_id);
  const t = today();
  const birth = birthDate(body.birth_date, t);
  try {
    return await guard(async () => {
      const out = await withTenant(db, who.tenantId, async (tx) => {
        const s = await tx
          .insertInto("students")
          .values({ branch_id: branchId, full_name: fullName, birth_date: birth })
          .returning("id")
          .executeTakeFirstOrThrow();
        // Người đủ 16 tuổi kích hoạt ngay; dưới 16 chờ người đại diện liên kết (IND-EDU-001).
        let status: "active" | "pending" = "active";
        try {
          await activateStudent(tx, s.id, t);
        } catch (err) {
          if (!(err instanceof ConsentError && err.code === "guardian_required")) throw err;
          status = "pending";
        }
        return { id: s.id, status };
      });
      return [201, out] as Result;
    });
  } catch (err) {
    return mapDbError(err);
  }
};

const postGuardian: Handler = async ({ db, today }, req, who, id) => {
  requireRole(who, "manager");
  const studentId = pathId(id);
  const body = await readJson(req);
  const userId = uuid(body.user_id);
  const name = body.full_name === undefined ? undefined : str(body.full_name, 200);
  const user = await userOf(db, who.tenantId, userId);
  if (user?.role !== "parent") throw invalid();
  try {
    return await guard(async () => {
      const out = await withTenant(db, who.tenantId, async (tx) => {
        const st = await tx
          .selectFrom("students")
          .select("id")
          .where("id", "=", studentId)
          .executeTakeFirst();
        if (!st) throw notFound();
        const existing = await tx
          .selectFrom("guardians")
          .select("id")
          .where("user_id", "=", userId)
          .executeTakeFirst();
        const guardianId =
          existing?.id ??
          (
            await tx
              .insertInto("guardians")
              .values({ user_id: userId, full_name: (name ?? user.email).slice(0, 200) })
              .returning("id")
              .executeTakeFirstOrThrow()
          ).id;
        await tx
          .insertInto("student_guardians")
          .values({ student_id: studentId, guardian_id: guardianId })
          .onConflict((oc) => oc.columns(["student_id", "guardian_id"]).doNothing())
          .execute();
        const s = await tx
          .selectFrom("students")
          .select("status")
          .where("id", "=", studentId)
          .executeTakeFirstOrThrow();
        if (s.status === "pending") await activateStudent(tx, studentId, today());
        return { guardian_id: guardianId };
      });
      return [201, out] as Result;
    });
  } catch (err) {
    return mapDbError(err);
  }
};

const postEnrollment: Handler = async ({ db }, req, who) => {
  requireRole(who, "manager");
  const body = await readJson(req);
  const studentId = uuid(body.student_id);
  const classId = uuid(body.class_id);
  const start = day(body.start_date);
  try {
    const out = await withTenant(db, who.tenantId, async (tx) => {
      const s = await tx
        .selectFrom("students")
        .select("status")
        .where("id", "=", studentId)
        .executeTakeFirst();
      const c = await tx.selectFrom("classes").select("active").where("id", "=", classId).executeTakeFirst();
      if (!s || !c) throw notFound();
      if (s.status !== "active" || !c.active) throw new HttpError(409, "invalid_state");
      return tx
        .insertInto("enrollments")
        .values({ student_id: studentId, class_id: classId, start_date: start })
        .returning("id")
        .executeTakeFirstOrThrow();
    });
    return [201, { id: out.id }];
  } catch (err) {
    return mapDbError(err);
  }
};

// Kết thúc ghi danh (AUD-CODE-002): trước đây không có đường nào đặt end_date/inactive — học viên nghỉ vẫn bị sinh
// phiếu mỗi kỳ. end_date >= start_date đã có CHECK ở DB (migrations/0006); kiểm lại ở đây để trả 422 thay vì lỗi
// ràng buộc 23514 không map được. Không tự đổi students.status: một học viên có thể ghi danh nhiều lớp.
const postEndEnrollment: Handler = async ({ db }, req, who, id) => {
  requireRole(who, "manager");
  const enrollmentId = pathId(id);
  const body = await readJson(req);
  const end = day(body.end_date);
  try {
    const out = await withTenant(db, who.tenantId, async (tx) => {
      const e = await tx
        .selectFrom("enrollments")
        .select(["start_date", "end_date"])
        .where("id", "=", enrollmentId)
        .executeTakeFirst();
      if (!e) throw notFound();
      if (end < e.start_date) throw invalid();
      if (e.end_date !== null) throw new HttpError(409, "invalid_state");
      return tx
        .updateTable("enrollments")
        .set({ end_date: end })
        .where("id", "=", enrollmentId)
        .returning("id")
        .executeTakeFirstOrThrow();
    });
    return [200, { id: out.id, end_date: end }];
  } catch (err) {
    return mapDbError(err);
  }
};

const getMe: Handler = async (_ctx, _req, who) => [
  200,
  { user_id: who.userId, tenant_id: who.tenantId, role: who.role },
];

export interface ImportRowError {
  row: number; // số dòng trong tệp (dòng 1 là tiêu đề)
  field: string;
  error: string;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

// Nhập CSV `full_name,birth_date[,branch]`: kiểm từng dòng; dòng hợp lệ được tạo, dòng lỗi được báo (không dừng cả tệp).
// `dry_run`: chỉ kiểm. `branch_id` là chi nhánh mặc định cho dòng không ghi cột `branch` (tên chi nhánh, không phân biệt hoa/thường).
const importStudents: Handler = async ({ db, today }, req, who) => {
  requireRole(who, "manager");
  const body = await readJson(req, MAX_IMPORT_BYTES);
  if (typeof body.csv !== "string") throw invalid();
  const dryRun = body.dry_run === true;
  const defaultBranch = body.branch_id === undefined ? null : uuid(body.branch_id);
  let table: string[][];
  try {
    table = parseCsv(body.csv);
  } catch (err) {
    if (err instanceof CsvError) throw new HttpError(422, "invalid_csv");
    throw err;
  }
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (n: string) => header.indexOf(n);
  if (col("full_name") < 0 || col("birth_date") < 0 || header.length !== new Set(header).size)
    throw new HttpError(422, "invalid_csv");
  if (table.length - 1 > MAX_IMPORT_ROWS) throw new HttpError(422, "too_many_rows");
  const t = today();
  const result = await withTenant(db, who.tenantId, async (tx) => {
    // Hai lần nhập song song của cùng trung tâm phải nối đuôi nhau: nếu không, cả hai cùng đọc danh sách "đã có" lúc đầu
    // và cùng tạo bản trùng. Khoá theo trung tâm, tự nhả khi transaction kết thúc.
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`import-students:${who.tenantId}`}))`.execute(tx);
    const branches = await tx.selectFrom("branches").select(["id", "name"]).execute();
    const byName = new Map(branches.map((b) => [norm(b.name), b.id]));
    const known = new Set(branches.map((b) => b.id));
    const existing = await tx
      .selectFrom("students")
      .select(["full_name", "birth_date", "branch_id"])
      .execute();
    const seen = new Set(existing.map((s) => `${norm(s.full_name)}|${s.birth_date}|${s.branch_id}`));
    const errors: ImportRowError[] = [];
    let created = 0;
    for (let i = 1; i < table.length; i++) {
      const cells = table[i] as string[];
      const rowNo = i + 1;
      const fail = (field: string, error: string) => errors.push({ row: rowNo, field, error });
      if (cells.length !== header.length) {
        fail("row", "wrong_column_count");
        continue;
      }
      const get = (n: string) => (col(n) >= 0 ? (cells[col(n)] ?? "").trim() : "");
      const fullName = get("full_name");
      if (fullName.length < 1) {
        fail("full_name", "required");
        continue;
      }
      if (hasControlChars(fullName)) {
        fail("full_name", "invalid_char");
        continue;
      }
      if (fullName.length > 200) {
        fail("full_name", "too_long");
        continue;
      }
      const birth = get("birth_date");
      if (!isDay(birth)) {
        fail("birth_date", "invalid_date");
        continue;
      }
      if (birth > t || birth < "1900-01-02") {
        fail("birth_date", "out_of_range");
        continue;
      }
      const branchName = get("branch");
      const branchId = branchName ? byName.get(norm(branchName)) : defaultBranch;
      if (!branchId || !known.has(branchId)) {
        fail("branch", branchName || defaultBranch ? "unknown_branch" : "required");
        continue;
      }
      const key = `${norm(fullName)}|${birth}|${branchId}`;
      if (seen.has(key)) {
        fail("row", "duplicate");
        continue;
      }
      seen.add(key);
      created += 1;
      if (dryRun) continue;
      const s = await tx
        .insertInto("students")
        .values({ branch_id: branchId, full_name: fullName, birth_date: birth })
        .returning("id")
        .executeTakeFirstOrThrow();
      try {
        await activateStudent(tx, s.id, t);
      } catch (err) {
        if (!(err instanceof ConsentError && err.code === "guardian_required")) throw err;
      }
    }
    return { created, errors };
  });
  return [200, { dry_run: dryRun, ...result }];
};

export function catalogRoute(method: string, path: string): [Handler, string] | null {
  const table: [string, RegExp, Handler][] = [
    ["GET", /^\/v1\/me$/, getMe],
    ["GET", /^\/v1\/branches$/, listBranches],
    ["POST", /^\/v1\/branches$/, postBranch],
    ["GET", /^\/v1\/teachers$/, listTeachers],
    ["POST", /^\/v1\/teachers$/, postTeacher],
    ["GET", /^\/v1\/classes$/, listClasses],
    ["POST", /^\/v1\/classes$/, postClass],
    ["GET", /^\/v1\/classes\/([^/]+)$/, getClass],
    ["GET", /^\/v1\/students$/, listStudents],
    ["POST", /^\/v1\/students$/, postStudent],
    ["POST", /^\/v1\/students\/import$/, importStudents],
    ["GET", /^\/v1\/students\/([^/]+)$/, getStudent],
    ["POST", /^\/v1\/students\/([^/]+)\/guardians$/, postGuardian],
    ["POST", /^\/v1\/enrollments$/, postEnrollment],
    ["POST", /^\/v1\/enrollments\/([^/]+)\/end$/, postEndEnrollment],
  ];
  for (const [m, re, h] of table) {
    const hit = m === method ? re.exec(path) : null;
    if (hit) return [h, hit[1] ?? ""];
  }
  return null;
}
