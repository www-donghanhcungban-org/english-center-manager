// S-008 đối soát ngày giờ Việt Nam (AC-008): tổng tiền vào khớp từng đồng, chốt ngày thì không đổi.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { nextMarker } from "./support/sepay.ts";
import { Tenant, type UnpaidSetup } from "./support/tenant.ts";
import { entriesOfKind, eventually, lazyOnce, vnDayAgo } from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s008");
  t = await Tenant.create(app, "s008");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

function expectIdentity(report: Record<string, number | boolean | string>) {
  const sum =
    (report.auto_matched_vnd as number) +
    (report.manually_assigned_vnd as number) +
    (report.open_exceptions_vnd as number) +
    (report.resolved_other_vnd as number);
  expect(report.total_in_vnd).toBe(sum);
}

async function waitPaid(setup: UnpaidSetup) {
  await eventually(async () => {
    const [invoice] = await t.invoices({ student_id: setup.studentId });
    expect(invoice?.status).toBe("paid");
  });
}

async function waitException(marker: string) {
  return eventually(async () => {
    const found = await t.findException(marker);
    expect(found, `mục lệch ${marker}`).toBeDefined();
    return found;
  });
}

describe("S-008 báo cáo đối soát ngày", () => {
  it("S-008 ngày không có giao dịch → mọi khoản 0, chưa khoá, đúng định dạng", async () => {
    const report = await t.reconciliation("2027-02-20");
    expect(report).toMatchObject({
      day: "2027-02-20",
      total_in_vnd: 0,
      auto_matched_vnd: 0,
      manually_assigned_vnd: 0,
      open_exceptions_vnd: 0,
      resolved_other_vnd: 0,
      locked: false,
    });
  });

  it("S-008 ngày 2027-01-05 nhiều loại giao dịch (kể cả 23:59:30 và 00:00:00 giờ VN): tổng vào = tự gạch + gán tay + lệch mở + xử lý khác, khớp từng đồng", async () => {
    const day = "2027-01-05";
    const autoA = await t.makeUnpaid();
    const autoB = await t.makeUnpaid();
    const autoC = await t.makeUnpaid();
    const manualTarget = await t.makeUnpaid();
    const nextDay = await t.makeUnpaid();

    // tự gạch: 09:00, 23:59:30 và 00:00:00 giờ VN của ngày 05
    await t.pay(autoA.invoice, { transactionDate: `${day} 09:00:00` });
    await t.pay(autoB.invoice, { transactionDate: `${day} 23:59:30` });
    await t.pay(autoC.invoice, { transactionDate: `${day} 00:00:00` });
    // ngày kề: 2027-01-04 23:59:59 và 2027-01-06 00:00:00 không được tính vào ngày 05
    const m04 = nextMarker();
    await t.webhook({ amount: 100_000, content: `hoc phi ${m04}`, transactionDate: "2027-01-04 23:59:59" });
    await t.pay(nextDay.invoice, { transactionDate: "2027-01-06 00:00:00" });

    // lệch mở: underpaid 1.500.000, overpaid 2.000.000, no_code 250.000 lúc 23:59:30
    const mUnder = nextMarker();
    const mOver = nextMarker();
    const mEdge = nextMarker();
    const underTarget = await t.makeUnpaid();
    const overTarget = await t.makeUnpaid();
    await t.webhook({
      amount: 1_500_000,
      content: `${underTarget.invoice.payment_code} ${mUnder}`,
      transactionDate: `${day} 12:00:00`,
    });
    await t.webhook({
      amount: 2_000_000,
      content: `${overTarget.invoice.payment_code} ${mOver}`,
      transactionDate: `${day} 12:05:00`,
    });
    await t.webhook({ amount: 250_000, content: `hoc phi ${mEdge}`, transactionDate: `${day} 23:59:30` });
    // gán tay: no_code 1.800.000
    const mManual = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi be ${mManual}`,
      transactionDate: `${day} 13:00:00`,
    });
    // xử lý khác: ignored 300.000 và refunded_offline 450.000
    const mIgnored = nextMarker();
    const mRefund = nextMarker();
    await t.webhook({
      amount: 300_000,
      content: `ck linh tinh ${mIgnored}`,
      transactionDate: `${day} 14:00:00`,
    });
    await t.webhook({ amount: 450_000, content: `HP0000000 ${mRefund}`, transactionDate: `${day} 15:00:00` });
    // tiền ra không tính vào "tiền vào"
    await t.webhook({
      transferType: "out",
      amount: 999_999,
      content: "chi tra",
      transactionDate: `${day} 10:00:00`,
    });

    for (const setup of [autoA, autoB, autoC, nextDay]) await waitPaid(setup);
    const edge = await waitException(mEdge);
    expect(edge.transaction_day).toBe(day);
    const manualEx = await waitException(mManual);
    expect(manualEx.transaction_day).toBe(day);
    const ignoredEx = await waitException(mIgnored);
    const refundEx = await waitException(mRefund);
    await waitException(mUnder);
    await waitException(mOver);
    const dayBefore = await waitException(m04);
    expect(dayBefore.transaction_day).toBe("2027-01-04");

    const assigned = await t.assign(manualEx.id, manualTarget.invoice.id);
    expect(assigned.status).toBe(200);
    expect((await t.resolve(ignoredEx.id, "ignored")).status).toBe(200);
    expect((await t.resolve(refundEx.id, "refunded_offline")).status).toBe(200);

    const report = await t.reconciliation(day);
    expect(report.day).toBe(day);
    expect(report.auto_matched_vnd).toBe(3 * 1_800_000);
    expect(report.manually_assigned_vnd).toBe(1_800_000);
    expect(report.open_exceptions_vnd).toBe(1_500_000 + 2_000_000 + 250_000);
    expect(report.resolved_other_vnd).toBe(300_000 + 450_000);
    expect(report.total_in_vnd).toBe(3 * 1_800_000 + 1_800_000 + 3_750_000 + 750_000);
    expect(report.locked).toBe(false);
    expectIdentity(report);

    const before = await t.reconciliation("2027-01-04");
    expect(before.total_in_vnd).toBe(100_000);
    expectIdentity(before);
    const after = await t.reconciliation("2027-01-06");
    expect(after.total_in_vnd).toBe(1_800_000);
    expect(after.auto_matched_vnd).toBe(1_800_000);
    expectIdentity(after);

    const ledger = await t.ledger(manualTarget.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-008 ca biên múi giờ: giao dịch 23:59:30 giờ VN chỉ thuộc ngày 2027-01-12, 00:00:00 giờ VN thuộc ngày 2027-01-13", async () => {
    const m1 = nextMarker();
    const m2 = nextMarker();
    await t.webhook({ amount: 111_000, content: `hoc phi ${m1}`, transactionDate: "2027-01-12 23:59:30" });
    await t.webhook({ amount: 222_000, content: `hoc phi ${m2}`, transactionDate: "2027-01-13 00:00:00" });
    const e1 = await waitException(m1);
    const e2 = await waitException(m2);
    expect(e1.transaction_day).toBe("2027-01-12");
    expect(e2.transaction_day).toBe("2027-01-13");
    const d12 = await t.reconciliation("2027-01-12");
    const d13 = await t.reconciliation("2027-01-13");
    expect(d12.total_in_vnd).toBe(111_000);
    expect(d13.total_in_vnd).toBe(222_000);
    expect(d12.open_exceptions_vnd).toBe(111_000);
    expect(d13.open_exceptions_vnd).toBe(222_000);
  });

  it("S-008 ngày 2027-01-15 có 40 giao dịch tiền vào (10 tự gạch + 30 lệch) gửi theo lô song song: tổng vào = tổng bốn khoản, đúng từng đồng", async () => {
    const day = "2027-01-15";
    const setups: UnpaidSetup[] = [];
    for (let index = 0; index < 10; index++) setups.push(await t.makeUnpaid());
    let expectedOpen = 0;
    const markers: string[] = [];
    const sends: Promise<unknown>[] = [];
    setups.forEach((setup, index) => {
      sends.push(
        t.pay(setup.invoice, { transactionDate: `${day} ${String(8 + index).padStart(2, "0")}:00:00` }),
      );
    });
    for (let index = 0; index < 30; index++) {
      const marker = nextMarker();
      markers.push(marker);
      const amount = 100_000 + index * 1_337;
      expectedOpen += amount;
      sends.push(
        t.webhook({
          amount,
          content: `chuyen khoan ${marker}`,
          transactionDate: `${day} ${String(8 + (index % 15)).padStart(2, "0")}:30:${String(index).padStart(2, "0")}`,
        }),
      );
    }
    await Promise.all(sends);
    for (const setup of setups) await waitPaid(setup);
    for (const marker of markers) await waitException(marker);
    const report = await t.reconciliation(day);
    expect(report.auto_matched_vnd).toBe(10 * 1_800_000);
    expect(report.open_exceptions_vnd).toBe(expectedOpen);
    expect(report.total_in_vnd).toBe(10 * 1_800_000 + expectedOpen);
    expectIdentity(report);
  });
});

describe("S-008 gán tay và xử lý lệch (hợp đồng §8.6)", () => {
  it("S-008 gán tay đủ tiền (no_code 1.800.000) → 200 {assigned}, credit nguồn manual có source_ref = id mục lệch, phiếu paid, số dư 0; danh sách không lọc status thấy mục assigned", async () => {
    const target = await t.makeUnpaid();
    const marker = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${marker}`,
      transactionDate: "2027-02-01 09:00:00",
    });
    const exception = await waitException(marker);
    const res = await t.assign(exception.id, target.invoice.id);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ status: "assigned" });
    const ledger = await t.ledger(target.studentId);
    const credits = entriesOfKind(ledger, "credit");
    expect(credits).toHaveLength(1);
    expect(credits[0]).toMatchObject({
      source: "manual",
      source_ref: exception.id,
      amount_vnd: 1_800_000,
      invoice_id: target.invoice.id,
    });
    expect(ledger.balance_vnd).toBe(0);
    const [invoice] = await t.invoices({ student_id: target.studentId });
    expect(invoice?.status).toBe("paid");
    const all = (await t.must("GET", "/v1/payment-exceptions", undefined, [200])).items as {
      content: string;
      status: string;
    }[];
    expect(all.find((item) => item.content.includes(marker))?.status).toBe("assigned");
  });

  it("S-008 gán tay thiếu tiền (1.500.000 vào phiếu 1.800.000) → credit 1.500.000, phiếu vẫn unpaid, nợ 300.000; gán thêm 300.000 thì phiếu paid, số dư 0", async () => {
    const target = await t.makeUnpaid();
    const m1 = nextMarker();
    const m2 = nextMarker();
    await t.webhook({ amount: 1_500_000, content: `hoc phi ${m1}`, transactionDate: "2027-02-02 09:00:00" });
    await t.webhook({ amount: 300_000, content: `hoc phi ${m2}`, transactionDate: "2027-02-02 09:05:00" });
    const first = await waitException(m1);
    const second = await waitException(m2);
    expect((await t.assign(first.id, target.invoice.id)).status).toBe(200);
    let ledger = await t.ledger(target.studentId);
    expect(entriesOfKind(ledger, "credit").map((entry) => entry.amount_vnd)).toStrictEqual([1_500_000]);
    expect(ledger.balance_vnd).toBe(300_000);
    expect((await t.invoices({ student_id: target.studentId }))[0]?.status).toBe("unpaid");
    expect((await t.assign(second.id, target.invoice.id)).status).toBe(200);
    ledger = await t.ledger(target.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(2);
    expect(ledger.balance_vnd).toBe(0);
    expect((await t.invoices({ student_id: target.studentId }))[0]?.status).toBe("paid");
  });

  it("S-008 gán tay thừa tiền (2.000.000 vào phiếu 1.800.000) → credit đúng số tiền giao dịch, phiếu paid, số dư −200.000", async () => {
    const target = await t.makeUnpaid();
    const marker = nextMarker();
    await t.webhook({
      amount: 2_000_000,
      content: `hoc phi ${marker}`,
      transactionDate: "2027-02-03 09:00:00",
    });
    const exception = await waitException(marker);
    expect((await t.assign(exception.id, target.invoice.id)).status).toBe(200);
    const ledger = await t.ledger(target.studentId);
    expect(entriesOfKind(ledger, "credit").map((entry) => entry.amount_vnd)).toStrictEqual([2_000_000]);
    expect(ledger.balance_vnd).toBe(-200_000);
    expect((await t.invoices({ student_id: target.studentId }))[0]?.status).toBe("paid");
  });

  it("S-008 gán tay vào phiếu đã paid → 409 invalid_state, mục lệch vẫn mở, sổ không thêm credit", async () => {
    const paid = await t.makeUnpaid();
    await t.pay(paid.invoice, { transactionDate: "2027-02-04 08:00:00" });
    await waitPaid(paid);
    const marker = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${marker}`,
      transactionDate: "2027-02-04 09:00:00",
    });
    const exception = await waitException(marker);
    const res = await t.assign(exception.id, paid.invoice.id);
    expect(res.status).toBe(409);
    expect(res.json).toStrictEqual({ error: "invalid_state" });
    expect(await t.findException(marker)).toBeDefined();
    const ledger = await t.ledger(paid.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-008 gán tay vào phiếu đã hủy (void) → 409 invalid_state, mục lệch vẫn mở, sổ không có credit", async () => {
    const target = await t.makeUnpaid();
    expect((await t.req("POST", `/v1/invoices/${target.invoice.id}/void`)).status).toBe(200);
    const marker = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${marker}`,
      transactionDate: "2027-02-05 09:00:00",
    });
    const exception = await waitException(marker);
    const res = await t.assign(exception.id, target.invoice.id);
    expect(res.status).toBe(409);
    expect(res.json).toStrictEqual({ error: "invalid_state" });
    expect(await t.findException(marker)).toBeDefined();
    const ledger = await t.ledger(target.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-008 gán lại mục lệch đã assigned → 409 invalid_state, không thêm credit thứ hai", async () => {
    const first = await t.makeUnpaid();
    const second = await t.makeUnpaid();
    const marker = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${marker}`,
      transactionDate: "2027-02-06 09:00:00",
    });
    const exception = await waitException(marker);
    expect((await t.assign(exception.id, first.invoice.id)).status).toBe(200);
    const again = await t.assign(exception.id, second.invoice.id);
    expect(again.status).toBe(409);
    expect(again.json).toStrictEqual({ error: "invalid_state" });
    expect(entriesOfKind(await t.ledger(second.studentId), "credit")).toHaveLength(0);
    expect((await t.ledger(second.studentId)).balance_vnd).toBe(1_800_000);
    expect(entriesOfKind(await t.ledger(first.studentId), "credit")).toHaveLength(1);
  });

  it("S-008 gán mục lệch đã resolve (ignored) → 409 invalid_state, sổ không đổi", async () => {
    const target = await t.makeUnpaid();
    const marker = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${marker}`,
      transactionDate: "2027-02-07 09:00:00",
    });
    const exception = await waitException(marker);
    expect((await t.resolve(exception.id, "ignored")).status).toBe(200);
    const res = await t.assign(exception.id, target.invoice.id);
    expect(res.status).toBe(409);
    expect(res.json).toStrictEqual({ error: "invalid_state" });
    expect((await t.ledger(target.studentId)).balance_vnd).toBe(1_800_000);
  });
});

describe("S-008 chốt ngày", () => {
  it("S-008 resolve mục lệch của ngày đã khoá → 409 period_locked, mục lệch vẫn mở, báo cáo không đổi", async () => {
    const day = vnDayAgo(40); // ngày đã kết thúc (quá khứ gần, giờ VN)
    const marker = nextMarker();
    await t.webhook({ amount: 640_000, content: `hoc phi ${marker}`, transactionDate: `${day} 09:00:00` });
    const exception = await waitException(marker);
    expect((await t.closeDay(day)).status).toBe(200);
    const before = await t.reconciliation(day);
    const res = await t.resolve(exception.id, "ignored");
    expect(res.status).toBe(409);
    expect(res.json).toStrictEqual({ error: "period_locked" });
    expect(await t.findException(marker)).toBeDefined();
    expect(await t.reconciliation(day)).toStrictEqual(before);
  });

  it("S-008 close ngày → 200 {locked:true}; báo cáo locked=true với số liệu không đổi", async () => {
    const day = vnDayAgo(41); // ngày đã kết thúc (quá khứ gần, giờ VN)
    const setup = await t.makeUnpaid();
    await t.pay(setup.invoice, { transactionDate: `${day} 09:00:00` });
    await waitPaid(setup);
    const marker = nextMarker();
    await t.webhook({ amount: 500_000, content: `hoc phi ${marker}`, transactionDate: `${day} 10:00:00` });
    await waitException(marker);

    const before = await t.reconciliation(day);
    expect(before.locked).toBe(false);
    const closed = await t.closeDay(day);
    expect(closed.status).toBe(200);
    expect(closed.json).toStrictEqual({ locked: true });
    const after = await t.reconciliation(day);
    expect(after.locked).toBe(true);
    expect({ ...after, locked: false }).toStrictEqual({ ...before, locked: false });
  });

  it("S-008 đã chốt ngày thì assign mục lệch của ngày đó → 409 period_locked, mục lệch vẫn mở, sổ và báo cáo không đổi; ngày khác vẫn gán được", async () => {
    const lockedDay = vnDayAgo(43); // ngày đã kết thúc (quá khứ gần, giờ VN)
    const openDay = vnDayAgo(42); // ngày kề sau, không bị khoá
    const targetLocked = await t.makeUnpaid();
    const targetOpen = await t.makeUnpaid();
    const mLocked = nextMarker();
    const mOpen = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${mLocked}`,
      transactionDate: `${lockedDay} 11:00:00`,
    });
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${mOpen}`,
      transactionDate: `${openDay} 11:00:00`,
    });
    const exLocked = await waitException(mLocked);
    const exOpen = await waitException(mOpen);

    expect((await t.closeDay(lockedDay)).status).toBe(200);
    const reportBefore = await t.reconciliation(lockedDay);
    expect(reportBefore.locked).toBe(true);

    const refused = await t.assign(exLocked.id, targetLocked.invoice.id);
    expect(refused.status).toBe(409);
    expect(refused.json).toStrictEqual({ error: "period_locked" });
    expect(await t.findException(mLocked)).toBeDefined();
    const [invoice] = await t.invoices({ student_id: targetLocked.studentId });
    expect(invoice?.status).toBe("unpaid");
    const ledger = await t.ledger(targetLocked.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(1_800_000);
    expect(await t.reconciliation(lockedDay)).toStrictEqual(reportBefore);

    const allowed = await t.assign(exOpen.id, targetOpen.invoice.id);
    expect(allowed.status).toBe(200);
    expect(allowed.json).toStrictEqual({ status: "assigned" });
    expect((await t.ledger(targetOpen.studentId)).balance_vnd).toBe(0);
    expect(await t.reconciliation(lockedDay)).toStrictEqual(reportBefore);
  });

  it("S-008 ca biên giờ VN: giao dịch 23:59:30 ngày D bị khoá cùng ngày D, nhưng giao dịch 00:00:00 ngày D+1 vẫn gán được", async () => {
    const edgeDay = vnDayAgo(50); // D: ngày đã kết thúc (quá khứ gần, giờ VN)
    const nextDay = vnDayAgo(49); // D+1
    const targetEdge = await t.makeUnpaid();
    const targetNext = await t.makeUnpaid();
    const mEdge = nextMarker();
    const mNext = nextMarker();
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${mEdge}`,
      transactionDate: `${edgeDay} 23:59:30`,
    });
    await t.webhook({
      amount: 1_800_000,
      content: `hoc phi ${mNext}`,
      transactionDate: `${nextDay} 00:00:00`,
    });
    const exEdge = await waitException(mEdge);
    const exNext = await waitException(mNext);
    expect(exEdge.transaction_day).toBe(edgeDay);
    expect(exNext.transaction_day).toBe(nextDay);
    expect((await t.closeDay(edgeDay)).status).toBe(200);

    const refused = await t.assign(exEdge.id, targetEdge.invoice.id);
    expect(refused.status).toBe(409);
    expect(refused.json).toStrictEqual({ error: "period_locked" });
    const allowed = await t.assign(exNext.id, targetNext.invoice.id);
    expect(allowed.status).toBe(200);
  });

  it("S-008 phụ huynh và giáo viên không chốt được ngày → 403, ngày vẫn chưa khoá", async () => {
    const teacher = await t.addUser("teacher");
    const parent = await t.addUser("parent");
    const pastDay = vnDayAgo(55); // ngày đã kết thúc: chốt được nếu đủ quyền, nên 403 chỉ do vai trò
    const otherDay = vnDayAgo(65); // ngày khác, không trùng bất kỳ offset vnDayAgo nào khác dùng trong file này
    for (const day of [pastDay, otherDay]) {
      for (const user of [teacher, parent]) {
        const res = await t.closeDay(day, user.token);
        expect(res.status).toBe(403);
      }
      expect((await t.reconciliation(day)).locked).toBe(false);
    }
  });

  it("S-008 kế toán chốt ngày ở tương lai (30 ngày tới, và ngày mai giờ VN) → 422 invalid_input, ngày vẫn chưa khoá", async () => {
    const accountant = await t.addUser("accountant");
    for (const day of [vnDayAgo(-30), vnDayAgo(-1)]) {
      const res = await t.closeDay(day, accountant.token);
      expect(res.status).toBe(422);
      expect(res.json).toStrictEqual({ error: "invalid_input" });
      expect((await t.reconciliation(day, accountant.token)).locked).toBe(false);
    }
  });

  it("S-008 chốt ngày sai định dạng → 422 invalid_input; giáo viên chốt ngày tương lai → 403 (kiểm quyền trước kiểm đầu vào), ngày vẫn chưa khoá", async () => {
    const bad = await t.closeDay("khong-phai-ngay");
    expect(bad.status).toBe(422);
    expect(bad.json).toStrictEqual({ error: "invalid_input" });
    const teacher = await t.addUser("teacher");
    const future = vnDayAgo(-30);
    expect((await t.closeDay(future, teacher.token)).status).toBe(403);
    expect((await t.reconciliation(future)).locked).toBe(false);
  });

  it("S-008 chốt ngày hôm nay (giờ VN) → 200 {locked:true}; báo cáo locked=true", async () => {
    const today = vnDayAgo(0);
    const res = await t.closeDay(today);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ locked: true });
    expect((await t.reconciliation(today)).locked).toBe(true);
  });

  it("S-008 kế toán chốt ngày được → 200 {locked:true}", async () => {
    const accountant = await t.addUser("accountant");
    const day = vnDayAgo(60); // ngày đã kết thúc (quá khứ gần, giờ VN)
    const res = await t.closeDay(day, accountant.token);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ locked: true });
    expect((await t.reconciliation(day, accountant.token)).locked).toBe(true);
  });
});
