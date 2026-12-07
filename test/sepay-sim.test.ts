// Giả lập SePay (T-013): payload đúng định dạng tài liệu, ký đúng, gửi qua HTTP thật vào webhook của dự án; chỉ gửi tới localhost.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildPayload,
  nextSimId,
  parseSimArgs,
  SimError,
  type SimOptions,
  sendSepayWebhook,
  vnTimestamp,
} from "../scripts/sepay-sim.ts";
import type { Db } from "../src/db.ts";
import { registerBankAccount } from "../src/sepay/webhook.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve } from "./helpers.ts";

const run = promisify(execFile);
const SECRET = "bi-mat-gia-lap-sepay-0123456789";
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let token: string;
let student: string;
let code: string;
let invoice: string;

const opts = (over: Partial<SimOptions> = {}): SimOptions => ({
  url: base,
  secret: SECRET,
  accountNumber: "0011223344",
  amountVnd: 1_800_000,
  content: `CHUYEN TIEN ${code} GIA LAP`,
  ...over,
});
const status = async () =>
  (
    (await call(base, "GET", `/v1/invoices?student_id=${student}`, undefined, token)).json.items as {
      status: string;
    }[]
  )[0]?.status;

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { sepaySecret: SECRET }));
  const t = await seedTenant(db, "sim");
  await registerBankAccount(db, t.id, "0011223344");
  token = await loginAs(base, t);
  const branch = String((await call(base, "POST", "/v1/branches", { name: "CS" }, token)).json.id);
  const cls = String(
    (
      await call(
        base,
        "POST",
        "/v1/classes",
        { branch_id: branch, name: "L", tuition_rule: { type: "monthly", amount_vnd: 1_800_000 } },
        token,
      )
    ).json.id,
  );
  student = String(
    (
      await call(
        base,
        "POST",
        "/v1/students",
        { full_name: "A", birth_date: "2000-01-01", branch_id: branch },
        token,
      )
    ).json.id,
  );
  await call(
    base,
    "POST",
    "/v1/enrollments",
    { student_id: student, class_id: cls, start_date: "2020-01-01" },
    token,
  );
  const month = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
  await call(base, "POST", "/v1/invoices/generate", { period: month }, token);
  const inv = (
    (await call(base, "GET", `/v1/invoices?student_id=${student}`, undefined, token)).json.items as {
      id: string;
      payment_code: string;
    }[]
  )[0];
  if (!inv) throw new Error("không có phiếu");
  code = inv.payment_code;
  invoice = inv.id;
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("payload đúng định dạng tài liệu SePay", () => {
  it("đủ trường, kiểu đúng, giờ Việt Nam, code lấy từ nội dung (null khi không có)", () => {
    const at = new Date("2027-01-05T03:00:00Z");
    const p = buildPayload(opts({ id: 777, at, content: "CK HP0000000 AN" }));
    expect(p).toEqual({
      id: 777,
      gateway: "Vietcombank",
      transactionDate: "2027-01-05 10:00:00",
      accountNumber: "0011223344",
      code: "HP0000000",
      content: "CK HP0000000 AN",
      transferType: "in",
      transferAmount: 1_800_000,
      accumulated: 0,
      subAccount: null,
      referenceCode: "SIM777",
      description: "BankAPINotify CK HP0000000 AN",
    });
    expect(buildPayload(opts({ content: "hoc phi", at })).code).toBeNull();
    expect(buildPayload(opts({ referenceCode: null, at })).referenceCode).toBeNull();
    expect(vnTimestamp(new Date("2027-12-31T18:30:00Z"))).toBe("2028-01-01 01:30:00");
  });

  it("id tăng dần và không trùng", () => {
    const ids = Array.from({ length: 50 }, () => nextSimId());
    expect(new Set(ids).size).toBe(50);
    expect([...ids].sort((x, y) => x - y)).toEqual(ids);
  });
});

describe("gửi vào webhook của dự án", () => {
  it("đúng mã + đúng tiền → 200 success và phiếu được gạch; gửi lại cùng id vẫn 200, không ghi có hai lần", async () => {
    const id = nextSimId();
    expect(await sendSepayWebhook(opts({ id }))).toEqual({ status: 200, body: { success: true } });
    expect(await status()).toBe("paid");
    expect((await sendSepayWebhook(opts({ id }))).status).toBe(200);
    const led = (await call(base, "GET", `/v1/students/${student}/ledger`, undefined, token)).json;
    expect((led.entries as { kind: string }[]).filter((e) => e.kind === "credit")).toHaveLength(1);
    expect(led.balance_vnd).toBe(0);
    void invoice;
  });

  it("chữ ký sai → 401; tiền ra và nội dung tự do vẫn được webhook nhận", async () => {
    expect((await sendSepayWebhook(opts({ badSignature: true }))).status).toBe(401);
    expect((await sendSepayWebhook(opts({ transferType: "out" }))).status).toBe(200);
    expect(await sendSepayWebhook(opts({ content: "hoc phi be An", amountVnd: 5 }))).toEqual({
      status: 200,
      body: { success: true },
    });
  });
});

describe("an toàn đầu vào", () => {
  it("chỉ gửi tới localhost trừ khi --allow-remote; secret ngắn/số tiền sai bị từ chối trước khi gửi", async () => {
    await expect(sendSepayWebhook(opts({ url: "https://example.com" }))).rejects.toThrow(SimError);
    await expect(sendSepayWebhook(opts({ url: "ftp://localhost" }))).rejects.toThrow(SimError);
    await expect(sendSepayWebhook(opts({ url: "khong-phai-url" }))).rejects.toThrow(SimError);
    await expect(sendSepayWebhook(opts({ secret: "ngan" }))).rejects.toThrow(SimError);
    await expect(sendSepayWebhook(opts({ amountVnd: 0 }))).rejects.toThrow(SimError);
    await expect(sendSepayWebhook(opts({ amountVnd: 1.5 }))).rejects.toThrow(SimError);
  });

  it("đọc tham số dòng lệnh; thiếu secret/account/amount hoặc sai định dạng → lỗi", () => {
    const env = { SEPAY_WEBHOOK_SECRET: SECRET };
    expect(
      parseSimArgs(["--account", "1", "--amount", "100", "--invoice-code", "HPAAAAAAA", "--out"], env),
    ).toMatchObject({
      accountNumber: "1",
      amountVnd: 100,
      content: "CHUYEN TIEN HPAAAAAAA SIMULATOR",
      transferType: "out",
      url: "http://127.0.0.1:3000",
    });
    expect(
      parseSimArgs(["--account", "1", "--amount", "100", "--content", "tu do", "--id", "9"], env),
    ).toMatchObject({ content: "tu do", id: 9 });
    expect(() => parseSimArgs(["--account", "1", "--amount", "100"], {})).toThrow(SimError);
    expect(() => parseSimArgs(["--amount", "100"], env)).toThrow(SimError);
    expect(() => parseSimArgs(["--account", "1"], env)).toThrow(SimError);
    expect(() => parseSimArgs(["--account", "1", "--amount", "-5"], env)).toThrow(SimError);
    expect(() => parseSimArgs(["--account", "1", "--amount", "1", "--id", "x"], env)).toThrow(SimError);
    expect(() => parseSimArgs(["--account", "1", "--amount", "1", "--la"], env)).toThrow(SimError);
  });

  it("chạy như lệnh: in một dòng JSON, thoát 0 khi thành công, 1 khi chữ ký sai, 2 khi thiếu cấu hình", async () => {
    const env = { ...process.env, SEPAY_WEBHOOK_SECRET: SECRET };
    const args = [
      "scripts/sepay-sim.ts",
      "--url",
      base,
      "--account",
      "0011223344",
      "--amount",
      "10",
      "--content",
      "tu do",
    ];
    const ok = await run("node", args, { env });
    expect(JSON.parse(ok.stdout)).toEqual({ status: 200, body: { success: true } });
    const bad = await run("node", [...args, "--bad-signature"], { env }).catch((e) => e);
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).status).toBe(401);
    const nosecret = await run("node", args, { env: { ...process.env, SEPAY_WEBHOOK_SECRET: "" } }).catch(
      (e) => e,
    );
    expect(nosecret.code).toBe(2);
  });
});
