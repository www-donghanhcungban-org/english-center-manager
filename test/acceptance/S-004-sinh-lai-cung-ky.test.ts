// S-004 sinh học phí lại cùng kỳ, kể cả gọi song song (AC-004).
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { JAN_SESSIONS, MONTHLY_1_8M, PERIOD, Tenant } from "./support/tenant.ts";
import { entriesOfKind, lazyOnce, must, PAYMENT_CODE_RE } from "./support/util.ts";

let app: App;
let t: Tenant;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s004");
  t = await Tenant.create(app, "s004");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

async function classWithStudents(count: number) {
  const classId = await t.addClass({ rule: MONTHLY_1_8M, sessions: JAN_SESSIONS });
  const students: string[] = [];
  for (let index = 0; index < count; index++) {
    const studentId = await t.addStudent();
    await t.enroll(studentId, classId, "2026-12-20");
    students.push(studentId);
  }
  return { classId, students };
}

describe("S-004 sinh lại cùng kỳ", () => {
  it("S-004 chạy lần đầu tạo 3 phiếu, chạy lại cùng kỳ → tạo 0 bỏ qua 3, vẫn đúng 3 phiếu và mỗi học viên một ghi nợ", async () => {
    const { classId, students } = await classWithStudents(3);
    expect(await t.generate(PERIOD, classId)).toStrictEqual({ created: 3, skipped: 0 });
    const again = await t.generate(PERIOD, classId);
    expect(again).toStrictEqual({ created: 0, skipped: 3 });

    const codes = new Set<string>();
    for (const studentId of students) {
      const invoices = await t.invoices({ student_id: studentId, period: PERIOD });
      expect(invoices).toHaveLength(1);
      expect(invoices[0]?.amount_vnd).toBe(1_800_000);
      expect(invoices[0]?.payment_code).toMatch(PAYMENT_CODE_RE);
      codes.add(must(invoices[0], "phiếu").payment_code);
      const ledger = await t.ledger(studentId);
      expect(entriesOfKind(ledger, "debit")).toHaveLength(1);
      expect(ledger.balance_vnd).toBe(1_800_000);
    }
    expect(codes.size).toBe(3);
  });

  it("S-004 học viên ghi danh sau lần chạy trước được tạo phiếu; người cũ không bị tạo lại → tạo 1 bỏ qua 3", async () => {
    const { classId, students } = await classWithStudents(3);
    await t.generate(PERIOD, classId);
    const late = await t.addStudent();
    await t.enroll(late, classId, "2027-01-20");
    expect(await t.generate(PERIOD, classId)).toStrictEqual({ created: 1, skipped: 3 });
    expect(await t.invoices({ student_id: late, period: PERIOD })).toHaveLength(1);
    for (const studentId of students) {
      expect(await t.invoices({ student_id: studentId, period: PERIOD })).toHaveLength(1);
    }
  });

  it("S-004 phiếu đã hủy (void) vẫn chiếm chỗ của (ghi danh, kỳ): sinh lại cùng kỳ → bỏ qua, không tạo phiếu mới, sổ không thêm ghi nợ", async () => {
    const { classId, students } = await classWithStudents(2);
    await t.generate(PERIOD, classId);
    const [target] = await t.invoices({ student_id: must(students[0], "học viên"), period: PERIOD });
    const voided = await t.req("POST", `/v1/invoices/${target?.id}/void`);
    expect(voided.status).toBe(200);
    expect(voided.json).toStrictEqual({ status: "void" });
    expect(await t.generate(PERIOD, classId)).toStrictEqual({ created: 0, skipped: 2 });
    const invoices = await t.invoices({ student_id: must(students[0], "học viên"), period: PERIOD });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.status).toBe("void");
    const ledger = await t.ledger(must(students[0], "học viên"));
    expect(entriesOfKind(ledger, "debit")).toHaveLength(1);
    expect(entriesOfKind(ledger, "reversal")).toHaveLength(1);
    expect(ledger.balance_vnd).toBe(0);
  });

  it("S-004 period sai định dạng (2027-13, 2027/01, rỗng) → 422 invalid_input, không tạo phiếu nào", async () => {
    const { classId, students } = await classWithStudents(1);
    for (const period of ["2027-13", "2027/01", "202701", ""]) {
      const res = await t.req("POST", "/v1/invoices/generate", { period, class_id: classId });
      expect(res.status, `period "${period}"`).toBe(422);
      expect(res.json).toStrictEqual({ error: "invalid_input" });
    }
    expect(await t.invoices({ student_id: must(students[0], "học viên") })).toHaveLength(0);
  });

  it("S-004 kỳ khác là kỳ mới: sinh 2027-02 sau khi đã sinh 2027-01 → tạo đủ phiếu kỳ mới, phiếu kỳ cũ giữ nguyên", async () => {
    const { classId, students } = await classWithStudents(2);
    await t.generate(PERIOD, classId);
    expect(await t.generate("2027-02", classId)).toStrictEqual({ created: 2, skipped: 0 });
    for (const studentId of students) {
      expect(await t.invoices({ student_id: studentId })).toHaveLength(2);
      expect((await t.ledger(studentId)).balance_vnd).toBe(3_600_000);
    }
  });

  it("S-004 phạm vi class_id: chỉ lớp được chỉ định được sinh, lớp khác chưa có phiếu", async () => {
    const a = await classWithStudents(2);
    const b = await classWithStudents(2);
    expect(await t.generate(PERIOD, a.classId)).toStrictEqual({ created: 2, skipped: 0 });
    for (const studentId of b.students) {
      expect(await t.invoices({ student_id: studentId, period: PERIOD })).toHaveLength(0);
    }
    expect(await t.generate(PERIOD, b.classId)).toStrictEqual({ created: 2, skipped: 0 });
  });

  it("S-004 ca biên ghi danh chưa bắt đầu: start_date sau kỳ (2027-02-10) thì kỳ 2027-01 không sinh phiếu và không tính vào số tạo", async () => {
    const { classId, students } = await classWithStudents(2);
    const future = await t.addStudent();
    await t.enroll(future, classId, "2027-02-10");
    const report = await t.generate(PERIOD, classId);
    expect(report.created).toBe(students.length);
    expect(await t.invoices({ student_id: future, period: PERIOD })).toHaveLength(0);
    expect((await t.ledger(future)).entries).toHaveLength(0);
  });

  it("S-004 gọi song song hai lần cùng kỳ cùng lớp → tổng đã tạo = số học viên, không phiếu trùng, mỗi học viên một ghi nợ", async () => {
    const { classId, students } = await classWithStudents(6);
    const results = await Promise.all([t.generate(PERIOD, classId), t.generate(PERIOD, classId)]);
    expect(results[0]?.created + results[1]?.created).toBe(6);
    for (const studentId of students) {
      expect(await t.invoices({ student_id: studentId, period: PERIOD })).toHaveLength(1);
      const ledger = await t.ledger(studentId);
      expect(entriesOfKind(ledger, "debit")).toHaveLength(1);
      expect(ledger.balance_vnd).toBe(1_800_000);
    }
    const codes = (await t.invoices({ period: PERIOD }))
      .filter((invoice) => students.includes(invoice.student_id))
      .map((invoice) => invoice.payment_code);
    expect(new Set(codes).size).toBe(6);
  });

  it("S-004 gọi song song 8 lần cùng kỳ cùng lớp → đúng 1 phiếu mỗi học viên, tổng số tạo bằng số học viên", async () => {
    const { classId, students } = await classWithStudents(5);
    const results = await Promise.all(Array.from({ length: 8 }, () => t.generate(PERIOD, classId)));
    expect(results.reduce((total, item) => total + item.created, 0)).toBe(5);
    for (const studentId of students) {
      expect(await t.invoices({ student_id: studentId, period: PERIOD })).toHaveLength(1);
      expect(entriesOfKind(await t.ledger(studentId), "debit")).toHaveLength(1);
    }
  });

  it("S-004 song song không chỉ định lớp: hai lần gọi toàn trung tâm cùng lúc vẫn không tạo phiếu trùng", async () => {
    const a = await classWithStudents(2);
    const b = await classWithStudents(2);
    await Promise.all([t.generate("2027-03"), t.generate("2027-03")]);
    for (const studentId of [...a.students, ...b.students]) {
      const invoices = await t.invoices({ student_id: studentId, period: "2027-03" });
      expect(invoices).toHaveLength(1);
      expect(entriesOfKind(await t.ledger(studentId), "debit")).toHaveLength(1);
    }
  });
});
