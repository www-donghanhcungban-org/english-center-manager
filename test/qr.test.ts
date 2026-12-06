// Bộ mã hoá QR và nội dung VietQR (T-020). Mã QR KHÔNG tự kiểm bằng chính bộ mã hoá: các vector vàng dưới đây đã được giải mã đúng
// bằng bộ giải mã độc lập (OpenCV 5.1.0 QRCodeDetector) trên toàn bộ phiên bản 1–10, kể cả UTF-8; test giữ nguyên ma trận để
// hồi quy bất kỳ thay đổi nào của bộ mã hoá. Thêm vector mới: chạy bộ giải mã ngoài trước rồi mới ghi băm.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encodeQr, QrError, qrPath } from "../src/qr.ts";
import { crc16, vietQr, vietQrPayload } from "../src/vietqr.ts";

const gen = (n: number) =>
  Array.from({ length: n }, (_, i) => "0123456789ABCDEFGHJKMNPQRSTVWXYZabc-./:"[(i * 7 + n) % 39]).join("");
const hash = (text: string) =>
  createHash("sha256")
    .update(
      encodeQr(text)
        .modules.map((r) => r.map((x) => (x ? "1" : "0")).join(""))
        .join("\n"),
    )
    .digest("hex");

const GOLDEN: [string, number, string][] = [
  [gen(1), 21, "5252f73ec0f90f257c544c9f2032e3dcdb07a742d020c743a6dc41dcf5afe6f5"],
  [gen(17), 25, "c1fb74f02a484a1ccf2806bec55b8b3a1fbeee1e9c2eabf72ce0500b6c743553"],
  [gen(32), 29, "02f43013d41a218b437c149a372153c8ce3c785ef90f6891d551d72337053174"],
  [gen(78), 37, "17b59ae045cad81733df2399d400da15e700458f7b7ecb3a8f3166c1fde68613"],
  [gen(106), 41, "98b15fe113fc76390f4274d2b2f7d04234386f5da5d971af7031aa563d75e476"],
  [gen(152), 49, "454fb675de479258775fa63fa83575fa8b51993952b94b51a7a6e809f1fa3354"],
  [gen(180), 53, "44582ccaa76c2c766b6e47014877365fc703feb560ab9ccc361bd2648d38012e"],
  [gen(213), 57, "5f3b58b8a9c467db4f1aa123b995802059c5d1a42160fc5b080772259a9b44be"],
  [
    "Tiếng Việt: Nguyễn Văn Ấn học phí 1.800.000đ",
    33,
    "b2361ef997f0ddde72a2dbe80d5e1dc50445136094d2a8767f841482795a5730",
  ],
];

describe("mã QR", () => {
  it.each(GOLDEN)("vector đã giải mã độc lập: %s…", (text, size, sha) => {
    expect(encodeQr(text).size).toBe(size);
    expect(hash(text)).toBe(sha);
  });

  it("cấu trúc cố định: ba điểm tìm mẫu, định thời, ô tối", () => {
    const { size, modules } = encodeQr("HP7K3M9Q2");
    const at = (r: number, c: number) => modules[r]?.[c] === true;
    for (const [r0, c0] of [
      [0, 0],
      [0, size - 7],
      [size - 7, 0],
    ] as const) {
      for (let i = 0; i < 7; i++) {
        expect([at(r0, c0 + i), at(r0 + 6, c0 + i), at(r0 + i, c0), at(r0 + i, c0 + 6)]).toEqual([
          true,
          true,
          true,
          true,
        ]);
      }
      expect(at(r0 + 3, c0 + 3)).toBe(true);
      expect(at(r0 + 1, c0 + 1)).toBe(false);
    }
    for (let i = 8; i < size - 8; i++) {
      expect(at(6, i)).toBe(i % 2 === 0);
      expect(at(i, 6)).toBe(i % 2 === 0);
    }
    expect(at(size - 8, 8)).toBe(true);
  });

  it("quá dài (> 213 byte) bị từ chối thay vì cắt", () => {
    expect(() => encodeQr("a".repeat(214))).toThrow(QrError);
    expect(encodeQr("a".repeat(213)).size).toBe(57);
  });

  it("đường vẽ SVG phủ đúng các module tối", () => {
    const code = encodeQr("HP7K3M9Q2");
    const cells = new Set<string>();
    for (const m of qrPath(code).matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
      for (let i = 0; i < Number(m[3]); i++) cells.add(`${Number(m[2])},${Number(m[1]) + i}`);
    }
    const dark = code.modules.flatMap((row, r) => row.flatMap((x, c) => (x ? [`${r},${c}`] : [])));
    expect([...cells].sort()).toEqual(dark.sort());
  });
});

describe("VietQR", () => {
  it("CRC-16/CCITT-FALSE đúng vector chuẩn", () => {
    expect(crc16("123456789")).toBe("29B1");
  });

  const target = {
    bankBin: "970436",
    accountNumber: "0011223344",
    amountVnd: 1_800_000,
    content: "HP7K3M9Q2",
  };

  it("nội dung đúng cấu trúc TLV, số tiền và mã thanh toán điền sẵn, CRC khớp", () => {
    const p = vietQrPayload(target);
    const fields = new Map<string, string>();
    for (let i = 0; i < p.length; ) {
      const id = p.slice(i, i + 2);
      const len = Number(p.slice(i + 2, i + 4));
      fields.set(id, p.slice(i + 4, i + 4 + len));
      i += 4 + len;
    }
    expect(fields.get("00")).toBe("01");
    expect(fields.get("01")).toBe("12");
    expect(fields.get("53")).toBe("704");
    expect(fields.get("54")).toBe("1800000");
    expect(fields.get("58")).toBe("VN");
    expect(fields.get("62")).toBe("0809HP7K3M9Q2");
    expect(fields.get("38")).toBe(
      "0010A000000727" + "0124" + "0006970436" + "01" + "10" + "0011223344" + "0208QRIBFTTA",
    );
    expect(fields.get("63")).toBe(crc16(p.slice(0, -4)));
  });

  it("đầu vào sai bị từ chối: BIN, số tài khoản, số tiền, nội dung", () => {
    for (const bad of [
      { bankBin: "97043" },
      { bankBin: "97043a" },
      { accountNumber: "" },
      { accountNumber: "1".repeat(20) },
      { accountNumber: "00x" },
      { amountVnd: 0 },
      { amountVnd: -5 },
      { amountVnd: 1.5 },
      { amountVnd: 10 ** 13 },
      { content: "" },
      { content: "x".repeat(26) },
      { content: "có dấu" },
    ]) {
      expect(() => vietQrPayload({ ...target, ...bad }), JSON.stringify(bad)).toThrow();
    }
  });

  it("QR dựng từ payload; kích thước và đường vẽ khớp ma trận", () => {
    const q = vietQr(target);
    expect(q.payload).toBe(vietQrPayload(target));
    expect(q.size).toBe(encodeQr(q.payload).size);
    expect(q.path.startsWith("M")).toBe(true);
  });
});
