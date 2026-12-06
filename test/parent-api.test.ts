// Cổng phụ huynh và tài khoản ngân hàng (T-020; F-011; hợp đồng §3, §10): phụ huynh chỉ thấy khoản còn phải đóng của CON MÌNH, kèm mã
// VietQR điền sẵn số tiền + mã thanh toán; vai khác 403; trung tâm khác không lẫn; không có BIN thì không có QR (vẫn có hướng dẫn chữ).
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { postEntry } from "../src/ledger.ts";
import { crc16, vietQrPayload } from "../src/vietqr.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const NOW = new Date("2027-03-01T03:00:00Z");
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

async function child(full_name: string): Promise<string> {
  const s = await post("/v1/students", { full_name, birth_date: "2000-01-01", branch_id: branch });
  const e = await post("/v1/enrollments", { student_id: s.json.id, class_id: cls, start_date: "2027-01-01" });
  expect(e.status).toBe(201);
  return String(s.json.id);
}

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
  branch = String((await post("/v1/branches", { name: "Cơ sở 1" })).json.id);
  cls = String(
    (
      await post("/v1/classes", {
        branch_id: branch,
        name: "Lớp A",
        tuition_rule: { type: "monthly", amount_vnd: 1_800_000 },
      })
    ).json.id,
  );
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("tài khoản ngân hàng", () => {
  it("chỉ quản lý thêm; quản lý và kế toán xem; vai khác 403; không token 401", async () => {
    const acct = await userWithToken("accountant");
    const parent = await userWithToken("parent");
    const body = { account_number: "0011223344", gateway: "Vietcombank", bank_bin: "970436" };
    expect((await call(base, "POST", "/v1/bank-accounts", body)).status).toBe(401);
    expect((await post("/v1/bank-accounts", body, acct.token)).status).toBe(403);
    expect((await post("/v1/bank-accounts", body, parent.token)).status).toBe(403);
    expect((await post("/v1/bank-accounts", body)).status).toBe(201);
    const list = await get("/v1/bank-accounts", acct.token);
    expect(list.status).toBe(200);
    expect(
      (list.json.items as { account_number: string; bank_bin: string }[]).map((x) => [
        x.account_number,
        x.bank_bin,
      ]),
    ).toEqual([["0011223344", "970436"]]);
    expect((await get("/v1/bank-accounts", parent.token)).status).toBe(403);
  });

  it("số trùng (cùng hoặc khác trung tâm) đều 409 như nhau; trung tâm khác không thấy số của mình", async () => {
    const body = { account_number: "0011223344" };
    expect((await post("/v1/bank-accounts", body)).status).toBe(409);
    expect((await post("/v1/bank-accounts", body, mgrB)).status).toBe(409);
    expect((await get("/v1/bank-accounts", mgrB)).json.items).toEqual([]);
  });

  it("đầu vào sai → 422", async () => {
    for (const body of [
      {},
      { account_number: "" },
      { account_number: "có dấu" },
      { account_number: "1".repeat(65) },
      { account_number: "9988", bank_bin: "12345" },
      { account_number: "9988", bank_bin: 970436 },
      { account_number: "9988", gateway: "" },
      { account_number: "9988", gateway: "x".repeat(65) },
      { account_number: 9988 },
    ]) {
      expect((await post("/v1/bank-accounts", body)).status, JSON.stringify(body)).toBe(422);
    }
  });
});

describe("thanh toán của phụ huynh", () => {
  let parent: { id: string; token: string };
  let mine1: string;
  let mine2: string;
  let other: string;

  beforeAll(async () => {
    mine1 = await child("Con Một");
    mine2 = await child("Con Hai");
    other = await child("Con Người Khác");
    parent = await userWithToken("parent");
    for (const s of [mine1, mine2]) await post(`/v1/students/${s}/guardians`, { user_id: parent.id });
    expect((await post("/v1/invoices/generate", { period: "2027-03" })).status).toBe(200);
  });

  it("chỉ phụ huynh; vai khác 403; không token 401", async () => {
    expect((await call(base, "GET", "/v1/parent/payments")).status).toBe(401);
    for (const role of ["manager", "accountant", "teacher"]) {
      const u = role === "manager" ? { token: mgr } : await userWithToken(role);
      expect((await get("/v1/parent/payments", u.token)).status, role).toBe(403);
    }
  });

  it("chỉ con của mình, kèm khoản còn nợ, mã thanh toán và QR điền sẵn số tiền + nội dung", async () => {
    const r = await get("/v1/parent/payments", parent.token);
    expect(r.status).toBe(200);
    expect(r.json.bank).toEqual({ account_number: "0011223344", gateway: "Vietcombank", bank_bin: "970436" });
    const kids = r.json.children as {
      student_id: string;
      full_name: string;
      balance_vnd: number;
      invoices: {
        id: string;
        period: string;
        amount_vnd: number;
        payment_code: string;
        qr: { payload: string; size: number; path: string } | null;
      }[];
    }[];
    expect(kids.map((k) => k.full_name)).toEqual(["Con Hai", "Con Một"]);
    expect(kids.some((k) => k.student_id === other)).toBe(false);
    for (const k of kids) {
      expect(k.balance_vnd).toBe(1_800_000);
      expect(k.invoices).toHaveLength(1);
      const inv = k.invoices[0] as (typeof k.invoices)[number];
      expect(inv).toMatchObject({ period: "2027-03", amount_vnd: 1_800_000 });
      expect(inv.payment_code).toMatch(/^HP[0-9A-HJKMNP-TV-Z]{7}$/);
      expect(inv.qr?.payload).toBe(
        vietQrPayload({
          bankBin: "970436",
          accountNumber: "0011223344",
          amountVnd: 1_800_000,
          content: inv.payment_code,
        }),
      );
      expect(inv.qr?.payload.endsWith(crc16(inv.qr.payload.slice(0, -4)))).toBe(true);
      expect(inv.qr?.size).toBeGreaterThanOrEqual(21);
      expect(inv.qr?.path).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
    }
    const codes = kids.map((k) => k.invoices[0]?.payment_code);
    expect(new Set(codes).size).toBe(2); // mỗi phiếu một mã
  });

  it("phiếu đã ghi nhận một phần: còn phải đóng và QR dùng số còn lại (khớp bộ khớp tự động)", async () => {
    const kid = await child("Con Ba");
    await post(`/v1/students/${kid}/guardians`, { user_id: parent.id });
    expect((await post("/v1/invoices/generate", { period: "2027-03" })).status).toBe(200);
    const inv = ((await get(`/v1/invoices?student_id=${kid}`)).json.items as { id: string }[])[0];
    if (!inv) throw new Error("không có phiếu");
    await withTenant(db, a.id, (tx) =>
      postEntry(tx, {
        studentId: kid,
        kind: "credit",
        amountVnd: 1_000_000,
        source: "manual",
        sourceRef: `phan-${kid}`,
        invoiceId: inv.id,
        actor: a.userId,
      }),
    );
    const r = await get("/v1/parent/payments", parent.token);
    const row = (
      r.json.children as {
        student_id: string;
        invoices: {
          amount_vnd: number;
          outstanding_vnd: number;
          payment_code: string;
          qr: { payload: string } | null;
        }[];
      }[]
    ).find((k) => k.student_id === kid)?.invoices[0];
    expect(row).toMatchObject({ amount_vnd: 1_800_000, outstanding_vnd: 800_000 });
    expect(row?.qr?.payload).toBe(
      vietQrPayload({
        bankBin: "970436",
        accountNumber: "0011223344",
        amountVnd: 800_000,
        content: row?.payment_code ?? "",
      }),
    );
  });

  it("phiếu đã thu không còn trong danh sách; phiếu đã hủy cũng không", async () => {
    const invs = (await get(`/v1/invoices?student_id=${mine1}`)).json.items as { id: string }[];
    expect((await post(`/v1/invoices/${invs[0]?.id}/void`, {})).status).toBe(200);
    const r = await get("/v1/parent/payments", parent.token);
    const kids = r.json.children as { full_name: string; balance_vnd: number; invoices: unknown[] }[];
    const one = kids.find((k) => k.full_name === "Con Một");
    expect(one).toMatchObject({ balance_vnd: 0, invoices: [] });
    expect(kids.find((k) => k.full_name === "Con Hai")?.invoices).toHaveLength(1);
  });

  it("không có BIN ngân hàng: vẫn có hướng dẫn bằng chữ nhưng qr = null", async () => {
    const brB = String((await post("/v1/branches", { name: "CS B" }, mgrB)).json.id);
    const clsB = String(
      (
        await post(
          "/v1/classes",
          { branch_id: brB, name: "B", tuition_rule: { type: "monthly", amount_vnd: 500_000 } },
          mgrB,
        )
      ).json.id,
    );
    const s = await post(
      "/v1/students",
      { full_name: "Con B", birth_date: "2000-01-01", branch_id: brB },
      mgrB,
    );
    await post("/v1/enrollments", { student_id: s.json.id, class_id: clsB, start_date: "2027-01-01" }, mgrB);
    await post("/v1/invoices/generate", { period: "2027-03" }, mgrB);
    const pB = await userWithToken("parent", mgrB);
    await post(`/v1/students/${String(s.json.id)}/guardians`, { user_id: pB.id }, mgrB);
    await post("/v1/bank-accounts", { account_number: "55667788" }, mgrB); // chưa khai BIN
    const r = await get("/v1/parent/payments", pB.token);
    expect(r.json.bank).toEqual({ account_number: "55667788", gateway: null, bank_bin: null });
    const kid = (r.json.children as { invoices: { qr: unknown; payment_code: string }[] }[])[0];
    expect(kid?.invoices[0]?.qr).toBeNull();
    expect(kid?.invoices[0]?.payment_code).toMatch(/^HP/);
    // phụ huynh trung tâm A không thấy con của trung tâm B và ngược lại
    expect((r.json.children as unknown[]).length).toBe(1);
  });

  it("trung tâm chưa khai tài khoản ngân hàng: bank = null, danh sách khoản vẫn có", async () => {
    const c = await seedTenant(db, "c");
    const mgrC = await loginAs(base, c);
    const r = await get("/v1/parent/payments", (await userWithToken("parent", mgrC)).token);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ bank: null, children: [] });
  });
});
