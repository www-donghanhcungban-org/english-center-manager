// 0015 — thông tin hiển thị của tài khoản nhận tiền (F-011): `bank_bin` (mã BIN 6 số của ngân hàng theo NAPAS) để dựng mã VietQR,
// `gateway` (tên ngân hàng để hiển thị). Cả hai tuỳ chọn: thiếu BIN thì cổng phụ huynh chỉ hiện hướng dẫn chuyển khoản bằng chữ.
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE bank_accounts
      ADD COLUMN bank_bin text CHECK (bank_bin IS NULL OR bank_bin ~ '^[0-9]{6}$'),
      ADD COLUMN gateway text CHECK (gateway IS NULL OR length(btrim(gateway)) BETWEEN 1 AND 64);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE bank_accounts DROP COLUMN gateway, DROP COLUMN bank_bin;
  `.execute(db);
}
