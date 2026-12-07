// S-005 xác thực webhook SePay bằng HMAC-SHA256 (AC-005): 401 / 413, không lưu gì, kèm ca đúng đối chứng.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { nextMarker, type SepayTx, sendWebhook, signBody } from "./support/sepay.ts";
import { Tenant, type UnpaidSetup } from "./support/tenant.ts";
import { entriesOfKind, eventually, lazyOnce } from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s005");
  t = await Tenant.create(app, "s005");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

async function freshTx(extraContent = ""): Promise<{ setup: UnpaidSetup; payload: SepayTx; marker: string }> {
  const setup = await t.makeUnpaid();
  const marker = nextMarker();
  const payload = t.payload({
    amount: 1_800_000,
    content: `CHUYEN TIEN ${setup.invoice.payment_code} ${marker}${extraContent}`,
  });
  return { setup, payload, marker };
}

/** Sau một yêu cầu bị từ chối: phiếu chưa thu, sổ chỉ có ghi nợ, không có mục lệch nào cho giao dịch. */
async function expectNothingStored(setup: UnpaidSetup, marker: string) {
  const [invoice] = await t.invoices({ student_id: setup.studentId });
  expect(invoice?.status).toBe("unpaid");
  const ledger = await t.ledger(setup.studentId);
  expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
  expect(ledger.balance_vnd).toBe(1_800_000);
  for (const status of ["open", "assigned", "refunded_offline", "ignored"]) {
    expect(await t.findException(marker, status)).toBeUndefined();
  }
}

/** Chứng minh yêu cầu bị từ chối không để lại dấu: cùng id giao dịch gửi lại đúng chữ ký vẫn xử lý bình thường, đúng một credit. */
async function expectCorrectRetryWorks(setup: UnpaidSetup, payload: SepayTx) {
  const res = await t.send(payload);
  expect(res.status).toBe(200);
  expect(res.json).toStrictEqual({ success: true });
  await eventually(async () => {
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("paid");
  });
  const ledger = await t.ledger(setup.studentId);
  expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
  expect(ledger.balance_vnd).toBe(0);
}

const UNAUTHORIZED = { error: "unauthorized" };

describe("S-005 ca đúng đối chứng (không phải luôn từ chối)", () => {
  it("S-005 chữ ký đúng trên raw body + timestamp hiện tại → 200 {success:true} và giao dịch được gạch nợ", async () => {
    const { setup, payload } = await freshTx();
    const res = await t.send(payload);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
  });

  it("S-005 chữ ký tính trên đúng byte raw body có định dạng riêng (thụt lề, xuống dòng cuối) → 200", async () => {
    const { setup, payload } = await freshTx();
    const raw = `${JSON.stringify(payload, null, 2)}\n`;
    const res = await sendWebhook(app, { rawBody: raw });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
  });

  it("S-005 chữ ký tính trên byte UTF-8 có dấu tiếng Việt trong thân → 200", async () => {
    const setup = await t.makeUnpaid();
    const payload = t.payload({
      amount: 1_800_000,
      content: `Nguyễn Văn Ân chuyển khoản học phí ${setup.invoice.payment_code} tháng một`,
    });
    const res = await t.send(payload);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
  });

  it("S-005 ca biên timestamp lệch 290 s (trong ngưỡng 300 s), ký đúng với timestamp đó → 200", async () => {
    const { setup, payload } = await freshTx();
    const res = await t.send(payload, { timestamp: nowSeconds() - 290 });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
  });

  it("S-005 ca biên thân dài nhưng dưới 64 KiB (khoảng 60.000 byte), ký đúng → 200", async () => {
    const setup = await t.makeUnpaid();
    // `description` mặc định của buildPayload = bản sao của `content`; đặt ngắn để thân gửi đi thật sự ~60.000 byte.
    const payload = t.payload({
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${"A".repeat(60_000)}`,
      description: "chuyen khoan hoc phi",
    });
    const raw = JSON.stringify(payload);
    expect(Buffer.byteLength(raw)).toBeLessThan(64 * 1024);
    expect(Buffer.byteLength(raw)).toBeGreaterThan(59_000);
    const res = await t.send(payload);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
  });
});

/** Thân gửi đi có đúng `size` byte (đo bằng Buffer.byteLength trên chuỗi JSON thực gửi); `compact` là bản gọn cùng id giao dịch. */
async function txOfExactSize(size: number) {
  const setup = await t.makeUnpaid();
  const marker = nextMarker();
  const compact = t.payload({
    amount: 1_800_000,
    content: `CHUYEN TIEN ${setup.invoice.payment_code} ${marker} `,
    description: "chuyen khoan hoc phi",
  });
  const fill = size - Buffer.byteLength(JSON.stringify(compact));
  expect(fill).toBeGreaterThan(0);
  const payload = { ...compact, content: `${compact.content}${"C".repeat(fill)}` };
  expect(Buffer.byteLength(JSON.stringify(payload))).toBe(size);
  return { setup, marker, compact, payload };
}

describe("S-005 ranh giới đúng 64 KiB (65.536 byte)", () => {
  it("S-005 ca biên thân đúng 65.536 byte (= 64 KiB, không vượt), ký đúng → 200 {success:true} và giao dịch được gạch nợ", async () => {
    const { setup, payload } = await txOfExactSize(64 * 1024);
    const res = await t.send(payload);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
  });

  it("S-005 ca biên thân 65.537 byte (vượt 64 KiB đúng 1 byte), ký đúng → 413 payload_too_large, không lưu gì; bản gọn cùng id sau đó xử lý bình thường", async () => {
    const { setup, marker, compact, payload } = await txOfExactSize(64 * 1024 + 1);
    const res = await t.send(payload);
    expect(res.status).toBe(413);
    expect(res.json).toStrictEqual({ error: "payload_too_large" });
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, compact);
  });
});

describe("S-005 từ chối 401, không lưu gì, không lộ lý do", () => {
  it("S-005 thiếu header X-SePay-Signature → 401 {error:unauthorized}, không lưu gì; gửi lại đúng chữ ký thì xử lý đúng một lần", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { omitSignature: true });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, payload);
  });

  it("S-005 thiếu header X-SePay-Timestamp → 401 {error:unauthorized}, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { omitTimestamp: true });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, payload);
  });

  it("S-005 thiếu cả hai header → 401 {error:unauthorized}, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { omitSignature: true, omitTimestamp: true });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
  });

  it("S-005 chữ ký sai (ký bằng secret khác) → 401 {error:unauthorized}, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { secret: "mot-secret-khac-hoan-toan" });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, payload);
  });

  it("S-005 ca biên chữ ký chỉ sai đúng ký tự hex cuối → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const ts = nowSeconds();
    const good = signBody(app.secret, ts, JSON.stringify(payload));
    const flipped = `${good.slice(0, -1)}${good.endsWith("0") ? "1" : "0"}`;
    const res = await t.send(payload, { timestamp: ts, signature: flipped });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
  });

  it("S-005 chữ ký đúng nhưng tính trên body đã parse lại (JSON gọn) trong khi byte gửi đi có thụt lề → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const raw = JSON.stringify(payload, null, 2);
    const reparsed = JSON.stringify(JSON.parse(raw));
    expect(reparsed).not.toBe(raw);
    const res = await sendWebhook(app, { rawBody: raw, signedBody: reparsed });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, payload);
  });

  it("S-005 chữ ký tính trên thân gốc nhưng thân gửi đi bị đổi một byte (đổi số tiền) → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const original = JSON.stringify(payload);
    const tampered = JSON.stringify({ ...payload, transferAmount: 1_800_001 });
    const res = await sendWebhook(app, { rawBody: tampered, signedBody: original });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
  });

  it("S-005 timestamp lệch quá khứ 600 s (ký đúng với timestamp đó) → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { timestamp: nowSeconds() - 600 });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, payload);
  });

  it("S-005 timestamp lệch tương lai 600 s (ký đúng với timestamp đó) → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { timestamp: nowSeconds() + 600 });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
  });

  it("S-005 ca biên timestamp lệch 310 s (vừa quá ngưỡng 300 s), ký đúng → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const res = await t.send(payload, { timestamp: nowSeconds() - 310 });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
  });

  it("S-005 chữ ký của timestamp cũ ghép với timestamp mới trong header (replay đổi header) → 401, không lưu gì", async () => {
    const { setup, payload, marker } = await freshTx();
    const raw = JSON.stringify(payload);
    const oldSignature = signBody(app.secret, nowSeconds() - 3_000, raw);
    const res = await t.send(payload, { timestamp: nowSeconds(), signature: oldSignature });
    expect(res.status).toBe(401);
    expect(res.json).toStrictEqual(UNAUTHORIZED);
    await expectNothingStored(setup, marker);
  });
});

describe("S-005 thân quá lớn", () => {
  it("S-005 thân > 64 KiB (khoảng 70.000 byte), ký đúng → 413 payload_too_large, không lưu gì; bản gọn cùng id sau đó xử lý bình thường", async () => {
    const { setup, payload, marker } = await freshTx();
    const big = { ...payload, content: `${payload.content} ${"B".repeat(70_000)}` };
    const raw = JSON.stringify(big);
    expect(Buffer.byteLength(raw)).toBeGreaterThan(64 * 1024);
    const res = await t.send(big);
    expect(res.status).toBe(413);
    expect(res.json).toStrictEqual({ error: "payload_too_large" });
    await expectNothingStored(setup, marker);
    await expectCorrectRetryWorks(setup, payload);
  });
});
