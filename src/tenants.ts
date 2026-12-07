// Dựng trung tâm mới + quản lý đầu tiên (không có API công khai tự đăng ký: người vận hành chạy `scripts/bootstrap-tenant.ts`).
import { randomUUID } from "node:crypto";
import { hashPassword } from "./auth.ts";
import type { Db } from "./db.ts";
import { hasControlChars } from "./text.ts";

export const BOOTSTRAP_MIN_PASSWORD = 20;
export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

export class BootstrapError extends Error {}

export async function bootstrapTenant(
  db: Db,
  input: { name: string; email: string; password: string },
): Promise<{ tenant_id: string; user_id: string }> {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (name.length < 1 || name.length > 200 || hasControlChars(name))
    throw new BootstrapError("--name phải dài 1–200 ký tự");
  if (!EMAIL_RE.test(email) || email.length > 320 || hasControlChars(email))
    throw new BootstrapError("--email không hợp lệ");
  if (input.password.length < BOOTSTRAP_MIN_PASSWORD || input.password.length > 1000) {
    throw new BootstrapError(`--password phải dài ${BOOTSTRAP_MIN_PASSWORD}–1000 ký tự`);
  }
  const taken = await db.selectFrom("users").select("id").where("email", "=", email).executeTakeFirst();
  if (taken) throw new BootstrapError("email đã được dùng");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const passwordHash = await hashPassword(input.password);
  await db.transaction().execute(async (tx) => {
    await tx.insertInto("tenants").values({ id: tenantId, name }).execute();
    await tx
      .insertInto("users")
      .values({ id: userId, tenant_id: tenantId, email, password_hash: passwordHash, role: "manager" })
      .execute();
  });
  return { tenant_id: tenantId, user_id: userId };
}
