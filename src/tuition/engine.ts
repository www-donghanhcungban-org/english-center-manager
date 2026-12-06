// Engine luật học phí — hàm thuần, không đọc đồng hồ/DB (D-003; SPEC-thu-hoc-phi §2 S-003; hợp đồng §3 và §8.1).
// Mặc định chờ chủ trung tâm xác nhận (Q-1): chia theo buổi còn lại cho tháng ghi danh giữa kỳ; trừ % (cộng dồn, áp một lần,
// làm tròn xuống đồng) trước, trừ số tiền sau; kết quả < 0 thành 0; 0 đồng thì không sinh phiếu.
// Tiền tính bằng BigInt rồi mới đổi về số nguyên an toàn — không có số thực ở bất kỳ bước nào.

export type TuitionRule =
  | { type: "monthly"; amountVnd: number }
  | { type: "course"; totalVnd: number; months: number }
  | { type: "per_session"; amountVnd: number };

export interface Discount {
  kind: "percent" | "amount";
  value: number;
  label?: string;
}

// `excused_notice`: vắng có phép báo trước ≥ 24 giờ — không tính phí theo buổi; `absent`: vắng không phép — vẫn tính.
export type Attendance = "present" | "excused_notice" | "absent";

export interface InvoiceInput {
  rule: TuitionRule;
  period: string; // YYYY-MM
  startDate: string; // ngày bắt đầu học của ghi danh, YYYY-MM-DD
  endDate?: string | null; // ngày kết thúc (gồm cả ngày đó); null = còn học
  sessions: string[]; // các ngày buổi học đã lên lịch của lớp
  discounts?: Discount[];
  attendance?: Record<string, Attendance>;
}

export type SkipReason = "not_enrolled" | "course_not_due" | "zero_amount";

export type InvoiceResult =
  | { kind: "invoice"; amountVnd: number; baseVnd: number; discountVnd: number }
  | { kind: "skip"; reason: SkipReason; discountVnd?: number };

export class TuitionError extends Error {}

const PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isPeriod(v: string): boolean {
  return PERIOD_RE.test(v);
}

// Ngày đầu và ngày cuối THẬT của kỳ (28/29/30/31) — dùng được cả làm tham số so sánh `date` ở CSDL.
export function periodBounds(period: string): { first: string; last: string } {
  if (!isPeriod(period)) throw new TuitionError(`kỳ không hợp lệ: ${period}`);
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${period}-01`, last: `${period}-${String(lastDay).padStart(2, "0")}` };
}

function assertDay(v: string, what: string): void {
  if (!DAY_RE.test(v) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    throw new TuitionError(`${what} không phải ngày YYYY-MM-DD hợp lệ: ${v}`);
  }
}

function int(v: number, what: string, min = 0): bigint {
  if (!Number.isSafeInteger(v) || v < min) throw new TuitionError(`${what} phải là số nguyên ≥ ${min}`);
  return BigInt(v);
}

function toNumber(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new TuitionError("số tiền vượt giới hạn số nguyên an toàn");
  return Number(v);
}

// Ngày YYYY-MM-DD thuộc kỳ YYYY-MM không? (so chuỗi: định dạng cố định nên so từ điển đúng thứ tự thời gian)
const inPeriod = (day: string, period: string): boolean => day.slice(0, 7) === period;

export function discountVnd(base: bigint, discounts: Discount[]): bigint {
  let pct = 0n;
  let amount = 0n;
  for (const d of discounts) {
    if (d.kind === "percent") pct += int(d.value, "giảm giá phần trăm");
    else if (d.kind === "amount") amount += int(d.value, "giảm giá số tiền");
    else throw new TuitionError("loại giảm giá không hợp lệ");
  }
  if (pct > 100n) throw new TuitionError("tổng giảm giá phần trăm vượt 100");
  const afterPct = base - (base * pct) / 100n; // BigInt chia nguyên = làm tròn xuống phần giảm → khách không bị tính thiếu đồng
  const result = afterPct - amount;
  return base - (result < 0n ? 0n : result);
}

export function computeInvoice(input: InvoiceInput): InvoiceResult {
  if (!isPeriod(input.period)) throw new TuitionError(`kỳ không hợp lệ: ${input.period}`);
  assertDay(input.startDate, "startDate");
  if (input.endDate) assertDay(input.endDate, "endDate");
  for (const s of input.sessions) assertDay(s, "buổi học");
  const { first, last } = periodBounds(input.period);
  if (input.startDate > last || (input.endDate && input.endDate < first)) {
    return { kind: "skip", reason: "not_enrolled" };
  }
  const discounts = input.discounts ?? [];
  const sessionsInPeriod = [...new Set(input.sessions.filter((s) => inPeriod(s, input.period)))];
  let base: bigint;
  switch (input.rule.type) {
    case "monthly": {
      const amount = int(input.rule.amountVnd, "amountVnd");
      if (input.startDate >= first && sessionsInPeriod.length > 0) {
        // Ghi danh giữa kỳ: theo số buổi còn lại / tổng buổi của kỳ. Kỳ không có lịch buổi thì không có cơ sở chia → thu cả tháng.
        const remaining = sessionsInPeriod.filter((s) => s >= input.startDate).length;
        base = (amount * BigInt(remaining)) / BigInt(sessionsInPeriod.length);
      } else {
        base = amount;
      }
      break;
    }
    case "course": {
      int(input.rule.months, "months", 1);
      if (!inPeriod(input.startDate, input.period)) return { kind: "skip", reason: "course_not_due" };
      base = int(input.rule.totalVnd, "totalVnd");
      break;
    }
    case "per_session": {
      const amount = int(input.rule.amountVnd, "amountVnd");
      const charged = sessionsInPeriod.filter(
        (s) =>
          s >= input.startDate &&
          (!input.endDate || s <= input.endDate) &&
          input.attendance?.[s] !== "excused_notice",
      );
      base = amount * BigInt(charged.length);
      break;
    }
    default:
      throw new TuitionError("loại luật học phí không hợp lệ");
  }
  const off = discountVnd(base, discounts);
  const net = base - off;
  if (net <= 0n) return { kind: "skip", reason: "zero_amount", discountVnd: toNumber(off) };
  return { kind: "invoice", amountVnd: toNumber(net), baseVnd: toNumber(base), discountVnd: toNumber(off) };
}
