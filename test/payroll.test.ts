// Engine lương và khoá kỳ (T-019; F-007; D-018; hợp đồng §12): đơn giá theo ngày hiệu lực, phụ cấp/khấu trừ, khoá kỳ bất biến (tầng DB),
// từ chối khoá khi thiếu đơn giá / lương âm / kỳ chưa hết, giáo viên chỉ xem phiếu của mình ở kỳ đã khoá.
import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { computePay, isPayPeriod, PayrollMathError, periodRange } from "../src/payroll/engine.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const NOW = new Date("2027-03-15T03:00:00Z"); // 2027-03-15 giờ Việt Nam

describe("engine lương (hàm thuần)", () => {
  it("lương = Σ đơn giá + phụ cấp − khấu trừ; buổi chưa có đơn giá đếm riêng, không tính 0 ngầm", () => {
    expect(
      computePay({ sessionRates: [200_000, 200_000, 250_000], allowances: [100_000], deductions: [50_000] }),
    ).toEqual({
      sessions: 3,
      unpriced: 0,
      baseVnd: 650_000,
      allowanceVnd: 100_000,
      deductionVnd: 50_000,
      netVnd: 700_000,
    });
    expect(computePay({ sessionRates: [200_000, null, null], allowances: [], deductions: [] })).toMatchObject(
      {
        sessions: 3,
        unpriced: 2,
        baseVnd: 200_000,
      },
    );
    expect(computePay({ sessionRates: [], allowances: [], deductions: [] })).toMatchObject({
      sessions: 0,
      netVnd: 0,
    });
    expect(computePay({ sessionRates: [], allowances: [], deductions: [70_000] }).netVnd).toBe(-70_000);
  });

  it("từ chối số không nguyên, âm, hoặc tổng vượt giới hạn an toàn", () => {
    for (const bad of [
      { sessionRates: [1.5], allowances: [], deductions: [] },
      { sessionRates: [-1], allowances: [], deductions: [] },
      { sessionRates: [], allowances: [Number.NaN], deductions: [] },
      { sessionRates: [], allowances: [], deductions: [-5] },
      { sessionRates: [Number.MAX_SAFE_INTEGER, 1], allowances: [], deductions: [] },
    ]) {
      expect(() => computePay(bad)).toThrow(PayrollMathError);
    }
  });

  it("kỳ: định dạng và ngày cuối tháng (kể cả năm nhuận)", () => {
    expect(isPayPeriod("2027-02")).toBe(true);
    for (const bad of ["2027-13", "2027-00", "27-02", "2027-2", "1899-12", 202702, null])
      expect(isPayPeriod(bad)).toBe(false);
    expect(periodRange("2027-02")).toEqual({ first: "2027-02-01", last: "2027-02-28" });
    expect(periodRange("2028-02").last).toBe("2028-02-29");
    expect(periodRange("2027-12").last).toBe("2027-12-31");
    expect(() => periodRange("2027-13")).toThrow(PayrollMathError);
  });
});

describe("API lương", () => {
  let db: Db;
  let name: string;
  let base: string;
  let close: () => Promise<void>;
  let a: Tenant;
  let b: Tenant;
  let mgr: string;
  let mgrB: string;
  let branch: string;
  let t1: { teacher: string; token: string; user: string };
  let t2: { teacher: string; token: string; user: string };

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
  async function teacher(full_name: string) {
    const u = await userWithToken("teacher");
    const t = await post("/v1/teachers", { full_name, user_id: u.id });
    return { teacher: String(t.json.id), token: u.token, user: u.id };
  }
  // Lớp có một học viên; mỗi buổi được điểm danh và xác nhận cho `by` (mặc định người được phân công).
  async function taught(className: string, days: string[], by: string, assigned = by): Promise<string> {
    const cls = String(
      (
        await post("/v1/classes", {
          branch_id: branch,
          name: className,
          tuition_rule: { type: "monthly", amount_vnd: 1 },
          sessions: days,
          teacher_id: assigned,
          teacher_from: "2020-01-01",
        })
      ).json.id,
    );
    const s = await post("/v1/students", {
      full_name: `HV ${className}`,
      birth_date: "2000-01-01",
      branch_id: branch,
    });
    await post("/v1/enrollments", { student_id: s.json.id, class_id: cls, start_date: "2020-01-01" });
    for (const d of days) {
      expect(
        (
          await post(`/v1/classes/${cls}/sessions/${d}/attendance`, {
            marks: [{ student_id: s.json.id, status: "present" }],
          })
        ).status,
      ).toBe(200);
      expect((await post(`/v1/classes/${cls}/sessions/${d}/confirm`, { teacher_id: by })).status).toBe(200);
    }
    return cls;
  }
  const rate = (teacherId: string, rate_vnd: number, effective_from: string, token = mgr) =>
    post(`/v1/teachers/${teacherId}/rates`, { rate_vnd, effective_from }, token);
  const pay = (period: string, token = mgr) => get(`/v1/payroll/${period}`, token);
  type Item = {
    teacher_id: string;
    sessions: number;
    unpriced_sessions: number;
    base_vnd: number;
    allowance_vnd: number;
    deduction_vnd: number;
    net_vnd: number;
    adjustments: { id: string }[];
  };
  const items = (r: { json: Record<string, unknown> }) => r.json.items as Item[];
  const of = (r: { json: Record<string, unknown> }, teacherId: string) =>
    items(r).find((i) => i.teacher_id === teacherId);

  beforeAll(async () => {
    ({ db, name } = await freshDatabase());
    ({ base, close } = await serve(db, { now: () => NOW }));
    a = await seedTenant(db, "a");
    b = await seedTenant(db, "b");
    mgr = await loginAs(base, a);
    mgrB = await loginAs(base, b);
    branch = String((await post("/v1/branches", { name: "Cơ sở 1" })).json.id);
    t1 = await teacher("Cô Lan");
    t2 = await teacher("Thầy Hùng");
  });

  afterAll(async () => {
    await close();
    await dropDatabase(db, name);
  });

  describe("đơn giá", () => {
    it("chỉ quản lý; kiểm đầu vào; trùng ngày hiệu lực thì thay số tiền; danh sách theo ngày hiệu lực", async () => {
      const acct = await userWithToken("accountant");
      expect((await rate(t1.teacher, 200_000, "2027-01-01", acct.token)).status).toBe(403);
      expect((await rate(t1.teacher, 200_000, "2027-01-01", t1.token)).status).toBe(403);
      expect(
        (
          await call(base, "POST", `/v1/teachers/${t1.teacher}/rates`, {
            rate_vnd: 1,
            effective_from: "2027-01-01",
          })
        ).status,
      ).toBe(401);
      for (const [r, d] of [
        [0, "2027-01-01"],
        [-5, "2027-01-01"],
        [1.5, "2027-01-01"],
        [100_000_001, "2027-01-01"],
        ["200000", "2027-01-01"],
        [200_000, "2027-02-30"],
        [200_000, "hom-nay"],
      ] as const) {
        expect((await rate(t1.teacher, r as number, d)).status, `${r} ${d}`).toBe(422);
      }
      expect((await rate("00000000-0000-4000-8000-000000000000", 1, "2027-01-01")).status).toBe(404);
      expect((await rate(t1.teacher, 200_000, "2027-01-01")).status).toBe(201);
      // cùng ngày hiệu lực = sửa số tiền khai nhầm (200); khai lại đúng số cũ cũng 200 và không đổi gì
      expect(await rate(t1.teacher, 999, "2027-01-01")).toMatchObject({
        status: 200,
        json: { rate_vnd: 999 },
      });
      expect((await get(`/v1/teachers/${t1.teacher}/rates`)).json.items).toEqual([
        { effective_from: "2027-01-01", rate_vnd: 999 },
      ]);
      expect((await rate(t1.teacher, 200_000, "2027-01-01")).status).toBe(200);
      expect((await rate(t1.teacher, 200_000, "2027-01-01")).status).toBe(200);
      expect((await rate(t1.teacher, 250_000, "2027-02-15")).status).toBe(201);
      expect((await get(`/v1/teachers/${t1.teacher}/rates`)).json.items).toEqual([
        { effective_from: "2027-01-01", rate_vnd: 200_000 },
        { effective_from: "2027-02-15", rate_vnd: 250_000 },
      ]);
      expect((await get(`/v1/teachers/${t1.teacher}/rates`, mgrB)).status).toBe(404); // trung tâm khác không thấy giáo viên
      expect((await get(`/v1/teachers/${t1.teacher}/rates`, t1.token)).status).toBe(403);
    });
  });

  describe("bản nháp", () => {
    it("đơn giá theo ngày của buổi (ngày hiệu lực dùng giá mới), phụ cấp, khấu trừ", async () => {
      await taught(
        "Lớp Lan",
        ["2027-02-10", "2027-02-12", "2027-02-14", "2027-02-15", "2027-02-20"],
        t1.teacher,
      );
      // 3 buổi trước 15/02 giá 200.000; buổi 15/02 (đúng ngày hiệu lực) và 20/02 giá 250.000
      const draft = await pay("2027-02");
      expect(draft.status).toBe(200);
      expect(draft.json).toMatchObject({ period: "2027-02", status: "draft", locked_at: null });
      expect(of(draft, t1.teacher)).toMatchObject({
        sessions: 5,
        unpriced_sessions: 0,
        base_vnd: 3 * 200_000 + 2 * 250_000,
        net_vnd: 1_100_000,
      });
      const ad = await post("/v1/payroll/2027-02/adjustments", {
        teacher_id: t1.teacher,
        kind: "allowance",
        label: "Phụ cấp xăng xe",
        amount_vnd: 100_000,
      });
      expect(ad.status).toBe(201);
      expect(
        (
          await post("/v1/payroll/2027-02/adjustments", {
            teacher_id: t1.teacher,
            kind: "deduction",
            label: "Đi muộn 2 buổi",
            amount_vnd: 40_000,
          })
        ).status,
      ).toBe(201);
      const after = await pay("2027-02");
      expect(of(after, t1.teacher)).toMatchObject({
        allowance_vnd: 100_000,
        deduction_vnd: 40_000,
        net_vnd: 1_160_000,
      });
      expect(after.json.total_net_vnd).toBe(1_160_000);
      // gỡ một dòng
      expect((await post(`/v1/payroll/2027-02/adjustments/${String(ad.json.id)}/remove`, {})).json).toEqual({
        status: "removed",
      });
      expect(of(await pay("2027-02"), t1.teacher)).toMatchObject({ allowance_vnd: 0, net_vnd: 1_060_000 });
      expect((await post(`/v1/payroll/2027-02/adjustments/${String(ad.json.id)}/remove`, {})).status).toBe(
        404,
      );
    });

    it("buổi chưa có đơn giá được cờ unpriced_sessions (không tính 0 ngầm)", async () => {
      await taught("Lớp Hùng", ["2027-02-11"], t2.teacher);
      const it2 = of(await pay("2027-02"), t2.teacher);
      expect(it2).toMatchObject({ sessions: 1, unpriced_sessions: 1, base_vnd: 0 });
    });

    it("kiểm đầu vào phụ cấp/khấu trừ và kỳ", async () => {
      const good = { teacher_id: t1.teacher, kind: "allowance", label: "x", amount_vnd: 1 };
      for (const bad of [
        { ...good, kind: "bonus" },
        { ...good, label: "" },
        { ...good, label: "a".repeat(201) },
        { ...good, amount_vnd: 0 },
        { ...good, amount_vnd: 1.5 },
        { ...good, amount_vnd: 1_000_000_001 },
        { ...good, teacher_id: "abc" },
        { ...good, teacher_id: "00000000-0000-4000-8000-000000000000" },
      ]) {
        expect((await post("/v1/payroll/2027-02/adjustments", bad)).status, JSON.stringify(bad)).toBe(422);
      }
      for (const p of ["2027-13", "abc", "2027-2"]) {
        expect((await pay(p)).status, p).toBe(404);
        expect((await post(`/v1/payroll/${p}/adjustments`, good)).status, p).toBe(404);
        expect((await post(`/v1/payroll/${p}/lock`, {})).status, p).toBe(404);
      }
    });
  });

  describe("phân quyền", () => {
    it("chỉ quản lý ghi; kế toán/phụ huynh 403; giáo viên chỉ đọc; không token 401; trung tâm khác rỗng", async () => {
      const acct = await userWithToken("accountant");
      const parent = await userWithToken("parent");
      const adj = { teacher_id: t1.teacher, kind: "allowance", label: "x", amount_vnd: 1 };
      for (const t of [acct.token, parent.token]) {
        expect((await pay("2027-02", t)).status).toBe(403);
        expect((await post("/v1/payroll/2027-02/adjustments", adj, t)).status).toBe(403);
        expect((await post("/v1/payroll/2027-02/lock", {}, t)).status).toBe(403);
      }
      expect((await post("/v1/payroll/2027-02/adjustments", adj, t1.token)).status).toBe(403);
      expect((await post("/v1/payroll/2027-02/lock", {}, t1.token)).status).toBe(403);
      expect((await call(base, "GET", "/v1/payroll/2027-02")).status).toBe(401);
      expect((await pay("2027-02", t1.token)).status).toBe(404); // kỳ nháp: giáo viên không thấy
      expect((await pay("2027-02", mgrB)).json).toMatchObject({
        status: "draft",
        items: [],
        total_net_vnd: 0,
      });
      expect((await post("/v1/payroll/2027-02/adjustments", adj, mgrB)).status).toBe(422); // giáo viên của trung tâm khác
    });
  });

  describe("khoá kỳ", () => {
    it("từ chối: kỳ chưa hết, buổi thiếu đơn giá, lương ròng âm", async () => {
      expect((await post("/v1/payroll/2027-03/lock", {})).status).toBe(409); // tháng hiện tại
      expect((await post("/v1/payroll/2027-04/lock", {})).status).toBe(409); // tương lai
      expect((await post("/v1/payroll/2027-02/lock", {})).status).toBe(409); // Thầy Hùng có buổi chưa có đơn giá
      expect((await pay("2027-02")).json.status).toBe("draft"); // không để lại trạng thái nửa vời
      expect((await rate(t2.teacher, 180_000, "2027-01-01")).status).toBe(201);
      // buổi đã điểm danh nhưng chưa xác nhận công: khoá bây giờ là trả thiếu rồi không sửa được → từ chối
      const wait = String(
        (
          await post("/v1/classes", {
            branch_id: branch,
            name: "Lớp chờ xác nhận",
            tuition_rule: { type: "monthly", amount_vnd: 1 },
            sessions: ["2027-02-26"],
            teacher_id: t1.teacher,
            teacher_from: "2020-01-01",
          })
        ).json.id,
      );
      const ws = await post("/v1/students", {
        full_name: "HV chờ",
        birth_date: "2000-01-01",
        branch_id: branch,
      });
      await post("/v1/enrollments", { student_id: ws.json.id, class_id: wait, start_date: "2020-01-01" });
      await post(`/v1/classes/${wait}/sessions/2027-02-26/attendance`, {
        marks: [{ student_id: ws.json.id, status: "present" }],
      });
      expect((await post("/v1/payroll/2027-02/lock", {})).status).toBe(409);
      expect((await pay("2027-02")).json.status).toBe("draft");
      expect((await post(`/v1/classes/${wait}/sessions/2027-02-26/confirm`, {})).status).toBe(200);
      const neg = await post("/v1/payroll/2027-02/adjustments", {
        teacher_id: t2.teacher,
        kind: "deduction",
        label: "Phạt quá mức",
        amount_vnd: 200_000,
      });
      expect(of(await pay("2027-02"), t2.teacher)?.net_vnd).toBe(-20_000);
      expect((await post("/v1/payroll/2027-02/lock", {})).status).toBe(409); // lương ròng âm
      expect((await post(`/v1/payroll/2027-02/adjustments/${String(neg.json.id)}/remove`, {})).status).toBe(
        200,
      );
    });

    it("khoá: ảnh chụp bằng bản nháp, lũy đẳng, sau đó đổi đơn giá/buổi/phụ cấp của kỳ không làm đổi phiếu", async () => {
      const draft = await pay("2027-02");
      const locked = await post("/v1/payroll/2027-02/lock", {});
      expect(locked).toMatchObject({ status: 200, json: { status: "locked" } });
      const again = await post("/v1/payroll/2027-02/lock", {});
      expect(again.json.locked_at).toBe(locked.json.locked_at); // lũy đẳng
      const snap = await pay("2027-02");
      expect(snap.json).toMatchObject({
        status: "locked",
        locked_at: locked.json.locked_at,
        total_net_vnd: draft.json.total_net_vnd,
      });
      expect(
        items(snap).map((i) => [
          i.teacher_id,
          i.sessions,
          i.base_vnd,
          i.allowance_vnd,
          i.deduction_vnd,
          i.net_vnd,
        ]),
      ).toEqual(
        items(draft).map((i) => [
          i.teacher_id,
          i.sessions,
          i.base_vnd,
          i.allowance_vnd,
          i.deduction_vnd,
          i.net_vnd,
        ]),
      );
      expect(of(snap, t2.teacher)).toMatchObject({ base_vnd: 180_000, net_vnd: 180_000 });
      // đổi đơn giá sau khoá: phiếu cũ giữ nguyên
      expect((await rate(t2.teacher, 999_000, "2027-01-15")).status).toBe(201);
      expect(of(await pay("2027-02"), t2.teacher)?.base_vnd).toBe(180_000);
    });

    it("sau khoá không đổi buổi/phụ cấp của kỳ đó (409 period_locked); điều chỉnh đi qua kỳ mở kế tiếp", async () => {
      const cls = String(
        (await get("/v1/sessions?from=2027-02-10&to=2027-02-10")).json.items &&
          ((await get("/v1/sessions?from=2027-02-10&to=2027-02-10")).json.items as { class_id: string }[])[0]
            ?.class_id,
      );
      expect((await post(`/v1/classes/${cls}/sessions/2027-02-10/unconfirm`, {})).json).toEqual({
        error: "period_locked",
      });
      expect(
        (
          await post("/v1/payroll/2027-02/adjustments", {
            teacher_id: t1.teacher,
            kind: "allowance",
            label: "bù",
            amount_vnd: 1,
          })
        ).json,
      ).toEqual({ error: "period_locked" });
      const adj = (await pay("2027-02")).json.items as Item[];
      expect(adj.length).toBeGreaterThan(0);
      // buổi mới thêm vào tháng đã khoá cũng không xác nhận được
      await post(`/v1/classes/${cls}/sessions`, { dates: ["2027-02-25"] });
      const s = await get(`/v1/classes/${cls}/sessions/2027-02-25`);
      await post(`/v1/classes/${cls}/sessions/2027-02-25/attendance`, {
        marks: [
          { student_id: (s.json.roster as { student_id: string }[])[0]?.student_id, status: "present" },
        ],
      });
      expect(
        (await post(`/v1/classes/${cls}/sessions/2027-02-25/confirm`, { teacher_id: t1.teacher })).json,
      ).toEqual({ error: "period_locked" });
      // điều chỉnh đi vào kỳ mở: bù 30.000 ở tháng 3
      expect(
        (
          await post("/v1/payroll/2027-03/adjustments", {
            teacher_id: t1.teacher,
            kind: "allowance",
            label: "Bù buổi 25/02 chưa tính công",
            amount_vnd: 30_000,
          })
        ).status,
      ).toBe(201);
      expect(of(await pay("2027-03"), t1.teacher)).toMatchObject({ allowance_vnd: 30_000, net_vnd: 30_000 });
    });

    it("kỳ rỗng không khoá được", async () => {
      expect((await post("/v1/payroll/2020-01/lock", {})).status).toBe(409);
      expect((await pay("2020-01")).json.status).toBe("draft");
    });

    it("sau khoá: gỡ phụ cấp 409 period_locked; sửa đơn giá từ tháng đã khoá trở đi 409, đơn giá mới ở ngày sau vẫn khai được", async () => {
      const adj = (of(await pay("2027-02"), t1.teacher)?.adjustments ?? [])[0];
      expect(adj).toBeDefined();
      const rm = await post(`/v1/payroll/2027-02/adjustments/${String(adj?.id)}/remove`, {});
      expect(rm).toMatchObject({ status: 409, json: { error: "period_locked" } });
      expect(await rate(t2.teacher, 1, "2027-01-01")).toMatchObject({
        status: 409,
        json: { error: "period_locked" },
      });
      expect(await rate(t2.teacher, 190_000, "2027-03-01")).toMatchObject({ status: 201 });
    });

    it("bất biến ở tầng DB kể cả vai chủ DB: UPDATE/DELETE/TRUNCATE bảng khoá, đổi công của kỳ khoá, sửa đơn giá", async () => {
      await expect(db.updateTable("payroll_lines").set({ net_vnd: 1 }).execute()).rejects.toThrow(/chỉ thêm/);
      await expect(db.deleteFrom("payroll_lines").execute()).rejects.toThrow(/chỉ thêm/);
      await expect(db.deleteFrom("payroll_periods").execute()).rejects.toThrow(/chỉ thêm/);
      await expect(sql`TRUNCATE payroll_lines`.execute(db)).rejects.toThrow(/chỉ thêm/);
      await expect(sql`TRUNCATE payroll_periods CASCADE`.execute(db)).rejects.toThrow(/chỉ thêm/);
      await expect(
        db
          .updateTable("teaching_records")
          .set({ teacher_id: t2.teacher })
          .where("session_date", "=", "2027-02-10")
          .execute(),
      ).rejects.toThrow(/đã khoá/);
      await expect(
        db
          .updateTable("teaching_records")
          .set({ session_date: "2027-03-10" })
          .where("session_date", "=", "2027-02-10")
          .execute(),
      ).rejects.toThrow(/đã khoá/); // chuyển buổi ra khỏi kỳ khoá cũng bị chặn
      await expect(
        db
          .updateTable("payroll_adjustments")
          .set({ amount_vnd: 1 })
          .where("period", "=", "2027-02")
          .execute(),
      ).rejects.toThrow(/đã khoá/);
      await expect(
        db
          .updateTable("teacher_rates")
          .set({ rate_vnd: 5 })
          .where("teacher_id", "=", t2.teacher)
          .where("effective_from", "=", "2027-01-01")
          .execute(),
      ).rejects.toThrow(/dùng trong kỳ/);
    });

    it("quyền ứng dụng: vai app_rw không UPDATE/DELETE bảng khoá, không sửa cột khác của đơn giá", async () => {
      await expect(
        withTenant(db, a.id, (tx) =>
          tx.updateTable("teacher_rates").set({ effective_from: "2030-01-01" }).execute(),
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        withTenant(db, a.id, (tx) => tx.updateTable("payroll_lines").set({ net_vnd: 1 }).execute()),
      ).rejects.toThrow(/permission denied/);
      await expect(withTenant(db, a.id, (tx) => tx.deleteFrom("payroll_lines").execute())).rejects.toThrow(
        /permission denied/,
      );
      await expect(withTenant(db, a.id, (tx) => tx.deleteFrom("payroll_periods").execute())).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        db
          .insertInto("payroll_adjustments")
          .values({
            tenant_id: a.id,
            period: "2027-02",
            teacher_id: t1.teacher,
            kind: "allowance",
            label: "lén",
            amount_vnd: 5,
            created_by: a.userId,
          })
          .execute(),
      ).rejects.toThrow(/đã khoá/);
    });

    it("giáo viên xem phiếu của mình ở kỳ đã khoá, không thấy phiếu người khác", async () => {
      const mine = await pay("2027-02", t1.token);
      expect(mine.status).toBe(200);
      expect(mine.json).toMatchObject({ status: "locked" });
      expect(items(mine).map((i) => i.teacher_id)).toEqual([t1.teacher]);
      const other = await pay("2027-02", t2.token);
      expect(items(other).map((i) => i.teacher_id)).toEqual([t2.teacher]);
      const no = await userWithToken("teacher");
      expect(items(await pay("2027-02", no.token))).toEqual([]);
      expect((await pay("2027-03", t1.token)).status).toBe(404);
    });
  });

  describe("đồng thời", () => {
    // Mỗi vòng một tháng riêng. Lớp có 3 buổi đã điểm danh; đua giữa khoá kỳ với (a) thêm phụ cấp và (b) xác nhận buổi cuối.
    async function month(m: string, confirmAll: boolean): Promise<{ cls: string; days: string[] }> {
      const days = [`${m}-03`, `${m}-10`, `${m}-17`];
      const cls = String(
        (
          await post("/v1/classes", {
            branch_id: branch,
            name: `Đồng thời ${m}`,
            tuition_rule: { type: "monthly", amount_vnd: 1 },
            sessions: days,
            teacher_id: t1.teacher,
            teacher_from: "2020-01-01",
          })
        ).json.id,
      );
      const s = await post("/v1/students", {
        full_name: `HV ${m}`,
        birth_date: "2000-01-01",
        branch_id: branch,
      });
      await post("/v1/enrollments", { student_id: s.json.id, class_id: cls, start_date: "2020-01-01" });
      for (const d of days) {
        await post(`/v1/classes/${cls}/sessions/${d}/attendance`, {
          marks: [{ student_id: s.json.id, status: "present" }],
        });
      }
      for (const d of confirmAll ? days : days.slice(0, 2))
        await post(`/v1/classes/${cls}/sessions/${d}/confirm`, {});
      return { cls, days };
    }
    const line = (m: string) =>
      db
        .selectFrom("payroll_lines")
        .select(["sessions", "base_vnd", "allowance_vnd"])
        .where("period", "=", m)
        .where("teacher_id", "=", t1.teacher)
        .executeTakeFirst();

    it("khoá kỳ đua với thêm phụ cấp: phụ cấp được nhận (201) thì có trong ảnh chụp, bị từ chối (409) thì không", async () => {
      expect((await rate(t1.teacher, 100_000, "2026-01-01")).status).toBeLessThan(300);
      for (const m of ["2026-04", "2026-05", "2026-06", "2026-07"]) {
        await month(m, true);
        const [lock, adj] = await Promise.all([
          post(`/v1/payroll/${m}/lock`, {}),
          post(`/v1/payroll/${m}/adjustments`, {
            teacher_id: t1.teacher,
            kind: "allowance",
            label: "đua",
            amount_vnd: 10_000,
          }),
        ]);
        expect(lock.status, m).toBe(200);
        expect([201, 409], m).toContain(adj.status);
        const l = await line(m);
        expect(l?.sessions).toBe(3);
        expect(l?.allowance_vnd, `${m} adj ${adj.status}`).toBe(adj.status === 201 ? 10_000 : 0);
      }
    });

    it("khoá kỳ đua với xác nhận buổi cuối: khoá thành công thì ảnh chụp có đủ 3 buổi; còn chờ xác nhận thì khoá bị từ chối", async () => {
      for (const m of ["2026-08", "2026-09", "2026-10", "2026-11"]) {
        const { cls, days } = await month(m, false);
        const [lock, conf] = await Promise.all([
          post(`/v1/payroll/${m}/lock`, {}),
          post(`/v1/classes/${cls}/sessions/${days[2]}/confirm`, {}),
        ]);
        expect(conf.status, m).toBe(200); // xác nhận luôn thành công: kỳ chỉ khoá được khi không còn buổi chờ
        expect([200, 409], m).toContain(lock.status);
        const l = await line(m);
        if (lock.status === 200) {
          expect(l?.sessions, m).toBe(3);
          expect(l?.base_vnd).toBe(300_000);
        } else {
          expect(l, m).toBeUndefined();
          expect((await post(`/v1/payroll/${m}/lock`, {})).status).toBe(200); // thử lại sau khi đã xác nhận
          expect((await line(m))?.sessions).toBe(3);
        }
      }
    });
  });
});
