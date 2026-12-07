// S-001 (thu đúng mã, đúng tiền) và S-002 (bảng giao dịch lệch) — AC-001, AC-002.
// Chỉ quan sát qua HTTP: mã trạng thái, thân, sổ công nợ, trạng thái phiếu, mục lệch.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { nextMarker } from "./support/sepay.ts";
import { Tenant, type UnpaidSetup } from "./support/tenant.ts";
import {
  CROCKFORD,
  entriesOfKind,
  eventually,
  lazyOnce,
  must,
  PAYMENT_CODE_RE,
  sleep,
} from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s001s002");
  t = await Tenant.create(app, "s001s002");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

async function expectOpenException(marker: string, reason: string, amount: number) {
  return eventually(async () => {
    const exception = await t.findException(marker);
    expect(exception, `phải có mục lệch cho ${marker}`).toBeDefined();
    expect(exception.reason).toBe(reason);
    expect(exception.amount_vnd).toBe(amount);
    expect(exception.status).toBe("open");
    return exception;
  });
}

/** Phiếu giữ nguyên "chưa thu" và sổ chỉ có đúng một bút toán ghi nợ. */
async function expectUntouched(setup: UnpaidSetup) {
  const [invoice] = await t.invoices({ student_id: setup.studentId });
  expect(invoice?.status).toBe("unpaid");
  const ledger = await t.ledger(setup.studentId);
  expect(ledger.entries).toHaveLength(1);
  expect(ledger.entries[0].kind).toBe("debit");
  expect(ledger.balance_vnd).toBe(setup.invoice.amount_vnd);
}

describe("S-001 thu đúng mã, đúng tiền", () => {
  it("S-001 đường chính: đúng mã + đúng số tiền → 200 {success:true} JSON < 30 s, một credit, phiếu paid, số dư 0", async () => {
    const setup = await t.makeUnpaid({ amount: 1_800_000, name: "An" });
    expect(setup.invoice.payment_code).toMatch(PAYMENT_CODE_RE);
    expect(setup.invoice.status).toBe("unpaid");
    expect(setup.invoice.amount_vnd).toBe(1_800_000);
    expect(Number.isInteger(setup.invoice.amount_vnd)).toBe(true);
    const before = await t.ledger(setup.studentId);
    expect(before.balance_vnd).toBe(1_800_000);

    const marker = nextMarker();
    const started = Date.now();
    const { res } = await t.webhook({
      amount: 1_800_000,
      content: `CHUYEN TIEN ${setup.invoice.payment_code} NGUYEN VAN AN ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/^application\/json/);
    expect(res.json).toStrictEqual({ success: true });
    expect(Date.now() - started).toBeLessThan(30_000);

    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
    const ledger = await t.ledger(setup.studentId);
    const credits = entriesOfKind(ledger, "credit");
    expect(credits).toHaveLength(1);
    expect(credits[0]?.amount_vnd).toBe(1_800_000);
    expect(credits[0]?.source).toBe("bank_tx");
    expect(credits[0]?.invoice_id).toBe(setup.invoice.id);
    // hợp đồng §8.2: source_ref không bao giờ null; debit tham chiếu id phiếu; credit bank_tx tham chiếu id bản ghi giao dịch
    expect(credits[0]?.source_ref).toEqual(expect.any(String));
    expect(credits[0]?.source_ref).not.toBe("");
    const debits = entriesOfKind(ledger, "debit");
    expect(debits).toHaveLength(1);
    expect(debits[0]?.source).toBe("invoice");
    expect(debits[0]?.source_ref).toBe(setup.invoice.id);
    expect(entriesOfKind(ledger, "reversal")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(0);
    expect(await t.findException(marker)).toBeUndefined();
  });

  it("S-001 hai giao dịch khác nhau gạch hai phiếu → hai credit bank_tx có source_ref khác nhau, không null", async () => {
    const first = await t.makeUnpaid();
    const second = await t.makeUnpaid();
    await t.pay(first.invoice);
    await t.pay(second.invoice);
    await eventually(async () => {
      const invoices = [
        ...(await t.invoices({ student_id: first.studentId })),
        ...(await t.invoices({ student_id: second.studentId })),
      ];
      expect(invoices.map((invoice) => invoice.status)).toStrictEqual(["paid", "paid"]);
    });
    const creditA = must(entriesOfKind(await t.ledger(first.studentId), "credit")[0], "bút toán ghi có A");
    const creditB = must(entriesOfKind(await t.ledger(second.studentId), "credit")[0], "bút toán ghi có B");
    expect(creditA.source_ref).toEqual(expect.any(String));
    expect(creditB.source_ref).toEqual(expect.any(String));
    expect(creditA.source_ref).not.toBe(creditB.source_ref);
  });

  it("S-001 ca biên chữ thường: mã viết thường trong nội dung vẫn khớp; trường code của SePay là rác không được tin", async () => {
    const setup = await t.makeUnpaid();
    const { res } = await t.webhook({
      amount: 1_800_000,
      code: "HP0000000",
      content: `chuyen tien ${setup.invoice.payment_code.toLowerCase()} nguyen van an`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-001 ca biên code null: trường code của SePay null nhưng nội dung có mã đúng → vẫn gạch nợ", async () => {
    const setup = await t.makeUnpaid();
    const { res, payload } = await t.webhook({
      amount: 1_800_000,
      code: null,
      content: `NGUYEN VAN BINH ${setup.invoice.payment_code}`,
    });
    expect(payload.code).toBeNull();
    expect(res.status).toBe(200);
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
    expect((await t.ledger(setup.studentId)).balance_vnd).toBe(0);
  });

  it("S-001 cô lập: thu phiếu của học viên này không đổi phiếu và sổ của học viên khác; mã thanh toán khác nhau", async () => {
    const first = await t.makeUnpaid();
    const second = await t.makeUnpaid();
    expect(first.invoice.payment_code).not.toBe(second.invoice.payment_code);
    await t.pay(first.invoice);
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: first.studentId });
      expect(invoice?.status).toBe("paid");
    });
    await expectUntouched(second);
  });

  it("S-001 ca biên tài khoản lạ: accountNumber không thuộc trung tâm nào → vẫn 200 {success:true}, không ghi gì vào dữ liệu trung tâm", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({
      accountNumber: "0000000000000",
      amount: 1_800_000,
      content: `CHUYEN TIEN ${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await sleep(500);
    await expectUntouched(setup);
    expect(await t.findException(marker)).toBeUndefined();
  });
});

describe("S-002 giao dịch lệch (Scenario Outline)", () => {
  it("S-002 underpaid: đúng mã nhưng thiếu tiền (1.500.000 < 1.800.000) → mục lệch underpaid, phiếu và sổ giữ nguyên, webhook 200", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 1_500_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    const exception = await expectOpenException(marker, "underpaid", 1_500_000);
    expect(exception.transaction_day).toBe("2027-01-05");
    expect(typeof exception.id).toBe("string");
    expect(typeof exception.bank_tx_id).toBe("string");
    await expectUntouched(setup);
  });

  it("S-002 overpaid: đúng mã nhưng thừa tiền (2.000.000 > 1.800.000) → mục lệch overpaid, phiếu và sổ giữ nguyên", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 2_000_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await expectOpenException(marker, "overpaid", 2_000_000);
    await expectUntouched(setup);
  });

  it("S-002 no_code: nội dung 'hoc phi be An' không có mã → mục lệch no_code, phiếu và sổ giữ nguyên", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({ amount: 1_800_000, content: `hoc phi be An ${marker}` });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await expectOpenException(marker, "no_code", 1_800_000);
    await expectUntouched(setup);
  });

  it("S-002 no_code ca biên rỗng: nội dung rỗng → no_code, phiếu và sổ giữ nguyên", async () => {
    const setup = await t.makeUnpaid();
    const { res, payload } = await t.webhook({ amount: 1_800_000, content: "", description: "" });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await eventually(async () => {
      const items = await t.exceptions("open");
      const found = items.find(
        (item) => item.reason === "no_code" && item.content === "" && item.amount_vnd === 1_800_000,
      );
      expect(found, `mục lệch no_code cho giao dịch ${payload.id}`).toBeDefined();
    });
    await expectUntouched(setup);
  });

  it("S-002 no_code ca biên trường code: nội dung không có mã nhưng trường code của SePay là mã phiếu đúng → vẫn no_code (không tin trường code)", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 1_800_000,
      code: setup.invoice.payment_code,
      content: `hoc phi be An ${marker}`,
    });
    expect(res.status).toBe(200);
    await expectOpenException(marker, "no_code", 1_800_000);
    await expectUntouched(setup);
  });

  it("S-002 unknown_code: HP0000000 → mục lệch unknown_code, không phiếu nào bị gạch", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({ amount: 1_800_000, content: `HP0000000 ${marker}` });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await expectOpenException(marker, "unknown_code", 1_800_000);
    await expectUntouched(setup);
  });

  it("S-002 unknown_code ca biên ký tự kiểm: mã thật bị đổi đúng ký tự cuối (sai số kiểm) → unknown_code, không gạch nhầm phiếu gốc", async () => {
    const setup = await t.makeUnpaid();
    const code = setup.invoice.payment_code;
    const lastChar = must(code[code.length - 1], "ký tự cuối");
    const replacement = must(
      [...CROCKFORD].find((char) => char !== lastChar),
      "ký tự thay thế",
    );
    const broken = `${code.slice(0, -1)}${replacement}`;
    expect(broken).toMatch(PAYMENT_CODE_RE);
    const marker = nextMarker();
    const { res } = await t.webhook({ amount: 1_800_000, content: `${broken} ${marker}` });
    expect(res.status).toBe(200);
    await expectOpenException(marker, "unknown_code", 1_800_000);
    await expectUntouched(setup);
  });

  it("S-002 multiple_codes: nội dung có hai mã khác nhau, 3.600.000 → mục lệch multiple_codes, cả hai phiếu và sổ giữ nguyên", async () => {
    const first = await t.makeUnpaid();
    const second = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 3_600_000,
      content: `${first.invoice.payment_code} ${second.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await expectOpenException(marker, "multiple_codes", 3_600_000);
    await expectUntouched(first);
    await expectUntouched(second);
  });

  it("S-002 already_paid: mã đúng nhưng phiếu đã thu → mục lệch already_paid, sổ vẫn đúng một credit", async () => {
    const setup = await t.makeUnpaid();
    await t.pay(setup.invoice);
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await expectOpenException(marker, "already_paid", 1_800_000);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("paid");
  });

  it("S-002 already_paid ca phiếu đã hủy: mã của phiếu void → already_paid, sổ không có credit, số dư giữ 0", async () => {
    const setup = await t.makeUnpaid();
    const voided = await t.req("POST", `/v1/invoices/${setup.invoice.id}/void`);
    expect(voided.status).toBe(200);
    expect(voided.json).toStrictEqual({ status: "void" });
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    await expectOpenException(marker, "already_paid", 1_800_000);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(entriesOfKind(ledger, "reversal")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("void");
  });

  it("S-002 tiền ra: transferType out → 200 {success:true}, không mục lệch, phiếu và sổ giữ nguyên", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const { res } = await t.webhook({
      transferType: "out",
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    await sleep(500);
    expect(await t.findException(marker)).toBeUndefined();
    await expectUntouched(setup);
  });

  it("S-002 cùng một mã lặp lại hai lần (một viết hoa, một viết thường) chỉ tính một mã → đúng tiền thì vẫn gạch nợ, không phải multiple_codes", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const code = setup.invoice.payment_code;
    const { res } = await t.webhook({
      amount: 1_800_000,
      content: `${code} chuyen khoan ${code.toLowerCase()} ${marker}`,
    });
    expect(res.status).toBe(200);
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
    expect(await t.findException(marker)).toBeUndefined();
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-002 thứ tự lý do: hai mã khác nhau trong đó một phiếu đã thu và số tiền không khớp → multiple_codes (đứng trước already_paid/underpaid)", async () => {
    const paid = await t.makeUnpaid();
    const unpaid = await t.makeUnpaid();
    await t.pay(paid.invoice);
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: paid.studentId });
      expect(invoice?.status).toBe("paid");
    });
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 1_000_000,
      content: `${paid.invoice.payment_code} ${unpaid.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    await expectOpenException(marker, "multiple_codes", 1_000_000);
    await expectUntouched(unpaid);
    expect(entriesOfKind(await t.ledger(paid.studentId), "credit")).toHaveLength(1);
  });

  it("S-002 thứ tự lý do: phiếu đã thu và số tiền thiếu (1.500.000) → already_paid (đứng trước underpaid)", async () => {
    const setup = await t.makeUnpaid();
    await t.pay(setup.invoice);
    await eventually(async () => {
      const [invoice] = await t.invoices({ student_id: setup.studentId });
      expect(invoice?.status).toBe("paid");
    });
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 1_500_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    await expectOpenException(marker, "already_paid", 1_500_000);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-002 thứ tự lý do: phiếu đã hủy và số tiền thừa (2.000.000) → already_paid (đứng trước overpaid)", async () => {
    const setup = await t.makeUnpaid();
    expect((await t.req("POST", `/v1/invoices/${setup.invoice.id}/void`)).status).toBe(200);
    const marker = nextMarker();
    const { res } = await t.webhook({
      amount: 2_000_000,
      content: `${setup.invoice.payment_code} ${marker}`,
    });
    expect(res.status).toBe(200);
    await expectOpenException(marker, "already_paid", 2_000_000);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-002 invalid_payload ca biên transferAmount = 0 → 400 invalid_payload, phiếu không đổi", async () => {
    const setup = await t.makeUnpaid();
    const res = await t.send({ ...t.payload({ content: setup.invoice.payment_code }), transferAmount: 0 });
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({ error: "invalid_payload" });
    await sleep(300);
    await expectUntouched(setup);
  });

  it("S-002 invalid_payload ca biên transferAmount âm (−1.800.000) → 400 invalid_payload, phiếu không đổi", async () => {
    const setup = await t.makeUnpaid();
    const res = await t.send({
      ...t.payload({ content: setup.invoice.payment_code }),
      transferAmount: -1_800_000,
    });
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({ error: "invalid_payload" });
    await sleep(300);
    await expectUntouched(setup);
  });

  it("S-002 invalid_payload ca biên transferAmount số thực (1800000.5) → 400 invalid_payload, phiếu không đổi", async () => {
    const setup = await t.makeUnpaid();
    const res = await t.send({
      ...t.payload({ content: setup.invoice.payment_code }),
      transferAmount: 1_800_000.5,
    });
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({ error: "invalid_payload" });
    await sleep(300);
    await expectUntouched(setup);
  });

  it("S-002 invalid_payload thiếu id giao dịch (chữ ký đúng) → 400 invalid_payload, phiếu không đổi", async () => {
    const setup = await t.makeUnpaid();
    const payload: Record<string, unknown> = {
      ...t.payload({ amount: 1_800_000, content: setup.invoice.payment_code }),
    };
    delete payload.id;
    const res = await t.send(payload);
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({ error: "invalid_payload" });
    await sleep(300);
    await expectUntouched(setup);
  });

  it("S-002 invalid_payload: thiếu transferAmount (chữ ký đúng) → 400 invalid_payload, phiếu không đổi", async () => {
    const setup = await t.makeUnpaid();
    const payload: Record<string, unknown> = {
      ...t.payload({ amount: 1_800_000, content: setup.invoice.payment_code }),
    };
    delete payload.transferAmount;
    const res = await t.send(payload);
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({ error: "invalid_payload" });
    await sleep(300);
    await expectUntouched(setup);
  });

  it("S-002 invalid_payload ca biên sai kiểu: transferAmount là chuỗi chữ → 400 invalid_payload, phiếu không đổi", async () => {
    const setup = await t.makeUnpaid();
    const payload: Record<string, unknown> = {
      ...t.payload({ content: setup.invoice.payment_code }),
      transferAmount: "một triệu tám",
    };
    const res = await t.send(payload);
    expect(res.status).toBe(400);
    expect(res.json).toStrictEqual({ error: "invalid_payload" });
    await sleep(300);
    await expectUntouched(setup);
  });
});
