// Bộ khớp (T-012; D-005; SPEC S-001, S-002, S-006, S-009): tự gạch chỉ khi đúng một mã hợp lệ + phiếu chưa thu + đúng số đồng;
// mọi ca khác thành mục lệch; gửi trùng và đồng thời không ghi có hai lần.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { extractPaymentCodes, matchPending, matchTransaction } from "../src/matching.ts";
import { generatePaymentCode } from "../src/payment-code.ts";
import { registerBankAccount, signWebhook } from "../src/sepay/webhook.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const SECRET = "bi-mat-khop-thanh-toan-0123456789";
const NOW = new Date("2027-01-05T03:00:00Z");
const AMOUNT = 1_800_000;
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let mgr: string;
let mgrB: string;
let cls: string;
let seq = 5_000;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);

interface World {
  student: string;
  invoice: string;
  code: string;
}

// Một học viên + một phiếu 1.800.000 đ kỳ 2027-01 của trung tâm `t`.
async function world(token = mgr, classId = cls): Promise<World> {
  const branch = String(
    (await post("/v1/branches", { name: `CS-${randomUUID().slice(0, 4)}` }, token)).json.id,
  );
  void branch;
  const s = await post(
    "/v1/students",
    { full_name: "Học Viên", birth_date: "2000-01-01", branch_id: branch },
    token,
  );
  expect(
    (
      await post(
        "/v1/enrollments",
        { student_id: s.json.id, class_id: classId, start_date: "2027-01-01" },
        token,
      )
    ).status,
  ).toBe(201);
  expect((await post("/v1/invoices/generate", { period: "2027-01", class_id: classId }, token)).status).toBe(
    200,
  );
  const inv = (
    (await get(`/v1/invoices?student_id=${String(s.json.id)}`, token)).json.items as {
      id: string;
      payment_code: string;
    }[]
  )[0];
  if (!inv) throw new Error("không có phiếu");
  return { student: String(s.json.id), invoice: inv.id, code: inv.payment_code };
}

async function webhook(over: Record<string, unknown> = {}, account = "0011223344") {
  const body = {
    id: ++seq,
    gateway: "VCB",
    transactionDate: "2027-01-05 10:00:00",
    accountNumber: account,
    code: null,
    content: "x",
    transferType: "in",
    transferAmount: AMOUNT,
    accumulated: 0,
    subAccount: null,
    referenceCode: `FT${seq}`,
    description: "",
    ...over,
  };
  const raw = JSON.stringify(body);
  const ts = Math.floor(NOW.getTime() / 1000);
  const res = await fetch(`${base}/v1/webhooks/sepay`, {
    method: "POST",
    headers: { "x-sepay-timestamp": String(ts), "x-sepay-signature": signWebhook(SECRET, ts, raw) },
    body: raw,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown>, id: String(body.id) };
}

const txRow = (tenant: Tenant, providerId: string) =>
  withTenant(db, tenant.id, (tx) =>
    tx
      .selectFrom("bank_transactions")
      .selectAll()
      .where("provider_tx_id", "=", providerId)
      .executeTakeFirstOrThrow(),
  );
const exceptions = (tenant: Tenant, bankTxId: string) =>
  withTenant(db, tenant.id, (tx) =>
    tx.selectFrom("payment_exceptions").selectAll().where("bank_tx_id", "=", bankTxId).execute(),
  );
const ledger = (token: string, student: string) => get(`/v1/students/${student}/ledger`, token);
const invoiceStatus = async (w: World, token = mgr) =>
  ((await get(`/v1/invoices?student_id=${w.student}`, token)).json.items as { status: string }[])[0]?.status;

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW, sepaySecret: SECRET }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  await registerBankAccount(db, a.id, "0011223344");
  await registerBankAccount(db, b.id, "9988776655");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
  const branch = String((await post("/v1/branches", { name: "Gốc" })).json.id);
  cls = String(
    (
      await post("/v1/classes", {
        branch_id: branch,
        name: "L",
        tuition_rule: { type: "monthly", amount_vnd: AMOUNT },
      })
    ).json.id,
  );
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("trích mã từ nội dung", () => {
  const c = generatePaymentCode();
  it("tìm mã bất kể chữ hoa/thường, dấu cách, nội dung dính liền", () => {
    expect(extractPaymentCodes(`CHUYEN TIEN ${c} NGUYEN VAN AN`).codes).toEqual([c]);
    expect(extractPaymentCodes(`chuyen tien ${c.toLowerCase()} nguyen van an`).codes).toEqual([c]);
    expect(extractPaymentCodes(`CHUYENTIEN${c}NGUYENVANAN`).codes).toEqual([c]);
    expect(extractPaymentCodes(c).codes).toEqual([c]);
  });
  it("chuẩn hoá O→0, I/L→1 (bảng chữ của mã không có I, L, O)", () => {
    expect(extractPaymentCodes("HPOOOOOOO").codes).toEqual(["HP0000000"]);
    expect(extractPaymentCodes("hpoooooOO").codes).toEqual(["HP0000000"]);
  });
  it("hai mã khác nhau → cả hai; cùng một mã lặp lại → một; hai mã liền nhau tách được", () => {
    const d = generatePaymentCode();
    expect(extractPaymentCodes(`${c} ${d}`).codes).toEqual([c, d]);
    expect(extractPaymentCodes(`${c}${d}`).codes).toEqual([c, d]);
    expect(extractPaymentCodes(`${c} lai ${c}`).codes).toEqual([c]);
  });
  it("sai ký tự kiểm, ký tự U, quá ngắn, rỗng → không có mã hợp lệ", () => {
    const bad = `${c.slice(0, 8)}${c[8] === "0" ? "1" : "0"}`;
    expect(extractPaymentCodes(bad)).toEqual({ codes: [], malformed: 1 });
    expect(extractPaymentCodes("HPUUUUUUU")).toEqual({ codes: [], malformed: 1 });
    expect(extractPaymentCodes("hoc phi be An")).toEqual({ codes: [], malformed: 0 });
    expect(extractPaymentCodes("HP123")).toEqual({ codes: [], malformed: 0 });
    expect(extractPaymentCodes("")).toEqual({ codes: [], malformed: 0 });
  });
  it("mã hợp lệ có chuỗi 'HP' trong thân không sinh ứng viên chồng lấn", () => {
    for (let i = 0; i < 400; i++) {
      const code = generatePaymentCode();
      expect(extractPaymentCodes(`TT ${code} AN`).codes, code).toEqual([code]);
    }
  });
});

describe("S-001 đúng mã, đúng tiền", () => {
  it("ghi có đúng một lần tham chiếu id SePay, phiếu đã thu, số dư 0, giao dịch matched", async () => {
    const w = await world();
    const r = await webhook({ content: `CHUYEN TIEN ${w.code} NGUYEN VAN AN` });
    expect(r).toMatchObject({ status: 200, json: { success: true } });
    expect(await invoiceStatus(w)).toBe("paid");
    const led = await ledger(mgr, w.student);
    expect(led.json.balance_vnd).toBe(0);
    const credits = (
      led.json.entries as {
        kind: string;
        source: string;
        source_ref: string;
        amount_vnd: number;
        invoice_id: string;
      }[]
    ).filter((e) => e.kind === "credit");
    expect(credits).toEqual([
      {
        kind: "credit",
        amount_vnd: AMOUNT,
        source: "bank_tx",
        source_ref: (await txRow(a, r.id)).id,
        invoice_id: w.invoice,
      },
    ]);
    const row = await txRow(a, r.id);
    expect(row.match_status).toBe("matched");
    expect(await exceptions(a, row.id)).toEqual([]);
  });

  it("mã viết thường, dính liền nội dung vẫn gạch được", async () => {
    const w = await world();
    await webhook({ content: `chuyentien${w.code.toLowerCase()}nguyenvanan` });
    expect(await invoiceStatus(w)).toBe("paid");
  });
});

describe("S-002 giao dịch lệch: phiếu và sổ không đổi, webhook vẫn thành công", () => {
  const cases: [string, (w: World) => Record<string, unknown>, string][] = [
    ["thiếu tiền", (w) => ({ content: w.code, transferAmount: AMOUNT - 300_000 }), "underpaid"],
    ["thừa tiền", (w) => ({ content: w.code, transferAmount: AMOUNT + 200_000 }), "overpaid"],
    ["không có mã", () => ({ content: "hoc phi be An" }), "no_code"],
    ["nội dung rỗng", () => ({ content: "" }), "no_code"],
    ["mã không tồn tại", () => ({ content: "HP0000000" }), "unknown_code"],
    [
      "sai ký tự kiểm",
      (w) => ({ content: `${w.code.slice(0, 8)}${w.code[8] === "0" ? "1" : "0"}` }),
      "unknown_code",
    ],
    [
      "hai mã",
      (w) => ({ content: `${w.code} ${generatePaymentCode()}`, transferAmount: 2 * AMOUNT }),
      "multiple_codes",
    ],
  ];
  it.each(cases)("%s → %s", async (_label, make, reason) => {
    const w = await world();
    const before = (await ledger(mgr, w.student)).json;
    const r = await webhook(make(w));
    expect(r).toMatchObject({ status: 200, json: { success: true } });
    expect(await invoiceStatus(w)).toBe("unpaid");
    expect((await ledger(mgr, w.student)).json).toEqual(before);
    const row = await txRow(a, r.id);
    expect(row.match_status).toBe("exception");
    const ex = await exceptions(a, row.id);
    expect(ex).toHaveLength(1);
    expect(ex[0]).toMatchObject({ reason, status: "open", resolved_at: null });
  });

  it("thiếu/thừa tiền ghi kèm phiếu liên quan để kế toán xử lý", async () => {
    const w = await world();
    const r = await webhook({ content: w.code, transferAmount: 1 });
    expect((await exceptions(a, (await txRow(a, r.id)).id))[0]?.invoice_id).toBe(w.invoice);
  });

  it("phiếu đã thu rồi chuyển lần nữa → already_paid; phiếu đã hủy → cũng already_paid (hợp đồng §5)", async () => {
    const w = await world();
    await webhook({ content: w.code });
    const again = await webhook({ content: w.code });
    expect((await exceptions(a, (await txRow(a, again.id)).id))[0]).toMatchObject({
      reason: "already_paid",
      invoice_id: w.invoice,
    });
    expect((await ledger(mgr, w.student)).json.balance_vnd).toBe(0);
    const v = await world();
    expect((await post(`/v1/invoices/${v.invoice}/void`, {})).status).toBe(200);
    const onVoid = await webhook({ content: v.code });
    expect((await exceptions(a, (await txRow(a, onVoid.id)).id))[0]?.reason).toBe("already_paid");
    expect((await ledger(mgr, v.student)).json.balance_vnd).toBe(0);
  });

  it("tiền ra: chỉ lưu thô, không mục lệch, không động tới sổ", async () => {
    const w = await world();
    const r = await webhook({ transferType: "out", content: w.code });
    const row = await txRow(a, r.id);
    expect(row.match_status).toBe("ignored");
    expect(await exceptions(a, row.id)).toEqual([]);
    expect(await invoiceStatus(w)).toBe("unpaid");
  });

  it("mã của trung tâm khác không khớp được (cô lập tenant) → unknown_code", async () => {
    const branchB = String((await post("/v1/branches", { name: "B" }, mgrB)).json.id);
    const clsB = String(
      (
        await post(
          "/v1/classes",
          { branch_id: branchB, name: "LB", tuition_rule: { type: "monthly", amount_vnd: AMOUNT } },
          mgrB,
        )
      ).json.id,
    );
    const wb = await world(mgrB, clsB);
    const r = await webhook({ content: wb.code }); // gửi vào tài khoản của trung tâm A
    expect((await exceptions(a, (await txRow(a, r.id)).id))[0]?.reason).toBe("unknown_code");
    expect(await invoiceStatus(wb, mgrB)).toBe("unpaid");
  });
});

describe("S-006 gửi lại và đồng thời", () => {
  it("cùng id gửi lại → vẫn 200, một bút toán ghi có", async () => {
    const w = await world();
    const first = await webhook({ content: w.code });
    const raw = { id: Number(first.id), content: w.code };
    const again = await webhook(raw);
    expect(again.status).toBe(200);
    const credits = ((await ledger(mgr, w.student)).json.entries as { kind: string }[]).filter(
      (e) => e.kind === "credit",
    );
    expect(credits).toHaveLength(1);
  });

  it("15 yêu cầu đồng thời cùng id → đúng một ghi có", async () => {
    const w = await world();
    const id = ++seq;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rs = await Promise.all(
      Array.from({ length: 15 }, () => webhook({ id, content: w.code, referenceCode: `FT${id}` })),
    );
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(errors).not.toHaveBeenCalled(); // khoá dòng giao dịch: lần khớp thứ hai thấy đã xử lý, không đụng độ rồi hoàn tác
    errors.mockRestore();
    const credits = ((await ledger(mgr, w.student)).json.entries as { kind: string }[]).filter(
      (e) => e.kind === "credit",
    );
    expect(credits).toHaveLength(1);
    expect(await invoiceStatus(w)).toBe("paid");
  });

  it("10 giao dịch KHÁC id cùng đúng một phiếu, đồng thời → một gạch, chín already_paid, một ghi có", async () => {
    const w = await world();
    const rs = await Promise.all(Array.from({ length: 10 }, () => webhook({ content: w.code })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const rows = await Promise.all(rs.map((r) => txRow(a, r.id)));
    expect(rows.filter((r) => r.match_status === "matched")).toHaveLength(1);
    const exs = (
      await Promise.all(rows.filter((r) => r.match_status === "exception").map((r) => exceptions(a, r.id)))
    ).flat();
    expect(exs).toHaveLength(9);
    expect(new Set(exs.map((e) => e.reason))).toEqual(new Set(["already_paid"]));
    const credits = ((await ledger(mgr, w.student)).json.entries as { kind: string }[]).filter(
      (e) => e.kind === "credit",
    );
    expect(credits).toHaveLength(1);
    expect((await ledger(mgr, w.student)).json.balance_vnd).toBe(0);
  });

  it("khớp lại giao dịch đã xử lý → skipped, không đổi gì", async () => {
    const w = await world();
    const r = await webhook({ content: w.code });
    const row = await txRow(a, r.id);
    expect(await matchTransaction(db, a.id, row.id)).toEqual({ status: "skipped" });
    expect((await ledger(mgr, w.student)).json.balance_vnd).toBe(0);
  });
});

describe("S-009 trùng chéo nguồn", () => {
  it("cùng mã tham chiếu + số tiền + ngày nhưng khác id → giao dịch đến sau là possible_duplicate, không ghi có lần hai", async () => {
    const w = await world();
    const ref = `FT-DUP-${seq}`;
    await webhook({ content: w.code, referenceCode: ref });
    const dup = await webhook({ content: w.code, referenceCode: ref });
    expect((await exceptions(a, (await txRow(a, dup.id)).id))[0]?.reason).toBe("possible_duplicate");
    const credits = ((await ledger(mgr, w.student)).json.entries as { kind: string }[]).filter(
      (e) => e.kind === "credit",
    );
    expect(credits).toHaveLength(1);
  });

  it("khác số tiền hoặc khác ngày hoặc không có mã tham chiếu thì không coi là trùng", async () => {
    const w1 = await world();
    const w2 = await world();
    const w3 = await world();
    const ref = `FT-OK-${seq}`;
    await webhook({ content: w1.code, referenceCode: ref });
    await webhook({ content: w2.code, referenceCode: ref, transactionDate: "2027-01-06 10:00:00" });
    await webhook({ content: w3.code, referenceCode: null });
    await webhook({ content: "khong co ma", referenceCode: null });
    expect(await invoiceStatus(w1)).toBe("paid");
    expect(await invoiceStatus(w2)).toBe("paid");
    expect(await invoiceStatus(w3)).toBe("paid");
  });
});

describe("khớp bù và ràng buộc DB", () => {
  it("matchPending xử lý giao dịch còn pending (khớp lúc nhận từng bị lỗi)", async () => {
    const w = await world();
    const id = randomUUID();
    await withTenant(db, a.id, async (tx) => {
      await tx
        .insertInto("bank_transactions")
        .values({
          id,
          provider_tx_id: String(++seq),
          reference_code: null,
          account_number: "0011223344",
          direction: "in",
          amount_vnd: AMOUNT,
          content: w.code,
          occurred_at: NOW,
          raw_body: "{}",
          body_sha256: "0".repeat(64),
        })
        .execute();
    });
    expect(await matchPending(db, a.id)).toBeGreaterThanOrEqual(1);
    expect(await invoiceStatus(w)).toBe("paid");
    expect(
      (
        await txRow(
          a,
          (
            await withTenant(db, a.id, (tx) =>
              tx
                .selectFrom("bank_transactions")
                .select("provider_tx_id")
                .where("id", "=", id)
                .executeTakeFirstOrThrow(),
            )
          ).provider_tx_id as string,
        )
      ).match_status,
    ).toBe("matched");
  });

  it("app_rw không đưa giao dịch đã matched về pending; không sửa số tiền/nội dung bản thô", async () => {
    const w = await world();
    const r = await webhook({ content: w.code });
    const row = await txRow(a, r.id);
    await expect(
      withTenant(db, a.id, (tx) =>
        tx
          .updateTable("bank_transactions")
          .set({ match_status: "pending" })
          .where("id", "=", row.id)
          .execute(),
      ),
    ).rejects.toThrow(/không đổi trạng thái/);
    await expect(
      withTenant(db, a.id, (tx) =>
        tx.updateTable("bank_transactions").set({ amount_vnd: 1 }).where("id", "=", row.id).execute(),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("một giao dịch chỉ có một mục lệch mở", async () => {
    const r = await webhook({ content: "khong ma" });
    const row = await txRow(a, r.id);
    await expect(
      withTenant(db, a.id, (tx) =>
        tx.insertInto("payment_exceptions").values({ bank_tx_id: row.id, reason: "no_code" }).execute(),
      ),
    ).rejects.toThrow(/duplicate key|payment_exceptions_one_open/);
  });
});
