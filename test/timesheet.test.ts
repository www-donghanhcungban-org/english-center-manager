// Chấm công giáo viên và học phí "theo buổi" nối với điểm danh (T-018; F-006, F-002; hợp đồng §11).
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const NOW = new Date("2027-03-01T03:00:00Z"); // 10:00 giờ Việt Nam, 2027-03-01
const FEB = [
  "2027-02-01",
  "2027-02-03",
  "2027-02-05",
  "2027-02-08",
  "2027-02-10",
  "2027-02-12",
  "2027-02-15",
  "2027-02-17",
];
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let mgr: string;
let mgrB: string;
let branch: string;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);

async function userWithToken(role: string, token = mgr): Promise<{ id: string; token: string }> {
  const email = `${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = randomBytes(12).toString("base64url");
  const r = await post("/v1/users", { email, password, role }, token);
  expect(r.status).toBe(201);
  const l = await call(base, "POST", "/v1/login", { email, password });
  return { id: String(r.json.id), token: String(l.json.token) };
}

async function teacher(full_name: string): Promise<{ teacher: string; token: string }> {
  const u = await userWithToken("teacher");
  const t = await post("/v1/teachers", { full_name, user_id: u.id });
  return { teacher: String(t.json.id), token: u.token };
}

async function makeClass(
  className: string,
  rule: unknown,
  sessions: string[],
  teacherId?: string,
): Promise<string> {
  const r = await post("/v1/classes", {
    branch_id: branch,
    name: className,
    tuition_rule: rule,
    sessions,
    ...(teacherId ? { teacher_id: teacherId, teacher_from: "2027-01-01" } : {}),
  });
  expect(r.status).toBe(201);
  return String(r.json.id);
}

async function enroll(classId: string, full_name: string, start = "2027-01-01"): Promise<string> {
  const s = await post("/v1/students", { full_name, birth_date: "2000-01-01", branch_id: branch });
  expect(
    (await post("/v1/enrollments", { student_id: s.json.id, class_id: classId, start_date: start })).status,
  ).toBe(201);
  return String(s.json.id);
}

const mark = (classId: string, day: string, student: string, status: string, token = mgr) =>
  post(
    `/v1/classes/${classId}/sessions/${day}/attendance`,
    { marks: [{ student_id: student, status }] },
    token,
  );

async function invoiceAmount(student: string, period: string): Promise<number | undefined> {
  const r = await get(`/v1/invoices?student_id=${student}&period=${period}`);
  return (r.json.items as { amount_vnd: number }[])[0]?.amount_vnd;
}

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
  branch = String((await post("/v1/branches", { name: "Cơ sở 1" })).json.id);
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("học phí theo buổi nối với điểm danh (SPEC §S-003)", () => {
  it("8 buổi × 200.000: không điểm danh/có mặt/vắng không phép tính đủ; vắng có phép báo trước thì trừ buổi đó", async () => {
    const cls = await makeClass("Theo buổi", { type: "per_session", amount_vnd: 200_000 }, FEB);
    const none = await enroll(cls, "Không điểm danh");
    const present = await enroll(cls, "Có mặt");
    const excused = await enroll(cls, "Vắng có phép");
    const absent = await enroll(cls, "Vắng không phép");
    const twice = await enroll(cls, "Hai buổi có phép");
    expect((await mark(cls, FEB[0] as string, present, "present")).status).toBe(200);
    expect((await mark(cls, FEB[1] as string, excused, "excused_notice")).status).toBe(200);
    expect((await mark(cls, FEB[2] as string, absent, "absent")).status).toBe(200);
    expect((await mark(cls, FEB[3] as string, twice, "excused_notice")).status).toBe(200);
    expect((await mark(cls, FEB[4] as string, twice, "excused_notice")).status).toBe(200);
    expect((await post("/v1/invoices/generate", { period: "2027-02", class_id: cls })).json).toMatchObject({
      created: 5,
    });
    expect(await invoiceAmount(none, "2027-02")).toBe(1_600_000);
    expect(await invoiceAmount(present, "2027-02")).toBe(1_600_000);
    expect(await invoiceAmount(excused, "2027-02")).toBe(1_400_000);
    expect(await invoiceAmount(absent, "2027-02")).toBe(1_600_000);
    expect(await invoiceAmount(twice, "2027-02")).toBe(1_200_000);
  });

  it("điểm danh của học viên khác, của lớp khác hoặc của kỳ khác không ảnh hưởng phiếu", async () => {
    const cls = await makeClass("Theo buổi 2", { type: "per_session", amount_vnd: 100_000 }, [
      ...FEB,
      "2027-03-02",
    ]);
    const other = await makeClass("Lớp khác", { type: "per_session", amount_vnd: 100_000 }, FEB);
    const s = await enroll(cls, "An");
    const t = await enroll(cls, "Bình");
    await enroll(other, "An ở lớp khác");
    expect((await mark(cls, FEB[0] as string, t, "excused_notice")).status).toBe(200); // Bình nghỉ, An không
    await post("/v1/invoices/generate", { period: "2027-02", class_id: cls });
    expect(await invoiceAmount(s, "2027-02")).toBe(800_000);
    expect(await invoiceAmount(t, "2027-02")).toBe(700_000);
  });

  it("phiếu đã sinh không đổi khi điểm danh sửa sau đó; sinh lại bị bỏ qua", async () => {
    const cls = await makeClass("Theo buổi 3", { type: "per_session", amount_vnd: 200_000 }, FEB);
    const s = await enroll(cls, "Cố định");
    await post("/v1/invoices/generate", { period: "2027-02", class_id: cls });
    expect(await invoiceAmount(s, "2027-02")).toBe(1_600_000);
    await mark(cls, FEB[0] as string, s, "excused_notice");
    expect((await post("/v1/invoices/generate", { period: "2027-02", class_id: cls })).json).toMatchObject({
      created: 0,
      skipped: 1,
    });
    expect(await invoiceAmount(s, "2027-02")).toBe(1_600_000);
  });

  it("luật theo tháng không đổi theo điểm danh", async () => {
    const cls = await makeClass("Theo tháng", { type: "monthly", amount_vnd: 1_000_000 }, FEB);
    const s = await enroll(cls, "Học tháng");
    await mark(cls, FEB[0] as string, s, "excused_notice");
    await post("/v1/invoices/generate", { period: "2027-02", class_id: cls });
    expect(await invoiceAmount(s, "2027-02")).toBe(1_000_000);
  });
});

describe("xác nhận buổi đã dạy", () => {
  let cls: string;
  let t1: { teacher: string; token: string };
  let t2: { teacher: string; token: string };
  let s1: string;

  beforeAll(async () => {
    t1 = await teacher("Cô Lan");
    t2 = await teacher("Thầy Hùng");
    cls = await makeClass(
      "Có giáo viên",
      { type: "monthly", amount_vnd: 1 },
      ["2027-02-20", "2027-02-21", "2027-02-22", "2027-02-23", "2027-02-24", "2027-03-05"],
      t1.teacher,
    );
    s1 = await enroll(cls, "Em A");
  });

  const confirm = (day: string, body: unknown = {}, token = mgr) =>
    post(`/v1/classes/${cls}/sessions/${day}/confirm`, body, token);
  const unconfirm = (day: string, token = mgr) =>
    post(`/v1/classes/${cls}/sessions/${day}/unconfirm`, {}, token);

  it("điều kiện: có buổi, không ở tương lai, đã điểm danh; id/ngày lạ 404", async () => {
    expect((await confirm("2027-02-20")).status).toBe(409); // chưa điểm danh: không có bằng chứng buổi diễn ra
    await mark(cls, "2027-03-05", s1, "present").then((r) => expect(r.status).toBe(409)); // tương lai: điểm danh cũng không được
    expect((await confirm("2027-03-05")).status).toBe(409);
    expect((await confirm("2027-02-19")).status).toBe(404); // không có buổi
    expect((await confirm("2027-13-01")).status).toBe(404);
    expect((await post("/v1/classes/khong-co/sessions/2027-02-20/confirm", {})).status).toBe(404);
    expect((await confirm("2027-02-20", { teacher_id: "abc" })).status).toBe(422);
  });

  it("phân quyền: chỉ quản lý; không token 401", async () => {
    await mark(cls, "2027-02-21", s1, "present");
    const acct = await userWithToken("accountant");
    for (const t of [acct.token, t1.token]) {
      expect((await confirm("2027-02-21", {}, t)).status).toBe(403);
      expect((await unconfirm("2027-02-21", t)).status).toBe(403);
    }
    expect((await call(base, "POST", `/v1/classes/${cls}/sessions/2027-02-21/confirm`, {})).status).toBe(401);
    expect((await confirm("2027-02-21", {}, mgrB)).status).toBe(404);
  });

  it("mặc định theo người được phân công; lũy đẳng; đổi người phải bỏ xác nhận trước", async () => {
    await mark(cls, "2027-02-21", s1, "present");
    expect((await confirm("2027-02-21")).json).toMatchObject({ teacher_id: t1.teacher }); // mặc định: người được phân công
    await mark(cls, "2027-02-22", s1, "present");
    const r = await confirm("2027-02-22");
    expect(r).toMatchObject({
      status: 200,
      json: { class_id: cls, session_date: "2027-02-22", teacher_id: t1.teacher, teacher_name: "Cô Lan" },
    });
    expect((await confirm("2027-02-22")).status).toBe(200); // cùng người: lũy đẳng
    expect((await confirm("2027-02-22", { teacher_id: t1.teacher })).status).toBe(200);
    expect((await confirm("2027-02-22", { teacher_id: t2.teacher })).status).toBe(409);
    expect((await unconfirm("2027-02-22")).json).toEqual({ status: "unconfirmed" });
    expect((await unconfirm("2027-02-22")).status).toBe(404);
    expect((await confirm("2027-02-22", { teacher_id: t2.teacher })).json).toMatchObject({
      teacher_id: t2.teacher,
      teacher_name: "Thầy Hùng",
    }); // dạy thay
  });

  it("giáo viên không hợp lệ → 422: lạ, đã thôi, hoặc không xác định được người dạy mặc định", async () => {
    await mark(cls, "2027-02-23", s1, "present");
    expect((await confirm("2027-02-23", { teacher_id: "00000000-0000-4000-8000-000000000000" })).status).toBe(
      422,
    );
    await db.updateTable("teachers").set({ active: false }).where("id", "=", t2.teacher).execute();
    expect((await confirm("2027-02-23", { teacher_id: t2.teacher })).status).toBe(422);
    await db.updateTable("teachers").set({ active: true }).where("id", "=", t2.teacher).execute();
    // hai người cùng được phân công vào ngày đó → phải chỉ rõ
    await db
      .insertInto("class_assignments")
      .values({
        tenant_id: a.id,
        class_id: cls,
        teacher_id: t2.teacher,
        from_date: "2027-02-23",
        to_date: "2027-02-23",
      })
      .execute();
    expect((await confirm("2027-02-23")).status).toBe(422);
    expect((await confirm("2027-02-23", { teacher_id: t1.teacher })).status).toBe(200);
    // lớp không có ai được phân công vào ngày đó
    const empty = await makeClass("Chưa có GV", { type: "monthly", amount_vnd: 1 }, ["2027-02-20"]);
    const e = await enroll(empty, "Em B");
    await mark(empty, "2027-02-20", e, "present");
    expect((await post(`/v1/classes/${empty}/sessions/2027-02-20/confirm`, {})).status).toBe(422);
  });

  it("hàng chờ: buổi đã qua, đã điểm danh, chưa xác nhận — kèm gợi ý người dạy; chỉ quản lý", async () => {
    await mark(cls, "2027-02-24", s1, "present");
    const r = await get("/v1/timesheet/pending?from=2027-02-01&to=2027-03-31");
    expect(r.status).toBe(200);
    const items = (
      r.json.items as {
        class_id: string;
        session_date: string;
        marked: number;
        teachers: { teacher_id: string }[];
      }[]
    ).filter((x) => x.class_id === cls);
    expect(items.map((x) => x.session_date)).toEqual(["2027-02-24"]); // 21/22/23 đã xác nhận; 20 chưa điểm danh; 05/03 ở tương lai
    expect(items[0]).toMatchObject({ marked: 1 });
    expect(items[0]?.teachers.map((t) => t.teacher_id)).toEqual([t1.teacher]);
    expect((await get("/v1/timesheet/pending", t1.token)).status).toBe(403);
    expect((await get("/v1/timesheet/pending?from=2027-03-02&to=2027-02-01")).status).toBe(422);
    expect((await get("/v1/timesheet/pending?from=2026-01-01&to=2027-03-01")).status).toBe(422);
    expect((await get("/v1/timesheet/pending", mgrB)).json.items).toEqual([]);
  });

  it("bảng công: gom theo giáo viên; giáo viên chỉ xem của mình; lọc theo giáo viên; kiểm khoảng ngày", async () => {
    const all = await get("/v1/timesheet?from=2027-02-01&to=2027-02-28");
    expect(all.status).toBe(200);
    const sheets = (
      all.json.items as {
        teacher_id: string;
        teacher_name: string;
        count: number;
        sessions: { class_id: string; session_date: string }[];
      }[]
    ).filter((x) => x.sessions.some((s) => s.class_id === cls));
    expect(sheets.map((s) => [s.teacher_name, s.count])).toEqual([
      ["Cô Lan", 2], // 21 (mặc định) + 23 (chỉ rõ)
      ["Thầy Hùng", 1], // 22 dạy thay
    ]);
    const mine = await get("/v1/timesheet?from=2027-02-01&to=2027-02-28", t1.token);
    expect((mine.json.items as { teacher_name: string }[]).map((x) => x.teacher_name)).toEqual(["Cô Lan"]);
    const own2 = await get(`/v1/timesheet?from=2027-02-01&to=2027-02-28&teacher_id=${t2.teacher}`, t1.token); // xin công người khác: vẫn chỉ của mình → rỗng
    expect(own2.json.items).toEqual([]);
    const filtered = await get(`/v1/timesheet?from=2027-02-01&to=2027-02-28&teacher_id=${t2.teacher}`);
    expect((filtered.json.items as { teacher_name: string }[]).map((x) => x.teacher_name)).toEqual([
      "Thầy Hùng",
    ]);
    expect(
      (await get("/v1/timesheet?from=2027-02-01&to=2027-02-28", (await userWithToken("accountant")).token))
        .status,
    ).toBe(403);
    expect(
      (await get("/v1/timesheet?from=2027-02-01&to=2027-02-28", (await userWithToken("parent")).token))
        .status,
    ).toBe(403);
    for (const q of [
      "from=2027-03-02&to=2027-02-01",
      "from=2026-01-01&to=2027-03-01",
      "from=hom-qua",
      "teacher_id=abc",
    ]) {
      expect((await get(`/v1/timesheet?${q}`)).status, q).toBe(422);
    }
    expect((await get("/v1/timesheet?from=2027-02-01&to=2027-02-28", mgrB)).json.items).toEqual([]);
  });
});
