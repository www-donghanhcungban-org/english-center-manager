// Sổ công nợ (T-007; D-003): chỉ thêm, số dư dẫn xuất, tiền số nguyên, lũy đẳng, cô lập tenant, bất biến tổng.
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { balance, checkInvariant, entries, LedgerError, type NewEntry, postEntry } from "../src/ledger.ts";
import { dropDatabase, freshDatabase, seedTenant, type Tenant } from "./helpers.ts";

let db: Db;
let name: string;
let a: Tenant;
let b: Tenant;
let branchA: string;
const students: string[] = [];

const run = <T>(fn: Parameters<typeof withTenant<T>>[2], t: Tenant = a) => withTenant(db, t.id, fn);
const entry = (studentId: string, over: Partial<NewEntry> = {}): NewEntry => ({
  studentId,
  kind: "debit",
  amountVnd: 1_800_000,
  source: "invoice",
  sourceRef: `ref-${Math.random().toString(36).slice(2)}`,
  ...over,
});

async function newStudent(t: Tenant = a, branch = branchA): Promise<string> {
  return withTenant(
    db,
    t.id,
    async (tx) =>
      (
        await tx
          .insertInto("students")
          .values({ branch_id: branch, full_name: "HS", birth_date: "2000-01-01", status: "active" })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id,
  );
}

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  branchA = await run(
    async (tx) =>
      (await tx.insertInto("branches").values({ name: "CS" }).returning("id").executeTakeFirstOrThrow()).id,
  );
  for (let i = 0; i < 5; i++) students.push(await newStudent());
});
afterAll(async () => {
  await dropDatabase(db, name);
});

describe("số dư dẫn xuất", () => {
  it("ghi nợ rồi ghi có đủ → số dư 0; đảo phiếu → trừ đúng khoản ghi nợ", async () => {
    const s = await newStudent();
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "inv-1" })));
    expect(await run((tx) => balance(tx, s))).toBe(1_800_000);
    await run((tx) => postEntry(tx, entry(s, { kind: "credit", source: "bank_tx", sourceRef: "tx-1" })));
    expect(await run((tx) => balance(tx, s))).toBe(0);
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "inv-2", amountVnd: 500_000 })));
    await run((tx) => postEntry(tx, entry(s, { kind: "reversal", sourceRef: "inv-2", amountVnd: 500_000 })));
    expect(await run((tx) => balance(tx, s))).toBe(0);
  });

  it("học viên không có bút toán: số dư 0, danh sách rỗng; thừa tiền cho số dư âm", async () => {
    const s = await newStudent();
    expect(await run((tx) => balance(tx, s))).toBe(0);
    expect(await run((tx) => entries(tx, s))).toEqual([]);
    await run((tx) =>
      postEntry(tx, entry(s, { kind: "credit", source: "bank_tx", sourceRef: "tx-over", amountVnd: 100 })),
    );
    expect(await run((tx) => balance(tx, s))).toBe(-100);
  });

  it("tổng gần 2^53 vẫn đúng từng đồng (cộng bằng bigint trong DB)", async () => {
    const s = await newStudent();
    const half = 4_000_000_000_000_000; // 4e15
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "big-1", amountVnd: half })));
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "big-2", amountVnd: half })));
    await run((tx) =>
      postEntry(tx, entry(s, { kind: "credit", source: "manual", sourceRef: "big-c", amountVnd: 1 })),
    );
    expect(await run((tx) => balance(tx, s))).toBe(2 * half - 1);
  });

  it("danh sách bút toán theo thứ tự ghi, đủ trường theo hợp đồng", async () => {
    const s = await newStudent();
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "o-1" })));
    await run((tx) =>
      postEntry(tx, entry(s, { kind: "credit", source: "manual", sourceRef: "o-2", amountVnd: 5 })),
    );
    const list = await run((tx) => entries(tx, s));
    expect(list.map((e) => [e.kind, e.source, e.source_ref, e.amount_vnd])).toEqual([
      ["debit", "invoice", "o-1", 1_800_000],
      ["credit", "manual", "o-2", 5],
    ]);
  });
});

describe("tiền là số nguyên đồng dương", () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, Number.MAX_SAFE_INTEGER + 2])(
    "từ chối %s",
    async (v) => {
      await expect(
        run((tx) => postEntry(tx, entry(students[0] as string, { amountVnd: v }))),
      ).rejects.toThrow(LedgerError);
    },
  );
  it("2^53−1 được nhận; source_ref rỗng/quá dài bị từ chối", async () => {
    const s = await newStudent();
    await run((tx) => postEntry(tx, entry(s, { amountVnd: Number.MAX_SAFE_INTEGER })));
    expect(await run((tx) => balance(tx, s))).toBe(Number.MAX_SAFE_INTEGER);
    await expect(run((tx) => postEntry(tx, entry(s, { sourceRef: "" })))).rejects.toThrow(LedgerError);
    await expect(run((tx) => postEntry(tx, entry(s, { sourceRef: "x".repeat(201) })))).rejects.toThrow(
      LedgerError,
    );
  });
  it("CSDL tự chặn số tiền ≤ 0 và kind/source lạ dù bỏ qua mã ứng dụng", async () => {
    const s = students[0] as string;
    for (const [amount, kind, source] of [
      [0, "debit", "invoice"],
      [-5, "debit", "invoice"],
      [1, "refund", "invoice"],
      [1, "debit", "cash"],
    ] as const) {
      await expect(
        run((tx) =>
          sql`INSERT INTO ledger_entries (student_id, kind, amount_vnd, source, source_ref) VALUES (${s}::uuid, ${kind}, ${amount}, ${source}, ${`x${Math.random()}`})`.execute(
            tx,
          ),
        ),
      ).rejects.toThrow(/check/);
    }
  });
});

describe("chỉ thêm", () => {
  let s: string;
  beforeAll(async () => {
    s = await newStudent();
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "keep" })));
  });
  it("vai ứng dụng không UPDATE/DELETE được (không có quyền)", async () => {
    await expect(
      run((tx) => sql`UPDATE ledger_entries SET amount_vnd = 1 WHERE student_id = ${s}::uuid`.execute(tx)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      run((tx) => sql`DELETE FROM ledger_entries WHERE student_id = ${s}::uuid`.execute(tx)),
    ).rejects.toThrow(/permission denied/);
  });
  it("kể cả vai chủ bảng: trigger chặn UPDATE, DELETE và TRUNCATE", async () => {
    for (const q of [
      sql`UPDATE ledger_entries SET amount_vnd = 1 WHERE student_id = ${s}::uuid`,
      sql`DELETE FROM ledger_entries WHERE student_id = ${s}::uuid`,
      sql`TRUNCATE ledger_entries`,
    ]) {
      await expect(q.execute(db)).rejects.toThrow(/chỉ thêm/);
    }
    expect(await run((tx) => balance(tx, s))).toBe(1_800_000);
  });
});

describe("lũy đẳng", () => {
  it("cùng (kind, source, source_ref) ghi lại không tạo bút toán mới và trả đúng id cũ", async () => {
    const s = await newStudent();
    const e = entry(s, { kind: "credit", source: "bank_tx", sourceRef: "tx-dup" });
    const first = await run((tx) => postEntry(tx, e));
    const second = await run((tx) => postEntry(tx, e));
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
    expect(await run((tx) => balance(tx, s))).toBe(-1_800_000);
  });
  it("20 lần ghi đồng thời cùng tham chiếu → đúng một bút toán", async () => {
    const s = await newStudent();
    const e = entry(s, { kind: "credit", source: "bank_tx", sourceRef: "tx-race" });
    const results = await Promise.all(Array.from({ length: 20 }, () => run((tx) => postEntry(tx, e))));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect((await run((tx) => entries(tx, s))).length).toBe(1);
  });
  it("ghi nợ và đảo cùng source_ref là hai bút toán khác loại, được phép", async () => {
    const s = await newStudent();
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "same" })));
    const r = await run((tx) => postEntry(tx, entry(s, { kind: "reversal", sourceRef: "same" })));
    expect(r.created).toBe(true);
  });
  it("cùng giao dịch ngân hàng ghi có cho hai học viên khác nhau vẫn chỉ một lần (mỗi giao dịch ≤ 1 ghi có)", async () => {
    const [s1, s2] = [await newStudent(), await newStudent()];
    await run((tx) =>
      postEntry(tx, entry(s1, { kind: "credit", source: "bank_tx", sourceRef: "tx-shared" })),
    );
    const second = await run((tx) =>
      postEntry(tx, entry(s2, { kind: "credit", source: "bank_tx", sourceRef: "tx-shared" })),
    );
    expect(second.created).toBe(false);
    expect(await run((tx) => balance(tx, s2))).toBe(0);
  });
});

describe("tenant", () => {
  it("trung tâm khác không thấy bút toán, không ghi cho học viên của trung tâm này", async () => {
    const s = await newStudent();
    await run((tx) => postEntry(tx, entry(s, { sourceRef: "only-a" })));
    expect(await run((tx) => entries(tx, s), b)).toEqual([]);
    expect(await run((tx) => balance(tx, s), b)).toBe(0);
    await expect(run((tx) => postEntry(tx, entry(s)), b)).rejects.toThrow(/foreign key|violates/);
  });
  it("cùng source_ref ở hai trung tâm là hai bút toán độc lập", async () => {
    const branchB = await run(
      async (tx) =>
        (await tx.insertInto("branches").values({ name: "B" }).returning("id").executeTakeFirstOrThrow()).id,
      b,
    );
    const sb = await newStudent(b, branchB);
    const sa = await newStudent();
    const e = { kind: "credit", source: "bank_tx", sourceRef: "tx-both" } as const;
    expect((await run((tx) => postEntry(tx, entry(sa, e)))).created).toBe(true);
    expect((await run((tx) => postEntry(tx, entry(sb, e)), b)).created).toBe(true);
  });
});

describe("bất biến theo chuỗi sự kiện ngẫu nhiên", () => {
  // PRNG xác định (mulberry32): lỗi tái hiện được bằng cùng seed.
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  it.each([1, 2, 3])("seed %i: số dư từng học viên = mô hình độc lập; tổng khớp bất biến", async (seed) => {
    const t = await seedTenant(db, `prop${seed}`);
    const br = await run(
      async (tx) =>
        (await tx.insertInto("branches").values({ name: "P" }).returning("id").executeTakeFirstOrThrow()).id,
      t,
    );
    const ids = [await newStudent(t, br), await newStudent(t, br), await newStudent(t, br)];
    const model = new Map(ids.map((i) => [i, 0]));
    const next = rng(seed);
    const kinds = ["debit", "credit", "reversal"] as const;
    for (let i = 0; i < 120; i++) {
      const s = ids[Math.floor(next() * ids.length)] as string;
      const kind = kinds[Math.floor(next() * 3)] as (typeof kinds)[number];
      const amountVnd = 1 + Math.floor(next() * 5_000_000);
      const ref = `p${Math.floor(next() * 40)}`; // va chạm tham chiếu có chủ ý → bút toán trùng bị bỏ
      const r = await run(
        (tx) => postEntry(tx, { studentId: s, kind, amountVnd, source: "manual", sourceRef: ref }),
        t,
      );
      if (r.created) model.set(s, (model.get(s) ?? 0) + (kind === "debit" ? amountVnd : -amountVnd));
    }
    for (const [s, want] of model) expect(await run((tx) => balance(tx, s), t)).toBe(want);
    const inv = await run((tx) => checkInvariant(tx), t);
    expect(inv.ok).toBe(true);
    expect(inv.total).toBe([...model.values()].reduce((x, y) => x + y, 0));
  });
});
