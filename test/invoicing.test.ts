// Sinh phiếu thu theo kỳ (T-009; S-001, S-004): lũy đẳng (kể cả song song), mã thanh toán có chữ số kiểm, hủy = bút toán đảo.
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { generateInvoices, InvoicingError, markPaid, voidInvoice } from "../src/invoicing.ts";
import { balance, checkInvariant, entries } from "../src/ledger.ts";
import { ALPHABET, generatePaymentCode, isValidPaymentCode } from "../src/payment-code.ts";
import { dropDatabase, freshDatabase, seedTenant, type Tenant } from "./helpers.ts";

const JAN8 = [
  "2027-01-02",
  "2027-01-05",
  "2027-01-09",
  "2027-01-12",
  "2027-01-16",
  "2027-01-19",
  "2027-01-23",
  "2027-01-26",
];
let db: Db;
let name: string;
let t: Tenant;
let other: Tenant;
let branch: string;

const run = <T>(fn: Parameters<typeof withTenant<T>>[2], who: Tenant = t) => withTenant(db, who.id, fn);
const gen = (period: string, classId?: string, who: Tenant = t) =>
  generateInvoices(db, who.id, { period, ...(classId ? { classId } : {}), actor: who.userId });

async function newClass(rule: object, sessions: string[] = JAN8): Promise<string> {
  return run(async (tx) => {
    const c = await tx
      .insertInto("classes")
      .values({ branch_id: branch, name: "L", tuition_rule: JSON.stringify(rule) })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (sessions.length)
      await tx
        .insertInto("class_sessions")
        .values(sessions.map((d) => ({ class_id: c.id, session_date: d })))
        .execute();
    return c.id;
  });
}
async function enroll(
  classId: string,
  start: string,
  opts: { status?: "active" | "pending" | "inactive"; end?: string } = {},
) {
  return run(async (tx) => {
    const s = await tx
      .insertInto("students")
      .values({
        branch_id: branch,
        full_name: "HS",
        birth_date: "2000-01-01",
        status: opts.status ?? "active",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const e = await tx
      .insertInto("enrollments")
      .values({ student_id: s.id, class_id: classId, start_date: start, end_date: opts.end ?? null })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { studentId: s.id, enrollmentId: e.id };
  });
}
const invoicesOf = (classId: string, period: string) =>
  run((tx) =>
    tx
      .selectFrom("invoices as i")
      .innerJoin("enrollments as e", "e.id", "i.enrollment_id")
      .select(["i.id", "i.student_id", "i.amount_vnd", "i.payment_code", "i.status", "i.period"])
      .where("e.class_id", "=", classId)
      .where("i.period", "=", period)
      .execute(),
  );

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  t = await seedTenant(db, "a");
  other = await seedTenant(db, "b");
  branch = await run(
    async (tx) =>
      (await tx.insertInto("branches").values({ name: "CS" }).returning("id").executeTakeFirstOrThrow()).id,
  );
});
afterAll(async () => {
  await dropDatabase(db, name);
});

describe("sinh phiếu", () => {
  it("đúng số tiền theo luật, mỗi phiếu một bút toán ghi nợ, mã hợp lệ và duy nhất, số dư = số tiền", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 1_800_000 });
    const full = await enroll(cls, "2026-12-01");
    const mid = await enroll(cls, "2027-01-16");
    expect(await gen("2027-01", cls)).toEqual({ created: 2, skipped: 0 });
    const inv = new Map((await invoicesOf(cls, "2027-01")).map((i) => [i.student_id, i]));
    expect(inv.get(full.studentId)?.amount_vnd).toBe(1_800_000);
    expect(inv.get(mid.studentId)?.amount_vnd).toBe(900_000);
    const codes = [...inv.values()].map((i) => i.payment_code);
    expect(new Set(codes).size).toBe(2);
    for (const c of codes) expect(isValidPaymentCode(c)).toBe(true);
    for (const s of [full, mid]) {
      const list = await run((tx) => entries(tx, s.studentId));
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        kind: "debit",
        source: "invoice",
        source_ref: inv.get(s.studentId)?.id,
        invoice_id: inv.get(s.studentId)?.id,
      });
      expect(await run((tx) => balance(tx, s.studentId))).toBe(inv.get(s.studentId)?.amount_vnd);
    }
  });

  it("chạy lại cùng kỳ: không phiếu trùng; học viên ghi danh sau được tạo; báo 'tạo n, bỏ qua m'", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 1_000_000 });
    await enroll(cls, "2026-12-01");
    await enroll(cls, "2026-12-01");
    expect(await gen("2027-01", cls)).toEqual({ created: 2, skipped: 0 });
    expect(await gen("2027-01", cls)).toEqual({ created: 0, skipped: 2 });
    await enroll(cls, "2027-01-02");
    expect(await gen("2027-01", cls)).toEqual({ created: 1, skipped: 2 });
    expect(await invoicesOf(cls, "2027-01")).toHaveLength(3);
  });

  it("6 lần chạy đồng thời cùng kỳ: tổng created = số ghi danh, mỗi học viên đúng một phiếu và một bút toán", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 500_000 });
    const people = await Promise.all(Array.from({ length: 12 }, () => enroll(cls, "2026-12-01")));
    const results = await Promise.all(Array.from({ length: 6 }, () => gen("2027-01", cls)));
    expect(results.reduce((n, r) => n + r.created, 0)).toBe(12);
    expect(results.reduce((n, r) => n + r.skipped, 0)).toBe(6 * 12 - 12);
    expect(await invoicesOf(cls, "2027-01")).toHaveLength(12);
    for (const p of people) expect(await run((tx) => entries(tx, p.studentId))).toHaveLength(1);
  });

  it("theo khoá: thu ở kỳ chứa ngày bắt đầu, kỳ sau không sinh (tính là bỏ qua)", async () => {
    const cls = await newClass({ type: "course", total_vnd: 5_400_000, months: 3 });
    await enroll(cls, "2027-01-10");
    expect(await gen("2027-01", cls)).toEqual({ created: 1, skipped: 0 });
    expect(await gen("2027-02", cls)).toEqual({ created: 0, skipped: 1 });
    expect((await invoicesOf(cls, "2027-01"))[0]?.amount_vnd).toBe(5_400_000);
  });

  it("giảm giá theo ghi danh được áp; 100% → không phiếu, ghi nhật ký miễn, tính là bỏ qua", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 1_800_000 });
    const a = await enroll(cls, "2026-12-01");
    const b = await enroll(cls, "2026-12-01");
    await run((tx) =>
      tx
        .insertInto("enrollment_discounts")
        .values([
          { enrollment_id: a.enrollmentId, kind: "amount", value: 500_000, label: "học bổng" },
          { enrollment_id: a.enrollmentId, kind: "percent", value: 10, label: "anh chị em" },
          { enrollment_id: b.enrollmentId, kind: "percent", value: 100, label: "miễn" },
        ])
        .execute(),
    );
    expect(await gen("2027-01", cls)).toEqual({ created: 1, skipped: 1 });
    expect((await invoicesOf(cls, "2027-01"))[0]?.amount_vnd).toBe(1_120_000);
    const ex = await run((tx) =>
      tx.selectFrom("invoice_exemptions").selectAll().where("enrollment_id", "=", b.enrollmentId).execute(),
    );
    expect(ex).toMatchObject([{ reason: "zero_amount", discount_vnd: 1_800_000, period: "2027-01" }]);
    expect(await run((tx) => balance(tx, b.studentId))).toBe(0);
    await gen("2027-01", cls); // chạy lại không nhân đôi nhật ký (khoá chính)
    expect(
      await run((tx) =>
        tx
          .selectFrom("invoice_exemptions")
          .select("period")
          .where("enrollment_id", "=", b.enrollmentId)
          .execute(),
      ),
    ).toHaveLength(1);
  });

  it("chỉ học viên đang hoạt động và ghi danh còn hiệu lực trong kỳ", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 100_000 });
    await enroll(cls, "2026-12-01", { status: "pending" });
    await enroll(cls, "2026-12-01", { status: "inactive" });
    await enroll(cls, "2026-12-01", { end: "2026-12-31" }); // đã kết thúc trước kỳ
    await enroll(cls, "2027-02-01"); // chưa bắt đầu
    const ok = await enroll(cls, "2026-12-01", { end: "2027-01-01" }); // kết thúc đúng ngày đầu kỳ vẫn thuộc kỳ
    expect(await gen("2027-01", cls)).toEqual({ created: 1, skipped: 0 });
    expect((await invoicesOf(cls, "2027-01"))[0]?.student_id).toBe(ok.studentId);
  });

  it("lọc theo lớp; không lọc thì sinh cho mọi lớp; kỳ sai định dạng bị từ chối", async () => {
    const c1 = await newClass({ type: "monthly", amount_vnd: 100_000 });
    const c2 = await newClass({ type: "monthly", amount_vnd: 200_000 });
    await enroll(c1, "2026-12-01");
    await enroll(c2, "2026-12-01");
    expect(await gen("2027-03", c1)).toEqual({ created: 1, skipped: 0 });
    expect((await gen("2027-03")).created).toBeGreaterThanOrEqual(1);
    expect(await invoicesOf(c2, "2027-03")).toHaveLength(1);
    for (const bad of ["2027-3", "2027-13", "", "abc", "2027-03-01"]) {
      await expect(gen(bad)).rejects.toThrow(InvoicingError);
    }
  });

  it("trung tâm khác không bị chạm tới", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 100_000 });
    await enroll(cls, "2026-12-01");
    const before = await run((tx) => tx.selectFrom("invoices").select("id").execute(), other);
    expect(await gen("2027-04", undefined, other)).toEqual({ created: 0, skipped: 0 });
    expect(await run((tx) => tx.selectFrom("invoices").select("id").execute(), other)).toEqual(before);
  });
});

describe("hủy phiếu và đóng phiếu", () => {
  async function oneInvoice() {
    const cls = await newClass({ type: "monthly", amount_vnd: 1_800_000 });
    const p = await enroll(cls, "2026-12-01");
    await gen("2027-01", cls);
    const inv = (await invoicesOf(cls, "2027-01"))[0] as { id: string };
    return { cls, ...p, invoiceId: inv.id };
  }

  it("hủy phiếu chưa thu: phiếu void, bút toán đảo đúng số tiền, số dư về 0; hủy lần hai không đảo thêm", async () => {
    const x = await oneInvoice();
    expect(await run((tx) => voidInvoice(tx, x.invoiceId, t.userId))).toBe("void");
    expect(await run((tx) => voidInvoice(tx, x.invoiceId, t.userId))).toBe("void");
    const list = await run((tx) => entries(tx, x.studentId));
    expect(list.map((e) => [e.kind, e.amount_vnd])).toEqual([
      ["debit", 1_800_000],
      ["reversal", 1_800_000],
    ]);
    expect(await run((tx) => balance(tx, x.studentId))).toBe(0);
  });

  it("phiếu đã thu không hủy được (invalid_state), sổ không đổi", async () => {
    const x = await oneInvoice();
    expect(await run((tx) => markPaid(tx, x.invoiceId))).toBe(true);
    await expect(run((tx) => voidInvoice(tx, x.invoiceId, t.userId))).rejects.toMatchObject({
      code: "invalid_state",
    });
    expect(await run((tx) => entries(tx, x.studentId))).toHaveLength(1);
  });

  it("phiếu void vẫn chiếm chỗ (ghi danh, kỳ): sinh lại bỏ qua, không phiếu mới", async () => {
    const x = await oneInvoice();
    await run((tx) => voidInvoice(tx, x.invoiceId, t.userId));
    expect(await gen("2027-01", x.cls)).toEqual({ created: 0, skipped: 1 });
    expect(await invoicesOf(x.cls, "2027-01")).toHaveLength(1);
  });

  it("phiếu không tồn tại → not_found; markPaid chỉ thành công một lần", async () => {
    await expect(
      run((tx) => voidInvoice(tx, "00000000-0000-4000-8000-000000000000", null)),
    ).rejects.toMatchObject({ code: "not_found" });
    const x = await oneInvoice();
    expect(await run((tx) => markPaid(tx, x.invoiceId))).toBe(true);
    expect(await run((tx) => markPaid(tx, x.invoiceId))).toBe(false);
  });

  it("bất biến sổ vẫn đúng sau chuỗi sinh/hủy", async () => {
    expect((await run((tx) => checkInvariant(tx))).ok).toBe(true);
  });
});

describe("hàng rào ở CSDL", () => {
  it("vai ứng dụng không sửa được số tiền/mã của phiếu; phiếu paid/void không đổi trạng thái; phiếu 0 đ bị chặn", async () => {
    const cls = await newClass({ type: "monthly", amount_vnd: 1_800_000 });
    const p = await enroll(cls, "2026-12-01");
    await gen("2027-01", cls);
    const inv = (await invoicesOf(cls, "2027-01"))[0] as { id: string };
    await expect(
      run((tx) => sql`UPDATE invoices SET amount_vnd = 1 WHERE id = ${inv.id}::uuid`.execute(tx)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      run((tx) =>
        sql`UPDATE invoices SET payment_code = 'HP00000000' WHERE id = ${inv.id}::uuid`.execute(tx),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      run((tx) => sql`DELETE FROM invoices WHERE id = ${inv.id}::uuid`.execute(tx)),
    ).rejects.toThrow(/permission denied/);
    await run((tx) => markPaid(tx, inv.id));
    await expect(
      run((tx) => sql`UPDATE invoices SET status = 'unpaid' WHERE id = ${inv.id}::uuid`.execute(tx)),
    ).rejects.toThrow(/không đổi trạng thái/);
    await expect(
      run((tx) =>
        tx
          .insertInto("invoices")
          .values({
            student_id: p.studentId,
            enrollment_id: p.enrollmentId,
            period: "2027-09",
            amount_vnd: 0,
            payment_code: "HP00000000",
          })
          .execute(),
      ),
    ).rejects.toThrow(/check/);
  });
});

describe("mã thanh toán", () => {
  it("đúng dạng, hợp lệ, và không dùng ký tự dễ nhầm I L O U", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const c = generatePaymentCode();
      expect(c).toMatch(/^HP[0-9A-HJKMNP-TV-Z]{7}$/);
      expect(c).not.toMatch(/[ILOU]/);
      expect(isValidPaymentCode(c)).toBe(true);
      seen.add(c);
    }
    expect(seen.size).toBeGreaterThan(4990); // 32^6 ≈ 1,07 tỷ: 5000 mã ngẫu nhiên hầu như không va chạm
  });
  it("nhận chữ thường; phát hiện MỌI lần gõ sai đúng một ký tự (kiểm vét cạn)", () => {
    const code = generatePaymentCode();
    expect(isValidPaymentCode(code.toLowerCase())).toBe(true);
    for (let pos = 2; pos < 9; pos++) {
      for (const ch of ALPHABET) {
        if (ch === code[pos]) continue;
        expect(
          isValidPaymentCode(code.slice(0, pos) + ch + code.slice(pos + 1)),
          `${code} vị trí ${pos} → ${ch}`,
        ).toBe(false);
      }
    }
  });
  it("từ chối sai dạng; mã trong SPEC ví dụ `HP0000000` có ký tự kiểm sai thì không hợp lệ nếu không khớp", () => {
    for (const bad of ["", "HP", "HP123", "XX12345678", "HP1234567I", "HP12345678X9", "hp", "HPILOU000"])
      expect(isValidPaymentCode(bad), bad).toBe(false);
    expect(isValidPaymentCode("HP0000000")).toBe(true); // 6 số 0 → tổng 0 → ký tự kiểm '0': hợp lệ về chữ số kiểm; "mã lạ" ở S-002 được quyết bằng việc không có phiếu tương ứng
  });
});
