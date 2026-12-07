// Dữ liệu giả của bản dev (T-021): đủ cỡ yêu cầu, đi qua API thật, khoảng 10% giao dịch lệch hiện ở danh sách xử lý,
// công/lương/công nợ khớp nhau, chạy lại không nhân đôi.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDemo } from "../ops/dev/demo-data.ts";
import type { Db } from "../src/db.ts";
import { registerBankAccount } from "../src/sepay/webhook.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const SECRET = "bi-mat-xem-thu-0123456789";

describe("dữ liệu giả cho bản dev", () => {
  let db: Db;
  let name: string;
  let t: Tenant;
  let base: string;
  let close: () => Promise<void>;
  let token: string;
  let summary: Awaited<ReturnType<typeof seedDemo>>;
  const opts = () => ({
    email: t.email,
    password: t.password,
    sepaySecret: SECRET,
    bankAccount: "0011223344",
  });
  const get = (path: string) => call(base, "GET", path, undefined, token);

  beforeAll(async () => {
    ({ db, name } = await freshDatabase());
    t = await seedTenant(db, "demo");
    await registerBankAccount(db, t.id, "0011223344", {
      bankBin: "970436",
      gateway: "Vietcombank (giả lập)",
    });
    summary = await seedDemo(db, opts());
    ({ base, close } = await serve(db, { sepaySecret: SECRET }));
    token = await loginAs(base, t);
  }, 120_000);

  afterAll(async () => {
    await close();
    await dropDatabase(db, name);
  });

  it("đủ cỡ: 2 cơ sở, 8 giáo viên, 6 lớp, 60 học viên", async () => {
    expect(summary).toMatchObject({ skipped: false, branches: 2, teachers: 8, classes: 6, students: 60 });
    expect(((await get("/v1/branches")).json.items as unknown[]).length).toBe(2);
    expect(((await get("/v1/teachers")).json.items as unknown[]).length).toBe(8);
    expect(((await get("/v1/classes")).json.items as unknown[]).length).toBe(6);
    expect(((await get("/v1/students")).json.items as unknown[]).length).toBe(60);
  });

  it("một tháng giao dịch: ~10% lệch ở danh sách xử lý, phiếu đã thu + chưa thu = tổng phiếu", async () => {
    expect(summary.invoices).toBeGreaterThanOrEqual(55);
    const ratio = summary.mismatched / summary.transactions;
    expect(ratio).toBeGreaterThan(0.05);
    expect(ratio).toBeLessThan(0.15);
    const exc = (await get("/v1/payment-exceptions?status=open")).json.items as { reason: string }[];
    expect(exc.length).toBe(summary.mismatched);
    expect(new Set(exc.map((e) => e.reason)).size).toBeGreaterThanOrEqual(2); // nhiều loại lệch, không chỉ một
    const all = (await get(`/v1/invoices?period=${summary.month}`)).json.items as { status: string }[];
    expect(all.length).toBe(summary.invoices);
    expect(all.filter((i) => i.status === "paid").length).toBeGreaterThan(summary.invoices / 2);
    expect(all.filter((i) => i.status === "unpaid").length).toBeGreaterThanOrEqual(summary.unpaid);
  });

  it("công nợ và đối soát có số liệu; lương tháng trước ở dạng nháp có phụ cấp và khấu trừ", async () => {
    const rec = (await get("/v1/receivables")).json;
    expect(rec.total_vnd as number).toBeGreaterThan(0);
    const pay = (await get(`/v1/payroll/${summary.month}`)).json as {
      status: string;
      total_net_vnd: number;
      items: { sessions: number; unpriced_sessions: number; allowance_vnd: number; deduction_vnd: number }[];
    };
    expect(pay.status).toBe("draft");
    expect(pay.total_net_vnd).toBeGreaterThan(0);
    expect(pay.items.every((i) => i.unpriced_sessions === 0)).toBe(true);
    expect(pay.items.some((i) => i.allowance_vnd > 0)).toBe(true);
    expect(pay.items.some((i) => i.deduction_vnd > 0)).toBe(true);
    // người xem thử khoá được ngay: không buổi thiếu đơn giá, không lương âm
    expect((await call(base, "POST", `/v1/payroll/${summary.month}/lock`, {}, token)).status).toBe(200);
  });

  it("buổi của tháng này chờ xác nhận công, tháng trước đã xác nhận hết; có buổi sắp tới để thử", async () => {
    const now = new Date();
    const day = (ms: number) => new Date(now.getTime() + 7 * 3600_000 + ms).toISOString().slice(0, 10);
    const thisMonth = `${day(0).slice(0, 7)}-01`;
    const pending = (await get(`/v1/timesheet/pending?from=${summary.month}-01&to=${day(0)}`)).json.items as {
      session_date: string;
    }[];
    const thisMonthSessions = (await get(`/v1/sessions?from=${thisMonth}&to=${day(0)}`)).json
      .items as unknown[];
    expect(pending.length).toBe(thisMonthSessions.length);
    expect(pending.every((p) => p.session_date >= thisMonth)).toBe(true);
    const upcoming = (await get(`/v1/sessions?from=${day(86_400_000)}&to=${day(14 * 86_400_000)}`)).json
      .items as unknown[];
    expect(upcoming.length).toBeGreaterThan(0);
  });

  it("chạy lại: bỏ qua, không nhân đôi", async () => {
    const again = await seedDemo(db, opts());
    expect(again.skipped).toBe(true);
    expect(((await get("/v1/students")).json.items as unknown[]).length).toBe(60);
  }, 60_000);

  it("sai mật khẩu quản lý → lỗi rõ, không tạo gì", async () => {
    await expect(seedDemo(db, { ...opts(), password: "sai-mat-khau-12345" })).rejects.toThrow(/401/);
  });
});
