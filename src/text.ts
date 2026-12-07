// Ký tự điều khiển (kể cả NUL — Postgres `text` không nhận 0x00, gây lỗi 500 nếu lọt tới DB) bị từ chối ở mọi chuỗi người dùng nhập.
export function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}
