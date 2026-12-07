// S-009 giao dịch bị lỡ webhook được bù từ sao kê, không tính hai lần khi webhook đến muộn (AC-009).
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { nextMarker, nextRef, nextTxId } from "./support/sepay.ts";
import { Tenant, type UnpaidSetup } from "./support/tenant.ts";
import { entriesOfKind, eventually, lazyOnce, sleep } from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s009");
  t = await Tenant.create(app, "s009");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

function row(
  overrides: Partial<{
    reference_code: string;
    transaction_date: string;
    account_number: string;
    amount_vnd: number;
    content: string;
    transfer_type: string;
  }> = {},
) {
  return {
    reference_code: nextRef(),
    transaction_date: "2027-01-05 10:00:00",
    account_number: t.accountNumber,
    amount_vnd: 1_800_000,
    content: "",
    transfer_type: "in",
    ...overrides,
  };
}

async function waitPaid(setup: UnpaidSetup) {
  await eventually(async () => {
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("paid");
  });
}

async function openWithMarker(marker: string) {
  return (await t.exceptions("open")).filter((item) => String(item.content).includes(marker));
}

describe("S-009 nhập sao kê bù giao dịch lỡ", () => {
  it("S-009 giao dịch FT27005ABC bị lỡ webhook, nhập sao kê → 200 tạo 1 bỏ qua 0 gắn cờ 0; phiếu paid, sổ đúng một credit, số dư 0", async () => {
    const setup = await t.makeUnpaid();
    const res = await t.importRows([
      row({
        reference_code: "FT27005ABC",
        content: `CHUYEN TIEN ${setup.invoice.payment_code} NGUYEN VAN AN`,
      }),
    ]);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ created: 1, skipped: 0, flagged: 0 });
    await waitPaid(setup);
    const ledger = await t.ledger(setup.studentId);
    const credits = entriesOfKind(ledger, "credit");
    expect(credits).toHaveLength(1);
    expect(credits[0]?.amount_vnd).toBe(1_800_000);
    expect(credits[0]?.invoice_id).toBe(setup.invoice.id);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-009 nhập lại đúng sao kê đó lần hai → bỏ qua (created 0, skipped 1), sổ vẫn đúng một credit", async () => {
    const setup = await t.makeUnpaid();
    const items = [row({ content: `${setup.invoice.payment_code}` })];
    expect((await t.importRows(items)).json).toStrictEqual({ created: 1, skipped: 0, flagged: 0 });
    await waitPaid(setup);
    const second = await t.importRows(items);
    expect(second.status).toBe(200);
    expect(second.json).toStrictEqual({ created: 0, skipped: 1, flagged: 0 });
    await sleep(300);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-009 ca biên cùng ngày khác giờ: webhook đã vào lúc 10:00:00, sao kê cùng reference_code + số tiền lúc 18:30:00 cùng ngày VN → bỏ qua", async () => {
    const setup = await t.makeUnpaid();
    const referenceCode = nextRef();
    const payload = await t.pay(setup.invoice, { referenceCode, transactionDate: "2027-01-05 10:00:00" });
    await waitPaid(setup);
    const res = await t.importRows([
      row({
        reference_code: referenceCode,
        content: payload.content,
        transaction_date: "2027-01-05 18:30:00",
      }),
    ]);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ created: 0, skipped: 1, flagged: 0 });
    await sleep(300);
    expect(entriesOfKind(await t.ledger(setup.studentId), "credit")).toHaveLength(1);
  });

  it("S-009 ca biên khác ngày: cùng reference_code + số tiền nhưng ngày VN khác thì không phải trùng → dòng được tạo, đi qua bộ khớp (phiếu đã thu → already_paid, gắn cờ)", async () => {
    const setup = await t.makeUnpaid();
    const referenceCode = nextRef();
    const payload = await t.pay(setup.invoice, { referenceCode, transactionDate: "2027-01-05 10:00:00" });
    await waitPaid(setup);
    const res = await t.importRows([
      row({
        reference_code: referenceCode,
        content: payload.content,
        transaction_date: "2027-01-07 10:00:00",
      }),
    ]);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ created: 1, skipped: 0, flagged: 1 });
    await sleep(300);
    expect(entriesOfKind(await t.ledger(setup.studentId), "credit")).toHaveLength(1);
  });

  it("S-009 giao dịch đã vào qua webhook rồi mới nhập sao kê (cùng reference_code, số tiền, ngày giờ VN) → bỏ qua, không credit thứ hai", async () => {
    const setup = await t.makeUnpaid();
    const referenceCode = nextRef();
    const payload = await t.pay(setup.invoice, {
      referenceCode,
      transactionDate: "2027-01-05 10:00:00",
    });
    await waitPaid(setup);
    const res = await t.importRows([
      row({
        reference_code: referenceCode,
        content: payload.content,
        transaction_date: "2027-01-05 10:00:00",
      }),
    ]);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ created: 0, skipped: 1, flagged: 0 });
    await sleep(300);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-009 lô sao kê hỗn hợp (một dòng khớp, một dòng không mã, một dòng đã nhập) → dòng khớp gạch nợ, dòng không mã thành lệch no_code, dòng trùng bỏ qua", async () => {
    const matched = await t.makeUnpaid();
    const already = await t.makeUnpaid();
    const dupRow = row({ content: `${already.invoice.payment_code}` });
    expect((await t.importRows([dupRow])).json).toMatchObject({ created: 1 });
    await waitPaid(already);

    const marker = nextMarker();
    const res = await t.importRows([
      row({ content: `CK ${matched.invoice.payment_code}` }),
      row({ content: `hoc phi be An ${marker}`, amount_vnd: 700_000 }),
      dupRow,
    ]);
    expect(res.status).toBe(200);
    // created gồm cả dòng thành mục lệch; flagged = số dòng trong created sinh mục lệch; skipped = dòng trùng
    expect(res.json).toStrictEqual({ created: 2, skipped: 1, flagged: 1 });
    await waitPaid(matched);
    const noCode = await eventually(async () => {
      const found = await t.findException(marker);
      expect(found).toBeDefined();
      return found;
    });
    expect(noCode.reason).toBe("no_code");
    expect(noCode.amount_vnd).toBe(700_000);
    expect(entriesOfKind(await t.ledger(already.studentId), "credit")).toHaveLength(1);
  });

  it("S-009 dòng sao kê đi qua cùng bộ khớp: thiếu tiền → mục lệch underpaid, phiếu và sổ giữ nguyên", async () => {
    const setup = await t.makeUnpaid();
    const marker = nextMarker();
    const res = await t.importRows([
      row({ amount_vnd: 1_500_000, content: `${setup.invoice.payment_code} ${marker}` }),
    ]);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ created: 1, skipped: 0, flagged: 1 });
    const found = await eventually(async () => {
      const item = await t.findException(marker);
      expect(item).toBeDefined();
      return item;
    });
    expect(found.reason).toBe("underpaid");
    expect(found.amount_vnd).toBe(1_500_000);
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("unpaid");
    expect((await t.ledger(setup.studentId)).balance_vnd).toBe(1_800_000);
  });

  it("S-009 ca biên múi giờ: dòng sao kê 23:59:30 giờ VN ngày 2027-02-03 được tính vào đối soát ngày 2027-02-03 (không phải ngày 04)", async () => {
    const setup = await t.makeUnpaid();
    const res = await t.importRows([
      row({ transaction_date: "2027-02-03 23:59:30", content: setup.invoice.payment_code }),
    ]);
    expect(res.status).toBe(200);
    await waitPaid(setup);
    const day = await t.reconciliation("2027-02-03");
    expect(day.total_in_vnd).toBe(1_800_000);
    expect(day.auto_matched_vnd).toBe(1_800_000);
    expect((await t.reconciliation("2027-02-04")).total_in_vnd).toBe(0);
  });

  it("S-009 phân quyền nhập sao kê: thiếu token → 401, giáo viên → 403, kế toán → 200", async () => {
    const none = await app.http("POST", "/v1/bank-transactions/import", { body: { items: [] } });
    expect(none.status).toBe(401);
    const teacher = await t.addUser("teacher");
    expect((await t.importRows([row()], teacher.token)).status).toBe(403);
    const accountant = await t.addUser("accountant");
    const ok = await t.importRows([row({ content: "khong ma" })], accountant.token);
    expect(ok.status).toBe(200);
  });
});

describe("S-009 webhook phát lại muộn sau khi đã bù từ sao kê", () => {
  it("S-009 sao kê đã gạch nợ rồi webhook FT… về muộn (id khác, cùng reference_code + số tiền + ngày) → 200 {success:true}, không credit thứ hai, mục lệch possible_duplicate", async () => {
    const setup = await t.makeUnpaid();
    const referenceCode = nextRef();
    const content = `CHUYEN TIEN ${setup.invoice.payment_code} NGUYEN VAN AN`;
    const imported = await t.importRows([row({ reference_code: referenceCode, content })]);
    expect(imported.status).toBe(200);
    await waitPaid(setup);

    const marker = nextMarker();
    const { res } = await t.webhook({
      id: nextTxId(),
      referenceCode,
      amount: 1_800_000,
      content: `${content} ${marker}`,
      // cùng ngày VN nhưng khác giờ với dòng sao kê (10:00:00): khớp trùng chỉ cần cùng ngày (hợp đồng §8.3)
      transactionDate: "2027-01-05 18:30:00",
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });

    const duplicate = await eventually(async () => {
      const found = await t.findException(marker);
      expect(found, "phải có mục lệch cho webhook muộn").toBeDefined();
      return found;
    });
    expect(duplicate.reason).toBe("possible_duplicate");
    expect(duplicate.status).toBe("open");
    expect(duplicate.amount_vnd).toBe(1_800_000);
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(entriesOfKind(ledger, "debit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("paid");
  });

  it("S-009 webhook muộn gửi lại nhiều lần (cùng id) → vẫn chỉ một mục possible_duplicate và không credit nào thêm", async () => {
    const setup = await t.makeUnpaid();
    const referenceCode = nextRef();
    const content = `${setup.invoice.payment_code}`;
    await t.importRows([row({ reference_code: referenceCode, content })]);
    await waitPaid(setup);
    const marker = nextMarker();
    const payload = t.payload({
      referenceCode,
      amount: 1_800_000,
      content: `${content} ${marker}`,
      transactionDate: "2027-01-05 10:00:00",
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await t.send(payload);
      expect(res.status).toBe(200);
      expect(res.json).toStrictEqual({ success: true });
    }
    await eventually(async () => expect((await openWithMarker(marker)).length).toBeGreaterThanOrEqual(1));
    await sleep(400);
    const open = await openWithMarker(marker);
    expect(open).toHaveLength(1);
    expect(open[0].reason).toBe("possible_duplicate");
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-009 dòng sao kê trước đó chỉ thành mục lệch (không mã), webhook muộn cùng reference_code mang mã đúng → không credit, phiếu vẫn chưa thu, mục possible_duplicate", async () => {
    const setup = await t.makeUnpaid();
    const referenceCode = nextRef();
    const importedMarker = nextMarker();
    await t.importRows([row({ reference_code: referenceCode, content: `hoc phi be An ${importedMarker}` })]);
    await eventually(async () => expect(await t.findException(importedMarker)).toBeDefined());

    const marker = nextMarker();
    const { res } = await t.webhook({
      referenceCode,
      amount: 1_800_000,
      content: `${setup.invoice.payment_code} ${marker}`,
      transactionDate: "2027-01-05 10:00:00",
    });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    const duplicate = await eventually(async () => {
      const found = await t.findException(marker);
      expect(found).toBeDefined();
      return found;
    });
    expect(duplicate.reason).toBe("possible_duplicate");
    await sleep(300);
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("unpaid");
    const ledger = await t.ledger(setup.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(1_800_000);
  });

  it("S-009 đối chứng: webhook khác reference_code với dòng đã nhập (giao dịch khác thật sự) không bị coi là trùng → được xử lý bình thường", async () => {
    const first = await t.makeUnpaid();
    const second = await t.makeUnpaid();
    await t.importRows([row({ content: first.invoice.payment_code })]);
    await waitPaid(first);
    const { res } = await t.webhook({
      amount: 1_800_000,
      content: second.invoice.payment_code,
      transactionDate: "2027-01-05 10:00:00",
    });
    expect(res.status).toBe(200);
    await waitPaid(second);
    expect(entriesOfKind(await t.ledger(second.studentId), "credit")).toHaveLength(1);
  });
});
