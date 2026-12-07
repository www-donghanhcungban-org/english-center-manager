// Fixture một trung tâm (tenant) dựng qua HTTP theo API-CONTRACT-thu-hoc-phi.md §3–§6.
import { randomBytes } from "node:crypto";
import type { App, Res } from "./harness.ts";
import { buildPayload, type SepayTx, sendWebhook, type WebhookSend } from "./sepay.ts";
import { type Json, must } from "./util.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** 8 buổi trong tháng 2027-01 (ngày 16 trở đi còn 4 buổi). */
export const JAN_SESSIONS = [
  "2027-01-02",
  "2027-01-05",
  "2027-01-09",
  "2027-01-12",
  "2027-01-16",
  "2027-01-19",
  "2027-01-23",
  "2027-01-26",
];
/** 7 buổi trong tháng 2027-01 (từ ngày 15 còn 3 buổi). */
export const SEVEN_SESSIONS = [
  "2027-01-04",
  "2027-01-06",
  "2027-01-11",
  "2027-01-13",
  "2027-01-18",
  "2027-01-20",
  "2027-01-25",
];
export const MONTHLY_1_8M = { type: "monthly", amount_vnd: 1_800_000 };
export const PERIOD = "2027-01";

export interface TestUser {
  id: string;
  email: string;
  password: string;
  token: string;
}

export interface Invoice {
  id: string;
  student_id: string;
  enrollment_id: string;
  period: string;
  amount_vnd: number;
  status: "unpaid" | "paid" | "void";
  payment_code: string;
}

export interface UnpaidSetup {
  studentId: string;
  classId: string;
  enrollmentId: string;
  invoice: Invoice;
}

export class Tenant {
  token = "";
  branchId = "";
  readonly accountNumber = Array.from(randomBytes(8))
    .map((byte) => byte % 10)
    .join("");

  readonly app: App;
  readonly tenantId: string;
  readonly managerId: string;
  readonly email: string;
  readonly password: string;

  constructor(app: App, tenantId: string, managerId: string, email: string, password: string) {
    this.app = app;
    this.tenantId = tenantId;
    this.managerId = managerId;
    this.email = email;
    this.password = password;
  }

  static async create(app: App, label: string): Promise<Tenant> {
    const email = `${label}-${randomBytes(4).toString("hex")}@example.test`;
    const password = `Acc-${randomBytes(12).toString("hex")}`;
    const ids = await app.bootstrapTenant(`Trung tam ${label}`, email, password);
    const tenant = new Tenant(app, ids.tenant_id, ids.user_id, email, password);
    tenant.token = await app.login(email, password);
    tenant.branchId = await tenant.addBranch("Cơ sở 1");
    await tenant.must("POST", "/v1/bank-accounts", {
      account_number: tenant.accountNumber,
      gateway: "MBBank",
    });
    // Kịch bản nghiệm thu không kiểm tra luồng xác minh (AUD-SEC-001) — đánh dấu xác minh thẳng để webhook
    // định tuyến như trước, không tạo giao dịch xác minh giả gây nhiễu tổng đối soát/mục lệch.
    await app.markBankAccountVerified(tenant.accountNumber);
    return tenant;
  }

  req(method: string, path: string, body?: unknown, token: string = this.token): Promise<Res> {
    return this.app.http(method, path, { token, body });
  }

  async must(
    method: string,
    path: string,
    body?: unknown,
    ok: number[] = [200, 201],
    token: string = this.token,
  ): Promise<Json> {
    const res = await this.req(method, path, body, token);
    if (!ok.includes(res.status)) throw new Error(`${method} ${path} -> ${res.status} ${res.text}`);
    return res.json;
  }

  async addBranch(name: string): Promise<string> {
    return (await this.must("POST", "/v1/branches", { name })).id;
  }

  async addUser(role: "accountant" | "manager" | "teacher" | "parent"): Promise<TestUser> {
    const email = `${role}-${randomBytes(4).toString("hex")}@example.test`;
    const password = `Acc-${randomBytes(12).toString("hex")}`;
    const created = await this.must("POST", "/v1/users", { email, password, role });
    const token = await this.app.login(email, password);
    return { id: created.id, email, password, token };
  }

  /** Hồ sơ giáo viên (§3 `POST /v1/teachers`); `userId` = id tài khoản role teacher để tài khoản đó thấy lớp của mình. */
  async addTeacher(fullName?: string, userId?: string): Promise<string> {
    const body: Record<string, unknown> = {
      full_name: fullName ?? `Giáo viên ${randomBytes(3).toString("hex")}`,
    };
    if (userId !== undefined) body.user_id = userId;
    return (await this.must("POST", "/v1/teachers", body, [201])).id;
  }

  /** Thân lớp tối thiểu hợp lệ với `teacher_id` tuỳ ý (dùng cho ca lỗi: gửi thẳng, không `must`). */
  classBody(teacherId: unknown): Record<string, unknown> {
    return {
      branch_id: this.branchId,
      name: `Lớp ${randomBytes(3).toString("hex")}`,
      tuition_rule: MONTHLY_1_8M,
      sessions: JAN_SESSIONS,
      teacher_id: teacherId,
    };
  }

  async addClass(options: {
    rule: object;
    sessions?: string[];
    name?: string;
    teacherId?: string;
    branchId?: string;
  }): Promise<string> {
    const body: Record<string, unknown> = {
      branch_id: options.branchId ?? this.branchId,
      name: options.name ?? `Lớp ${randomBytes(3).toString("hex")}`,
      tuition_rule: options.rule,
      sessions: options.sessions ?? JAN_SESSIONS,
    };
    if (options.teacherId !== undefined) body.teacher_id = options.teacherId;
    return (await this.must("POST", "/v1/classes", body)).id;
  }

  async addStudent(name?: string, branchId?: string): Promise<string> {
    const created = await this.must("POST", "/v1/students", {
      full_name: name ?? `Học viên ${randomBytes(3).toString("hex")}`,
      birth_date: "2000-01-01",
      branch_id: branchId ?? this.branchId,
    });
    return created.id;
  }

  async link(studentId: string, parentUserId: string): Promise<void> {
    await this.must("POST", `/v1/students/${studentId}/guardians`, { user_id: parentUserId }, [201]);
  }

  async enroll(studentId: string, classId: string, startDate: string): Promise<string> {
    return (
      await this.must("POST", "/v1/enrollments", {
        student_id: studentId,
        class_id: classId,
        start_date: startDate,
      })
    ).id;
  }

  async addDiscount(
    enrollmentId: string,
    kind: "percent" | "amount",
    value: number,
    label = "giảm giá",
  ): Promise<void> {
    await this.must("POST", `/v1/enrollments/${enrollmentId}/discounts`, { kind, value, label }, [201]);
  }

  async generate(
    period: string,
    classId?: string,
    token: string = this.token,
  ): Promise<{ created: number; skipped: number }> {
    const body: Record<string, unknown> = { period };
    if (classId !== undefined) body.class_id = classId;
    return this.must("POST", "/v1/invoices/generate", body, [200], token);
  }

  async invoices(query: { student_id?: string; period?: string; status?: string } = {}): Promise<Invoice[]> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, value);
    const query_string = params.toString();
    const suffix = query_string.length > 0 ? `?${query_string}` : "";
    return (await this.must("GET", `/v1/invoices${suffix}`, undefined, [200])).items;
  }

  async ledger(studentId: string, token: string = this.token): Promise<Json> {
    return this.must("GET", `/v1/students/${studentId}/ledger`, undefined, [200], token);
  }

  /** Dựng lớp theo tháng + học viên + ghi danh rồi sinh phiếu kỳ 2027-01; trả phiếu chưa thu. */
  async makeUnpaid(
    options: {
      amount?: number;
      classId?: string;
      sessions?: string[];
      startDate?: string;
      period?: string;
      name?: string;
    } = {},
  ): Promise<UnpaidSetup> {
    const period = options.period ?? PERIOD;
    const classId =
      options.classId ??
      (await this.addClass({
        rule: { type: "monthly", amount_vnd: options.amount ?? 1_800_000 },
        sessions: options.sessions ?? JAN_SESSIONS,
      }));
    const studentId = await this.addStudent(options.name);
    const enrollmentId = await this.enroll(studentId, classId, options.startDate ?? "2026-12-20");
    await this.generate(period, classId);
    const items = await this.invoices({ student_id: studentId, period });
    if (items.length !== 1) throw new Error(`Cần đúng 1 phiếu cho học viên ${studentId}, có ${items.length}`);
    return { studentId, classId, enrollmentId, invoice: must(items[0], "phiếu") };
  }

  payload(tx: Partial<SepayTx> & { amount?: number }): SepayTx {
    const { amount, ...rest } = tx;
    return buildPayload(
      this.accountNumber,
      amount === undefined ? rest : { ...rest, transferAmount: amount },
    );
  }

  send(payload: object, options: Omit<WebhookSend, "payload" | "rawBody"> = {}): Promise<Res> {
    return sendWebhook(this.app, { ...options, payload });
  }

  /** Gửi một webhook ký đúng; `amount` là viết tắt của transferAmount. */
  async webhook(
    tx: Partial<SepayTx> & { amount?: number },
    options: Omit<WebhookSend, "payload" | "rawBody"> = {},
  ): Promise<{ res: Res; payload: SepayTx }> {
    const payload = this.payload(tx);
    const res = await this.send(payload, options);
    return { res, payload };
  }

  async exceptions(status = "open", token: string = this.token): Promise<Json[]> {
    return (await this.must("GET", `/v1/payment-exceptions?status=${status}`, undefined, [200], token)).items;
  }

  async findException(marker: string, status = "open"): Promise<Json | undefined> {
    return (await this.exceptions(status)).find((item) => String(item.content ?? "").includes(marker));
  }

  async assign(
    exceptionId: string,
    invoiceId: string,
    note = "gán tay theo yêu cầu kế toán",
    token: string = this.token,
  ): Promise<Res> {
    return this.req(
      "POST",
      `/v1/payment-exceptions/${exceptionId}/assign`,
      { invoice_id: invoiceId, note },
      token,
    );
  }

  async resolve(
    exceptionId: string,
    outcome: "refunded_offline" | "ignored",
    note = "xử lý ngoài hệ thống",
  ): Promise<Res> {
    return this.req("POST", `/v1/payment-exceptions/${exceptionId}/resolve`, { outcome, note });
  }

  async reconciliation(day: string, token: string = this.token): Promise<Json> {
    return this.must("GET", `/v1/reconciliation/${day}`, undefined, [200], token);
  }

  async closeDay(day: string, token: string = this.token): Promise<Res> {
    return this.req("POST", `/v1/reconciliation/${day}/close`, undefined, token);
  }

  async importRows(items: object[], token: string = this.token): Promise<Res> {
    return this.req("POST", "/v1/bank-transactions/import", { items }, token);
  }

  /** Thanh toán đúng mã, đúng tiền; chờ phiếu `paid`. */
  async pay(invoice: Invoice, extra: Partial<SepayTx> = {}): Promise<SepayTx> {
    const { res, payload } = await this.webhook({
      amount: invoice.amount_vnd,
      content: `CHUYEN TIEN ${invoice.payment_code} NGUYEN VAN AN`,
      ...extra,
    });
    if (res.status !== 200) throw new Error(`Webhook thanh toán thất bại: ${res.status} ${res.text}`);
    return payload;
  }
}
