// Giao dịch lệch (T-014; hợp đồng §6; SPEC S-002, S-007): liệt kê, gán tay (một/tách nhiều phiếu), hoàn tiền ngoài hệ thống, nhật ký
// người thao tác; chỉ quản lý/kế toán; xử lý đúng một lần kể cả đồng thời.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { registerBankAccount, signWebhook } from "../src/sepay/webhook.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const SECRET = "bi-mat-giao-dich-lech-0123456789";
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
let seq = 700_000;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);

async function userToken(role: string): Promise<string> {
  const email = `${role}-${seq++}@example.test`;
  const password = `mat-khau-${seq}-dai-dai`;
  expect((await post("/v1/users", { email, password, role })).status).toBe(201);
  return String((await call(base, "POST", "/v1/login", { email, password })).json.token);
}

interface World {
  student: string;
  invoice: string;
  code: string;
}
async function world(token = mgr, classId = cls, branchName = "CS"): Promise<World> {
  const branch = String((await post("/v1/branches", { name: `${branchName}${seq++}` }, token)).json.id);
  const s = await post(
    "/v1/students",
    { full_name: "Học Viên", birth_date: "2000-01-01", branch_id: branch },
    token,
  );
  await post(
    "/v1/enrollments",
    { student_id: s.json.id, class_id: classId, start_date: "2027-01-01" },
    token,
  );
  await post("/v1/invoices/generate", { period: "2027-01", class_id: classId }, token);
  const inv = (
    (await get(`/v1/invoices?student_id=${String(s.json.id)}`, token)).json.items as {
      id: string;
      payment_code: string;
    }[]
  )[0];
  if (!inv) throw new Error("không có phiếu");
  return { student: String(s.json.id), invoice: inv.id, code: inv.payment_code };
}

// Tạo một giao dịch lệch bằng cách gửi webhook không khớp được; trả về id mục lệch.
// Gửi một webhook giao dịch tiền vào (ký đúng); trả id nhà cung cấp.
async function sendTx(
  content: string,
  amount = AMOUNT,
  account = "0011223344",
  when = "2027-01-05 10:00:00",
): Promise<number> {
  const id = ++seq;
  const raw = JSON.stringify({
    id,
    gateway: "VCB",
    transactionDate: when,
    accountNumber: account,
    code: null,
    content,
    transferType: "in",
    transferAmount: amount,
    accumulated: 0,
    subAccount: null,
    referenceCode: `FT${id}`,
    description: "",
  });
  const ts = Math.floor(NOW.getTime() / 1000);
  const res = await fetch(`${base}/v1/webhooks/sepay`, {
    method: "POST",
    headers: { "x-sepay-timestamp": String(ts), "x-sepay-signature": signWebhook(SECRET, ts, raw) },
    body: raw,
  });
  expect(res.status).toBe(200);
  return id;
}

async function lech(
  content: string,
  amount = AMOUNT,
  account = "0011223344",
  token = mgr,
  when = "2027-01-05 10:00:00",
): Promise<string> {
  const id = await sendTx(content, amount, account, when);
  const items = (await get("/v1/payment-exceptions", token)).json.items as {
    id: string;
    bank_tx_id: string;
  }[];
  const row = await withTenant(db, token === mgr ? a.id : b.id, (tx) =>
    tx
      .selectFrom("bank_transactions")
      .select("id")
      .where("provider_tx_id", "=", String(id))
      .executeTakeFirstOrThrow(),
  );
  const ex = items.find((i) => i.bank_tx_id === row.id);
  if (!ex) throw new Error("không có mục lệch");
  return ex.id;
}

const ledger = async (student: string, token = mgr) =>
  (await get(`/v1/students/${student}/ledger`, token)).json;
const invStatus = async (w: World) =>
  ((await get(`/v1/invoices?student_id=${w.student}`)).json.items as { status: string }[])[0]?.status;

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

describe("danh sách và phân quyền (S-007)", () => {
  it("giáo viên/phụ huynh → 403 mọi endpoint; không token → 401; kế toán được", async () => {
    const id = await lech("khong ma");
    const acc = await userToken("accountant");
    for (const role of ["teacher", "parent"]) {
      const t = await userToken(role);
      expect((await get("/v1/payment-exceptions", t)).status, role).toBe(403);
      expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: id }, t)).status, role).toBe(
        403,
      );
      expect(
        (await post(`/v1/payment-exceptions/${id}/resolve`, { outcome: "ignored", note: "x" }, t)).status,
        role,
      ).toBe(403);
    }
    expect((await call(base, "GET", "/v1/payment-exceptions")).status).toBe(401);
    expect((await get("/v1/payment-exceptions", acc)).status).toBe(200);
  });

  it("trường trả về, lọc theo trạng thái và lý do, tham số sai → 422, trung tâm khác không thấy", async () => {
    const id = await lech("hoc phi be An", 123_000);
    const open = (await get("/v1/payment-exceptions?status=open")).json.items as Record<string, unknown>[];
    const item = open.find((i) => i.id === id);
    expect(item).toMatchObject({
      reason: "no_code",
      status: "open",
      amount_vnd: 123_000,
      content: "hoc phi be An",
      transaction_day: "2027-01-05",
      invoice_id: null,
      note: null,
    });
    const byReason = (await get("/v1/payment-exceptions?reason=no_code")).json.items as { reason: string }[];
    expect(byReason.length).toBeGreaterThan(0);
    expect(byReason.every((i) => i.reason === "no_code")).toBe(true);
    expect(
      ((await get("/v1/payment-exceptions?status=assigned")).json.items as { id: string }[]).some(
        (i) => i.id === id,
      ),
    ).toBe(false);
    expect((await get("/v1/payment-exceptions?status=lung")).status).toBe(422);
    expect((await get("/v1/payment-exceptions?reason=lung")).status).toBe(422);
    expect(
      ((await get("/v1/payment-exceptions", mgrB)).json.items as { id: string }[]).some((i) => i.id === id),
    ).toBe(false);
  });

  it("ngày giao dịch lúc 23:30 giờ VN vẫn thuộc đúng ngày VN", async () => {
    const id = ++seq;
    const raw = JSON.stringify({
      id,
      accountNumber: "0011223344",
      transferType: "in",
      transferAmount: 5,
      content: "x",
      transactionDate: "2027-01-05 23:30:00",
    });
    const ts = Math.floor(NOW.getTime() / 1000);
    await fetch(`${base}/v1/webhooks/sepay`, {
      method: "POST",
      headers: { "x-sepay-timestamp": String(ts), "x-sepay-signature": signWebhook(SECRET, ts, raw) },
      body: raw,
    });
    const items = (await get("/v1/payment-exceptions")).json.items as {
      amount_vnd: number;
      transaction_day: string;
    }[];
    expect(items.find((i) => i.amount_vnd === 5)?.transaction_day).toBe("2027-01-05");
  });
});

describe("gán tay (hợp đồng §6, mục 6)", () => {
  it("thiếu tiền: ghi có đúng số tiền giao dịch, phiếu vẫn chưa thu; chuyển nốt phần còn lại thì tự gạch và phiếu đóng", async () => {
    const w = await world();
    const e1 = await lech(w.code, 1_000_000);
    expect(
      await post(`/v1/payment-exceptions/${e1}/assign`, { invoice_id: w.invoice, note: " nhận một phần " }),
    ).toMatchObject({ status: 200, json: { status: "assigned" } });
    expect(await invStatus(w)).toBe("unpaid");
    expect((await ledger(w.student)).balance_vnd).toBe(800_000);
    // Phần còn lại đúng 800.000 (số QR của phụ huynh) → khớp tự động, KHÔNG thành mục lệch (so với số còn phải thu).
    await sendTx(w.code, 800_000);
    expect(await invStatus(w)).toBe("paid");
    expect((await ledger(w.student)).balance_vnd).toBe(0);
    const credits = (
      (await ledger(w.student)).entries as {
        kind: string;
        source: string;
        source_ref: string;
        amount_vnd: number;
      }[]
    ).filter((x) => x.kind === "credit");
    expect(credits.map((c) => [c.amount_vnd, c.source])).toEqual([
      [1_000_000, "manual"],
      [800_000, "bank_tx"],
    ]);
    expect(credits[0]?.source_ref).toBe(e1);
    const done = (await get("/v1/payment-exceptions?status=assigned")).json.items as {
      id: string;
      note: string | null;
    }[];
    expect(done.find((i) => i.id === e1)?.note).toBe("nhận một phần");
  });

  it("đã gán thiếu 1.000.000 rồi chuyển lại số GỐC 1.800.000 → thừa tiền vào danh sách lệch, không tự gạch (không để âm ngầm)", async () => {
    const w = await world();
    const e1 = await lech(w.code, 1_000_000);
    expect((await post(`/v1/payment-exceptions/${e1}/assign`, { invoice_id: w.invoice })).status).toBe(200);
    const e2 = await lech(w.code, AMOUNT);
    const items = (await get("/v1/payment-exceptions?status=open")).json.items as {
      id: string;
      reason: string;
    }[];
    expect(items.find((i) => i.id === e2)?.reason).toBe("overpaid");
    expect(await invStatus(w)).toBe("unpaid");
    expect((await ledger(w.student)).balance_vnd).toBe(800_000); // chưa thêm bút toán nào
  });

  it("thừa tiền: phiếu đóng, số dư âm bằng phần thừa; ghi người thao tác ở bút toán và mục lệch", async () => {
    const w = await world();
    const id = await lech(w.code, AMOUNT + 200_000);
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice })).status).toBe(200);
    expect(await invStatus(w)).toBe("paid");
    expect((await ledger(w.student)).balance_vnd).toBe(-200_000);
    const me = await get("/v1/me");
    const actor = await withTenant(db, a.id, (tx) =>
      tx.selectFrom("ledger_entries").select("actor").where("source_ref", "=", id).executeTakeFirstOrThrow(),
    );
    expect(actor.actor).toBe(me.json.user_id);
    const ex = await withTenant(db, a.id, (tx) =>
      tx.selectFrom("payment_exceptions").selectAll().where("id", "=", id).executeTakeFirstOrThrow(),
    );
    expect(ex).toMatchObject({ status: "assigned", resolved_by: me.json.user_id });
    expect(ex.resolved_at).not.toBeNull();
    const tx = await withTenant(db, a.id, (t) =>
      t
        .selectFrom("bank_transactions")
        .select("match_status")
        .where("id", "=", ex.bank_tx_id)
        .executeTakeFirstOrThrow(),
    );
    expect(tx.match_status).toBe("matched");
  });

  it("không có mã: kế toán chọn phiếu đúng → đóng", async () => {
    const w = await world();
    const id = await lech("hoc phi be An");
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice })).status).toBe(200);
    expect(await invStatus(w)).toBe("paid");
  });

  it("tách một giao dịch cho nhiều phiếu (hai học viên): mỗi phiếu một ghi có, tham chiếu #n", async () => {
    const w1 = await world();
    const w2 = await world();
    const id = await lech("anh em", 2 * AMOUNT);
    const r = await post(`/v1/payment-exceptions/${id}/assign`, {
      allocations: [
        { invoice_id: w1.invoice, amount_vnd: AMOUNT },
        { invoice_id: w2.invoice, amount_vnd: AMOUNT },
      ],
      note: "chị trả cho hai em",
    });
    expect(r).toMatchObject({ status: 200, json: { status: "assigned" } });
    expect(await invStatus(w1)).toBe("paid");
    expect(await invStatus(w2)).toBe("paid");
    const refs = [w1, w2].map(async (w) =>
      ((await ledger(w.student)).entries as { kind: string; source_ref: string }[])
        .filter((e) => e.kind === "credit")
        .map((e) => e.source_ref),
    );
    expect(await Promise.all(refs)).toEqual([[`${id}#1`], [`${id}#2`]]);
  });

  it("tách không đều: một phiếu đủ, phiếu kia mới một phần → vẫn chưa thu", async () => {
    const w1 = await world();
    const w2 = await world();
    const id = await lech("anh em", AMOUNT + 500_000);
    await post(`/v1/payment-exceptions/${id}/assign`, {
      allocations: [
        { invoice_id: w1.invoice, amount_vnd: AMOUNT },
        { invoice_id: w2.invoice, amount_vnd: 500_000 },
      ],
    });
    expect(await invStatus(w1)).toBe("paid");
    expect(await invStatus(w2)).toBe("unpaid");
    expect((await ledger(w2.student)).balance_vnd).toBe(AMOUNT - 500_000);
  });

  it("đầu vào sai → 422 và không đổi gì: tổng phân bổ ≠ số tiền, trùng phiếu, số tiền ≤ 0/lẻ, mảng rỗng, vừa invoice_id vừa allocations, note quá dài", async () => {
    const w1 = await world();
    const w2 = await world();
    const id = await lech("x", 1000);
    const url = `/v1/payment-exceptions/${id}/assign`;
    const bads: unknown[] = [
      { allocations: [{ invoice_id: w1.invoice, amount_vnd: 999 }] },
      { allocations: [{ invoice_id: w1.invoice, amount_vnd: 1001 }] },
      {
        allocations: [
          { invoice_id: w1.invoice, amount_vnd: 500 },
          { invoice_id: w1.invoice, amount_vnd: 500 },
        ],
      },
      {
        allocations: [
          { invoice_id: w1.invoice, amount_vnd: 1500 },
          { invoice_id: w2.invoice, amount_vnd: -500 },
        ],
      },
      {
        allocations: [
          { invoice_id: w1.invoice, amount_vnd: 500.5 },
          { invoice_id: w2.invoice, amount_vnd: 499.5 },
        ],
      },
      { allocations: [] },
      { allocations: "x" },
      { invoice_id: w1.invoice, allocations: [{ invoice_id: w1.invoice, amount_vnd: 1000 }] },
      { invoice_id: "khong-phai-uuid" },
      {},
      { invoice_id: w1.invoice, note: "x".repeat(2001) },
      { invoice_id: w1.invoice, note: 5 },
    ];
    for (const body of bads) expect((await post(url, body)).status, JSON.stringify(body)).toBe(422);
    expect((await get("/v1/payment-exceptions?status=open")).json.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id })]),
    );
    expect(await invStatus(w1)).toBe("unpaid");
    expect((await ledger(w1.student)).balance_vnd).toBe(AMOUNT);
  });

  it("phiếu đã thu/đã hủy → 409; phiếu không tồn tại hoặc của trung tâm khác → 404; không đổi gì", async () => {
    const paid = await world();
    await post(`/v1/payment-exceptions/${await lech("khong ma")}/assign`, { invoice_id: paid.invoice });
    const voided = await world();
    await post(`/v1/invoices/${voided.invoice}/void`, {});
    const id = await lech("x");
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: paid.invoice })).status).toBe(
      409,
    );
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: voided.invoice })).status).toBe(
      409,
    );
    expect(
      (
        await post(`/v1/payment-exceptions/${id}/assign`, {
          invoice_id: "00000000-0000-4000-8000-000000000000",
        })
      ).status,
    ).toBe(404);
    const classB = String(
      (
        await post(
          "/v1/classes",
          {
            branch_id: String((await post("/v1/branches", { name: "B" }, mgrB)).json.id),
            name: "LB",
            tuition_rule: { type: "monthly", amount_vnd: AMOUNT },
          },
          mgrB,
        )
      ).json.id,
    );
    const other = await world(mgrB, classB);
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: other.invoice })).status).toBe(
      404,
    );
    expect((await ledger(other.student, mgrB)).balance_vnd).toBe(AMOUNT);
    expect(
      ((await get("/v1/payment-exceptions?status=open")).json.items as { id: string }[]).some(
        (i) => i.id === id,
      ),
    ).toBe(true);
  });

  it("mục lệch không tồn tại/của trung tâm khác/id sai → 404", async () => {
    const w = await world();
    const mine = await lech("x");
    expect(
      (await post(`/v1/payment-exceptions/${mine}/assign`, { invoice_id: w.invoice }, mgrB)).status,
    ).toBe(404);
    expect(
      (await post(`/v1/payment-exceptions/${mine}/resolve`, { outcome: "ignored", note: "x" }, mgrB)).status,
    ).toBe(404);
    expect(
      (
        await post("/v1/payment-exceptions/00000000-0000-4000-8000-000000000000/assign", {
          invoice_id: w.invoice,
        })
      ).status,
    ).toBe(404);
    expect((await post("/v1/payment-exceptions/khong-uuid/assign", { invoice_id: w.invoice })).status).toBe(
      404,
    );
  });

  it("đã xử lý rồi thì gán lại/resolve → 409; không ghi có lần hai", async () => {
    const w = await world();
    const id = await lech(w.code, 500_000);
    await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice });
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice })).status).toBe(409);
    expect(
      (await post(`/v1/payment-exceptions/${id}/resolve`, { outcome: "ignored", note: "x" })).status,
    ).toBe(409);
    expect((await ledger(w.student)).balance_vnd).toBe(AMOUNT - 500_000);
  });

  it("8 yêu cầu gán đồng thời cùng một mục lệch → đúng một thành công, một ghi có", async () => {
    const w = await world();
    const id = await lech(w.code, 400_000);
    const rs = await Promise.all(
      Array.from({ length: 8 }, () => post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice })),
    );
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
    expect((await ledger(w.student)).balance_vnd).toBe(AMOUNT - 400_000);
  });

  it("hai mục lệch đồng thời cùng gán đủ tiền cho một phiếu → chỉ một đóng được, không ghi có đôi", async () => {
    const w = await world();
    const [e1, e2] = [await lech("khong ma 1"), await lech("khong ma 2")];
    const rs = await Promise.all(
      [e1, e2].map((e) => post(`/v1/payment-exceptions/${e}/assign`, { invoice_id: w.invoice })),
    );
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await invStatus(w)).toBe("paid");
    expect((await ledger(w.student)).balance_vnd).toBe(0);
  });
});

describe("hoàn tiền ngoài hệ thống / bỏ qua", () => {
  it("cần ghi chú; phiếu và sổ không đổi; giao dịch chuyển sang ignored; xử lý một lần", async () => {
    const w = await world();
    const id = await lech(w.code, 300_000);
    const url = `/v1/payment-exceptions/${id}/resolve`;
    for (const body of [
      {},
      { outcome: "assigned", note: "x" },
      { outcome: "ignored" },
      { outcome: "ignored", note: "  " },
      { outcome: "ignored", note: "x".repeat(2001) },
      { outcome: "ignored", note: 4 },
    ]) {
      expect((await post(url, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(
      await post(url, { outcome: "refunded_offline", note: "đã hoàn tiền mặt ngày 06/01" }),
    ).toMatchObject({ status: 200, json: { status: "refunded_offline" } });
    expect(await invStatus(w)).toBe("unpaid");
    expect((await ledger(w.student)).balance_vnd).toBe(AMOUNT);
    const ex = (await get("/v1/payment-exceptions?status=refunded_offline")).json.items as {
      id: string;
      note: string;
    }[];
    expect(ex.find((i) => i.id === id)?.note).toBe("đã hoàn tiền mặt ngày 06/01");
    const row = await withTenant(db, a.id, (tx) =>
      tx
        .selectFrom("payment_exceptions as e")
        .innerJoin("bank_transactions as b", "b.id", "e.bank_tx_id")
        .select(["b.match_status", "e.resolved_by"])
        .where("e.id", "=", id)
        .executeTakeFirstOrThrow(),
    );
    expect(row.match_status).toBe("ignored");
    expect(row.resolved_by).not.toBeNull();
    expect((await post(url, { outcome: "ignored", note: "x" })).status).toBe(409);
    expect((await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice })).status).toBe(409);
  });
});

describe("NUL trong ghi chú và đua với khoá ngày (kết quả review T-014)", () => {
  it("ghi chú chứa NUL → 422 (không phải 500), mục lệch giữ nguyên", async () => {
    const w = await world();
    const id = await lech("không mã");
    expect(
      (await post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice, note: "a\u0000b" })).status,
    ).toBe(422);
    expect(
      (await post(`/v1/payment-exceptions/${id}/resolve`, { outcome: "ignored", note: "a\u0000b" })).status,
    ).toBe(422);
    const open = (await get("/v1/payment-exceptions?status=open")).json.items as { id: string }[];
    expect(open.some((i) => i.id === id)).toBe(true);
  });

  it("khoá ngày chạy giữa lúc gán đang chờ khoá dòng phiếu: gán xong trước, báo cáo đóng băng thấy đúng khoản đã gán", async () => {
    const w = await world();
    const day = "2027-01-03";
    const id = await lech("không mã", AMOUNT, "0011223344", mgr, `${day} 10:00:00`);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((ok) => {
      release = ok;
    });
    let held: () => void = () => undefined;
    const holding = new Promise<void>((ok) => {
      held = ok;
    });
    // Giữ khoá dòng phiếu ở một kết nối khác: lệnh gán qua bước kiểm khoá ngày rồi đứng chờ ở khoá phiếu.
    const blocker = withTenant(db, a.id, async (tx) => {
      await tx.selectFrom("invoices").select("id").where("id", "=", w.invoice).forUpdate().execute();
      held();
      await gate;
    });
    await holding;
    const assign = post(`/v1/payment-exceptions/${id}/assign`, { invoice_id: w.invoice });
    await new Promise((r) => setTimeout(r, 400));
    const closing = post(`/v1/reconciliation/${day}/close`, {});
    await new Promise((r) => setTimeout(r, 400));
    release();
    await blocker;
    const [asg, cls2] = await Promise.all([assign, closing]);
    expect(asg.status).toBe(200);
    expect(cls2.status).toBe(200);
    const rep = (await get(`/v1/reconciliation/${day}`)).json;
    expect(rep).toMatchObject({ locked: true, manually_assigned_vnd: AMOUNT, open_exceptions_vnd: 0 });
  });
});
