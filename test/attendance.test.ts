// Điểm danh theo buổi (T-017; F-006; hợp đồng §9): phạm vi giáo viên theo ngày phân công, danh sách theo ghi danh hiệu lực, không điểm
// danh tương lai, ghi toàn-bộ-hoặc-không, gửi lại không đổi gì, thêm ngày học idempotent.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const NOW = new Date("2027-03-01T03:00:00Z"); // 10:00 giờ Việt Nam, 2027-03-01
const PAST = "2027-02-01";
const PAST2 = "2027-02-22";
const TODAY = "2027-03-01";
const FUTURE = "2027-03-08";
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let mgr: string;
let mgrB: string;
let branch: string;
let cls: string;
let An: string;
let Binh: string;
let Chi: string;
let tAssigned: { token: string; teacher: string };
let tOther: { token: string };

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

async function student(full_name: string, start: string, end?: string): Promise<string> {
  const s = await post("/v1/students", { full_name, birth_date: "2000-01-01", branch_id: branch });
  const e = await post("/v1/enrollments", { student_id: s.json.id, class_id: cls, start_date: start });
  expect(e.status).toBe(201);
  if (end) {
    // ghi danh kết thúc: tạo trực tiếp qua DB vì hợp đồng không có API đóng ghi danh
    await db.updateTable("enrollments").set({ end_date: end }).where("id", "=", String(e.json.id)).execute();
  }
  return String(s.json.id);
}

const sessionPath = (day: string, classId = cls) => `/v1/classes/${classId}/sessions/${day}`;
const mark = (marks: unknown, day = TODAY, token = mgr) =>
  post(`${sessionPath(day)}/attendance`, { marks }, token);
const rosterNames = (r: { json: Record<string, unknown> }) =>
  (r.json.roster as { full_name: string }[]).map((x) => x.full_name);

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
  branch = String((await post("/v1/branches", { name: "Cơ sở 1" })).json.id);
  const u1 = await userWithToken("teacher");
  const t1 = await post("/v1/teachers", { full_name: "Cô Lan", user_id: u1.id });
  const u2 = await userWithToken("teacher");
  await post("/v1/teachers", { full_name: "Thầy Hùng", user_id: u2.id });
  tAssigned = { token: u1.token, teacher: String(t1.json.id) };
  tOther = { token: u2.token };
  cls = String(
    (
      await post("/v1/classes", {
        branch_id: branch,
        name: "Lớp A",
        tuition_rule: { type: "per_session", amount_vnd: 200_000 },
        sessions: [PAST, PAST2, TODAY, FUTURE],
        teacher_id: t1.json.id,
        teacher_from: PAST2, // cô Lan được phân công từ 2027-02-22 — KHÔNG gồm buổi 2027-02-01
      })
    ).json.id,
  );
  An = await student("An", "2027-01-01");
  Binh = await student("Bình", "2027-02-15"); // vào học sau buổi 2027-02-01
  Chi = await student("Chi", "2027-01-01", "2027-02-10"); // thôi học trước buổi 2027-02-22
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("danh sách buổi học", () => {
  it("chỉ gồm học viên có ghi danh hiệu lực vào ngày của buổi", async () => {
    expect(rosterNames(await get(sessionPath(PAST)))).toEqual(["An", "Chi"]);
    expect(rosterNames(await get(sessionPath(PAST2)))).toEqual(["An", "Bình"]);
    expect(rosterNames(await get(sessionPath(TODAY)))).toEqual(["An", "Bình"]);
    const r = await get(sessionPath(TODAY));
    expect(r.json).toMatchObject({ class_id: cls, class_name: "Lớp A", session_date: TODAY, editable: true });
    expect((r.json.roster as { status: unknown }[]).map((x) => x.status)).toEqual([null, null]);
  });

  it("buổi tương lai: xem được, editable=false", async () => {
    expect((await get(sessionPath(FUTURE))).json.editable).toBe(false);
  });

  it("ngày không có buổi, id lạ, ngày sai định dạng → 404", async () => {
    expect((await get(sessionPath("2027-03-02"))).status).toBe(404);
    expect((await get(sessionPath(TODAY, "00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect((await get(sessionPath("2027-13-01"))).status).toBe(404);
    expect((await get(sessionPath("abc"))).status).toBe(404);
    expect((await get(`/v1/classes/khong-phai-uuid/sessions/${TODAY}`)).status).toBe(404);
  });
});

describe("phân quyền", () => {
  it("không token 401; kế toán và phụ huynh 403; giáo viên chưa được phân công 404", async () => {
    expect((await call(base, "GET", sessionPath(TODAY))).status).toBe(401);
    const acct = await userWithToken("accountant");
    const parent = await userWithToken("parent");
    for (const t of [acct.token, parent.token]) {
      expect((await get(sessionPath(TODAY), t)).status).toBe(403);
      expect((await mark([{ student_id: An, status: "present" }], TODAY, t)).status).toBe(403);
      expect((await get("/v1/sessions", t)).status).toBe(403);
    }
    expect((await get(sessionPath(TODAY), tOther.token)).status).toBe(404);
    expect((await mark([{ student_id: An, status: "present" }], TODAY, tOther.token)).status).toBe(404);
  });

  it("giáo viên chỉ thấy buổi từ ngày được phân công (buổi trước đó 404)", async () => {
    expect((await get(sessionPath(PAST), tAssigned.token)).status).toBe(404);
    expect((await mark([{ student_id: An, status: "present" }], PAST, tAssigned.token)).status).toBe(404);
    expect((await get(sessionPath(PAST2), tAssigned.token)).status).toBe(200);
  });

  it("trung tâm khác: 404, không ghi được", async () => {
    expect((await get(sessionPath(TODAY), mgrB)).status).toBe(404);
    expect((await mark([{ student_id: An, status: "present" }], TODAY, mgrB)).status).toBe(404);
    expect((await post(`/v1/classes/${cls}/sessions`, { dates: ["2027-04-01"] }, mgrB)).status).toBe(404);
  });
});

describe("ghi điểm danh", () => {
  it("giáo viên được phân công điểm danh; sổ phản ánh đủ ba trạng thái; xem lại ở phiên khác", async () => {
    const r = await mark(
      [
        { student_id: An, status: "present" },
        { student_id: Binh, status: "excused_notice" },
      ],
      TODAY,
      tAssigned.token,
    );
    expect(r.status).toBe(200);
    expect(
      (r.json.roster as { full_name: string; status: string }[]).map((x) => [x.full_name, x.status]),
    ).toEqual([
      ["An", "present"],
      ["Bình", "excused_notice"],
    ]);
    const again = await get(sessionPath(TODAY)); // quản lý đọc lại
    expect((again.json.roster as { status: string }[]).map((x) => x.status)).toEqual([
      "present",
      "excused_notice",
    ]);
    const mark3 = await mark([{ student_id: Binh, status: "absent" }]);
    expect(mark3.status).toBe(200);
    expect((mark3.json.roster as { status: string }[]).map((x) => x.status)).toEqual(["present", "absent"]);
  });

  it("gửi lại y nguyên không đổi người/giờ ghi; đổi trạng thái thì cập nhật", async () => {
    const row = () =>
      db
        .selectFrom("attendance")
        .select(["status", "marked_by", "marked_at"])
        .where("class_id", "=", cls)
        .where("session_date", "=", TODAY)
        .where("student_id", "=", An)
        .executeTakeFirstOrThrow();
    const before = await row();
    await mark([{ student_id: An, status: "present" }], TODAY, tAssigned.token); // đã present: không đổi
    const same = await row();
    expect(same.marked_at.getTime()).toBe(before.marked_at.getTime());
    expect(same.marked_by).toBe(before.marked_by);
    await mark([{ student_id: An, status: "absent" }]); // quản lý sửa
    const after = await row();
    expect(after.status).toBe("absent");
    expect(after.marked_by).not.toBe(before.marked_by);
    expect(after.marked_at.getTime()).toBeGreaterThanOrEqual(before.marked_at.getTime());
    await mark([{ student_id: An, status: "present" }]); // khôi phục cho các test sau
  });

  it("không điểm danh buổi tương lai (409 invalid_state) và không ghi gì", async () => {
    const r = await mark([{ student_id: An, status: "present" }], FUTURE);
    expect(r).toMatchObject({ status: 409, json: { error: "invalid_state" } });
    const rows = await db
      .selectFrom("attendance")
      .select("student_id")
      .where("session_date", "=", FUTURE)
      .execute();
    expect(rows).toEqual([]);
  });

  it("đầu vào sai → 422 và cả lô không ghi (học viên ngoài danh sách, trùng, trạng thái lạ, rỗng, quá dài)", async () => {
    const before = (await db.selectFrom("attendance").select("student_id").execute()).length;
    const stranger = "00000000-0000-4000-8000-000000000001";
    const cases: unknown[] = [
      [{ student_id: Chi, status: "present" }], // Chi đã thôi học vào ngày TODAY
      [{ student_id: stranger, status: "present" }],
      [
        { student_id: An, status: "present" },
        { student_id: An, status: "absent" },
      ],
      [{ student_id: An, status: "late" }],
      [{ student_id: An }],
      [{ student_id: "khong-phai-uuid", status: "present" }],
      [],
      "present",
      Array.from({ length: 201 }, () => ({ student_id: An, status: "present" })),
      [
        { student_id: An, status: "absent" },
        { student_id: stranger, status: "present" }, // một dòng xấu làm hỏng cả lô: An không được đổi
      ],
    ];
    for (const c of cases) {
      const r = await mark(c);
      expect(r.status, JSON.stringify(c).slice(0, 80)).toBe(422);
    }
    expect((await db.selectFrom("attendance").select("student_id").execute()).length).toBe(before);
    const an = await db
      .selectFrom("attendance")
      .select("status")
      .where("student_id", "=", An)
      .where("session_date", "=", TODAY)
      .executeTakeFirstOrThrow();
    expect(an.status).toBe("present");
    expect((await post(`${sessionPath(TODAY)}/attendance`, {})).status).toBe(422);
  });
});

describe("danh sách buổi trong khoảng ngày", () => {
  it("quản lý thấy mọi buổi kèm sĩ số và số em đã điểm danh; mặc định là hôm nay", async () => {
    const r = await get(`/v1/sessions?from=${PAST}&to=${FUTURE}`);
    expect(r.status).toBe(200);
    const items = r.json.items as { session_date: string; enrolled: number; marked: number }[];
    expect(items.map((x) => [x.session_date, x.enrolled, x.marked])).toEqual([
      [PAST, 2, 0],
      [PAST2, 2, 0],
      [TODAY, 2, 2],
      [FUTURE, 2, 0],
    ]);
    const today = await get("/v1/sessions");
    expect((today.json.items as { session_date: string }[]).map((x) => x.session_date)).toEqual([TODAY]);
  });

  it("giáo viên chỉ thấy buổi của lớp mình đang dạy; giáo viên khác không thấy gì", async () => {
    const mine = await get(`/v1/sessions?from=${PAST}&to=${FUTURE}`, tAssigned.token);
    expect((mine.json.items as { session_date: string }[]).map((x) => x.session_date)).toEqual([
      PAST2,
      TODAY,
      FUTURE,
    ]);
    const other = await get(`/v1/sessions?from=${PAST}&to=${FUTURE}`, tOther.token);
    expect(other.json.items).toEqual([]);
    expect((await get(`/v1/sessions?from=${PAST}&to=${FUTURE}`, mgrB)).json.items).toEqual([]);
  });

  it("lọc theo lớp; khoảng sai/quá dài → 422", async () => {
    const none = await get(
      `/v1/sessions?from=${PAST}&to=${FUTURE}&class_id=00000000-0000-4000-8000-000000000000`,
    );
    expect(none.json.items).toEqual([]);
    for (const q of [
      `from=${FUTURE}&to=${PAST}`,
      "from=2027-01-01&to=2027-04-01", // 90 ngày
      "from=2027-13-01",
      "to=hom-nay",
      "class_id=khong-phai-uuid",
    ]) {
      expect((await get(`/v1/sessions?${q}`)).status, q).toBe(422);
    }
    expect((await get("/v1/sessions?from=2027-01-01&to=2027-03-03")).status).toBe(200); // đúng 62 ngày
  });
});

describe("thêm ngày học", () => {
  it("idempotent: ngày đã có tính skipped; chỉ quản lý", async () => {
    const r1 = await post(`/v1/classes/${cls}/sessions`, {
      dates: ["2027-04-05", "2027-04-12", "2027-04-05", TODAY],
    });
    expect(r1).toMatchObject({ status: 200, json: { created: 2, skipped: 1 } });
    const r2 = await post(`/v1/classes/${cls}/sessions`, { dates: ["2027-04-05", "2027-04-12"] });
    expect(r2.json).toEqual({ created: 0, skipped: 2 });
    expect(
      (await post(`/v1/classes/${cls}/sessions`, { dates: ["2027-04-19"] }, tAssigned.token)).status,
    ).toBe(403);
    expect((await get(`/v1/classes/${cls}`)).json.sessions).toContain("2027-04-12");
  });

  it("đầu vào sai → 422; lớp không có → 404", async () => {
    for (const body of [
      {},
      { dates: [] },
      { dates: ["2027-02-30"] },
      { dates: ["1899-12-31"] },
      { dates: "2027-04-01" },
      { dates: [5] },
    ]) {
      expect((await post(`/v1/classes/${cls}/sessions`, body)).status, JSON.stringify(body)).toBe(422);
    }
    const many = Array.from({ length: 401 }, (_, i) =>
      new Date(Date.UTC(2028, 0, 1 + i)).toISOString().slice(0, 10),
    );
    expect((await post(`/v1/classes/${cls}/sessions`, { dates: many })).status).toBe(422);
    expect(
      (await post("/v1/classes/00000000-0000-4000-8000-000000000000/sessions", { dates: ["2027-04-01"] }))
        .status,
    ).toBe(404);
  });
});
