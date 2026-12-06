// Webhook SePay (T-011; SPEC S-005, S-006): HMAC trên raw body, timestamp ±300 s, giới hạn 64 KiB, lưu bền rồi mới trả thành công,
// lũy đẳng theo id giao dịch (kể cả đồng thời), cô lập tenant theo số tài khoản.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { MAX_BODY } from "../src/http.ts";
import { parseVnTime, registerBankAccount, secretFromEnv, signWebhook } from "../src/sepay/webhook.ts";
import { dropDatabase, freshDatabase, seedTenant, serve, type Tenant } from "./helpers.ts";

const SECRET = "bi-mat-webhook-thu-nghiem-0123456789";
const NOW = new Date("2027-01-05T03:00:00Z");
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let seq = 92_000;

const payload = (over: Record<string, unknown> = {}) => ({
  id: ++seq,
  gateway: "Vietcombank",
  transactionDate: "2027-01-05 10:00:00",
  accountNumber: "0011223344",
  code: null,
  content: "CHUYEN TIEN HP7K3M9Q2 NGUYEN VAN AN",
  transferType: "in",
  transferAmount: 1_800_000,
  accumulated: 0,
  subAccount: null,
  referenceCode: "FT27005ABC",
  description: "",
  ...over,
});

interface Opts {
  raw?: string | Buffer;
  ts?: string | number;
  sig?: string | null;
  tsHeader?: boolean;
  extra?: Record<string, string>;
}

async function send(body: unknown, o: Opts = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const raw = o.raw ?? JSON.stringify(body);
  const ts = o.ts ?? Math.floor(NOW.getTime() / 1000);
  const headers: Record<string, string> = { "content-type": "application/json", ...o.extra };
  if (o.tsHeader !== false) headers["x-sepay-timestamp"] = String(ts);
  if (o.sig !== null) headers["x-sepay-signature"] = o.sig ?? signWebhook(SECRET, ts, raw);
  const res = await fetch(`${base}/v1/webhooks/sepay`, { method: "POST", headers, body: raw });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const rows = (tenant: Tenant) =>
  withTenant(db, tenant.id, (tx) =>
    tx.selectFrom("bank_transactions").selectAll().orderBy("received_at").orderBy("id").execute(),
  );

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW, sepaySecret: SECRET }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  await registerBankAccount(db, a.id, "0011223344");
  await registerBankAccount(db, b.id, "9988776655");
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("nhận giao dịch hợp lệ (S-001 phần nhận)", () => {
  it("trả 200 {success:true}, lưu đủ trường, giờ Việt Nam đổi sang UTC, bộ khớp chạy sau khi lưu", async () => {
    const p = payload();
    const r = await send(p);
    expect(r).toEqual({ status: 200, json: { success: true } });
    const [row] = (await rows(a)).filter((x) => x.provider_tx_id === String(p.id));
    expect(row).toMatchObject({
      provider: "sepay",
      source: "webhook",
      reference_code: "FT27005ABC",
      account_number: "0011223344",
      direction: "in",
      amount_vnd: 1_800_000,
      content: "CHUYEN TIEN HP7K3M9Q2 NGUYEN VAN AN",
      match_status: "exception", // không có phiếu nào mang mã này: bộ khớp (T-012) chạy ngay sau khi lưu
    });
    expect(row?.occurred_at?.toISOString()).toBe("2027-01-05T03:00:00.000Z"); // 10:00 giờ VN
  });

  it("lưu nguyên byte bản thô (khoảng trắng, Unicode) và sha256 của nó", async () => {
    const p = payload({ content: "Nguyễn  Văn\tAn ✓" });
    const raw = `  ${JSON.stringify(p, null, 3)}\n`;
    expect((await send(p, { raw })).status).toBe(200);
    const row = (await rows(a)).find((x) => x.provider_tx_id === String(p.id));
    expect(row?.raw_body).toBe(raw);
    expect(row?.body_sha256).toBe(createHash("sha256").update(raw).digest("hex"));
  });

  it("không cần và không đọc Authorization; referenceCode rỗng → null; giao dịch tiền ra được lưu nhưng bỏ qua", async () => {
    const out = payload({ transferType: "out", referenceCode: "" });
    expect((await send(out, { extra: { authorization: "Bearer rac" } })).status).toBe(200);
    const row = (await rows(a)).find((x) => x.provider_tx_id === String(out.id));
    expect(row).toMatchObject({ direction: "out", match_status: "ignored", reference_code: null });
  });
});

describe("xác thực (S-005)", () => {
  it("thiếu header, chữ ký sai, chữ ký trên body parse lại, định dạng chữ ký sai → 401 và không ghi gì", async () => {
    const before = (await rows(a)).length;
    const p = payload();
    const raw = JSON.stringify(p);
    const pretty = JSON.stringify(p, null, 2); // cùng nội dung JSON, khác byte
    const ts = Math.floor(NOW.getTime() / 1000);
    const cases: [string, Promise<{ status: number }>][] = [
      ["thiếu chữ ký", send(p, { sig: null })],
      ["thiếu timestamp", send(p, { tsHeader: false })],
      ["chữ ký sai", send(p, { sig: `sha256=${"0".repeat(64)}` })],
      ["chữ ký của body khác", send(p, { sig: signWebhook(SECRET, ts, pretty) })],
      ["secret khác", send(p, { sig: signWebhook("secret-khac-0123456789abc", ts, raw) })],
      ["thiếu tiền tố sha256=", send(p, { sig: signWebhook(SECRET, ts, raw).slice(7) })],
      ["hex ngắn", send(p, { sig: "sha256=abcd" })],
      ["ký trên timestamp khác", send(p, { sig: signWebhook(SECRET, ts + 1, raw) })],
      ["timestamp không phải số", send(p, { ts: "abc", sig: signWebhook(SECRET, "abc", raw) })],
      ["timestamp rỗng", send(p, { ts: "", sig: signWebhook(SECRET, "", raw) })],
    ];
    for (const [label, pending] of cases) expect((await pending).status, label).toBe(401);
    expect((await rows(a)).length).toBe(before);
  });

  it("timestamp lệch quá 300 giây (cả hai phía) → 401; đúng 300 giây vẫn nhận", async () => {
    const now = Math.floor(NOW.getTime() / 1000);
    const before = (await rows(a)).length;
    expect((await send(payload(), { ts: now - 301 })).status).toBe(401);
    expect((await send(payload(), { ts: now + 301 })).status).toBe(401);
    expect((await rows(a)).length).toBe(before);
    expect((await send(payload(), { ts: now - 300 })).status).toBe(200);
    expect((await send(payload(), { ts: now + 300 })).status).toBe(200);
  });

  it("chữ ký hex viết hoa vẫn hợp lệ (cùng giá trị)", async () => {
    const p = payload();
    const raw = JSON.stringify(p);
    const ts = Math.floor(NOW.getTime() / 1000);
    expect(
      (await send(p, { sig: `sha256=${signWebhook(SECRET, ts, raw).slice(7).toUpperCase()}` })).status,
    ).toBe(200);
  });

  it("thân > 64 KiB → 413, không ghi; đúng 64 KiB không bị chặn vì kích thước", async () => {
    const before = (await rows(a)).length;
    const big = JSON.stringify(payload({ content: "x".repeat(MAX_BODY) }));
    expect((await send(null, { raw: big })).status).toBe(413);
    expect((await rows(a)).length).toBe(before);
    const pad = JSON.stringify(payload({ content: "" }));
    const fit = JSON.stringify(payload({ content: "y".repeat(MAX_BODY - pad.length) }));
    expect(Buffer.byteLength(fit)).toBe(MAX_BODY);
    expect((await send(null, { raw: fit })).status).toBe(200);
  });
});

describe("lũy đẳng và đồng thời (S-006)", () => {
  it("gửi lại cùng id: vẫn 200, đúng một dòng, bản đầu giữ nguyên", async () => {
    const p = payload();
    expect((await send(p)).status).toBe(200);
    const replay = { ...p, content: "NOI DUNG KHAC" };
    expect(await send(replay)).toEqual({ status: 200, json: { success: true } });
    const same = (await rows(a)).filter((x) => x.provider_tx_id === String(p.id));
    expect(same).toHaveLength(1);
    expect(same[0]?.content).toBe("CHUYEN TIEN HP7K3M9Q2 NGUYEN VAN AN");
  });

  it("20 yêu cầu đồng thời cùng id → tất cả 200, đúng một dòng", async () => {
    const p = payload();
    const rs = await Promise.all(Array.from({ length: 20 }, () => send(p)));
    expect(rs.every((r) => r.status === 200 && r.json.success === true)).toBe(true);
    expect((await rows(a)).filter((x) => x.provider_tx_id === String(p.id))).toHaveLength(1);
  });

  it("khác id cùng nội dung và số tiền → hai dòng riêng (khớp phiếu xử lý ở T-012)", async () => {
    const x = payload();
    const y = payload();
    await Promise.all([send(x), send(y)]);
    const ids = (await rows(a)).map((r) => r.provider_tx_id);
    expect(ids).toContain(String(x.id));
    expect(ids).toContain(String(y.id));
  });

  it("cùng id ở hai trung tâm khác nhau là hai giao dịch độc lập", async () => {
    const id = ++seq;
    await send(payload({ id }));
    await send(payload({ id, accountNumber: "9988776655", content: "B" }));
    expect((await rows(a)).filter((r) => r.provider_tx_id === String(id))).toHaveLength(1);
    expect((await rows(b)).filter((r) => r.provider_tx_id === String(id))).toHaveLength(1);
  });
});

describe("tenant theo số tài khoản", () => {
  it("giao dịch vào đúng trung tâm; tài khoản lạ → 200 {success:true} nhưng không ghi gì (hợp đồng §3); thiếu số tài khoản → 400", async () => {
    const p = payload({ accountNumber: "9988776655", content: "RIENG B" });
    expect((await send(p)).status).toBe(200);
    expect((await rows(a)).some((r) => r.content === "RIENG B")).toBe(false);
    expect((await rows(b)).some((r) => r.content === "RIENG B")).toBe(true);
    const total = (await rows(a)).length + (await rows(b)).length;
    const unknown = await send(payload({ accountNumber: "0000000000" }));
    expect(unknown.status).toBe(200);
    expect(unknown.json).toStrictEqual({ success: true });
    expect((await send(payload({ accountNumber: undefined }))).status).toBe(400);
    expect((await rows(a)).length + (await rows(b)).length).toBe(total);
  });

  it("số tài khoản đã thuộc trung tâm khác không đăng ký lại được", async () => {
    await expect(registerBankAccount(db, b.id, "0011223344")).rejects.toThrow();
    await expect(registerBankAccount(db, a.id, "0011223344")).resolves.toBeUndefined(); // lặp lại an toàn
  });
});

describe("payload sai (chữ ký đúng)", () => {
  const bads: [string, Record<string, unknown>][] = [
    ["thiếu id", { id: undefined }],
    ["id không phải số", { id: "92704" }],
    ["id âm", { id: -1 }],
    ["số tiền 0", { transferAmount: 0 }],
    ["số tiền âm", { transferAmount: -5 }],
    ["số tiền lẻ", { transferAmount: 1.5 }],
    ["số tiền chuỗi", { transferAmount: "1800000" }],
    ["số tiền > 2^53", { transferAmount: 2 ** 60 }],
    ["transferType lạ", { transferType: "both" }],
    ["ngày sai", { transactionDate: "2027-02-30 10:00:00" }],
    ["ngày thiếu giờ", { transactionDate: "2027-01-05" }],
    ["nội dung không phải chuỗi", { content: 123 }],
    ["nội dung có NUL", { content: "a\u0000b" }],
    ["giây tràn", { transactionDate: "2027-01-05 10:30:99" }],
    ["phút tràn", { transactionDate: "2027-01-05 10:61:00" }],
  ];
  it.each(bads)("%s → 400, lưu bản thô trạng thái invalid (một lần dù gửi lại)", async (_label, over) => {
    const p = payload({ content: `SAI-${_label}`, ...over });
    const body = JSON.stringify(p);
    const before = (await rows(a)).filter((r) => r.match_status === "invalid").length;
    expect((await send(null, { raw: body })).status).toBe(400);
    expect((await send(null, { raw: body })).status).toBe(400);
    const invalid = (await rows(a)).filter((r) => r.match_status === "invalid");
    expect(invalid).toHaveLength(before + 1);
    expect(invalid.at(-1)).toMatchObject({ amount_vnd: null, provider_tx_id: null });
  });

  it("không phải JSON hoặc không phải object (chữ ký đúng) → 400, không ghi", async () => {
    const before = (await rows(a)).length;
    for (const raw of ["không phải json", "[1,2]", "null", ""])
      expect((await send(null, { raw })).status, raw).toBe(400);
    expect((await rows(a)).length).toBe(before);
  });
});

describe("NUL trong số tài khoản và khớp bù", () => {
  it("accountNumber có NUL → 400 (không phải 500), không ghi gì", async () => {
    const before = (await rows(a)).length;
    const r = await send(payload({ accountNumber: "0011223344\u0000" }));
    expect(r.status).toBe(400);
    expect((await rows(a)).length).toBe(before);
  });

  it("giao dịch kẹt pending được quét lại ở webhook kế tiếp của trung tâm", async () => {
    const stuck = ++seq;
    await withTenant(db, a.id, (tx) =>
      tx
        .insertInto("bank_transactions")
        .values({
          provider_tx_id: String(stuck),
          direction: "in",
          amount_vnd: 10,
          content: "khong ma",
          occurred_at: NOW,
          raw_body: "{}",
          body_sha256: "1".repeat(64),
        })
        .execute(),
    );
    expect((await send(payload())).status).toBe(200);
    expect((await rows(a)).find((x) => x.provider_tx_id === String(stuck))?.match_status).toBe("exception");
  });
});

describe("cấu hình và lỗi lưu trữ", () => {
  it("chưa cấu hình secret → 503 (đóng an toàn); secret ngắn bị từ chối lúc khởi động", async () => {
    const prev = process.env.SEPAY_WEBHOOK_SECRET;
    delete process.env.SEPAY_WEBHOOK_SECRET;
    const bare = await serve(db, { now: () => NOW });
    try {
      const raw = JSON.stringify(payload());
      const ts = Math.floor(NOW.getTime() / 1000);
      const res = await fetch(`${bare.base}/v1/webhooks/sepay`, {
        method: "POST",
        headers: { "x-sepay-timestamp": String(ts), "x-sepay-signature": signWebhook(SECRET, ts, raw) },
        body: raw,
      });
      expect(res.status).toBe(503);
    } finally {
      await bare.close();
      if (prev !== undefined) process.env.SEPAY_WEBHOOK_SECRET = prev;
    }
    expect(() => secretFromEnv({ SEPAY_WEBHOOK_SECRET: "ngan" })).toThrow();
    expect(secretFromEnv({})).toBeUndefined();
  });

  it("lỗi DB khi lưu → 500 (không trả thành công để SePay gửi lại); khôi phục rồi gửi lại thì lưu được", async () => {
    const p = payload();
    await db.schema.alterTable("bank_transactions").renameTo("bank_transactions_tam").execute();
    try {
      const r = await send(p);
      expect(r.status).toBe(500);
      expect(r.json.success).toBeUndefined();
    } finally {
      await db.schema.alterTable("bank_transactions_tam").renameTo("bank_transactions").execute();
    }
    expect((await send(p)).status).toBe(200);
    expect((await rows(a)).filter((x) => x.provider_tx_id === String(p.id))).toHaveLength(1);
  });
});

describe("parseVnTime", () => {
  it("đổi giờ VN sang UTC, từ chối ngày không tồn tại", () => {
    expect(parseVnTime("2027-01-05 06:30:00")?.toISOString()).toBe("2027-01-04T23:30:00.000Z");
    expect(parseVnTime("2028-02-29 00:00:00")?.toISOString()).toBe("2028-02-28T17:00:00.000Z");
    expect(parseVnTime("2027-02-29 00:00:00")).toBeNull();
    expect(parseVnTime("2027-01-05 24:00:00")).toBeNull();
    expect(parseVnTime("2027-01-05T10:00:00")).toBeNull();
    expect(parseVnTime("2027-01-05 10:30:99")).toBeNull();
    expect(parseVnTime("2027-01-05 10:60:00")).toBeNull();
    expect(parseVnTime(5)).toBeNull();
  });
});
