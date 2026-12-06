// Engine luật học phí (T-008; SPEC S-003, hợp đồng §3 và §8.1). Hàm thuần: không DB, không đồng hồ.
import { describe, expect, it } from "vitest";
import {
  computeInvoice,
  type Discount,
  type InvoiceInput,
  periodBounds,
  TuitionError,
} from "../src/tuition/index.ts";

// 8 buổi trong 2027-01, từ ngày 16 còn 4 buổi (khớp S-003).
const JAN8 = [
  "2027-01-02",
  "2027-01-05",
  "2027-01-09",
  "2027-01-12",
  "2027-01-16",
  "2027-01-19",
  "2027-01-23",
  "2027-01-26",
];
const monthly = { type: "monthly", amountVnd: 1_800_000 } as const;
const base = (over: Partial<InvoiceInput> = {}): InvoiceInput => ({
  rule: monthly,
  period: "2027-01",
  startDate: "2026-12-01",
  sessions: JAN8,
  ...over,
});
const amount = (i: InvoiceInput): number | string => {
  const r = computeInvoice(i);
  return r.kind === "invoice" ? r.amountVnd : `skip:${r.reason}`;
};

describe("bảng ca SPEC §2 S-003", () => {
  it("theo tháng, ghi danh cả tháng → 1.800.000", () => {
    expect(amount(base())).toBe(1_800_000);
  });
  it("theo tháng, ghi danh từ 16/01 (còn 4/8 buổi) → 900.000", () => {
    expect(amount(base({ startDate: "2027-01-16" }))).toBe(900_000);
  });
  it("theo buổi 200.000, 8 buổi, 1 vắng có phép báo trước → 1.400.000 (7 buổi × 200.000)", () => {
    const i = base({
      rule: { type: "per_session", amountVnd: 200_000 },
      attendance: { "2027-01-05": "excused_notice" },
    });
    expect(amount(i)).toBe(1_400_000);
  });
  it("theo buổi 200.000, 8 buổi, 1 vắng không phép → 1.600.000", () => {
    const i = base({
      rule: { type: "per_session", amountVnd: 200_000 },
      attendance: { "2027-01-05": "absent" },
    });
    expect(amount(i)).toBe(1_600_000);
  });
  it("giảm anh chị em 10% → 1.620.000", () => {
    expect(amount(base({ discounts: [{ kind: "percent", value: 10 }] }))).toBe(1_620_000);
  });
  it("học bổng 500.000 + giảm 10% → 1.120.000 (trừ % trước, số tiền sau)", () => {
    const d: Discount[] = [
      { kind: "amount", value: 500_000 },
      { kind: "percent", value: 10 },
    ];
    expect(amount(base({ discounts: d }))).toBe(1_120_000);
    expect(amount(base({ discounts: [...d].reverse() }))).toBe(1_120_000); // thứ tự khai không đổi kết quả
  });
  it("theo khoá 5.400.000: kỳ đầu thu một lần, kỳ sau không sinh phiếu", () => {
    const rule = { type: "course", totalVnd: 5_400_000, months: 3 } as const;
    expect(amount(base({ rule, startDate: "2027-01-10" }))).toBe(5_400_000);
    expect(amount(base({ rule, startDate: "2026-12-10", period: "2027-01" }))).toBe("skip:course_not_due");
    expect(amount(base({ rule, startDate: "2026-11-30", period: "2027-02" }))).toBe("skip:course_not_due");
  });
  it("giảm 100% → không sinh phiếu 0 đ, ghi nhận số tiền miễn", () => {
    const r = computeInvoice(base({ discounts: [{ kind: "percent", value: 100 }] }));
    expect(r).toEqual({ kind: "skip", reason: "zero_amount", discountVnd: 1_800_000 });
  });
});

describe("ca biên", () => {
  it("chưa tới ngày bắt đầu, hoặc đã kết thúc trước kỳ → not_enrolled", () => {
    expect(amount(base({ startDate: "2027-02-01" }))).toBe("skip:not_enrolled");
    expect(amount(base({ startDate: "2026-01-01", endDate: "2026-12-31" }))).toBe("skip:not_enrolled");
  });
  it("kết thúc đúng ngày đầu kỳ vẫn thuộc kỳ; bắt đầu đúng ngày cuối kỳ vẫn thuộc kỳ", () => {
    expect(amount(base({ startDate: "2026-01-01", endDate: "2027-01-01" }))).toBe(1_800_000);
    expect(amount(base({ startDate: "2027-01-31" }))).toBe("skip:zero_amount"); // không còn buổi nào → 0 đ
  });
  it("kỳ không có lịch buổi: theo tháng thu cả tháng, theo buổi thu 0", () => {
    expect(amount(base({ sessions: [], startDate: "2027-01-16" }))).toBe(1_800_000);
    expect(amount(base({ sessions: [], rule: { type: "per_session", amountVnd: 200_000 } }))).toBe(
      "skip:zero_amount",
    );
  });
  it("buổi ngoài kỳ và buổi trùng ngày không được đếm", () => {
    const sessions = [...JAN8, "2027-02-02", "2026-12-30", "2027-01-02"];
    expect(amount(base({ sessions, startDate: "2027-01-16" }))).toBe(900_000);
    expect(amount(base({ sessions, rule: { type: "per_session", amountVnd: 100 } }))).toBe(800);
  });
  it("theo buổi: chỉ tính từ ngày bắt đầu đến ngày kết thúc", () => {
    const rule = { type: "per_session", amountVnd: 1000 } as const;
    expect(amount(base({ rule, startDate: "2027-01-09", endDate: "2027-01-19" }))).toBe(4000);
  });
  it("làm tròn xuống đồng ở chia theo buổi và ở giảm %: 1.000.001 × 1/3, giảm 33%", () => {
    const sessions = ["2027-01-02", "2027-01-16", "2027-01-23"]; // còn 2/3 từ 16/01
    expect(
      amount(base({ rule: { type: "monthly", amountVnd: 1_000_001 }, sessions, startDate: "2027-01-16" })),
    ).toBe(666_667);
    // 1.000.001 × 33 / 100 = 330.000,33 → giảm 330.000 → trả 670.001 (không phải 670.000)
    expect(
      amount(
        base({
          rule: { type: "monthly", amountVnd: 1_000_001 },
          discounts: [{ kind: "percent", value: 33 }],
        }),
      ),
    ).toBe(670_001);
  });
  it("phần trăm cộng dồn số học rồi áp một lần: 10% + 5% = 15%, khác 10% rồi 5%", () => {
    const d: Discount[] = [
      { kind: "percent", value: 10 },
      { kind: "percent", value: 5 },
    ];
    expect(amount(base({ discounts: d }))).toBe(1_530_000); // 1.8M − 15% = 1.53M (liên tiếp sẽ ra 1.539.000)
  });
  it("giảm số tiền lớn hơn học phí → 0 đ, không âm, không sinh phiếu", () => {
    expect(amount(base({ discounts: [{ kind: "amount", value: 9_999_999 }] }))).toBe("skip:zero_amount");
  });
  it("tổng % = 100 hợp lệ; > 100 bị từ chối", () => {
    expect(
      amount(
        base({
          discounts: [
            { kind: "percent", value: 60 },
            { kind: "percent", value: 40 },
          ],
        }),
      ),
    ).toBe("skip:zero_amount");
    expect(() =>
      computeInvoice(
        base({
          discounts: [
            { kind: "percent", value: 60 },
            { kind: "percent", value: 41 },
          ],
        }),
      ),
    ).toThrow(TuitionError);
  });
  it("số tiền gần 2^53: không mất đồng nào (BigInt)", () => {
    const big = 9_007_199_254_740_000;
    expect(amount(base({ rule: { type: "monthly", amountVnd: big } }))).toBe(big);
    expect(
      amount(base({ rule: { type: "monthly", amountVnd: big }, discounts: [{ kind: "amount", value: 1 }] })),
    ).toBe(big - 1);
    // nhân trước chia sau: 9e15 × 3 / 8 vượt 2^53 ở bước trung gian nhưng kết quả đúng
    expect(amount(base({ rule: { type: "monthly", amountVnd: big }, startDate: "2027-01-16" }))).toBe(
      big / 2,
    );
  });
});

describe("ngày đầu/cuối kỳ", () => {
  it("đúng cho tháng 28/29/30/31 ngày và năm nhuận", () => {
    expect(periodBounds("2027-02")).toEqual({ first: "2027-02-01", last: "2027-02-28" });
    expect(periodBounds("2028-02").last).toBe("2028-02-29");
    expect(periodBounds("2100-02").last).toBe("2100-02-28"); // 2100 không nhuận
    expect(periodBounds("2027-04").last).toBe("2027-04-30");
    expect(periodBounds("2027-12").last).toBe("2027-12-31");
    expect(() => periodBounds("2027-00")).toThrow(TuitionError);
  });
  it("ghi danh ngày 30/31 của tháng 2 không thuộc kỳ 2027-02", () => {
    expect(amount(base({ period: "2027-02", startDate: "2027-03-01", sessions: [] }))).toBe(
      "skip:not_enrolled",
    );
    expect(amount(base({ period: "2027-02", startDate: "2027-02-28", sessions: [] }))).toBe(1_800_000);
  });
});

describe("đầu vào sai bị từ chối (không lặng lẽ ra 0 đ)", () => {
  it.each([
    ["kỳ sai", base({ period: "2027-13" })],
    ["kỳ thiếu số 0", base({ period: "2027-1" })],
    ["ngày bắt đầu sai", base({ startDate: "2027-02-30" })],
    ["buổi học sai", base({ sessions: ["hôm qua"] })],
    ["tiền âm", base({ rule: { type: "monthly", amountVnd: -1 } })],
    ["tiền lẻ", base({ rule: { type: "monthly", amountVnd: 1.5 } })],
    ["tiền quá 2^53", base({ rule: { type: "monthly", amountVnd: 2 ** 53 } })],
    ["khoá 0 tháng", base({ rule: { type: "course", totalVnd: 1, months: 0 } })],
    ["giảm giá âm", base({ discounts: [{ kind: "amount", value: -5 }] })],
    ["giảm giá lẻ", base({ discounts: [{ kind: "percent", value: 2.5 }] })],
    ["loại giảm giá lạ", base({ discounts: [{ kind: "coupon" as never, value: 1 }] })],
    ["loại luật lạ", base({ rule: { type: "weekly" } as never })],
  ])("%s", (_n, input) => {
    expect(() => computeInvoice(input)).toThrow(TuitionError);
  });
});

describe("tính chất", () => {
  // PRNG xác định để lỗi tái hiện được.
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  it.each([11, 12, 13])(
    "seed %i: số tiền nguyên ≥ 0, không vượt cơ sở; thêm giảm giá không bao giờ tăng tiền",
    (seed) => {
      const next = rng(seed);
      for (let n = 0; n < 300; n++) {
        const amountVnd = Math.floor(next() * 50_000_000);
        const sessions = Array.from(
          { length: 1 + Math.floor(next() * 12) },
          (_, i) => `2027-01-${String(1 + i * 2).padStart(2, "0")}`,
        );
        const startDay = 1 + Math.floor(next() * 28);
        const input = base({
          rule: { type: "monthly", amountVnd },
          sessions,
          startDate: `2027-01-${String(startDay).padStart(2, "0")}`,
        });
        const plain = computeInvoice(input);
        const pct = Math.floor(next() * 101);
        const off = computeInvoice({
          ...input,
          discounts: [
            { kind: "percent", value: pct },
            { kind: "amount", value: Math.floor(next() * 1_000_000) },
          ],
        });
        const a = plain.kind === "invoice" ? plain.amountVnd : 0;
        const b = off.kind === "invoice" ? off.amountVnd : 0;
        expect(Number.isInteger(a) && a >= 0 && a <= amountVnd).toBe(true);
        expect(Number.isInteger(b) && b >= 0 && b <= a).toBe(true);
        if (plain.kind === "invoice") expect(plain.baseVnd - plain.discountVnd).toBe(plain.amountVnd);
      }
    },
  );
  it("hàm thuần: gọi hai lần cùng đầu vào cho cùng kết quả và không đổi đầu vào", () => {
    const input = base({ discounts: [{ kind: "percent", value: 10 }], startDate: "2027-01-16" });
    const snapshot = JSON.stringify(input);
    expect(computeInvoice(input)).toEqual(computeInvoice(input));
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
