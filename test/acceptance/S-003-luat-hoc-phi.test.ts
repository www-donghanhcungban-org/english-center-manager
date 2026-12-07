// S-003 luật học phí (AC-003) — CHỈ monthly, tỉ lệ buổi còn lại, giảm giá, course, giảm 100%.
// Các dòng per_session chưa thuộc T-002 nên không có ở đây.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { JAN_SESSIONS, SEVEN_SESSIONS, Tenant } from "./support/tenant.ts";
import { entriesOfKind, lazyOnce } from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s003");
  t = await Tenant.create(app, "s003");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

type Discount = ["percent" | "amount", number];

async function run(options: {
  rule: object;
  sessions?: string[];
  start?: string;
  discounts?: Discount[];
  period?: string;
}) {
  const period = options.period ?? "2027-01";
  const classId = await t.addClass({ rule: options.rule, sessions: options.sessions ?? JAN_SESSIONS });
  const studentId = await t.addStudent();
  const enrollmentId = await t.enroll(studentId, classId, options.start ?? "2026-12-20");
  for (const [kind, value] of options.discounts ?? []) await t.addDiscount(enrollmentId, kind, value);
  const report = await t.generate(period, classId);
  const items = await t.invoices({ student_id: studentId, period });
  const ledger = await t.ledger(studentId);
  return { report, items, ledger, studentId, classId, enrollmentId };
}

async function expectAmount(options: Parameters<typeof run>[0], amount: number) {
  const result = await run(options);
  expect(result.report.created).toBe(1);
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.amount_vnd).toBe(amount);
  expect(Number.isInteger(result.items[0]?.amount_vnd)).toBe(true);
  expect(result.items[0]?.status).toBe("unpaid");
  const debits = entriesOfKind(result.ledger, "debit");
  expect(debits).toHaveLength(1);
  expect(debits[0]?.amount_vnd).toBe(amount);
  expect(result.ledger.balance_vnd).toBe(amount);
  return result;
}

async function expectNoInvoice(options: Parameters<typeof run>[0]) {
  const result = await run(options);
  expect(result.report.created).toBe(0);
  expect(result.items).toHaveLength(0);
  expect(result.ledger.entries).toHaveLength(0);
  expect(result.ledger.balance_vnd).toBe(0);
  return result;
}

describe("S-003 luật theo tháng", () => {
  it("S-003 theo tháng 1.800.000, ghi danh cả tháng (bắt đầu từ trước kỳ) → 1.800.000", async () => {
    await expectAmount({ rule: { type: "monthly", amount_vnd: 1_800_000 } }, 1_800_000);
  });

  it("S-003 ca biên ngày đầu kỳ: start_date 2027-01-01 (còn 8/8 buổi) → 1.800.000", async () => {
    await expectAmount({ rule: { type: "monthly", amount_vnd: 1_800_000 }, start: "2027-01-01" }, 1_800_000);
  });

  it("S-003 ghi danh từ 16/01 (8 buổi, còn 4 buổi) → 900.000 tính theo buổi còn lại", async () => {
    await expectAmount({ rule: { type: "monthly", amount_vnd: 1_800_000 }, start: "2027-01-16" }, 900_000);
  });

  it("S-003 ca biên buổi trùng ngày bắt đầu: start_date đúng ngày buổi cuối 2027-01-26 (còn 1/8) → 225.000", async () => {
    await expectAmount({ rule: { type: "monthly", amount_vnd: 1_800_000 }, start: "2027-01-26" }, 225_000);
  });

  it("S-003 ca biên làm tròn xuống: 1.000.000 × 3/7 buổi = 428.571,43 → 428.571 (số nguyên đồng)", async () => {
    await expectAmount(
      { rule: { type: "monthly", amount_vnd: 1_000_000 }, sessions: SEVEN_SESSIONS, start: "2027-01-15" },
      428_571,
    );
  });

  it("S-003 ca biên không còn buổi nào (start_date sau buổi cuối) → cơ sở 0 → không sinh phiếu", async () => {
    await expectNoInvoice({ rule: { type: "monthly", amount_vnd: 1_800_000 }, start: "2027-01-27" });
  });

  it("S-003 kỳ sau tháng ghi danh: ghi danh từ 16/01 nhưng kỳ 2027-02 tính đủ 1.800.000", async () => {
    const first = await expectAmount(
      { rule: { type: "monthly", amount_vnd: 1_800_000 }, start: "2027-01-16" },
      900_000,
    );
    const report = await t.generate("2027-02", first.classId);
    expect(report.created).toBe(1);
    const [february] = await t.invoices({ student_id: first.studentId, period: "2027-02" });
    expect(february?.amount_vnd).toBe(1_800_000);
    expect((await t.ledger(first.studentId)).balance_vnd).toBe(900_000 + 1_800_000);
  });
});

describe("S-003 giảm giá", () => {
  it("S-003 giảm anh chị em 10% trên 1.800.000 → 1.620.000", async () => {
    await expectAmount(
      { rule: { type: "monthly", amount_vnd: 1_800_000 }, discounts: [["percent", 10]] },
      1_620_000,
    );
  });

  it("S-003 học bổng 500.000 + giảm 10% → 1.120.000 (trừ phần trăm trước, trừ số tiền sau)", async () => {
    await expectAmount(
      {
        rule: { type: "monthly", amount_vnd: 1_800_000 },
        discounts: [
          ["amount", 500_000],
          ["percent", 10],
        ],
      },
      1_120_000,
    );
  });

  it("S-003 hai giảm giá phần trăm 10% + 5% cộng dồn thành 15% → 1.530.000", async () => {
    await expectAmount(
      {
        rule: { type: "monthly", amount_vnd: 1_800_000 },
        discounts: [
          ["percent", 10],
          ["percent", 5],
        ],
      },
      1_530_000,
    );
  });

  it("S-003 thứ tự tính: tỉ lệ buổi còn lại trước (900.000), giảm 10% sau → 810.000", async () => {
    await expectAmount(
      { rule: { type: "monthly", amount_vnd: 1_800_000 }, start: "2027-01-16", discounts: [["percent", 10]] },
      810_000,
    );
  });

  it("S-003 ca biên giảm số tiền lớn hơn cơ sở (2.000.000 > 1.800.000) → kết quả <0 đưa về 0 → không sinh phiếu, tính vào skipped", async () => {
    const result = await expectNoInvoice({
      rule: { type: "monthly", amount_vnd: 1_800_000 },
      discounts: [["amount", 2_000_000]],
    });
    expect(result.report.skipped).toBe(1);
  });

  it("S-003 ca biên số lẻ: 1.000.001 giảm 10% = 1.000.001 − floor(100.000,1) = 900.001 (áp phần trăm một lần, làm tròn phần giảm xuống)", async () => {
    await expectAmount(
      { rule: { type: "monthly", amount_vnd: 1_000_001 }, discounts: [["percent", 10]] },
      900_001,
    );
  });

  it("S-003 ca biên số lẻ hai giảm giá: 1.000.001 giảm 10% + 5% cộng dồn 15% = 1.000.001 − floor(150.000,15) = 850.001", async () => {
    await expectAmount(
      {
        rule: { type: "monthly", amount_vnd: 1_000_001 },
        discounts: [
          ["percent", 10],
          ["percent", 5],
        ],
      },
      850_001,
    );
  });

  it("S-003 ca biên số lẻ với tỉ lệ buổi: 1.800.001 × 3/8 = 675.000,375 → 675.000 rồi giảm 33% = 675.000 − floor(222.750) = 452.250", async () => {
    await expectAmount(
      { rule: { type: "monthly", amount_vnd: 1_800_001 }, start: "2027-01-19", discounts: [["percent", 33]] },
      452_250,
    );
  });

  it("S-003 tạo giảm giá không hợp lệ: tổng phần trăm > 100 (60% + 50%) → 422 invalid_input, giảm giá bị từ chối không ảnh hưởng số tiền phiếu", async () => {
    const classId = await t.addClass({
      rule: { type: "monthly", amount_vnd: 1_800_000 },
      sessions: JAN_SESSIONS,
    });
    const studentId = await t.addStudent();
    const enrollmentId = await t.enroll(studentId, classId, "2026-12-20");
    await t.addDiscount(enrollmentId, "percent", 60);
    const refused = await t.req("POST", `/v1/enrollments/${enrollmentId}/discounts`, {
      kind: "percent",
      value: 50,
      label: "vượt 100%",
    });
    expect(refused.status).toBe(422);
    expect(refused.json).toStrictEqual({ error: "invalid_input" });
    expect(await t.generate("2027-01", classId)).toMatchObject({ created: 1 });
    const [invoice] = await t.invoices({ student_id: studentId, period: "2027-01" });
    expect(invoice?.amount_vnd).toBe(720_000);
  });

  it("S-003 tạo giảm giá không hợp lệ: value âm → 422 invalid_input; value không nguyên (10,5) → 422 invalid_input", async () => {
    const classId = await t.addClass({
      rule: { type: "monthly", amount_vnd: 1_800_000 },
      sessions: JAN_SESSIONS,
    });
    const studentId = await t.addStudent();
    const enrollmentId = await t.enroll(studentId, classId, "2026-12-20");
    for (const [kind, value] of [
      ["amount", -500_000],
      ["percent", -5],
      ["percent", 10.5],
      ["amount", 1000.25],
    ] as const) {
      const res = await t.req("POST", `/v1/enrollments/${enrollmentId}/discounts`, {
        kind,
        value,
        label: "không hợp lệ",
      });
      expect(res.status, `${kind} ${value}`).toBe(422);
      expect(res.json).toStrictEqual({ error: "invalid_input" });
    }
    expect(await t.generate("2027-01", classId)).toMatchObject({ created: 1 });
    const [invoice] = await t.invoices({ student_id: studentId, period: "2027-01" });
    expect(invoice?.amount_vnd).toBe(1_800_000);
  });

  it("S-003 ca biên giảm đúng 100% (tổng bằng 100, không vượt) được chấp nhận → không sinh phiếu 0 đồng", async () => {
    const classId = await t.addClass({
      rule: { type: "monthly", amount_vnd: 1_800_000 },
      sessions: JAN_SESSIONS,
    });
    const studentId = await t.addStudent();
    const enrollmentId = await t.enroll(studentId, classId, "2026-12-20");
    await t.addDiscount(enrollmentId, "percent", 60);
    await t.addDiscount(enrollmentId, "percent", 40);
    expect(await t.generate("2027-01", classId)).toMatchObject({ created: 0, skipped: 1 });
    expect(await t.invoices({ student_id: studentId })).toHaveLength(0);
  });

  it("S-003 giảm 100% → không sinh phiếu 0 đồng, báo cáo ghi nhận bỏ qua, sổ không có bút toán", async () => {
    const result = await expectNoInvoice({
      rule: { type: "monthly", amount_vnd: 1_800_000 },
      discounts: [["percent", 100]],
    });
    expect(result.report.skipped).toBe(1);
  });
});

describe("S-003 luật theo khoá", () => {
  const course = { type: "course", total_vnd: 5_400_000, months: 3 };

  it("S-003 theo khoá 5.400.000 (3 tháng): kỳ đầu 5.400.000, các kỳ sau không sinh phiếu", async () => {
    const first = await expectAmount({ rule: course, start: "2027-01-10" }, 5_400_000);
    for (const period of ["2027-02", "2027-03"]) {
      const report = await t.generate(period, first.classId);
      expect(report.created).toBe(0);
      expect(await t.invoices({ student_id: first.studentId, period })).toHaveLength(0);
    }
    const ledger = await t.ledger(first.studentId);
    expect(entriesOfKind(ledger, "debit")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(5_400_000);
  });

  it("S-003 ca biên khoá ghi danh giữa tháng: start_date 2027-01-16 vẫn thu đủ 5.400.000 (không tính theo buổi còn lại)", async () => {
    await expectAmount({ rule: course, start: "2027-01-16" }, 5_400_000);
  });

  it("S-003 khoá có giảm 10% → 4.860.000 ở kỳ đầu", async () => {
    await expectAmount({ rule: course, start: "2027-01-10", discounts: [["percent", 10]] }, 4_860_000);
  });
});
