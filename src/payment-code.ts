// Mã thanh toán `HP` + 6 ký tự Crockford base32 ngẫu nhiên + 1 ký tự kiểm (hợp đồng §4). Không chứa dữ liệu cá nhân.
// Ký tự kiểm = ALPHABET[(Σ wᵢ·vᵢ) mod 32] với trọng số lẻ w = 1,3,5,7,9,11: trọng số lẻ khả nghịch mod 32 nên
// MỌI lần gõ sai một ký tự đều đổi tổng → bị phát hiện; hai ký tự kề nhau đổi chỗ chỉ lọt khi chênh đúng 16.
import { randomInt } from "node:crypto";

export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // 32 ký tự, bỏ I L O U
export const CODE_RE = /^HP[0-9A-HJKMNP-TV-Z]{7}$/;
const WEIGHTS = [1, 3, 5, 7, 9, 11];

function checkChar(body: string): string {
  let sum = 0;
  for (let i = 0; i < 6; i++) sum += (WEIGHTS[i] as number) * ALPHABET.indexOf(body[i] as string);
  return ALPHABET[sum % 32] as string;
}

export function generatePaymentCode(): string {
  let body = "";
  for (let i = 0; i < 6; i++) body += ALPHABET[randomInt(32)];
  return `HP${body}${checkChar(body)}`;
}

// Hợp lệ khi đúng dạng và ký tự kiểm khớp (chữ hoa/thường đều nhận — người chuyển khoản có thể gõ thường).
export function isValidPaymentCode(code: string): boolean {
  const c = code.toUpperCase();
  return CODE_RE.test(c) && checkChar(c.slice(2, 8)) === c[8];
}
