// Phân quyền (T-004, IND-EDU-004): vai trò, quan hệ giáo viên–lớp theo thời gian phân công, phụ huynh–con,
// `scripts/bootstrap-tenant.ts` và `POST /v1/users` đúng docs/api/API-CONTRACT-thu-hoc-phi.md §1, §3.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticate, createUser, login, type Principal } from "../src/auth.ts";
import {
  canAccessClass,
  canAccessStudent,
  Forbidden,
  requireRole,
  visibleClasses,
  visibleStudents,
} from "../src/authz.ts";
import { type Db, withTenant } from "../src/db.ts";
import {
  call,
  dbUrl,
  dropDatabase,
  freshDatabase,
  loginAs,
  seedTenant,
  serve,
  type Tenant,
} from "./helpers.ts";

let db: Db;
let name: string;
let a: Tenant;
let b: Tenant;
let closeServer: () => Promise<void>;
let base: string;

// Dữ liệu của trung tâm A: hai lớp, ba học viên.
//  lớp L1: giáo viên T1 phân công 2027-01-01 → 2027-03-31; lớp L2: giáo viên T2 từ 2027-01-01 (mở).
//  S1 học L1, S2 học L2, S3 không học lớp nào. Phụ huynh P1 có con S1 và S3; P2 có con S2.
const ids = {} as Record<"l1" | "l2" | "s1" | "s2" | "s3", string>;
const who = {} as Record<"manager" | "accountant" | "t1" | "t2" | "p1" | "p2", Principal>;

async function principalFor(userId: string, role: Principal["role"]): Promise<Principal> {
  return { userId, tenantId: a.id, role };
}

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  const mk = (role: Principal["role"], label: string) =>
    createUser(
      db,
      a.id,
      `${label}-${randomBytes(4).toString("hex")}@example.test`,
      randomBytes(12).toString("base64url"),
      role,
    );
  const [accountant, t1u, t2u, p1u, p2u] = await Promise.all([
    mk("accountant", "kt"),
    mk("teacher", "gv1"),
    mk("teacher", "gv2"),
    mk("parent", "ph1"),
    mk("parent", "ph2"),
  ]);
  who.manager = await principalFor(a.userId, "manager");
  who.accountant = await principalFor(accountant, "accountant");
  who.t1 = await principalFor(t1u, "teacher");
  who.t2 = await principalFor(t2u, "teacher");
  who.p1 = await principalFor(p1u, "parent");
  who.p2 = await principalFor(p2u, "parent");

  await withTenant(db, a.id, async (tx) => {
    const branch = await tx
      .insertInto("branches")
      .values({ name: "CS1" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const cls = async (n: string) =>
      (
        await tx
          .insertInto("classes")
          .values({ branch_id: branch.id, name: n, tuition_rule: "{}" })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const stu = async (n: string) =>
      (
        await tx
          .insertInto("students")
          .values({ branch_id: branch.id, full_name: n, birth_date: "2012-01-01" })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    ids.l1 = await cls("L1");
    ids.l2 = await cls("L2");
    ids.s1 = await stu("S1");
    ids.s2 = await stu("S2");
    ids.s3 = await stu("S3");
    const teacher = async (userId: string, n: string) =>
      (
        await tx
          .insertInto("teachers")
          .values({ user_id: userId, full_name: n })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const tt1 = await teacher(t1u, "GV1");
    const tt2 = await teacher(t2u, "GV2");
    await tx
      .insertInto("class_assignments")
      .values({ class_id: ids.l1, teacher_id: tt1, from_date: "2027-01-01", to_date: "2027-03-31" })
      .execute();
    await tx
      .insertInto("class_assignments")
      .values({ class_id: ids.l2, teacher_id: tt2, from_date: "2027-01-01" })
      .execute();
    await tx
      .insertInto("enrollments")
      .values({ student_id: ids.s1, class_id: ids.l1, start_date: "2027-01-01" })
      .execute();
    await tx
      .insertInto("enrollments")
      .values({ student_id: ids.s2, class_id: ids.l2, start_date: "2027-01-01" })
      .execute();
    const guardian = async (userId: string, n: string) =>
      (
        await tx
          .insertInto("guardians")
          .values({ user_id: userId, full_name: n })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const g1 = await guardian(p1u, "PH1");
    const g2 = await guardian(p2u, "PH2");
    await tx
      .insertInto("student_guardians")
      .values([
        { student_id: ids.s1, guardian_id: g1 },
        { student_id: ids.s3, guardian_id: g1 },
        { student_id: ids.s2, guardian_id: g2 },
      ])
      .execute();
  });
  ({ base, close: closeServer } = await serve(db));
});

afterAll(async () => {
  await closeServer();
  await dropDatabase(db, name);
});

const studentNames = async (p: Principal, day: string) =>
  (
    await withTenant(db, a.id, (tx) =>
      visibleStudents(tx, p, day).select("students.full_name").orderBy("students.full_name").execute(),
    )
  ).map((r) => r.full_name);
const classNames = async (p: Principal, day: string) =>
  (
    await withTenant(db, a.id, (tx) =>
      visibleClasses(tx, p, day).select("classes.name").orderBy("classes.name").execute(),
    )
  ).map((r) => r.name);

describe("vai trò", () => {
  it("requireRole: đúng vai qua, sai vai ném Forbidden", () => {
    expect(() => requireRole(who.manager, "manager")).not.toThrow();
    expect(() => requireRole(who.accountant, "manager", "accountant")).not.toThrow();
    expect(() => requireRole(who.accountant, "manager")).toThrow(Forbidden);
    expect(() => requireRole(who.p1, "manager", "accountant")).toThrow(Forbidden);
  });

  it("authenticate trả vai trò hiện tại; đổi vai có hiệu lực ngay trong phiên đang mở", async () => {
    const email = `doi-${randomBytes(4).toString("hex")}@example.test`;
    const pw = randomBytes(12).toString("base64url");
    const uid = await createUser(db, a.id, email, pw, "accountant");
    const token = await login(db, email, pw);
    expect((await authenticate(db, token ?? ""))?.role).toBe("accountant");
    await db.updateTable("users").set({ role: "teacher" }).where("id", "=", uid).execute();
    expect((await authenticate(db, token ?? ""))?.role).toBe("teacher");
  });

  it("cột role chỉ nhận bốn vai trò hợp lệ", async () => {
    await expect(
      createUser(db, a.id, "x@example.test", "mat-khau-dai-dai-dai", "admin" as never),
    ).rejects.toThrow(/check/);
  });
});

describe("quản lý và kế toán thấy mọi thứ trong trung tâm", () => {
  it.each(["manager", "accountant"] as const)("%s", async (r) => {
    expect(await studentNames(who[r], "2027-02-01")).toEqual(["S1", "S2", "S3"]);
    expect(await classNames(who[r], "2027-02-01")).toEqual(["L1", "L2"]);
  });
});

describe("giáo viên: chỉ lớp mình trong thời gian phân công", () => {
  it("trong khoảng phân công: thấy lớp mình và học viên đang học lớp đó, không thấy của người khác", async () => {
    expect(await classNames(who.t1, "2027-02-01")).toEqual(["L1"]);
    expect(await studentNames(who.t1, "2027-02-01")).toEqual(["S1"]);
    expect(await classNames(who.t2, "2027-02-01")).toEqual(["L2"]);
    expect(await studentNames(who.t2, "2027-02-01")).toEqual(["S2"]);
  });

  it("biên khoảng phân công gồm cả hai đầu; hết hạn hoặc chưa tới thì không thấy", async () => {
    expect(await classNames(who.t1, "2027-01-01")).toEqual(["L1"]);
    expect(await classNames(who.t1, "2027-03-31")).toEqual(["L1"]);
    expect(await classNames(who.t1, "2027-04-01")).toEqual([]);
    expect(await studentNames(who.t1, "2027-04-01")).toEqual([]);
    expect(await classNames(who.t1, "2026-12-31")).toEqual([]);
  });

  it("phân công không có ngày kết thúc thì còn hiệu lực mãi", async () => {
    expect(await classNames(who.t2, "2099-01-01")).toEqual(["L2"]);
  });

  it("học viên đã nghỉ lớp (end_date) hoặc chưa vào lớp thì giáo viên không thấy tại ngày đó", async () => {
    await withTenant(db, a.id, (tx) =>
      tx
        .updateTable("enrollments")
        .set({ end_date: "2027-01-31" })
        .where("student_id", "=", ids.s1)
        .execute(),
    );
    expect(await studentNames(who.t1, "2027-01-31")).toEqual(["S1"]);
    expect(await studentNames(who.t1, "2027-02-01")).toEqual([]);
    expect(await studentNames(who.t1, "2026-12-31")).toEqual([]);
    await withTenant(db, a.id, (tx) =>
      tx.updateTable("enrollments").set({ end_date: null }).where("student_id", "=", ids.s1).execute(),
    );
  });

  it("giáo viên bị vô hiệu (active=false) mất quyền ngay", async () => {
    await withTenant(db, a.id, (tx) =>
      tx.updateTable("teachers").set({ active: false }).where("user_id", "=", who.t2.userId).execute(),
    );
    expect(await classNames(who.t2, "2027-02-01")).toEqual([]);
    await withTenant(db, a.id, (tx) =>
      tx.updateTable("teachers").set({ active: true }).where("user_id", "=", who.t2.userId).execute(),
    );
  });

  it("canAccess*: lớp/học viên ngoài phạm vi là false", async () => {
    await withTenant(db, a.id, async (tx) => {
      expect(await canAccessClass(tx, who.t1, ids.l1, "2027-02-01")).toBe(true);
      expect(await canAccessClass(tx, who.t1, ids.l2, "2027-02-01")).toBe(false);
      expect(await canAccessStudent(tx, who.t1, ids.s1, "2027-02-01")).toBe(true);
      expect(await canAccessStudent(tx, who.t1, ids.s2, "2027-02-01")).toBe(false);
    });
  });
});

describe("phụ huynh: chỉ con mình", () => {
  it("thấy đúng các con, không thấy con người khác", async () => {
    expect(await studentNames(who.p1, "2027-02-01")).toEqual(["S1", "S3"]);
    expect(await studentNames(who.p2, "2027-02-01")).toEqual(["S2"]);
  });

  it("thấy lớp con đang học, không thấy lớp khác; con chưa ghi danh không đem lại lớp nào", async () => {
    expect(await classNames(who.p1, "2027-02-01")).toEqual(["L1"]);
    expect(await classNames(who.p2, "2027-02-01")).toEqual(["L2"]);
    expect(await classNames(who.p1, "2026-12-01")).toEqual([]);
  });

  it("tài khoản phụ huynh chưa gắn hồ sơ phụ huynh nào thì không thấy gì", async () => {
    const orphan = await principalFor(
      await createUser(
        db,
        a.id,
        `mo-coi-${randomBytes(4).toString("hex")}@example.test`,
        "mat-khau-dai-dai-dai",
        "parent",
      ),
      "parent",
    );
    expect(await studentNames(orphan, "2027-02-01")).toEqual([]);
    expect(await classNames(orphan, "2027-02-01")).toEqual([]);
  });

  it("ngày không hợp lệ bị từ chối thay vì lọc sai", async () => {
    await withTenant(db, a.id, async (tx) => {
      for (const bad of ["", "2027-13-01", "2027-2-1", "x", "2027-02-30'; --"]) {
        expect(() => visibleStudents(tx, who.p1, bad), bad).toThrow(/YYYY-MM-DD/);
      }
    });
  });
});

describe("giữa các trung tâm", () => {
  it("người của trung tâm khác không thấy học viên/lớp dù vai quản lý", async () => {
    const outsider: Principal = { userId: b.userId, tenantId: b.id, role: "manager" };
    const rows = await withTenant(db, b.id, (tx) =>
      visibleStudents(tx, outsider, "2027-02-01").selectAll().execute(),
    );
    expect(rows).toEqual([]);
  });

  it("phụ huynh trỏ nhầm sang con của trung tâm khác: hồ sơ phụ huynh không liên kết chéo được", async () => {
    await expect(
      withTenant(db, b.id, async (tx) => {
        const g = await tx
          .insertInto("guardians")
          .values({ full_name: "PH-B" })
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx.insertInto("student_guardians").values({ student_id: ids.s1, guardian_id: g.id }).execute();
      }),
    ).rejects.toThrow(/foreign key|violates/);
  });
});

describe("POST /v1/users", () => {
  const newUser = (role: string, over: Record<string, unknown> = {}) => ({
    email: `u-${randomBytes(4).toString("hex")}@example.test`,
    password: randomBytes(12).toString("base64url"),
    role,
    ...over,
  });

  it("quản lý tạo được người dùng mọi vai trò; người đó đăng nhập được và có đúng vai", async () => {
    const token = await loginAs(base, a);
    for (const role of ["manager", "accountant", "teacher", "parent"] as const) {
      const body = newUser(role);
      const r = await call(base, "POST", "/v1/users", body, token);
      expect(r.status, role).toBe(201);
      expect(typeof r.json.id).toBe("string");
      const t = await call(base, "POST", "/v1/login", { email: body.email, password: body.password });
      expect(t.status).toBe(200);
      const p = await authenticate(db, String(t.json.token));
      expect(p).toMatchObject({ userId: r.json.id, tenantId: a.id, role });
    }
  });

  it("người dùng mới thuộc đúng trung tâm của người tạo", async () => {
    const token = await loginAs(base, b);
    const r = await call(base, "POST", "/v1/users", newUser("accountant"), token);
    const row = await db
      .selectFrom("users")
      .select("tenant_id")
      .where("id", "=", String(r.json.id))
      .executeTakeFirstOrThrow();
    expect(row.tenant_id).toBe(b.id);
  });

  it("thiếu/sai token → 401; kế toán, giáo viên, phụ huynh → 403 và không tạo gì", async () => {
    expect((await call(base, "POST", "/v1/users", newUser("parent"))).status).toBe(401);
    expect((await call(base, "POST", "/v1/users", newUser("parent"), "sai")).status).toBe(401);
    const before = Number(
      (await db.selectFrom("users").select(db.fn.countAll().as("n")).executeTakeFirstOrThrow()).n,
    );
    const manager = await loginAs(base, a);
    for (const role of ["accountant", "teacher", "parent"] as const) {
      const email = `${role}-${randomBytes(4).toString("hex")}@example.test`;
      const password = randomBytes(12).toString("base64url");
      await call(base, "POST", "/v1/users", { email, password, role }, manager);
      const tok = String((await call(base, "POST", "/v1/login", { email, password })).json.token);
      const r = await call(base, "POST", "/v1/users", newUser("manager"), tok);
      expect(r).toMatchObject({ status: 403, json: { error: "forbidden" } });
    }
    // chỉ ba người vừa tạo ở bước trên, không có "manager" nào do vai thấp tạo ra
    const after = Number(
      (await db.selectFrom("users").select(db.fn.countAll().as("n")).executeTakeFirstOrThrow()).n,
    );
    expect(after).toBe(before + 3);
  });

  it("đầu vào sai → 422 invalid_input; email trùng → 409", async () => {
    const token = await loginAs(base, a);
    for (const bad of [
      newUser("admin"),
      newUser("parent", { role: undefined }),
      newUser("parent", { email: "khong-phai-email" }),
      newUser("parent", { email: 5 }),
      newUser("parent", { password: "ngan" }),
      newUser("parent", { password: 12345678901234 }),
    ]) {
      expect((await call(base, "POST", "/v1/users", bad, token)).status, JSON.stringify(bad)).toBe(422);
    }
    const dup = newUser("parent");
    expect((await call(base, "POST", "/v1/users", dup, token)).status).toBe(201);
    expect(
      await call(base, "POST", "/v1/users", { ...dup, email: dup.email.toUpperCase() }, token),
    ).toMatchObject({
      status: 409,
      json: { error: "email_taken" },
    });
  });
});

describe("scripts/bootstrap-tenant.ts", () => {
  function run(args: string[], env: Record<string, string> = {}) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((ok) => {
      const child = spawn(process.execPath, ["scripts/bootstrap-tenant.ts", ...args], {
        env: { ...process.env, DATABASE_URL: dbUrl(name), ...env },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d;
      });
      child.stderr.on("data", (d) => {
        stderr += d;
      });
      child.on("close", (code) => ok({ code, stdout, stderr }));
    });
  }
  const pw = () => `Boot-${randomBytes(12).toString("hex")}`;

  it("tạo trung tâm + quản lý; in một dòng JSON; đăng nhập được với vai manager", async () => {
    const email = `bs-${randomUUID().slice(0, 8)}@Example.test`;
    const password = pw();
    const r = await run(["--name", "Trung tâm Thử", "--email", email, "--password", password]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
    const out = JSON.parse(r.stdout) as { tenant_id: string; user_id: string };
    const row = await db
      .selectFrom("users")
      .selectAll()
      .where("id", "=", out.user_id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ tenant_id: out.tenant_id, role: "manager", email: email.toLowerCase() });
    const token = await login(db, email, password);
    expect(await authenticate(db, token ?? "")).toMatchObject({
      userId: out.user_id,
      tenantId: out.tenant_id,
      role: "manager",
    });
    const t = await db
      .selectFrom("tenants")
      .select("name")
      .where("id", "=", out.tenant_id)
      .executeTakeFirstOrThrow();
    expect(t.name).toBe("Trung tâm Thử");
  });

  it("mật khẩu < 20 ký tự, thiếu tham số, email trùng → thoát 1, không ghi gì", async () => {
    const count = async () =>
      Number((await db.selectFrom("tenants").select(db.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);
    const before = await count();
    const email = `bs-${randomUUID().slice(0, 8)}@example.test`;
    expect((await run(["--name", "X", "--email", email, "--password", "ngan-qua"])).code).toBe(1);
    expect((await run(["--name", "X", "--email", "khong-hop-le", "--password", pw()])).code).toBe(1);
    expect((await run(["--name", "X", "--email", email])).code).toBe(1);
    expect((await run(["--name", "  ", "--email", email, "--password", pw()])).code).toBe(1);
    const dupe = await run(["--name", "X", "--email", a.email, "--password", pw()]);
    expect(dupe.code).toBe(1);
    expect(dupe.stderr).toMatch(/email/);
    expect(await count()).toBe(before);
  });

  it("thiếu DATABASE_URL → thoát 2", async () => {
    const r = await run(["--name", "X", "--email", "a@example.test", "--password", pw()], {
      DATABASE_URL: "",
    });
    expect(r.code).toBe(2);
  });

  it("mật khẩu không xuất hiện trên stdout/stderr", async () => {
    const password = pw();
    const r = await run([
      "--name",
      "Kín",
      "--email",
      `k-${randomUUID().slice(0, 8)}@example.test`,
      "--password",
      password,
    ]);
    expect(r.stdout + r.stderr).not.toContain(password);
  });
});
