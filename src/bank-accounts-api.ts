// Tài khoản ngân hàng nhận tiền của trung tâm (hợp đồng §3; F-004, F-011). `bank_accounts` không có RLS (webhook tra theo số tài khoản
// TRƯỚC khi biết trung tâm), nên mọi truy vấn ở đây dùng kết nối thường và luôn kèm `tenant_id` của người gọi.
//
// Xác minh quyền sở hữu (AUD-SEC-001, D-026): tài khoản mới ở trạng thái chờ xác minh. Khai số trước không còn đủ
// để nhận giao dịch của số đó — phải có một giao dịch thật qua webhook đã ký, nội dung chứa `verification_code`
// (xem src/sepay/webhook.ts). Người khai cần tự chuyển khoản thật (hoặc nhờ phụ huynh/ai đó) vào đúng số đã khai,
// ghi mã này trong nội dung, để chứng minh họ kiểm soát số tài khoản đó.
import { randomInt } from "node:crypto";
import { requireRole } from "./authz.ts";
import { type Db, UUID_RE } from "./db.ts";
import { type AuthedHandler, HttpError, readJson } from "./http.ts";
import { hasControlChars } from "./text.ts";

const MAX_ACCOUNTS = 10;
const invalid = () => new HttpError(422, "invalid_input");
const notFound = () => new HttpError(404, "not_found");

const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32, bỏ I L O U — gõ tay ít nhầm
export function generateVerificationCode(): string {
  let body = "";
  for (let i = 0; i < 8; i++) body += CODE_ALPHABET[randomInt(32)];
  return `XM-${body}`;
}

// Khớp nội dung chuyển khoản thật với mã: bỏ khoảng trắng/gạch ngang, không phân biệt hoa thường (ngân hàng
// thường viết hoa và bỏ dấu khi hiện nội dung chuyển khoản).
export function contentHasCode(content: string, code: string): boolean {
  const norm = (s: string) => s.toUpperCase().replace(/[\s-]+/g, "");
  return norm(content).includes(norm(code));
}

export interface BankAccount {
  id: string;
  account_number: string;
  gateway: string | null;
  bank_bin: string | null;
  verified: boolean;
  verification_code: string | null; // chỉ trả khi chưa xác minh — không còn cần sau khi đã xác minh
}

export async function listBankAccounts(db: Db, tenantId: string): Promise<BankAccount[]> {
  const rows = await db
    .selectFrom("bank_accounts")
    .select(["id", "account_number", "gateway", "bank_bin", "verification_code", "verified_at"])
    .where("tenant_id", "=", tenantId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  return rows.map((r) => ({
    id: r.id,
    account_number: r.account_number,
    gateway: r.gateway,
    bank_bin: r.bank_bin,
    verified: r.verified_at !== null,
    verification_code: r.verified_at !== null ? null : r.verification_code,
  }));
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
  const code = generateVerificationCode();
  try {
    const row = await db
      .insertInto("bank_accounts")
      .values({
        tenant_id: who.tenantId,
        account_number: number,
        gateway: gateway === null ? null : (gateway as string).trim(),
        bank_bin: bin as string | null,
        verification_code: code,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return [
      201,
      {
        id: row.id,
        verified: false,
        verification_code: code,
        verify_hint:
          "Chuyển khoản thật vào đúng số tài khoản này, nội dung có chứa mã trên — giao dịch đó sẽ tự xác minh và được ghi nhận.",
      },
    ];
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

// Thu hồi: gỡ số khai nhầm/chưa xác minh (hoặc không dùng nữa) để trung tâm đúng chủ khai lại được — trước đây
// không có đường nào gỡ (AUD-SEC-001). Không chặn xoá tài khoản đã xác minh: người vận hành có thể đổi số, trách
// nhiệm đối soát giao dịch cũ đã ghi vẫn còn nguyên (bank_transactions không tham chiếu khoá ngoại tới bank_accounts).
const deleteBankAccount: AuthedHandler = async ({ db }, _req, who, id) => {
  requireRole(who, "manager");
  if (!UUID_RE.test(id)) throw notFound();
  const r = await db
    .deleteFrom("bank_accounts")
    .where("id", "=", id)
    .where("tenant_id", "=", who.tenantId)
    .returning("id")
    .executeTakeFirst();
  if (!r) throw notFound();
  return [200, { id: r.id }];
};

export function bankAccountsRoute(method: string, path: string): [AuthedHandler, string] | null {
  if (path === "/v1/bank-accounts") {
    if (method === "POST") return [postBankAccount, ""];
    if (method === "GET") return [getBankAccounts, ""];
    return null;
  }
  const m = /^\/v1\/bank-accounts\/([^/]+)$/.exec(path);
  if (m && method === "DELETE") return [deleteBankAccount, m[1] as string];
  return null;
}
