// Engine lương giáo viên — hàm thuần (D-018; hợp đồng §12). Lương một người một kỳ = Σ đơn giá của từng buổi đã xác nhận + phụ cấp − khấu trừ.
// Tiền là số nguyên đồng; mọi tổng kiểm an toàn số nguyên. Buổi chưa có đơn giá (`null`) KHÔNG được tính bằng 0 ngầm: đếm riêng ở
// `unpriced` để bước khoá từ chối thay vì trả thiếu.

export interface PayInput {
  sessionRates: (number | null)[]; // đơn giá có hiệu lực tại ngày của từng buổi đã xác nhận; null = chưa khai đơn giá
  allowances: number[];
  deductions: number[];
}

export interface PayLine {
  sessions: number;
  unpriced: number;
  baseVnd: number;
  allowanceVnd: number;
  deductionVnd: number;
  netVnd: number; // có thể âm ở bản nháp; khoá kỳ từ chối lương ròng âm
}

export class PayrollMathError extends Error {}

function amount(v: number, what: string): number {
  if (!Number.isSafeInteger(v) || v < 0)
    throw new PayrollMathError(`${what} phải là số nguyên đồng không âm`);
  return v;
}

function sum(values: number[], what: string): number {
  let total = 0;
  for (const v of values) {
    total += amount(v, what);
    if (!Number.isSafeInteger(total)) throw new PayrollMathError(`${what}: tổng vượt giới hạn`);
  }
  return total;
}

export function computePay(input: PayInput): PayLine {
  const priced = input.sessionRates.filter((r): r is number => r !== null);
  const baseVnd = sum(priced, "đơn giá");
  const allowanceVnd = sum(input.allowances, "phụ cấp");
  const deductionVnd = sum(input.deductions, "khấu trừ");
  return {
    sessions: input.sessionRates.length,
    unpriced: input.sessionRates.length - priced.length,
    baseVnd,
    allowanceVnd,
    deductionVnd,
    netVnd: baseVnd + allowanceVnd - deductionVnd,
  };
}

const PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const isPayPeriod = (v: unknown): v is string =>
  typeof v === "string" && PERIOD_RE.test(v) && v >= "1900-01";

export function periodRange(period: string): { first: string; last: string } {
  const m = PERIOD_RE.exec(period);
  if (!m) throw new PayrollMathError("kỳ phải dạng YYYY-MM");
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).toISOString().slice(0, 10);
  return { first: `${period}-01`, last };
}
