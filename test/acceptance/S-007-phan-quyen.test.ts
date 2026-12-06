// S-007 phân quyền (AC-007): phụ huynh chỉ xem con mình (khác → 404), giáo viên 403, trung tâm khác 404.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { App } from "./support/harness";
import { nextMarker } from "./support/sepay";
import { Tenant, type TestUser, type UnpaidSetup } from "./support/tenant";
import { entriesOfKind, eventually, lazyOnce, sleep } from "./support/util";

let app: App;
let a: Tenant; // trung tâm A
let b: Tenant; // trung tâm B
let accountant: TestUser;
let teacher: TestUser;
let parentP: TestUser; // chỉ liên kết với An
let parentQ: TestUser; // chỉ liên kết với Bình
let an: UnpaidSetup;
let binh: UnpaidSetup;
let exceptionMarker: string;
let exceptionId: string;
let bAccountant: TestUser;

const NOT_FOUND = { error: "not_found" };

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("s007");
  a = await Tenant.create(app, "s007a");
  b = await Tenant.create(app, "s007b");
  accountant = await a.addUser("accountant");
  teacher = await a.addUser("teacher");
  parentP = await a.addUser("parent");
  parentQ = await a.addUser("parent");
  bAccountant = await b.addUser("accountant");

  const classId = await a.addClass({ rule: { type: "monthly", amount_vnd: 1_800_000 }, teacherId: teacher.id });
  an = await a.makeUnpaid({ classId, name: "An" });
  binh = await a.makeUnpaid({ classId, name: "Bình" });
  await a.link(an.studentId, parentP.id);
  await a.link(binh.studentId, parentQ.id);

  exceptionMarker = nextMarker();
  const { res } = await a.webhook({ amount: 1_800_000, content: `hoc phi be An ${exceptionMarker}` });
  expect(res.status).toBe(200);
  const found = await eventually(async () => {
    const item = await a.findException(exceptionMarker);
    expect(item).toBeDefined();
    return item;
  });
  exceptionId = found.id;
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

describe("S-007 phụ huynh xem sổ công nợ", () => {
  it("S-007 phụ huynh P xem sổ của con mình (An) → 200 với số dư và bút toán ghi nợ", async () => {
    const res = await a.req("GET", `/v1/students/${an.studentId}/ledger`, undefined, parentP.token);
    expect(res.status).toBe(200);
    expect(res.json.balance_vnd).toBe(1_800_000);
    expect(entriesOfKind(res.json, "debit")).toHaveLength(1);
  });

  it("S-007 phụ huynh P xem sổ của học viên Bình (không phải con) → 404 not_found, giống hệt học viên không tồn tại (không lộ tồn tại)", async () => {
    const other = await a.req("GET", `/v1/students/${binh.studentId}/ledger`, undefined, parentP.token);
    expect(other.status).toBe(404);
    expect(other.json).toStrictEqual(NOT_FOUND);
    const missing = await a.req("GET", `/v1/students/${randomUUID()}/ledger`, undefined, parentP.token);
    expect(missing.status).toBe(404);
    expect(missing.json).toStrictEqual(other.json);
    expect(other.text).not.toContain("1800000");
  });

  it("S-007 đối xứng: phụ huynh Q thấy Bình nhưng không thấy An (404)", async () => {
    const own = await a.req("GET", `/v1/students/${binh.studentId}/ledger`, undefined, parentQ.token);
    expect(own.status).toBe(200);
    const other = await a.req("GET", `/v1/students/${an.studentId}/ledger`, undefined, parentQ.token);
    expect(other.status).toBe(404);
    expect(other.json).toStrictEqual(NOT_FOUND);
  });

  it("S-007 ca biên liên kết sau: P chưa liên kết với Chi → 404; sau khi quản lý liên kết → 200", async () => {
    const chi = await a.addStudent("Chi");
    const before = await a.req("GET", `/v1/students/${chi}/ledger`, undefined, parentP.token);
    expect(before.status).toBe(404);
    await a.link(chi, parentP.id);
    const after = await a.req("GET", `/v1/students/${chi}/ledger`, undefined, parentP.token);
    expect(after.status).toBe(200);
    expect(after.json.balance_vnd).toBe(0);
  });

  it("S-007 thiếu token → 401; token sai → 401", async () => {
    const none = await a.app.http("GET", `/v1/students/${an.studentId}/ledger`);
    expect(none.status).toBe(401);
    const bad = await a.app.http("GET", `/v1/students/${an.studentId}/ledger`, { token: "khong.phai.token" });
    expect(bad.status).toBe(401);
  });
});

describe("S-007 giáo viên và phụ huynh bị chặn thao tác kế toán (403)", () => {
  it("S-007 giáo viên xem sổ công nợ → 403", async () => {
    const res = await a.req("GET", `/v1/students/${an.studentId}/ledger`, undefined, teacher.token);
    expect(res.status).toBe(403);
  });

  it("S-007 giáo viên gọi API gán tay giao dịch lệch → 403, mục lệch vẫn mở, phiếu vẫn chưa thu, sổ không đổi", async () => {
    const res = await a.assign(exceptionId, an.invoice.id, "giáo viên thử gán", teacher.token);
    expect(res.status).toBe(403);
    expect(await a.findException(exceptionMarker)).toBeDefined();
    const [invoice] = await a.invoices({ student_id: an.studentId });
    expect(invoice!.status).toBe("unpaid");
    const ledger = await a.ledger(an.studentId);
    expect(entriesOfKind(ledger, "credit")).toHaveLength(0);
    expect(ledger.balance_vnd).toBe(1_800_000);
  });

  it("S-007 phụ huynh gọi gán tay → 403, sổ không đổi", async () => {
    const res = await a.assign(exceptionId, an.invoice.id, "phụ huynh thử gán", parentP.token);
    expect(res.status).toBe(403);
    expect(await a.findException(exceptionMarker)).toBeDefined();
    expect((await a.ledger(an.studentId)).balance_vnd).toBe(1_800_000);
  });

  it("S-007 giáo viên và phụ huynh không xem danh sách lệch, không xử lý lệch (resolve), không đối soát → 403", async () => {
    for (const user of [teacher, parentP]) {
      expect((await a.req("GET", "/v1/payment-exceptions?status=open", undefined, user.token)).status).toBe(403);
      expect(
        (await a.req("POST", `/v1/payment-exceptions/${exceptionId}/resolve`, { outcome: "ignored", note: "thử" }, user.token)).status,
      ).toBe(403);
      expect((await a.req("GET", "/v1/reconciliation/2027-01-05", undefined, user.token)).status).toBe(403);
      expect((await a.req("POST", "/v1/reconciliation/2027-01-05/close", undefined, user.token)).status).toBe(403);
    }
    expect(await a.findException(exceptionMarker)).toBeDefined();
    expect((await a.reconciliation("2027-01-05")).locked).toBe(false);
  });

  it("S-007 giáo viên và phụ huynh không sinh/xem/hủy phiếu → 403, phiếu không bị hủy", async () => {
    for (const user of [teacher, parentP]) {
      expect((await a.req("POST", "/v1/invoices/generate", { period: "2027-04" }, user.token)).status).toBe(403);
      expect((await a.req("GET", "/v1/invoices", undefined, user.token)).status).toBe(403);
      expect((await a.req("POST", `/v1/invoices/${an.invoice.id}/void`, undefined, user.token)).status).toBe(403);
    }
    const [invoice] = await a.invoices({ student_id: an.studentId });
    expect(invoice!.status).toBe("unpaid");
    expect(await a.invoices({ period: "2027-04" })).toHaveLength(0);
  });

  it("S-007 giáo viên và phụ huynh không nhập sao kê → 403", async () => {
    for (const user of [teacher, parentP]) {
      const res = await a.importRows(
        [{ reference_code: "FTPERM1", transaction_date: "2027-01-05 09:00:00", account_number: a.accountNumber, amount_vnd: 1_000, content: "x", transfer_type: "in" }],
        user.token,
      );
      expect(res.status).toBe(403);
    }
  });

  it("S-007 kế toán không được thiết lập dữ liệu (tạo học viên, cơ sở) → 403", async () => {
    const student = await a.req("POST", "/v1/students", { full_name: "X", birth_date: "2000-01-01", branch_id: a.branchId }, accountant.token);
    expect(student.status).toBe(403);
    const branch = await a.req("POST", "/v1/branches", { name: "Cơ sở lạ" }, accountant.token);
    expect(branch.status).toBe(403);
  });
});

describe("S-007 kế toán và quản lý được phép", () => {
  it("S-007 kế toán xem sổ mọi học viên, kể cả học viên ở cơ sở khác trong cùng trung tâm → 200", async () => {
    const branch2 = await a.addBranch("Cơ sở 2");
    const other = await a.addStudent("Dũng", branch2);
    for (const studentId of [an.studentId, binh.studentId, other]) {
      const res = await a.req("GET", `/v1/students/${studentId}/ledger`, undefined, accountant.token);
      expect(res.status).toBe(200);
    }
  });

  it("S-007 kế toán xem danh sách lệch và gán tay được → 200 {status:assigned}, sổ ghi credit nguồn manual", async () => {
    const target = await a.makeUnpaid();
    const marker = nextMarker();
    const { res } = await a.webhook({ amount: 1_800_000, content: `hoc phi ${marker}` });
    expect(res.status).toBe(200);
    const exception = await eventually(async () => {
      const found = (await a.exceptions("open", accountant.token)).find((item) => String(item.content).includes(marker));
      expect(found).toBeDefined();
      return found;
    });
    const assigned = await a.assign(exception.id, target.invoice.id, "kế toán gán", accountant.token);
    expect(assigned.status).toBe(200);
    expect(assigned.json).toStrictEqual({ status: "assigned" });
    const ledger = await a.ledger(target.studentId);
    const credits = entriesOfKind(ledger, "credit");
    expect(credits).toHaveLength(1);
    expect(credits[0]!.source).toBe("manual");
    expect(credits[0]!.source_ref).toBe(exception.id);
    expect(ledger.balance_vnd).toBe(0);
  });
});

describe("S-007 trung tâm khác không thấy gì (404)", () => {
  it("S-007 quản lý và kế toán trung tâm B xem sổ học viên của trung tâm A → 404 not_found", async () => {
    for (const token of [b.token, bAccountant.token]) {
      const res = await b.req("GET", `/v1/students/${an.studentId}/ledger`, undefined, token);
      expect(res.status).toBe(404);
      expect(res.json).toStrictEqual(NOT_FOUND);
    }
  });

  it("S-007 kế toán trung tâm B gán tay mục lệch của trung tâm A vào phiếu A → 404, mục lệch A vẫn mở, sổ A không đổi", async () => {
    const res = await b.assign(exceptionId, an.invoice.id, "xuyên trung tâm", bAccountant.token);
    expect(res.status).toBe(404);
    expect(await a.findException(exceptionMarker)).toBeDefined();
    expect((await a.ledger(an.studentId)).balance_vnd).toBe(1_800_000);
  });

  it("S-007 liệt kê phiếu theo student_id của trung tâm khác → 200 {items:[]} (không lộ tồn tại)", async () => {
    const res = await b.req("GET", `/v1/invoices?student_id=${an.studentId}`);
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ items: [] });
  });

  it("S-007 quản lý trung tâm B hủy phiếu của trung tâm A → 404, phiếu A vẫn chưa thu", async () => {
    const res = await b.req("POST", `/v1/invoices/${an.invoice.id}/void`);
    expect(res.status).toBe(404);
    const [invoice] = await a.invoices({ student_id: an.studentId });
    expect(invoice!.status).toBe("unpaid");
  });

  it("S-007 danh sách phiếu, danh sách lệch và đối soát của trung tâm B không chứa dữ liệu của A", async () => {
    const invoicesOfB = await b.invoices();
    const ids = new Set(invoicesOfB.map((invoice) => invoice.id));
    expect(ids.has(an.invoice.id)).toBe(false);
    expect(ids.has(binh.invoice.id)).toBe(false);
    expect(await b.findException(exceptionMarker)).toBeUndefined();
    const day = await b.reconciliation("2027-01-05");
    expect(day.total_in_vnd).toBe(0);
    expect((await a.reconciliation("2027-01-05")).total_in_vnd).toBeGreaterThan(0);
  });

  it("S-007 webhook tới tài khoản của trung tâm B mang mã phiếu của A → không gạch phiếu A; B ghi mục lệch unknown_code", async () => {
    const target = await a.makeUnpaid();
    const marker = nextMarker();
    const { res } = await b.webhook({ amount: 1_800_000, content: `CHUYEN TIEN ${target.invoice.payment_code} ${marker}` });
    expect(res.status).toBe(200);
    expect(res.json).toStrictEqual({ success: true });
    const found = await eventually(async () => {
      const item = await b.findException(marker);
      expect(item).toBeDefined();
      return item;
    });
    expect(found.reason).toBe("unknown_code");
    await sleep(300);
    const [invoice] = await a.invoices({ student_id: target.studentId });
    expect(invoice!.status).toBe("unpaid");
    expect((await a.ledger(target.studentId)).balance_vnd).toBe(1_800_000);
    expect(await a.findException(marker)).toBeUndefined();
  });
});
