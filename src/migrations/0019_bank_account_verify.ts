// 0019 — xác minh quyền sở hữu số tài khoản ngân hàng (AUD-SEC-001, D-026). Trước đây: trung tâm khai số trước (kể
// cả số dự kiến thuộc trung tâm khác, chưa ai khai) giữ số ngay, webhook định tuyến theo account_number mà không
// chứng minh quyền sở hữu — trung tâm B có thể "khai hớt" số của A rồi nhận giao dịch/nội dung chuyển khoản thật
// của phụ huynh A. Thêm hàng rào: tài khoản mới ở trạng thái chờ xác minh (`verified_at IS NULL`); webhook chỉ định
// tuyến giao dịch cho trung tâm nếu tài khoản đã xác minh HOẶC nội dung chuyển khoản chứa đúng `verification_code`
// (khi đó `verified_at` được đặt ngay trong giao dịch đó — xác minh bằng chính một giao dịch thật qua webhook đã ký,
// không cần kênh phụ). Mã sinh ở ứng dụng (node:crypto randomBytes, không đoán được) lúc INSERT — không dùng
// gen_random_bytes()/digest() của Postgres vì cần pgcrypto, extension chưa bật ở dự án này.
// Tài khoản đã có trước migration: coi là đã xác minh (grandfather) để không làm gián đoạn webhook đang chạy —
// chúng đã nhận giao dịch thật trong giai đoạn 1 (một trung tâm, D-002) không có nghi vấn bị khai hớt.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE bank_accounts
      ADD COLUMN verification_code text,
      ADD COLUMN verified_at timestamptz;
    UPDATE bank_accounts
      SET verification_code = md5(random()::text || id::text), verified_at = created_at
      WHERE verification_code IS NULL;
    ALTER TABLE bank_accounts ALTER COLUMN verification_code SET NOT NULL;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE bank_accounts DROP COLUMN verified_at, DROP COLUMN verification_code;
  `.execute(db);
}
