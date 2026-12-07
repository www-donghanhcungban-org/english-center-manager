// Nội dung mã VietQR (chuẩn NAPAS 247, khung EMVCo MPM) cho một khoản chuyển tới tài khoản của trung tâm, có sẵn số tiền và nội dung
// (= mã thanh toán của phiếu). Chỉ dựng chuỗi và vẽ QR tại máy chủ — không gọi dịch vụ ngoài, không gửi số tiền/mã cho bên thứ ba.
import { encodeQr, qrPath } from "./qr.ts";

const tlv = (id: string, value: string): string => `${id}${String(value.length).padStart(2, "0")}${value}`;

// CRC-16/CCITT-FALSE (đa thức 0x1021, khởi tạo 0xFFFF) trên toàn chuỗi gồm cả "6304".
export function crc16(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export interface TransferTarget {
  bankBin: string; // 6 chữ số
  accountNumber: string; // 1–19 chữ số
  amountVnd: number; // số nguyên dương
  content: string; // nội dung chuyển khoản (mã thanh toán), 1–25 ký tự in được
}

export function vietQrPayload(t: TransferTarget): string {
  if (!/^\d{6}$/.test(t.bankBin)) throw new Error("mã BIN ngân hàng phải gồm 6 chữ số");
  if (!/^\d{1,19}$/.test(t.accountNumber)) throw new Error("số tài khoản phải gồm 1–19 chữ số");
  if (!Number.isSafeInteger(t.amountVnd) || t.amountVnd < 1 || String(t.amountVnd).length > 13) {
    throw new Error("số tiền phải là số nguyên dương");
  }
  if (!/^[\x20-\x7e]{1,25}$/.test(t.content)) throw new Error("nội dung chuyển khoản 1–25 ký tự ASCII");
  const account = tlv("00", t.bankBin) + tlv("01", t.accountNumber);
  const body =
    tlv("00", "01") +
    tlv("01", "12") + // 12 = mã động (có số tiền); mỗi phiếu một mã
    tlv("38", tlv("00", "A000000727") + tlv("01", account) + tlv("02", "QRIBFTTA")) +
    tlv("53", "704") +
    tlv("54", String(t.amountVnd)) +
    tlv("58", "VN") +
    tlv("62", tlv("08", t.content)) +
    "6304";
  return body + crc16(body);
}

export interface QrImage {
  payload: string;
  size: number; // số module mỗi cạnh; máy khách vẽ thêm vùng yên tĩnh 4 module
  path: string; // SVG path (đơn vị = module)
}

export function vietQr(t: TransferTarget): QrImage {
  const payload = vietQrPayload(t);
  const code = encodeQr(payload);
  return { payload, size: code.size, path: qrPath(code) };
}
