// Tài khoản ngân hàng nhận tiền của trung tâm (hợp đồng §3; F-004, F-011). `bank_accounts` không có RLS (webhook tra theo số tài khoản
// TRƯỚC khi biết trung tâm), nên mọi truy vấn ở đây dùng kết nối thường và luôn kèm `tenant_id` của người gọi.
import { requireRole } from "./authz.ts";
import type { Db } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";
import { hasControlChars } from "./text.ts";

const MAX_ACCOUNTS = 10;
const invalid = () => new HttpError(422, "invalid_input");

export interface BankAccount {
  id: string;
  account_number: string;
  gateway: string | null;
  bank_bin: string | null;
}

export async function listBankAccounts(db: Db, tenantId: string): Promise<BankAccount[]> {
  return db
    .selectFrom("bank_accounts")
    .select(["id", "account_number", "gateway", "bank_bin"])
    .where("tenant_id", "=", tenantId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
}

const postBankAccount: AuthedHandler = async ({ db }, req, who) => {
  requireRole(who, "manager");
  const body = await readJson(req);
  const number = typeof body.account_number === "string" ? body.account_number.trim() : "";
  if (!/^[0-9A-Za-z]{1,64}$/.test(number)) throw invalid();
  const gateway = body.gateway === undefined || body.gateway === null ? null : body.gateway;
  if (
    gateway !== null &&
    (typeof gateway !== "string" ||
      gateway.trim().length < 1 ||
      gateway.length > 64 ||
      hasControlChars(gateway))
  ) {
    throw invalid();
  }
  const bin = body.bank_bin === undefined || body.bank_bin === null ? null : body.bank_bin;
  if (bin !== null && (typeof bin !== "string" || !/^\d{6}$/.test(bin))) throw invalid();
  if ((await listBankAccounts(db, who.tenantId)).length >= MAX_ACCOUNTS) throw new HttpError(409, "conflict");
  try {
    const row = await db
      .insertInto("bank_accounts")
      .values({
        tenant_id: who.tenantId,
        account_number: number,
        gateway: gateway === null ? null : (gateway as string).trim(),
        bank_bin: bin as string | null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return [201, { id: row.id }];
  } catch (err) {
    // Số đã thuộc trung tâm này hoặc trung tâm khác: cùng một câu trả lời, không lộ ai đang giữ số.
    if ((err as { code?: string }).code === "23505") throw new HttpError(409, "conflict");
    throw err;
  }
};

const getBankAccounts: AuthedHandler = async ({ db }, _req, who) => {
  requireRole(who, "manager", "accountant");
  return [200, { items: await listBankAccounts(db, who.tenantId) }];
};

export function bankAccountsRoute(method: string, path: string): [AuthedHandler, string] | null {
  if (path !== "/v1/bank-accounts") return null;
  if (method === "POST") return [postBankAccount, ""];
  if (method === "GET") return [getBankAccounts, ""];
  return null;
}
