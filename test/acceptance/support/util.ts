// Tiện ích dùng chung cho bộ nghiệm thu (không phải test).

/**
 * Khởi tạo lười, chỉ chạy một lần, nhớ cả kết quả lỗi (promise bị reject cũng được giữ lại).
 * Dùng trong beforeEach thay cho beforeAll: khi ứng dụng không khởi động được, MỌI ca đều chạy tới hook và báo FAILED
 * (không bị bỏ qua như khi beforeAll ném lỗi).
 */
export function lazyOnce<T>(init: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | undefined;
  return () => (promise ??= init());
}

export const sleep =(ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Lặp lại một khẳng định cho tới khi đúng hoặc hết hạn; hết hạn thì ném lại lỗi cuối cùng.
 * Dùng cho trạng thái có thể đến sau khi webhook đã trả 200 (SPEC §7: khớp có thể chạy sau khi đã lưu bền).
 */
export async function eventually<T>(fn: () => Promise<T> | T, timeoutMs = 15_000, intervalMs = 100): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (Date.now() >= deadline) throw last;
      await sleep(intervalMs);
    }
  }
}

/** Bộ sinh số giả ngẫu nhiên có seed cố định (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const PAYMENT_CODE_RE = /^HP[0-9A-HJKMNP-TV-Z]{7}$/;
export const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export interface LedgerEntry {
  kind: "debit" | "credit" | "reversal";
  amount_vnd: number;
  source: "invoice" | "bank_tx" | "manual";
  source_ref: unknown;
  invoice_id: string | null;
}

export function entriesOfKind(ledger: { entries: LedgerEntry[] }, kind: LedgerEntry["kind"]): LedgerEntry[] {
  return ledger.entries.filter((entry) => entry.kind === kind);
}

export function sumKind(ledger: { entries: LedgerEntry[] }, kind: LedgerEntry["kind"]): number {
  return entriesOfKind(ledger, kind).reduce((total, entry) => total + entry.amount_vnd, 0);
}
