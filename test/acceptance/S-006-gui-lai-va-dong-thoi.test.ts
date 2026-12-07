// S-006 gửi lại cùng id và gửi đồng thời (AC-006): đúng một credit, luôn 200 + {"success":true}.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { nextMarker, nextRef, nextTxId } from "./support/sepay.ts";
import { Tenant } from "./support/tenant.ts";
import { entriesOfKind, eventually, lazyOnce, sleep } from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s006");
  t = await Tenant.create(app, "s006");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

async function waitPaid(studentId: string) {
  await eventually(async () => {
    const [invoice] = await t.invoices({ student_id: studentId });
    expect(invoice?.status).toBe("paid");
  });
}

async function countOpen(marker: string): Promise<number> {
  return (await t.exceptions("open")).filter((item) => String(item.content).includes(marker)).length;
}

const SUCCESS = { success: true };

describe("S-006 gửi lại cùng id (retry)", () => {
  it("S-006 giao dịch id 92704 đã xử lý, SePay gửi lại 3 lần → mọi lần 200 {success:true}, sổ vẫn đúng một credit, số dư 0", async () => {
    const setup = await t.makeUnpaid();
    const payload = t.payload({
      id: 92704,
      amount: 1_800_000,
      content: `CHUYEN TIEN ${setup.invoice.payment_code} NGUYEN VAN AN`,
    });
    const first = await t.send(payload);
    expect(first.status).toBe(200);
    expect(first.json).toStrictEqual(SUCCESS);
    await waitPaid(setup.studentId);

    for (let attempt = 0; attempt < 3; attempt++) {
      const retry = await t.send(payload);
      expect(retry.status).toBe(200);
      expect(retry.headers.get("content-type") ?? "").toMatch(/^application\/json/);
      expect(retry.json).toStrictEqual(SUCCESS);
    }
    await sleep(300);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(entriesOfKind(ledger, "debit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
    const stray = (await t.exceptions("open")).filter((item) => item.content === payload.content);
    expect(stray).toHaveLength(0);
  });

  it("S-006 ca biên cùng id nhưng thân khác (số tiền khác, nội dung khác) → vẫn 200 {success:true}, không xử lý lại, không thêm credit hay mục lệch", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const id = nextTxId();
    const payload = t.payload({ id, amount: 1_800_000, content: `${setup.invoice.payment_code} ${marker}` });
    expect((await t.send(payload)).status).toBe(200);
    await waitPaid(setup.studentId);

    const altered = t.payload({
      id,
      amount: 2_500_000,
      content: `hoc phi khac ${marker}b`,
      referenceCode: payload.referenceCode,
    });
    const res = await t.send(altered);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual(SUCCESS);
    await sleep(400);
    expect(await countOpen(marker)).toBe(0);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-006 giao dịch lệch gửi lại nhiều lần cùng id → chỉ một mục lệch, các lần sau vẫn 200 {success:true}", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const payload = t.payload({ amount: 1_500_000, content: `${setup.invoice.payment_code} ${marker}` });
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await t.send(payload);
      expect(res.status).toBe(200);
      expect(res.json).toStrictEqual(SUCCESS);
    }
    await eventually(async () => expect(await countOpen(marker)).toBe(1));
    await sleep(300);
    expect(await countOpen(marker)).toBe(1);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(1_800_000);
  });

  it("S-006 admin phát lại sau khi kế toán đã gán tay giao dịch lệch → vẫn 200 {success:true}, không thêm credit, mục lệch vẫn là assigned", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const payload = t.payload({ amount: 1_800_000, content: `hoc phi be An ${marker}` });
    expect((await t.send(payload)).status).toBe(200);
    const exception = await eventually(async () => {
      const found = await t.findException(marker);
      expect(found).toBeDefined();
      return found;
    });
    const assigned = await t.assign(exception.id, setup.invoice.id);
    expect(assigned.status).toBe(200);
    expect(assigned.json).toStrictEqual({ status: "assigned" });
    const manualLedger = await t.ledger(setup.studentId);
    expect(entriesOfKind(manualLedger, "credit")).toHaveLength(1);
    expect(entriesOfKind(manualLedger, "credit")[0]?.source).toBe("manual");
    expect(entriesOfKind(manualLedger, "credit")[0]?.source_ref).toBe(exception.id);

    const replay = await t.send(payload);
    expect(replay.status).toBe(200);
    expect(replay.json).toStrictEqual(SUCCESS);
    await sleep(400);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
    expect(await countOpen(marker)).toBe(0);
    expect(await t.findException(marker, "assigned")).toBeDefined();
  });
});

describe("S-006 đồng thời", () => {
  it("S-006 mười yêu cầu cùng id tới đồng thời → tất cả 200 {success:true}, đúng một credit, phiếu paid", async () => {
    const setup = await t.makeUnpaid();
    const payload = t.payload({ amount: 1_800_000, content: `CHUYEN TIEN ${setup.invoice.payment_code}` });
    const responses = await Promise.all(Array.from({ length: 10 }, () => t.send(payload)));
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.json).toStrictEqual(SUCCESS);
    }
    await waitPaid(setup.studentId);
    await sleep(500);
    const ledger = await t.ledger(setup.studentId);
    const credits = entriesOfKind(ledger, "credit");
    expect(credits).toHaveLength(1);
    expect(credits[0]?.amount_vnd).toBe(1_800_000);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-006 mười yêu cầu đồng thời cùng id cho giao dịch lệch → chỉ một mục lệch mở, sổ không đổi", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const payload = t.payload({ amount: 2_000_000, content: `${setup.invoice.payment_code} ${marker}` });
    const responses = await Promise.all(Array.from({ length: 10 }, () => t.send(payload)));
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.json).toStrictEqual(SUCCESS);
    }
    await eventually(async () => expect(await countOpen(marker)).toBeGreaterThanOrEqual(1));
    await sleep(500);
    expect(await countOpen(marker)).toBe(1);
    expect((await t.ledger(setup.studentId)).balance_vnd).toBe(1_800_000);
  });

  it("S-006 hai giao dịch khác id cùng một phiếu gửi đồng thời → phiếu chỉ đóng một lần (một credit), giao dịch còn lại thành already_paid", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const a = t.payload({
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${marker}`,
      id: nextTxId(),
      referenceCode: nextRef(),
    });
    const b = t.payload({
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${marker}`,
      id: nextTxId(),
      referenceCode: nextRef(),
    });
    const [resA, resB] = await Promise.all([t.send(a), t.send(b)]);
    for (const res of [resA, resB]) {
      expect(res.status).toBe(200);
      expect(res.json).toStrictEqual(SUCCESS);
    }
    await waitPaid(setup.studentId);
    await eventually(async () => {
      const open = (await t.exceptions("open")).filter((item) => String(item.content).includes(marker));
      expect(open).toHaveLength(1);
      expect(open[0].reason).toBe("already_paid");
    });
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-006 nhiều giao dịch khác id đồng thời cho nhiều phiếu khác nhau → mỗi phiếu đúng một credit, không lẫn", async () => {
    const setups = await Promise.all([t.makeUnpaid(), t.makeUnpaid(), t.makeUnpaid(), t.makeUnpaid()]);
    const payloads = setups.map((setup) =>
      t.payload({
        amount: 1_800_000,
        content: `CHUYEN TIEN ${setup.invoice.payment_code}`,
        id: nextTxId(),
        referenceCode: nextRef(),
      }),
    );
    const responses = await Promise.all(payloads.flatMap((payload) => [t.send(payload), t.send(payload)]));
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.json).toStrictEqual(SUCCESS);
    }
    for (const setup of setups) await waitPaid(setup.studentId);
    await sleep(400);
    for (const setup of setups) {
      const ledger = await t.ledger(setup.studentId);
      expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
      expect(ledger.balance_vnd).toBe(0);
    }
  });
});
