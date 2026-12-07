// Mật khẩu: scrypt (node:crypto) với muối ngẫu nhiên; phiên: token ngẫu nhiên 32 byte, DB chỉ lưu sha256 của token.
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { sql } from "kysely";
import type { Db, Role } from "./db.ts";

type Cost = { N: number; r: number; p: number; maxmem: number };
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: Cost) => Promise<Buffer>;
const KEY_LEN = 32;
// Tham số ghi trong chuỗi hash (`scrypt$N=…,r=…,p=…$muối$khoá`): tăng cost sau này không phá hash cũ.
// Mặc định N=2^17, r=8, p=1 (OWASP Password Storage Cheat Sheet).
const COST = { N: 2 ** 17, r: 8, p: 1 };
const MAXMEM = 256 * 1024 * 1024;
export const SESSION_HOURS = 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LEN, { ...COST, maxmem: MAXMEM });
  const params = `N=${COST.N},r=${COST.r},p=${COST.p}`;
  return `scrypt$${params}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

function parseCost(params: string): Cost | null {
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(params);
  if (!m) return null;
  const [N, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return N >= 2 ** 14 && N <= 2 ** 20 && r >= 1 && r <= 32 && p >= 1 && p <= 16
    ? { N, r, p, maxmem: MAXMEM }
    : null;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, params, salt, key] = stored.split("$");
  const cost = parseCost(params ?? "");
  if (scheme !== "scrypt" || !cost || !salt || !key) {
    return false;
  }
  const want = Buffer.from(key, "base64url");
  const got = await scrypt(password, Buffer.from(salt, "base64url"), want.length, cost);
  return got.length === want.length && timingSafeEqual(got, want);
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface Principal {
  userId: string;
  tenantId: string;
  role: Role;
}

export const ROLES: readonly Role[] = ["manager", "accountant", "teacher", "parent"];

// Mật khẩu giả để so khi email không tồn tại — thời gian trả lời không lộ email nào có thật.
const DUMMY = `scrypt$N=${COST.N},r=${COST.r},p=${COST.p}$${randomBytes(16).toString("base64url")}$${randomBytes(KEY_LEN).toString("base64url")}`;

export async function login(db: Db, email: string, password: string): Promise<string | null> {
  const user = await db
    .selectFrom("users")
    .select(["id", "tenant_id", "password_hash"])
    .where("email", "=", email.trim().toLowerCase())
    .executeTakeFirst();
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY);
  if (!user || !ok) {
    return null;
  }
  // Dọn phiên hết hạn của chính user này (AUD-SEC-532) TRƯỚC khi ghi phiên mới — dọn lỗi thì chưa có phiên mồ côi;
  // bảng không phình theo số lần đăng nhập; user không đăng nhập lại thì dọn bằng `purgeExpiredSessions` theo lịch.
  await db
    .deleteFrom("sessions")
    .where("user_id", "=", user.id)
    .where("expires_at", "<=", sql<Date>`now()`)
    .execute();
  const token = randomBytes(32).toString("base64url");
  await db
    .insertInto("sessions")
    .values({
      token_hash: tokenHash(token),
      user_id: user.id,
      tenant_id: user.tenant_id,
      // Một nguồn giờ (DB) cho cấp hạn, kiểm hạn và dọn: lệch giờ app/DB không làm phiên hết hạn sớm/muộn.
      expires_at: sql<Date>`now() + make_interval(hours => ${SESSION_HOURS})`,
    })
    .execute();
  return token;
}

// Dọn mọi phiên hết hạn (chạy định kỳ, vd cron/worker); trả số phiên đã xoá. Hạn so bằng đồng hồ của DB.
export async function purgeExpiredSessions(db: Db): Promise<number> {
  const res = await db.deleteFrom("sessions").where("expires_at", "<=", sql<Date>`now()`).executeTakeFirst();
  return Number(res.numDeletedRows);
}

export async function authenticate(db: Db, token: string): Promise<Principal | null> {
  // Vai trò đọc từ `users` mỗi request: đổi/thu vai trò có hiệu lực ngay, không đợi phiên hết hạn.
  const row = await db
    .selectFrom("sessions")
    .innerJoin("users", "users.id", "sessions.user_id")
    .select(["sessions.user_id", "sessions.tenant_id", "users.role"])
    .where("sessions.token_hash", "=", tokenHash(token))
    .where("sessions.expires_at", ">", sql<Date>`now()`)
    .executeTakeFirst();
  return row ? { userId: row.user_id, tenantId: row.tenant_id, role: row.role } : null;
}

export async function createUser(
  db: Db,
  tenantId: string,
  email: string,
  password: string,
  role: Role,
): Promise<string> {
  const id = randomUUID();
  await db
    .insertInto("users")
    .values({
      id,
      tenant_id: tenantId,
      email: email.trim().toLowerCase(),
      password_hash: await hashPassword(password),
      role,
    })
    .execute();
  return id;
}
