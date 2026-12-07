// S-010 — Bất biến sổ cái (SPEC §7 "Đúng tiền"): sau chuỗi thao tác ngẫu nhiên có seed cố định,
//  (1) mọi học viên: balance_vnd = Σdebit − Σcredit − Σreversal (kiểm sau từng thao tác);
//  (2) tổng credit sinh ra cho mỗi giao dịch (webhook/sao kê) ≤ 1 lần số tiền của nó;
//  (3) mỗi phiếu có đúng một debit; phiếu void có đúng một reversal bằng debit gốc.
// Chỉ quan sát qua HTTP. Thao tác: sinh phiếu, webhook đúng/lệch/trùng, gửi lại, gửi đồng thời, nhập sao kê,
// webhook muộn, gán tay, bỏ qua lệch, hủy phiếu, thêm học viên.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { App } from "./support/harness.ts";
import { nextMarker, nextRef, nextTxId, type SepayTx } from "./support/sepay.ts";
import { type Invoice, MONTHLY_1_8M, PERIOD, Tenant } from "./support/tenant.ts";
import { eventually, type LedgerEntry, lazyOnce, mulberry32, must, sleep } from "./support/util.ts";

let app: App;

// Khởi động lười trong beforeEach (không dùng beforeAll) để mọi ca báo FAILED thay vì SKIPPED khi app không lên.
const ready = lazyOnce(async () => {
  app = new App();
  await app.start("inv");
});
beforeEach(async () => {
  await ready();
});

afterAll(async () => {
  await app?.stop();
});

const SEEDS = [20270105, 424242, 7];
const OPERATIONS = 110;
const OP_NAMES = [
  "payExact",
  "wrongAmount",
  "noCode",
  "replay",
  "twoCodes",
  "importExact",
  "importReplay",
  "lateWebhook",
  "assign",
  "void",
  "generate",
  "burst",
  "resolve",
  "transferOut",
  "addStudent",
] as const;
// Trọng số: ưu tiên các thao tác sinh/gạch tiền.
const WEIGHTS = [16, 8, 5, 8, 4, 8, 4, 6, 9, 5, 4, 6, 3, 3, 4];

interface TxRecord {
  amount: number;
  credited: number;
}

interface Snapshot {
  credit: number;
  signature: string;
}

describe("INV bất biến sổ cái sau chuỗi thao tác ngẫu nhiên", () => {
  for (const seed of SEEDS) {
    it(`INV seed ${seed}: ${OPERATIONS} thao tác ngẫu nhiên → balance = debit − credit − reversal, mỗi giao dịch credit ≤ 1 lần số tiền, mỗi phiếu đúng một debit`, async () => {
      await runSequence(seed);
    }, 600_000);
  }
});

async function runSequence(seed: number): Promise<void> {
  const rnd = mulberry32(seed);
  const t = await Tenant.create(app, `inv${seed}`);
  const pick = <T>(items: T[]): T => must(items[Math.floor(rnd() * items.length)], "phần tử");
  const int = (min: number, max: number): number => min + Math.floor(rnd() * (max - min + 1));
  const students: string[] = [];
  const records = new Map<string, TxRecord>();
  const markerToKey = new Map<string, string>();
  const sent: { payload: SepayTx; key: string }[] = [];
  const imported: { row: Record<string, unknown>; key: string; amount: number }[] = [];
  const tag = (name: string, index: number) => `[seed ${seed} · thao tác #${index} ${name}]`;

  // Thiết lập: hai lớp theo tháng, 8 học viên, phiếu kỳ 2027-01.
  const classIds = [
    await t.addClass({ rule: MONTHLY_1_8M }),
    await t.addClass({ rule: { type: "monthly", amount_vnd: 2_400_000 } }),
  ];
  for (let index = 0; index < 8; index++) {
    const studentId = await t.addStudent();
    await t.enroll(studentId, must(classIds[index % 2], "lớp"), "2026-12-20");
    students.push(studentId);
  }
  await t.generate(PERIOD);

  const snapshot = async (context: string): Promise<Snapshot> => {
    const ledgers = await Promise.all(students.map((studentId) => t.ledger(studentId)));
    let credit = 0;
    let signature = "";
    ledgers.forEach((ledger, position) => {
      let debit = 0;
      let credits = 0;
      let reversal = 0;
      for (const entry of ledger.entries as LedgerEntry[]) {
        expect(
          Number.isInteger(entry.amount_vnd) && entry.amount_vnd > 0,
          `${context} bút toán số tiền không hợp lệ`,
        ).toBe(true);
        if (entry.kind === "debit") debit += entry.amount_vnd;
        else if (entry.kind === "credit") credits += entry.amount_vnd;
        else reversal += entry.amount_vnd;
      }
      expect(
        ledger.balance_vnd,
        `${context} học viên #${position}: balance_vnd ≠ debit − credit − reversal`,
      ).toBe(debit - credits - reversal);
      credit += credits;
      signature += `${ledger.entries.length}:${ledger.balance_vnd};`;
    });
    return { credit, signature };
  };

  const settled = async (context: string): Promise<Snapshot> => {
    let previous = await snapshot(context);
    for (let attempt = 0; attempt < 60; attempt++) {
      await sleep(30);
      const current = await snapshot(context);
      if (current.signature === previous.signature) return current;
      previous = current;
    }
    throw new Error(`${context} sổ không ổn định sau 1,8 s`);
  };

  const register = (key: string, amount: number, marker: string) => {
    if (!records.has(key)) records.set(key, { amount, credited: 0 });
    markerToKey.set(marker, key);
  };

  const hook = async (
    context: string,
    tx: Partial<SepayTx> & { amount?: number },
    key: string,
    marker: string,
  ) => {
    const { res, payload } = await t.webhook(tx);
    expect(res.status, `${context} webhook`).toBe(200);
    expect(res.json, `${context} webhook`).toStrictEqual({ success: true });
    register(key, payload.transferAmount, marker);
    sent.push({ payload, key });
    return payload;
  };

  const randomDate = () =>
    `2027-01-0${int(5, 6)} ${String(int(0, 23)).padStart(2, "0")}:${String(int(0, 59)).padStart(2, "0")}:${String(int(0, 59)).padStart(2, "0")}`;

  let before = await settled(`[seed ${seed} · khởi tạo]`);
  for (let index = 0; index < OPERATIONS; index++) {
    const invoices: Invoice[] = await t.invoices();
    const name = must(OP_NAMES[weightedIndex(rnd, WEIGHTS)], "tên thao tác");
    const context = tag(name, index);
    let forbid = false; // thao tác này tuyệt đối không được sinh credit mới
    let key: string | undefined; // thao tác có thể sinh credit cho giao dịch này (≤ phần còn lại)

    switch (name) {
      case "payExact": {
        const invoice = pick(invoices);
        const marker = nextMarker();
        const id = nextTxId();
        key = `wh:${id}`;
        await hook(
          context,
          {
            id,
            amount: invoice.amount_vnd,
            content: `CHUYEN TIEN ${invoice.payment_code} ${marker}`,
            transactionDate: randomDate(),
          },
          key,
          marker,
        );
        break;
      }
      case "wrongAmount": {
        const invoice = pick(invoices);
        const marker = nextMarker();
        const id = nextTxId();
        const amount =
          rnd() < 0.5
            ? invoice.amount_vnd - 1 - Math.floor(rnd() * (invoice.amount_vnd - 1))
            : invoice.amount_vnd + 1 + Math.floor(rnd() * 1_000_000);
        await hook(
          context,
          { id, amount, content: `${invoice.payment_code} ${marker}`, transactionDate: randomDate() },
          `wh:${id}`,
          marker,
        );
        forbid = true;
        break;
      }
      case "noCode": {
        const marker = nextMarker();
        const id = nextTxId();
        await hook(
          context,
          {
            id,
            amount: int(100_000, 3_000_000),
            content: `hoc phi ${marker}`,
            transactionDate: randomDate(),
          },
          `wh:${id}`,
          marker,
        );
        forbid = true;
        break;
      }
      case "replay": {
        if (sent.length === 0) break;
        const earlier = pick(sent);
        const res = await t.send(earlier.payload);
        expect(res.status, `${context} gửi lại`).toBe(200);
        expect(res.json, `${context} gửi lại`).toStrictEqual({ success: true });
        forbid = true;
        break;
      }
      case "twoCodes": {
        if (invoices.length < 2) break;
        const first = pick(invoices);
        const second = pick(invoices.filter((invoice) => invoice.payment_code !== first.payment_code));
        const marker = nextMarker();
        const id = nextTxId();
        await hook(
          context,
          {
            id,
            amount: first.amount_vnd + second.amount_vnd,
            content: `${first.payment_code} ${second.payment_code} ${marker}`,
            transactionDate: randomDate(),
          },
          `wh:${id}`,
          marker,
        );
        forbid = true;
        break;
      }
      case "importExact": {
        const invoice = pick(invoices);
        const marker = nextMarker();
        const referenceCode = nextRef();
        const row = {
          reference_code: referenceCode,
          transaction_date: randomDate(),
          account_number: t.accountNumber,
          amount_vnd: invoice.amount_vnd,
          content: `CK ${invoice.payment_code} ${marker}`,
          transfer_type: "in",
        };
        const res = await t.importRows([row]);
        expect(res.status, `${context} nhập sao kê`).toBe(200);
        key = `imp:${referenceCode}`;
        register(key, row.amount_vnd, marker);
        imported.push({ row, key, amount: row.amount_vnd });
        break;
      }
      case "importReplay": {
        if (imported.length === 0) break;
        const earlier = pick(imported);
        const res = await t.importRows([earlier.row]);
        expect(res.status, `${context} nhập lại sao kê`).toBe(200);
        forbid = true;
        break;
      }
      case "lateWebhook": {
        if (imported.length === 0) break;
        const earlier = pick(imported);
        const invoice = pick(invoices);
        const marker = nextMarker();
        const id = nextTxId();
        await hook(
          context,
          {
            id,
            referenceCode: String(earlier.row.reference_code),
            amount: earlier.amount,
            content: `${invoice.payment_code} ${marker}`,
            transactionDate: String(earlier.row.transaction_date),
          },
          `wh:${id}`,
          marker,
        );
        forbid = true;
        break;
      }
      case "assign": {
        const open = await t.exceptions("open");
        if (open.length === 0) break;
        const exception = pick(open);
        const found = [...markerToKey.entries()].find(([marker]) =>
          String(exception.content).includes(marker),
        );
        expect(
          found,
          `${context} mục lệch không truy ngược được về giao dịch đã gửi: ${exception.content}`,
        ).toBeDefined();
        key = found?.[1];
        const target = pick(invoices); // cả phiếu paid/void: hợp đồng §8.6 yêu cầu 409 invalid_state
        const res = await t.assign(exception.id, target.id);
        if (target.status === "unpaid") {
          expect(res.status, `${context} gán tay vào phiếu unpaid`).toBe(200);
        } else {
          expect(res.status, `${context} gán tay vào phiếu ${target.status}`).toBe(409);
          expect(res.json).toStrictEqual({ error: "invalid_state" });
          forbid = true;
          key = undefined;
        }
        break;
      }
      case "void": {
        if (invoices.length === 0) break;
        const target = pick(invoices);
        const res = await t.req("POST", `/v1/invoices/${target.id}/void`);
        expect(res.status, `${context} hủy phiếu`).toBeLessThan(500);
        if (target.status === "paid") expect(res.status, `${context} hủy phiếu đã thu`).toBe(409);
        forbid = true;
        break;
      }
      case "generate": {
        const report = await t.generate(pick([PERIOD, "2027-02"]));
        expect(typeof report.created).toBe("number");
        forbid = true;
        break;
      }
      case "burst": {
        const invoice = pick(invoices);
        const marker = nextMarker();
        const id = nextTxId();
        key = `wh:${id}`;
        const payload = t.payload({
          id,
          amount: invoice.amount_vnd,
          content: `${invoice.payment_code} ${marker}`,
          transactionDate: randomDate(),
        });
        register(key, payload.transferAmount, marker);
        sent.push({ payload, key });
        const responses = await Promise.all(Array.from({ length: 5 }, () => t.send(payload)));
        for (const res of responses) {
          expect(res.status, `${context} gửi đồng thời`).toBe(200);
          expect(res.json, `${context} gửi đồng thời`).toStrictEqual({ success: true });
        }
        break;
      }
      case "resolve": {
        const open = await t.exceptions("open");
        if (open.length === 0) break;
        const res = await t.resolve(pick(open).id, "ignored");
        expect(res.status, `${context} bỏ qua lệch`).toBeLessThan(500);
        forbid = true;
        break;
      }
      case "transferOut": {
        const invoice = pick(invoices);
        const marker = nextMarker();
        const id = nextTxId();
        await hook(
          context,
          {
            id,
            transferType: "out",
            amount: invoice.amount_vnd,
            content: `${invoice.payment_code} ${marker}`,
            transactionDate: randomDate(),
          },
          `wh:${id}`,
          marker,
        );
        forbid = true;
        break;
      }
      case "addStudent": {
        const studentId = await t.addStudent();
        await t.enroll(studentId, must(classIds[index % 2], "lớp"), "2026-12-20");
        students.push(studentId);
        await t.generate(PERIOD);
        forbid = true;
        break;
      }
    }

    const after = await settled(context);
    const delta = after.credit - before.credit;
    expect(delta, `${context} tổng credit không được giảm`).toBeGreaterThanOrEqual(0);
    if (forbid) {
      expect(delta, `${context} không được sinh credit mới`).toBe(0);
    } else if (key !== undefined) {
      const record = must(records.get(key), "bản ghi");
      expect(delta, `${context} credit mới vượt quá phần còn lại của giao dịch ${key}`).toBeLessThanOrEqual(
        record.amount - record.credited,
      );
      record.credited += delta;
    } else {
      expect(delta, `${context} không có giao dịch nào để ghi có`).toBe(0);
    }
    before = after;
  }

  // Kiểm tra cuối: mỗi giao dịch ≤ 1 lần số tiền; mỗi phiếu đúng một debit; phiếu void đúng một reversal; mỗi source_ref bank_tx ≤ 1 credit.
  for (const [recordKey, record] of records) {
    expect(record.credited, `giao dịch ${recordKey} bị ghi có quá số tiền`).toBeLessThanOrEqual(
      record.amount,
    );
  }
  const finalInvoices = await eventually(() => t.invoices());
  const ledgers = new Map<string, { entries: LedgerEntry[] }>();
  for (const studentId of students) ledgers.set(studentId, await t.ledger(studentId));
  const bankCreditsByRef = new Map<string, number>();
  for (const invoice of finalInvoices) {
    const entries =
      ledgers.get(invoice.student_id)?.entries.filter((entry) => entry.invoice_id === invoice.id) ?? [];
    const debits = entries.filter((entry) => entry.kind === "debit");
    expect(debits, `phiếu ${invoice.id} phải có đúng một debit`).toHaveLength(1);
    expect(debits[0]?.amount_vnd).toBe(invoice.amount_vnd);
    const reversals = entries.filter((entry) => entry.kind === "reversal");
    if (invoice.status === "void") {
      expect(reversals, `phiếu void ${invoice.id} phải có đúng một reversal`).toHaveLength(1);
      expect(reversals[0]?.amount_vnd).toBe(invoice.amount_vnd);
    } else {
      expect(reversals, `phiếu ${invoice.status} ${invoice.id} không được có reversal`).toHaveLength(0);
    }
  }
  const manualCreditsByRef = new Map<string, number>();
  for (const ledger of ledgers.values()) {
    for (const entry of ledger.entries) {
      // hợp đồng §8.2: source_ref không bao giờ null
      expect(entry.source_ref, `bút toán ${entry.kind}/${entry.source} có source_ref rỗng`).toEqual(
        expect.any(String),
      );
      expect(entry.source_ref).not.toBe("");
      if (entry.kind === "credit" && entry.source === "bank_tx") {
        const ref = String(entry.source_ref);
        bankCreditsByRef.set(ref, (bankCreditsByRef.get(ref) ?? 0) + 1);
      }
      if (entry.kind === "credit" && entry.source === "manual") {
        const ref = String(entry.source_ref);
        manualCreditsByRef.set(ref, (manualCreditsByRef.get(ref) ?? 0) + 1);
      }
    }
  }
  for (const [ref, count] of bankCreditsByRef) {
    expect(count, `giao dịch ${ref} bị ghi có ${count} lần`).toBeLessThanOrEqual(1);
  }
  for (const [ref, count] of manualCreditsByRef) {
    expect(count, `mục lệch ${ref} bị gán tay ${count} lần`).toBeLessThanOrEqual(1);
  }
}

function weightedIndex(rnd: () => number, weights: number[]): number {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let point = rnd() * total;
  for (let index = 0; index < weights.length; index++) {
    point -= must(weights[index], "trọng số");
    if (point < 0) return index;
  }
  return weights.length - 1;
}
