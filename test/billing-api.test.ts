// API kế toán (T-010; F-003): giảm giá, sinh phiếu, danh sách/hủy phiếu, sổ công nợ, công nợ theo tuổi nợ; phân quyền theo hợp đồng §4, §7.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agingBucket, daysOverdue } from "../src/billing-api.ts";
import { type Db, withTenant } from "../src/db.ts";
import { postEntry } from "../src/ledger.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const NOW = new Date("2027-03-01T03:00:00Z"); // 10:00 giờ Việt Nam, 2027-03-01
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let mgr: string;
let mgrB: string;
let branch: string;
let cls: string;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);

async function userWithToken(role: string, token = mgr): Promise<{ id: string; token: string }> {
  const email = `${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = randomBytes(12).toString("base64url");
  const r = await post("/v1/users", { email, password, role }, token);
  expect(r.status).toBe(201);
  const l = await call(base, "POST", "/v1/login", { email, password });
  return { id: String(r.json.id), token: String(l.json.token) };
}

async function enrolled(
  full_name: string,
  start = "2027-01-01",
  token = mgr,
  branchId = branch,
  classId = cls,
) {
  const s = await post("/v1/students", { full_name, birth_date: "2000-01-01", branch_id: branchId }, token);
  const e = await post(
    "/v1/enrollments",
    { student_id: s.json.id, class_id: classId, start_date: start },
    token,
  );
  expect(e.status).toBe(201);
  return { student: String(s.json.id), enrollment: String(e.json.id) };
}

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
  branch = String((await post("/v1/branches", { name: "Cơ sở 1" })).json.id);
  cls = String(
    (
      await post("/v1/classes", {
        branch_id: branch,
        name: "Lớp A",
        tuition_rule: { type: "monthly", amount_vnd: 1_000_000 },
      })
    ).json.id,
  );
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("tuổi nợ", () => {
  it("phân nhóm theo số ngày quá hạn kể từ ngày cuối của kỳ", () => {
    expect(daysOverdue("2027-02", "2027-02-28")).toBe(0);
    expect(daysOverdue("2027-02", "2027-03-01")).toBe(1);
    expect(daysOverdue("2027-02", "2027-02-10")).toBe(0);
    expect(daysOverdue("2028-02", "2028-03-01")).toBe(1); // năm nhuận: ngày cuối là 29
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(agingBucket)).toEqual([
      "current",
      "1-30",
      "1-30",
      "31-60",
      "31-60",
      "61-90",
      "61-90",
      "90+",
    ]);
  });
});

describe("phân quyền", () => {
  it("giáo viên/phụ huynh không sinh/xem/hủy phiếu hay xem công nợ chung (403); không token → 401", async () => {
    const s = await enrolled("Q Quyền");
    for (const role of ["teacher", "parent"]) {
      const u = await userWithToken(role);
      expect((await post("/v1/invoices/generate", { period: "2027-01" }, u.token)).status, role).toBe(403);
      expect((await get("/v1/invoices", u.token)).status, role).toBe(403);
      expect((await get("/v1/receivables", u.token)).status, role).toBe(403);
      expect((await post(`/v1/invoices/${s.student}/void`, {}, u.token)).status, role).toBe(403);
      expect(
        (
          await post(
            `/v1/enrollments/${s.enrollment}/discounts`,
            { kind: "amount", value: 1, label: "x" },
            u.token,
          )
        ).status,
      ).toBe(403);
    }
    const teacher = await userWithToken("teacher");
    expect((await get(`/v1/students/${s.student}/ledger`, teacher.token)).status).toBe(403);
    expect((await call(base, "GET", "/v1/receivables")).status).toBe(401);
    expect((await call(base, "POST", "/v1/invoices/generate", { period: "2027-01" })).status).toBe(401);
  });

  it("giảm giá chỉ của quản lý; kế toán sinh/hủy phiếu được", async () => {
    const acc = await userWithToken("accountant");
    const s = await enrolled("Q Kế toán");
    expect(
      (
        await post(
          `/v1/enrollments/${s.enrollment}/discounts`,
          { kind: "amount", value: 1, label: "x" },
          acc.token,
        )
      ).status,
    ).toBe(403);
    expect((await post("/v1/invoices/generate", { period: "2027-01" }, acc.token)).status).toBe(200);
  });
});

describe("giảm giá (§8.1)", () => {
  it("kiểm đầu vào; tổng % không vượt 100; ghi danh trung tâm khác → 404", async () => {
    const s = await enrolled("G Giảm");
    const url = `/v1/enrollments/${s.enrollment}/discounts`;
    const bads: unknown[] = [
      { kind: "other", value: 1, label: "x" },
      { kind: "amount", value: -1, label: "x" },
      { kind: "amount", value: 1.5, label: "x" },
      { kind: "amount", value: "5", label: "x" },
      { kind: "amount", value: 5, label: "" },
      { kind: "amount", value: 5 },
      { kind: "percent", value: 101, label: "x" },
    ];
    for (const body of bads) expect((await post(url, body)).status, JSON.stringify(body)).toBe(422);
    expect((await post(url, { kind: "percent", value: 60, label: "A" })).status).toBe(201);
    expect((await post(url, { kind: "percent", value: 41, label: "B" })).status).toBe(422);
    expect((await post(url, { kind: "percent", value: 40, label: "C" })).status).toBe(201);
    expect((await post(url, { kind: "amount", value: 999_999_999, label: "D" })).status).toBe(201); // số tiền không giới hạn trần %
    expect(
      (
        await post(
          `/v1/enrollments/${s.enrollment}/discounts`,
          { kind: "percent", value: 1, label: "x" },
          mgrB,
        )
      ).status,
    ).toBe(404);
    expect(
      (await post("/v1/enrollments/khong-phai-uuid/discounts", { kind: "percent", value: 1, label: "x" }))
        .status,
    ).toBe(404);
  });
});

describe("sinh phiếu, danh sách, sổ công nợ, hủy", () => {
  it("sinh phiếu áp giảm giá, ghi nợ vào sổ; chạy lại không tạo trùng; kiểm đầu vào", async () => {
    const s = await enrolled("S Sinh", "2027-01-01");
    await post(`/v1/enrollments/${s.enrollment}/discounts`, { kind: "percent", value: 10, label: "Anh em" });
    await post(`/v1/enrollments/${s.enrollment}/discounts`, { kind: "amount", value: 50_000, label: "Bạn" });
    for (const bad of [
      {},
      { period: "2027-13" },
      { period: "2027-1" },
      { period: 202701 },
      { period: "2027-01", class_id: "x" },
    ]) {
      expect((await post("/v1/invoices/generate", bad)).status, JSON.stringify(bad)).toBe(422);
    }
    const first = await post("/v1/invoices/generate", { period: "2027-02", class_id: cls });
    expect(first.status).toBe(200);
    expect((first.json.created as number) >= 1).toBe(true);
    const again = await post("/v1/invoices/generate", { period: "2027-02", class_id: cls });
    expect(again.json.created).toBe(0);
    const inv = await get(`/v1/invoices?student_id=${s.student}&period=2027-02`);
    expect(inv.json.items).toHaveLength(1);
    const item = (inv.json.items as Record<string, unknown>[])[0] as Record<string, unknown>;
    expect(item).toMatchObject({
      student_id: s.student,
      period: "2027-02",
      amount_vnd: 850_000,
      status: "unpaid",
    });
    expect(String(item.payment_code)).toMatch(/^HP[0-9A-Z]{7}$/);
    const led = await get(`/v1/students/${s.student}/ledger`);
    expect(led.json.balance_vnd).toBe(850_000);
    expect(led.json.entries).toEqual([
      { kind: "debit", amount_vnd: 850_000, source: "invoice", source_ref: item.id, invoice_id: item.id },
    ]);
  });

  it("danh sách lọc theo trạng thái; tham số sai → 422; student_id trung tâm khác → rỗng; sổ trung tâm khác → 404", async () => {
    const s = await enrolled("L Lọc", "2027-01-01");
    await post("/v1/invoices/generate", { period: "2027-03" });
    const all = (await get(`/v1/invoices?student_id=${s.student}`)).json.items as { id: string }[];
    expect(all.length).toBeGreaterThanOrEqual(1);
    expect((await get(`/v1/invoices?student_id=${s.student}&status=paid`)).json.items).toEqual([]);
    expect((await get("/v1/invoices?status=weird")).status).toBe(422);
    expect((await get("/v1/invoices?period=2027-00")).status).toBe(422);
    expect((await get("/v1/invoices?student_id=abc")).status).toBe(422);
    expect((await get(`/v1/invoices?student_id=${s.student}`, mgrB)).json.items).toEqual([]);
    expect((await get(`/v1/students/${s.student}/ledger`, mgrB)).status).toBe(404);
    expect((await get("/v1/students/khong-phai-uuid/ledger")).status).toBe(404);
  });

  it("hủy phiếu: đảo bút toán, số dư về 0; hủy lần hai an toàn (200, không đảo thêm); trung tâm khác/không tồn tại → 404", async () => {
    const s = await enrolled("H Hủy", "2027-01-01");
    await post("/v1/invoices/generate", { period: "2027-04" });
    const inv = (
      (await get(`/v1/invoices?student_id=${s.student}&period=2027-04`)).json.items as { id: string }[]
    )[0] as { id: string };
    expect((await post(`/v1/invoices/${inv.id}/void`, {}, mgrB)).status).toBe(404);
    expect((await post("/v1/invoices/khong-phai-uuid/void", {})).status).toBe(404);
    expect(await post(`/v1/invoices/${inv.id}/void`, {})).toMatchObject({
      status: 200,
      json: { status: "void" },
    });
    expect((await get(`/v1/students/${s.student}/ledger`)).json.balance_vnd).toBe(0);
    expect((await post(`/v1/invoices/${inv.id}/void`, {})).status).toBe(200);
    expect((await get(`/v1/students/${s.student}/ledger`)).json.balance_vnd).toBe(0);
    expect(
      ((await get(`/v1/invoices?student_id=${s.student}&status=void`)).json.items as unknown[]).length,
    ).toBe(1);
  });

  it("phiếu đã thanh toán không hủy được (409)", async () => {
    const s = await enrolled("P Đã thu", "2027-01-01");
    await post("/v1/invoices/generate", { period: "2027-05" });
    const inv = (
      (await get(`/v1/invoices?student_id=${s.student}&period=2027-05`)).json.items as { id: string }[]
    )[0] as { id: string };
    await db.updateTable("invoices").set({ status: "paid" }).where("id", "=", inv.id).execute();
    expect((await post(`/v1/invoices/${inv.id}/void`, {})).status).toBe(409);
  });
});

describe("phụ huynh xem sổ công nợ của con mình", () => {
  it("chỉ con mình; con người khác → 404", async () => {
    const mine = await enrolled("Con Của Tôi");
    const other = await enrolled("Con Người Khác");
    await post("/v1/invoices/generate", { period: "2027-06" });
    const parent = await userWithToken("parent");
    await post(`/v1/students/${mine.student}/guardians`, { user_id: parent.id });
    const ok = await get(`/v1/students/${mine.student}/ledger`, parent.token);
    expect(ok.status).toBe(200);
    expect(ok.json.balance_vnd).toBe(1_000_000);
    expect((await get(`/v1/students/${other.student}/ledger`, parent.token)).status).toBe(404);
  });
});

describe("công nợ theo tuổi nợ", () => {
  it("chỉ tính phiếu chưa thu; nhóm theo tuổi nợ; xếp học viên nợ lâu nhất trước; trung tâm khác không lẫn", async () => {
    const old = await enrolled("Nợ Lâu", "2026-10-01");
    await post("/v1/invoices/generate", { period: "2026-10" });
    await post("/v1/invoices/generate", { period: "2026-12" });
    const recent = await enrolled("Nợ Mới", "2027-02-01");
    await post("/v1/invoices/generate", { period: "2027-02" });
    // phiếu kỳ 2026-12 của "Nợ Lâu" đã thu
    const paid = (
      (await get(`/v1/invoices?student_id=${old.student}&period=2026-12`)).json.items as { id: string }[]
    )[0] as { id: string };
    await db.updateTable("invoices").set({ status: "paid" }).where("id", "=", paid.id).execute();
    const r = await get("/v1/receivables");
    expect(r.status).toBe(200);
    expect(r.json.as_of).toBe("2027-03-01");
    const items = r.json.items as {
      student_id: string;
      unpaid_vnd: number;
      oldest_period: string;
      days_overdue: number;
    }[];
    const o = items.find((i) => i.student_id === old.student);
    const n = items.find((i) => i.student_id === recent.student);
    expect(o).toMatchObject({ unpaid_vnd: 2_000_000, oldest_period: "2026-10", days_overdue: 121 }); // kỳ 2026-10 + 2027-02 (đang học); 31/10 → 01/03/2027
    expect(n).toMatchObject({ unpaid_vnd: 1_000_000, oldest_period: "2027-02", days_overdue: 1 });
    expect(items.findIndex((i) => i.student_id === old.student)).toBeLessThan(
      items.findIndex((i) => i.student_id === recent.student),
    );
    const buckets = Object.fromEntries(
      (r.json.buckets as { bucket: string; count: number }[]).map((x) => [x.bucket, x.count]),
    );
    expect(buckets["90+"]).toBeGreaterThanOrEqual(1);
    expect(buckets["1-30"]).toBeGreaterThanOrEqual(1);
    const sum = (r.json.buckets as { total_vnd: number }[]).reduce((s, x) => s + x.total_vnd, 0);
    expect(sum).toBe(r.json.total_vnd);
    const other = await get("/v1/receivables", mgrB);
    expect(other.json.items).toEqual([]);
    expect(other.json.total_vnd).toBe(0);
  });

  it("phiếu đã gán tay thiếu một phần (AUD-CODE-001): số còn phải thu, không phải số gốc", async () => {
    const s = await enrolled("Nợ Gán Thiếu", "2027-02-01");
    await post("/v1/invoices/generate", { period: "2027-02" });
    const inv = (
      (await get(`/v1/invoices?student_id=${s.student}&period=2027-02`)).json.items as { id: string }[]
    )[0] as { id: string };
    // Gán tay 400.000 vào phiếu 1.000.000 → phiếu vẫn `unpaid`, còn phải thu 600.000 (khớp sổ cái/cổng phụ huynh).
    await withTenant(db, a.id, (tx) =>
      postEntry(tx, {
        studentId: s.student,
        kind: "credit",
        amountVnd: 400_000,
        source: "manual",
        sourceRef: `assign:${inv.id}`,
        invoiceId: inv.id,
      }),
    );
    const r = await get("/v1/receivables");
    const item = (r.json.items as { student_id: string; unpaid_vnd: number }[]).find(
      (i) => i.student_id === s.student,
    );
    expect(item?.unpaid_vnd).toBe(600_000);
    const bucket = (r.json.buckets as { bucket: string; total_vnd: number }[]).find(
      (b) => b.bucket === "current",
    );
    expect(bucket?.total_vnd).toBeGreaterThanOrEqual(600_000);
    expect((await get(`/v1/students/${s.student}/ledger`)).json.balance_vnd).toBe(600_000);
  });
});
