// Xác minh quyền sở hữu tài khoản ngân hàng (AUD-SEC-001, D-026; hợp đồng §3, F-004/F-011). Trước đây trung tâm khai
// số trước (kể cả số dự kiến thuộc trung tâm khác) là giữ số ngay, webhook định tuyến theo account_number mà không
// chứng minh sở hữu. Nay: tài khoản mới ở trạng thái chờ xác minh; webhook chỉ định tuyến khi nội dung giao dịch
// chứa đúng verification_code (hoặc tài khoản đã xác minh từ trước).
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.ts";
import { signWebhook } from "../src/sepay/webhook.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const SECRET = "bi-mat-xac-minh-tai-khoan-0123456789";
const NOW = new Date("2027-04-01T03:00:00Z");
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let mgr: string;
let mgrB: string;
let seq = 1;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);
const del = (path: string, token = mgr) => call(base, "DELETE", path, undefined, token);

async function userWithToken(role: string, token = mgr): Promise<{ id: string; token: string }> {
  const email = `${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = randomBytes(12).toString("base64url");
  const r = await post("/v1/users", { email, password, role }, token);
  expect(r.status).toBe(201);
  const l = await call(base, "POST", "/v1/login", { email, password });
  return { id: String(r.json.id), token: String(l.json.token) };
}

async function webhook(accountNumber: string, content: string, amount = 100_000) {
  const id = seq++;
  const raw = JSON.stringify({
    id,
    accountNumber,
    transferType: "in",
    transferAmount: amount,
    content,
    transactionDate: "2027-04-01 10:00:00",
  });
  const ts = Math.floor(NOW.getTime() / 1000);
  const res = await fetch(`${base}/v1/webhooks/sepay`, {
    method: "POST",
    headers: { "x-sepay-timestamp": String(ts), "x-sepay-signature": signWebhook(SECRET, ts, raw) },
    body: raw,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW, sepaySecret: SECRET }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("tạo tài khoản: chờ xác minh, không chiếm được bằng cách khai trước", () => {
  it("POST trả verified:false + mã; webhook không đúng mã không định tuyến vào trung tâm đã khai", async () => {
    const created = await post("/v1/bank-accounts", { account_number: "0099110022" });
    expect(created.status).toBe(201);
    expect(created.json.verified).toBe(false);
    const code = String(created.json.verification_code);
    expect(code).toMatch(/^XM-[0-9A-HJKMNP-TV-Z]{8}$/);

    const list = await get("/v1/bank-accounts");
    const item = (list.json.items as { account_number: string; verified: boolean }[]).find(
      (x) => x.account_number === "0099110022",
    );
    expect(item).toMatchObject({ verified: false });

    // Phụ huynh chuyển khoản thật (không biết mã xác minh) → webhook vẫn 200 (SePay không gửi lại) nhưng KHÔNG
    // ghi gì vào trung tâm A: coi như "không rõ chủ", đúng hành vi trước đây khi chưa ai khai số.
    const wh = await webhook("0099110022", "CHUYEN TIEN HOC PHI", 1_800_000);
    expect(wh.status).toBe(200);
    expect(wh.json).toEqual({ success: true });
    const stillPending = await get("/v1/bank-accounts");
    expect(
      (stillPending.json.items as { account_number: string; verified: boolean }[]).find(
        (x) => x.account_number === "0099110022",
      )?.verified,
    ).toBe(false);
  });

  it("webhook có đúng mã → xác minh ngay và giao dịch đó được ghi nhận cho trung tâm", async () => {
    const created = await post("/v1/bank-accounts", { account_number: "0099110033" });
    const code = String(created.json.verification_code);
    const wh = await webhook("0099110033", `chuyen khoan xac minh ${code.toLowerCase()} `, 5_000);
    expect(wh.status).toBe(200);
    const list = await get("/v1/bank-accounts");
    const item = (
      list.json.items as { account_number: string; verified: boolean; verification_code: string | null }[]
    ).find((x) => x.account_number === "0099110033");
    expect(item).toMatchObject({ verified: true, verification_code: null });
    // Giao dịch xác minh tự nó cũng được khớp/đưa vào exceptions như một giao dịch bình thường, không mất.
    const exc = await get("/v1/payment-exceptions");
    expect((exc.json.items as { amount_vnd: number }[]).some((e) => e.amount_vnd === 5_000)).toBe(true);
  });

  it("khai hớt số của trung tâm khác không còn chiếm được dữ liệu; chủ thật xoá tay rồi tự khai lại được", async () => {
    const squat = await post("/v1/bank-accounts", { account_number: "0099110044" }, mgrB); // B khai trước
    expect(squat.status).toBe(201);
    // Trung tâm A (chủ thật) chưa khai được vì số đã bị B giữ (409) — đây là nợ còn lại của thiết kế (một người
    // khai trước luôn giữ được số), nhưng B không đọc/ghi được gì của A chừng nào B chưa xác minh.
    expect((await post("/v1/bank-accounts", { account_number: "0099110044" }, mgr)).status).toBe(409);
    const wh = await webhook("0099110044", "HP mot hoc phi that", 2_000_000);
    expect(wh.status).toBe(200);
    expect((await get("/v1/payment-exceptions", mgrB)).json.items as unknown[]).toHaveLength(0); // B không nhận được gì dù đã khai trước
    // B hoặc người vận hành gỡ tài khoản khai nhầm/giữ chỗ → A khai lại và xác minh được bình thường.
    expect((await del(`/v1/bank-accounts/${squat.json.id}`, mgrB)).status).toBe(200);
    const reclaim = await post("/v1/bank-accounts", { account_number: "0099110044" }, mgr);
    expect(reclaim.status).toBe(201);
    const wh2 = await webhook("0099110044", `tra lai ${String(reclaim.json.verification_code)}`, 2_000_000);
    expect(wh2.status).toBe(200);
    const mine = (await get("/v1/payment-exceptions")).json.items as { amount_vnd: number }[];
    expect(mine.some((e) => e.amount_vnd === 2_000_000)).toBe(true);
  });

  it("xoá: chỉ chủ (404 chéo trung tâm), chỉ manager (403), id không tồn tại → 404", async () => {
    const created = await post("/v1/bank-accounts", { account_number: "0099110055" });
    expect((await del(`/v1/bank-accounts/${created.json.id}`, mgrB)).status).toBe(404);
    for (const role of ["teacher", "parent", "accountant"]) {
      const u = await userWithToken(role);
      expect((await del(`/v1/bank-accounts/${created.json.id}`, u.token)).status, role).toBe(403);
    }
    expect((await del("/v1/bank-accounts/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await del(`/v1/bank-accounts/${created.json.id}`)).status).toBe(200);
    expect((await del(`/v1/bank-accounts/${created.json.id}`)).status).toBe(404); // xoá hai lần → 404 lần sau
  });
});
