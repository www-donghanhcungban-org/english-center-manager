// Đối soát ngày, khoá ngày, nhập sao kê, job định kỳ (T-015; SPEC S-008, S-009; hợp đồng §6, §8).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { matchPending } from "../src/matching.ts";
import { computeTotals, runReconciliationJobs, scheduleReconciliation } from "../src/reconciliation.ts";
import { registerBankAccount, signWebhook } from "../src/sepay/webhook.ts";
import { parseStatementCsv, parseStatementItems } from "../src/statement-import.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const SECRET = "bi-mat-doi-soat-0123456789abcdef";
const NOW = new Date("2027-01-05T03:00:00Z"); // 10:00 giờ VN, 2027-01-05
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
let seq = 810_000;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);

interface World {
  student: string;
  invoice: string;
  code: string;
}
async function world(): Promise<World> {
  const branch = String((await post("/v1/branches", { name: `CS${seq++}` })).json.id);
  const s = await post("/v1/students", {
    full_name: "Học Viên",
    birth_date: "2000-01-01",
    branch_id: branch,
  });
  await post("/v1/enrollments", { student_id: s.json.id, class_id: cls, start_date: "2027-01-01" });
  await post("/v1/invoices/generate", { period: "2027-01", class_id: cls });
  const inv = (
    (await get(`/v1/invoices?student_id=${String(s.json.id)}`)).json.items as {
      id: string;
      payment_code: string;
    }[]
  )[0];
  if (!inv) throw new Error("không có phiếu");
  return { student: String(s.json.id), invoice: inv.id, code: inv.payment_code };
}

interface Hook {
  content?: string;
  amount?: number;
  date?: string;
  ref?: string | null;
  type?: "in" | "out";
  id?: number;
}
async function webhook(h: Hook = {}) {
  const id = h.id ?? ++seq;
  const raw = JSON.stringify({
    id,
    transactionDate: h.date ?? "2027-01-04 10:00:00",
    accountNumber: "0011223344",
    content: h.content ?? "khong ma",
    transferType: h.type ?? "in",
    transferAmount: h.amount ?? 1000,
    referenceCode: h.ref === undefined ? `FT${id}` : h.ref,
  });
  const ts = Math.floor(NOW.getTime() / 1000);
  const res = await fetch(`${base}/v1/webhooks/sepay`, {
    method: "POST",
    headers: { "x-sepay-timestamp": String(ts), "x-sepay-signature": signWebhook(SECRET, ts, raw) },
    body: raw,
  });
  expect(res.status).toBe(200);
  return String(id);
}
const report = async (day: string, token = mgr) => (await get(`/v1/reconciliation/${day}`, token)).json;
const exByContent = async (content: string) =>
  (
    (await get("/v1/payment-exceptions")).json.items as { id: string; content: string; status: string }[]
  ).find((e) => e.content === content);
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

describe("S-008 báo cáo đối soát ngày", () => {
  it("tổng vào = tự gạch + gán tay + lệch mở + lệch đã xử lý, khớp từng đồng; tiền ra không tính; ranh giới nửa đêm giờ VN", async () => {
    const day = "2027-01-02";
    const w1 = await world();
    const w2 = await world();
    const w3 = await world();
    await webhook({ date: `${day} 08:00:00`, content: w1.code, amount: AMOUNT }); // tự gạch 1.800.000
    await webhook({ date: `${day} 09:00:00`, content: w2.code, amount: AMOUNT }); // tự gạch 1.800.000
    await webhook({ date: `${day} 10:00:00`, content: "lech mo", amount: 111_000 }); // lệch mở
    await webhook({ date: `${day} 11:00:00`, content: "lech gan", amount: AMOUNT }); // sẽ gán tay
    await webhook({ date: `${day} 12:00:00`, content: "lech hoan", amount: 222_000 }); // sẽ hoàn
    await webhook({ date: `${day} 13:00:00`, content: "tien ra", amount: 999_000, type: "out" }); // không tính
    await webhook({ date: `${day} 23:59:30`, content: "cuoi ngay", amount: 5_000 }); // vẫn thuộc ngày 2
    await webhook({ date: "2027-01-03 00:00:10", content: "dau ngay sau", amount: 7_000 }); // ngày 3
    await webhook({ date: "2027-01-01 23:59:59", content: "ngay truoc", amount: 3_000 }); // ngày 1
    expect(
      (
        await post(`/v1/payment-exceptions/${(await exByContent("lech gan"))?.id}/assign`, {
          invoice_id: w3.invoice,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(`/v1/payment-exceptions/${(await exByContent("lech hoan"))?.id}/resolve`, {
          outcome: "refunded_offline",
          note: "hoàn tiền mặt",
        })
      ).status,
    ).toBe(200);
    const r = await report(day);
    expect(r).toEqual({
      day,
      total_in_vnd: 2 * AMOUNT + 111_000 + AMOUNT + 222_000 + 5_000,
      auto_matched_vnd: 2 * AMOUNT,
      manually_assigned_vnd: AMOUNT,
      open_exceptions_vnd: 111_000 + 5_000,
      resolved_other_vnd: 222_000,
      locked: false,
    });
    expect(await report("2027-01-03")).toMatchObject({ total_in_vnd: 7_000, open_exceptions_vnd: 7_000 });
    expect(await report("2027-01-01")).toMatchObject({ total_in_vnd: 3_000 });
  });

  it("ngày không có giao dịch → toàn 0; giao dịch chưa khớp (pending) tính vào lệch mở", async () => {
    expect(await report("2026-06-01")).toEqual({
      day: "2026-06-01",
      total_in_vnd: 0,
      auto_matched_vnd: 0,
      manually_assigned_vnd: 0,
      open_exceptions_vnd: 0,
      resolved_other_vnd: 0,
      locked: false,
    });
    await withTenant(db, a.id, (tx) =>
      tx
        .insertInto("bank_transactions")
        .values({
          provider_tx_id: String(++seq),
          direction: "in",
          amount_vnd: 42,
          content: "cho",
          occurred_at: new Date("2026-06-02T03:00:00Z"),
          raw_body: "{}",
          body_sha256: "2".repeat(64),
        })
        .execute(),
    );
    expect(await report("2026-06-02")).toMatchObject({ total_in_vnd: 42, open_exceptions_vnd: 42 });
    await withTenant(db, a.id, async (tx) =>
      expect((await computeTotals(tx, "2026-06-02")).total_in_vnd).toBe(42),
    );
  });

  it("trung tâm khác không lẫn; ngày sai định dạng → 422; không phải quản lý/kế toán → 403; không token → 401", async () => {
    expect((await report("2027-01-02", mgrB)).total_in_vnd).toBe(0);
    for (const bad of ["2027-13-01", "2027-02-30", "x", "2027-1-2"])
      expect((await get(`/v1/reconciliation/${bad}`)).status, bad).toBe(422);
    const email = `gv-${seq}@example.test`;
    await post("/v1/users", { email, password: "mat-khau-dai-dai-1", role: "teacher" });
    const t = String(
      (await call(base, "POST", "/v1/login", { email, password: "mat-khau-dai-dai-1" })).json.token,
    );
    expect((await get("/v1/reconciliation/2027-01-02", t)).status).toBe(403);
    expect((await post("/v1/reconciliation/2027-01-02/close", {}, t)).status).toBe(403);
    expect((await call(base, "GET", "/v1/reconciliation/2027-01-02")).status).toBe(401);
  });
});

describe("khoá ngày", () => {
  it("khoá đóng băng số liệu; xử lý lệch của ngày đã khoá → 409 period_locked; giao dịch đến muộn dồn sang ngày mở; khoá lần hai an toàn", async () => {
    const day = "2026-12-20";
    await webhook({ date: `${day} 09:00:00`, content: "lech truoc khoa", amount: 50_000 });
    const before = await report(day);
    expect(before).toMatchObject({ total_in_vnd: 50_000, open_exceptions_vnd: 50_000, locked: false });
    expect(await post(`/v1/reconciliation/${day}/close`, {})).toMatchObject({
      status: 200,
      json: { locked: true },
    });
    expect(await report(day)).toEqual({ ...before, locked: true });
    // xử lý lệch của ngày đã khoá bị chặn
    const ex = await exByContent("lech truoc khoa");
    const w = await world();
    expect((await post(`/v1/payment-exceptions/${ex?.id}/assign`, { invoice_id: w.invoice })).status).toBe(
      409,
    );
    expect(
      (await post(`/v1/payment-exceptions/${ex?.id}/assign`, { invoice_id: w.invoice })).json.error,
    ).toBe("period_locked");
    const res = await post(`/v1/payment-exceptions/${ex?.id}/resolve`, { outcome: "ignored", note: "x" });
    expect(res).toMatchObject({ status: 409, json: { error: "period_locked" } });
    // giao dịch đến muộn của ngày đã khoá: số ngày khoá không đổi, tiền hiện ở ngày mở kế tiếp
    await webhook({ date: `${day} 15:00:00`, content: "den muon", amount: 77_000 });
    expect(await report(day)).toEqual({ ...before, locked: true });
    expect(await report("2026-12-21")).toMatchObject({ total_in_vnd: 77_000, open_exceptions_vnd: 77_000 });
    expect(await post(`/v1/reconciliation/${day}/close`, {})).toMatchObject({
      status: 200,
      json: { locked: true },
    });
    expect(await report(day)).toEqual({ ...before, locked: true });
  });

  it("ngày tương lai/sai định dạng → 422; ngày hôm nay được khoá", async () => {
    expect((await post("/v1/reconciliation/2027-01-06/close", {})).status).toBe(422);
    expect((await post("/v1/reconciliation/hom-nay/close", {})).status).toBe(422);
    expect((await post("/v1/reconciliation/2027-01-05/close", {})).status).toBe(200);
  });

  it("ngày đã khoá là bất biến ở tầng DB (không sửa, không xoá)", async () => {
    await expect(
      withTenant(db, a.id, (tx) =>
        tx
          .updateTable("reconciliation_days")
          .set({ totals: JSON.stringify({}) })
          .where("day", "=", "2026-12-20")
          .execute(),
      ),
    ).rejects.toThrow(/đã khoá/);
    await expect(
      withTenant(db, a.id, (tx) =>
        tx.deleteFrom("reconciliation_days").where("day", "=", "2026-12-20").execute(),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("khoá chờ giao dịch đang ghi dở của ngày đó: số liệu khoá có dòng ấy (không lọt qua khe giữa tính tổng và khoá)", async () => {
    const day = "2026-09-09";
    let release: () => void = () => undefined;
    const gate = new Promise<void>((ok) => {
      release = ok;
    });
    let inserted: () => void = () => undefined;
    const insertedP = new Promise<void>((ok) => {
      inserted = ok;
    });
    const holding = withTenant(db, a.id, async (tx) => {
      await tx
        .insertInto("bank_transactions")
        .values({
          provider_tx_id: String(++seq),
          direction: "in",
          amount_vnd: 31_000,
          content: "dang ghi do",
          occurred_at: new Date("2026-09-09T05:00:00Z"),
          raw_body: "{}",
          body_sha256: "4".repeat(64),
          match_status: "matched",
        })
        .execute();
      inserted();
      await gate; // giữ transaction mở: chưa commit
    });
    await insertedP;
    let finished = false;
    const closing = post(`/v1/reconciliation/${day}/close`, {}).then((r) => {
      finished = true;
      return r;
    });
    await new Promise((ok) => setTimeout(ok, 400));
    expect(finished).toBe(false); // phải chờ transaction ghi dở
    release();
    await holding;
    expect((await closing).status).toBe(200);
    expect(await report(day)).toMatchObject({ locked: true, total_in_vnd: 31_000, auto_matched_vnd: 31_000 });
  });

  it("khoá chạy đồng thời với 20 webhook cùng ngày: số liệu khoá khớp đúng các dòng nằm trong ngày đó", async () => {
    const day = "2026-11-10";
    const hooks = Array.from({ length: 20 }, (_, i) =>
      webhook({ date: `${day} 0${i % 10}:30:00`, content: `dong thoi ${i}`, amount: 1_000 + i }),
    );
    const closing = post(`/v1/reconciliation/${day}/close`, {});
    await Promise.all([...hooks, closing]);
    const snap = await report(day);
    expect(snap.locked).toBe(true);
    const live = await withTenant(db, a.id, (tx) =>
      tx
        .selectFrom("bank_transactions")
        .select((eb) => eb.fn.sum<number>("amount_vnd").as("s"))
        .where("recon_day", "=", day)
        .executeTakeFirstOrThrow(),
    );
    expect(Number(live.s ?? 0)).toBe(snap.total_in_vnd);
    const all = await withTenant(db, a.id, (tx) =>
      tx.selectFrom("bank_transactions").select("id").where("content", "like", "dong thoi %").execute(),
    );
    expect(all).toHaveLength(20); // không giao dịch nào bị mất
  });
});

describe("S-009 nhập sao kê", () => {
  const item = (o: Record<string, unknown> = {}) => ({
    reference_code: `FT-SK-${++seq}`,
    transaction_date: "2027-01-04 09:30:00",
    account_number: "0011223344",
    amount_vnd: AMOUNT,
    content: "khong ma",
    transfer_type: "in",
    ...o,
  });

  it("giao dịch lỡ webhook được bù, đi qua bộ khớp: đúng mã → gạch nợ; không mã → lệch (flagged)", async () => {
    const w = await world();
    const good = item({ content: `CK ${w.code}` });
    const bad = item({ content: "khong ma", amount_vnd: 9_000 });
    const out = item({ transfer_type: "out", content: "rut tien", amount_vnd: 1_234 });
    const r = await post("/v1/bank-transactions/import", { items: [good, bad, out] });
    expect(r).toMatchObject({ status: 200, json: { created: 3, skipped: 0, flagged: 1 } });
    expect(await invStatus(w)).toBe("paid");
    const led = (await get(`/v1/students/${w.student}/ledger`)).json;
    expect((led.entries as { kind: string }[]).filter((e) => e.kind === "credit")).toHaveLength(1);
    expect((await exByContent("khong ma"))?.status).toBe("open");
  });

  it("nhập lại cùng tệp → skipped hết; dòng trùng giao dịch webhook đã có (cùng mã tham chiếu + tiền + ngày) → skipped", async () => {
    const x = item({ reference_code: "FT-LAP-1", amount_vnd: 4_000 });
    expect((await post("/v1/bank-transactions/import", { items: [x] })).json).toMatchObject({
      created: 1,
      skipped: 0,
    });
    expect((await post("/v1/bank-transactions/import", { items: [x] })).json).toMatchObject({
      created: 0,
      skipped: 1,
      flagged: 0,
    });
    await webhook({ date: "2027-01-04 10:00:00", ref: "FT-HOOK-1", amount: 4_100, content: "co san" });
    const dup = item({
      reference_code: "FT-HOOK-1",
      amount_vnd: 4_100,
      transaction_date: "2027-01-04 17:45:00",
    }); // cùng ngày VN
    expect((await post("/v1/bank-transactions/import", { items: [dup] })).json).toMatchObject({
      created: 0,
      skipped: 1,
    });
    const other = item({
      reference_code: "FT-HOOK-1",
      amount_vnd: 4_100,
      transaction_date: "2027-01-03 10:00:00",
    }); // khác ngày
    expect((await post("/v1/bank-transactions/import", { items: [other] })).json).toMatchObject({
      created: 1,
      skipped: 0,
    });
  });

  it("webhook về muộn trùng dòng đã nhập từ sao kê → possible_duplicate, không ghi có lần hai", async () => {
    const w = await world();
    const ref = `FT-MUON-${++seq}`;
    await post("/v1/bank-transactions/import", { items: [item({ reference_code: ref, content: w.code })] });
    expect(await invStatus(w)).toBe("paid");
    await webhook({ ref, content: w.code, amount: AMOUNT, date: "2027-01-04 09:30:00" });
    const dup = (
      (await get("/v1/payment-exceptions?reason=possible_duplicate")).json.items as { content: string }[]
    ).filter((e) => e.content === w.code);
    expect(dup).toHaveLength(1);
    const led = (await get(`/v1/students/${w.student}/ledger`)).json;
    expect((led.entries as { kind: string }[]).filter((e) => e.kind === "credit")).toHaveLength(1);
  });

  it("hai lần nhập đồng thời cùng nội dung → mỗi dòng chỉ tạo một lần", async () => {
    const rows = [
      item({ reference_code: "FT-DONG-1", amount_vnd: 11 }),
      item({ reference_code: "FT-DONG-2", amount_vnd: 12 }),
    ];
    const [r1, r2] = await Promise.all([
      post("/v1/bank-transactions/import", { items: rows }),
      post("/v1/bank-transactions/import", { items: rows }),
    ]);
    const created = (r1.json.created as number) + (r2.json.created as number);
    const skipped = (r1.json.skipped as number) + (r2.json.skipped as number);
    expect({ created, skipped }).toEqual({ created: 2, skipped: 2 });
  });

  it("đầu vào sai → 422 và không nhập gì (kể cả khi chỉ một dòng sai)", async () => {
    const before = (
      await withTenant(db, a.id, (tx) => tx.selectFrom("bank_transactions").select("id").execute())
    ).length;
    const good = item();
    const bads: unknown[] = [
      { items: [] },
      {},
      { items: "x" },
      { items: [good], csv: "a" },
      { items: [good, item({ account_number: "0000000000" })] },
      { items: [good, item({ account_number: "9988776655" })] }, // tài khoản của trung tâm khác
      { items: [good, item({ amount_vnd: 0 })] },
      { items: [good, item({ amount_vnd: 1.5 })] },
      { items: [good, item({ amount_vnd: -3 })] },
      { items: [good, item({ transaction_date: "2027-02-30 10:00:00" })] },
      { items: [good, item({ transaction_date: "2027-01-04" })] },
      { items: [good, item({ reference_code: "" })] },
      { items: [good, item({ transfer_type: "both" })] },
      { items: [good, item({ content: "a\u0000b" })] },
      { items: [good, 5] },
      { items: Array.from({ length: 2001 }, () => item()) },
    ];
    for (const body of bads)
      expect(
        (await post("/v1/bank-transactions/import", body)).status,
        JSON.stringify(body).slice(0, 80),
      ).toBe(422);
    expect(
      (await withTenant(db, a.id, (tx) => tx.selectFrom("bank_transactions").select("id").execute())).length,
    ).toBe(before);
  });

  it("CSV: cột theo tên, ô có dấu phẩy trong ngoặc kép, số tiền là chuỗi số; thiếu cột/sai số cột → 422; chỉ kế toán/quản lý", async () => {
    const csv = `reference_code,transaction_date,account_number,amount_vnd,content\nFT-CSV-1,2027-01-04 08:00:00,0011223344,15000,"CK, hoc phi"\nFT-CSV-2,2027-01-04 08:05:00,0011223344,16000,\n`;
    expect((await post("/v1/bank-transactions/import", { csv })).json).toMatchObject({
      created: 2,
      skipped: 0,
      flagged: 2,
    });
    expect((await exByContent("CK, hoc phi"))?.status).toBe("open");
    expect(
      (await post("/v1/bank-transactions/import", { csv: "reference_code,amount_vnd\nx,1" })).status,
    ).toBe(422);
    expect(
      (await post("/v1/bank-transactions/import", { csv: `${csv}FT-3,2027-01-04 08:00:00,0011223344\n` }))
        .status,
    ).toBe(422);
    expect(() => parseStatementCsv("")).toThrow();
    expect(parseStatementItems([item()])).toHaveLength(1);
    const email = `pp-${seq}@example.test`;
    await post("/v1/users", { email, password: "mat-khau-dai-dai-1", role: "parent" });
    const t = String(
      (await call(base, "POST", "/v1/login", { email, password: "mat-khau-dai-dai-1" })).json.token,
    );
    expect((await post("/v1/bank-transactions/import", { items: [item()] }, t)).status).toBe(403);
  });
});

describe("job đối soát định kỳ", () => {
  it("chỉ xếp lịch cho ngày đã qua chưa khoá; chạy lưu bản tính (chưa khoá), quét khớp bù giao dịch kẹt; chạy lại không nhân đôi", async () => {
    const stuck = await world();
    const day = "2026-10-05";
    await withTenant(db, a.id, (tx) =>
      tx
        .insertInto("bank_transactions")
        .values({
          provider_tx_id: String(++seq),
          direction: "in",
          amount_vnd: AMOUNT,
          content: stuck.code,
          occurred_at: new Date("2026-10-05T03:00:00Z"),
          raw_body: "{}",
          body_sha256: "3".repeat(64),
        })
        .execute(),
    );
    const n = await scheduleReconciliation(db, a.id, "2027-01-05");
    expect(n).toBeGreaterThanOrEqual(1);
    const done = await runReconciliationJobs(db, a.id, "w1");
    expect(done).toContain(day);
    expect(done).not.toContain("2026-12-20"); // đã khoá
    expect(await invStatus(stuck)).toBe("paid"); // giao dịch kẹt pending đã được quét khớp
    const row = await withTenant(db, a.id, (tx) =>
      tx.selectFrom("reconciliation_days").selectAll().where("day", "=", day).executeTakeFirstOrThrow(),
    );
    expect(row.locked_at).toBeNull();
    expect(row.totals).toMatchObject({ total_in_vnd: AMOUNT, auto_matched_vnd: AMOUNT });
    await scheduleReconciliation(db, a.id, "2027-01-05");
    expect(await runReconciliationJobs(db, a.id, "w2")).toEqual([]); // đã xong, không chạy lại
    const rows = await withTenant(db, a.id, (tx) =>
      tx.selectFrom("reconciliation_days").select("day").where("day", "=", day).execute(),
    );
    expect(rows).toHaveLength(1);
    expect(await matchPending(db, a.id)).toBe(0);
  });

  it("không đụng ngày hôm nay (chưa qua)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await webhook({ date: "2027-01-05 09:00:00", content: "hom nay", amount: 3 });
    await scheduleReconciliation(db, a.id, "2027-01-05");
    const days = await runReconciliationJobs(db, a.id, "w3");
    expect(days).not.toContain("2027-01-05");
    spy.mockRestore();
  });
});
