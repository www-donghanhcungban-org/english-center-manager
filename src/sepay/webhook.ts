// Webhook SePay (F-004; SPEC S-005/S-006; D-009). Thứ tự bắt buộc: header → (đọc thân, giới hạn 64 KiB) → HMAC-SHA256 trên
// RAW body đúng byte `{timestamp}.{raw_body}`, so sánh hằng thời gian → tra tenant theo số tài khoản → LƯU BỀN bản thô → mới trả
// HTTP 200 `{"success": true}`. Lỗi DB ở bước lưu → 500 (SePay gửi lại). Trùng id giao dịch vẫn trả thành công, không xử lý lại.
// Không đọc Authorization/Bearer: máy gọi là SePay, không phải người dùng.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { sql } from "kysely";
import { contentHasCode } from "../bank-accounts-api.ts";
import { type Db, withTenant } from "../db.ts";
import { HttpError, MAX_BODY } from "../http.ts";
import { matchPending, matchTransaction } from "../matching.ts";

export const MAX_SKEW_SECONDS = 300;
export const MIN_SECRET_LENGTH = 16;
const SWEEP_LIMIT = 20;
export const SUCCESS_BODY = { success: true } as const;

// `X-SePay-Signature` = `sha256=` + hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`)).
export function signWebhook(secret: string, timestamp: string | number, rawBody: Buffer | string): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return `sha256=${mac}`;
}

export function secretFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const s = env.SEPAY_WEBHOOK_SECRET;
  if (s === undefined || s === "") return undefined;
  if (s.length < MIN_SECRET_LENGTH) {
    throw new Error(`SEPAY_WEBHOOK_SECRET phải dài ít nhất ${MIN_SECRET_LENGTH} ký tự`);
  }
  return s;
}

function verify(secret: string, req: IncomingMessage, raw: Buffer, nowMs: number): boolean {
  const ts = req.headers["x-sepay-timestamp"];
  const sig = req.headers["x-sepay-signature"];
  if (typeof ts !== "string" || typeof sig !== "string") return false;
  if (!/^[0-9]{1,12}$/.test(ts)) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > MAX_SKEW_SECONDS) return false;
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(sig);
  if (!m?.[1]) return false;
  const want = Buffer.from(signWebhook(secret, ts, raw).slice(7), "hex");
  return timingSafeEqual(want, Buffer.from(m[1], "hex"));
}

async function readRaw(req: IncomingMessage): Promise<Buffer> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY) throw new HttpError(413, "payload_too_large");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "payload_too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export interface ParsedTx {
  id: string;
  accountNumber: string;
  direction: "in" | "out";
  amountVnd: number;
  content: string;
  referenceCode: string | null;
  occurredAt: Date;
}

// `transactionDate` dạng `YYYY-MM-DD HH:mm:ss` theo giờ Việt Nam (UTC+7, không có múi giờ trong chuỗi) → UTC.
export function parseVnTime(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t);
  if (
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h ||
    back.getUTCMinutes() !== mi ||
    back.getUTCSeconds() !== s ||
    y < 2000
  )
    return null;
  return new Date(t - 7 * 3600_000);
}

const hasNul = (v: unknown): boolean => typeof v === "string" && v.includes("\u0000");

export function parsePayload(obj: Record<string, unknown>): ParsedTx | null {
  const { id, accountNumber, transferType, transferAmount, content, referenceCode } = obj;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return null;
  if (typeof accountNumber !== "string" || accountNumber.length < 1 || accountNumber.length > 64) return null;
  if (transferType !== "in" && transferType !== "out") return null;
  if (typeof transferAmount !== "number" || !Number.isSafeInteger(transferAmount) || transferAmount < 1)
    return null;
  if (content !== undefined && content !== null && typeof content !== "string") return null;
  if (referenceCode !== undefined && referenceCode !== null && typeof referenceCode !== "string") return null;
  if (hasNul(content) || hasNul(referenceCode) || hasNul(accountNumber)) return null;
  const at = parseVnTime(obj.transactionDate);
  if (!at) return null;
  return {
    id: String(id),
    accountNumber,
    direction: transferType,
    amountVnd: transferAmount,
    content: content ?? "",
    referenceCode: referenceCode ? referenceCode : null,
    occurredAt: at,
  };
}

// Gắn số tài khoản với trung tâm (tra bằng `db` thường như `users`: bảng không có RLS, app_rw không có quyền).
// Dùng cho seed/test và kịch bản vận hành tin cậy (không qua HTTP công khai) — đã coi là xác minh ngay (`verified_at`
// = lúc gọi): hàm này không phải đường mà một trung tâm tự khai số của mình được, nên không áp hàng rào AUD-SEC-001.
export async function registerBankAccount(
  db: Db,
  tenantId: string,
  accountNumber: string,
  details: { bankBin?: string; gateway?: string } = {},
): Promise<void> {
  await db
    .insertInto("bank_accounts")
    .values({
      tenant_id: tenantId,
      account_number: accountNumber,
      bank_bin: details.bankBin ?? null,
      gateway: details.gateway ?? null,
      verification_code: randomBytes(8).toString("hex"),
      verified_at: new Date(),
    })
    .onConflict((oc) => oc.columns(["provider", "account_number"]).doNothing())
    .execute();
  const row = await db
    .selectFrom("bank_accounts")
    .select("tenant_id")
    .where("provider", "=", "sepay")
    .where("account_number", "=", accountNumber)
    .executeTakeFirstOrThrow();
  if (row.tenant_id !== tenantId) throw new Error("số tài khoản đã thuộc trung tâm khác");
}

// Bản thô lưu dạng text; NUL không lưu được trong Postgres text → thay bằng U+FFFD (chữ ký đã kiểm trên byte gốc).
const toText = (raw: Buffer): string => raw.toString("utf8").replaceAll("\u0000", "�");

export interface WebhookOptions {
  secret: string | undefined;
  now: () => Date;
}

export async function handleSepayWebhook(
  db: Db,
  req: IncomingMessage,
  opts: WebhookOptions,
): Promise<[number, unknown]> {
  if (!opts.secret) throw new HttpError(503, "not_configured"); // đóng an toàn: không có secret thì không nhận gì
  if (
    typeof req.headers["x-sepay-signature"] !== "string" ||
    typeof req.headers["x-sepay-timestamp"] !== "string"
  ) {
    throw new HttpError(401, "unauthorized");
  }
  const raw = await readRaw(req);
  if (!verify(opts.secret, req, raw, opts.now().getTime())) throw new HttpError(401, "unauthorized");

  let obj: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(raw.toString("utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) obj = v as Record<string, unknown>;
  } catch {
    // rơi xuống invalid_payload
  }
  const acct = obj && typeof obj.accountNumber === "string" ? obj.accountNumber : "";
  if (acct.includes("\u0000")) throw new HttpError(400, "invalid_payload"); // Postgres không nhận NUL trong tham số
  const parsed = obj ? parsePayload(obj) : null;
  const candidate = acct
    ? await db
        .selectFrom("bank_accounts")
        .select(["id", "tenant_id", "verification_code", "verified_at"])
        .where("provider", "=", "sepay")
        .where("account_number", "=", acct.slice(0, 64))
        .executeTakeFirst()
    : undefined;
  // Chưa xác minh (AUD-SEC-001, D-026): chỉ định tuyến khi nội dung giao dịch chứa đúng verification_code — coi như
  // chưa biết số này thuộc trung tâm nào nếu không khớp, GIỐNG HỆT nhánh "không có chủ" bên dưới (không lộ ai đang
  // giữ số, không ghi gì vào dữ liệu trung tâm đó).
  const verifiedNow =
    candidate &&
    candidate.verified_at === null &&
    parsed &&
    contentHasCode(parsed.content, candidate.verification_code);
  const owner =
    candidate && (candidate.verified_at !== null || verifiedNow)
      ? { tenant_id: candidate.tenant_id, id: candidate.id }
      : undefined;
  if (!owner) {
    // Hợp đồng §3: thân hợp lệ nhưng số tài khoản không thuộc trung tâm nào → vẫn 200 `{success:true}` (SePay không gửi lại),
    // không ghi gì vào dữ liệu trung tâm nào; chỉ ghi log vận hành. Thân hỏng/thiếu số tài khoản → 400 (§8.5).
    if (!obj || typeof obj.accountNumber !== "string" || acct === "")
      throw new HttpError(400, "invalid_payload");
    process.stderr.write(
      `${JSON.stringify({ level: "warn", event: "webhook_unknown_account", account_length: acct.length })}\n`,
    );
    return [200, { success: true }];
  }

  if (verifiedNow) {
    // `bank_accounts` không GRANT cho app_rw (như `users`) — phải dùng `db` thường, KHÔNG phải `tx` của withTenant.
    // Không atomic với phần ghi bank_transactions bên dưới; lệch nhau vô hại nhất: webhook này ghi nhận được
    // nhưng verified_at chưa kịp lưu trước khi tiến trình chết giữa chừng — lần webhook kế tiếp thử lại được.
    await db
      .updateTable("bank_accounts")
      .set({ verified_at: opts.now() })
      .where("id", "=", owner.id)
      .execute();
  }
  const text = toText(raw);
  const sha = createHash("sha256").update(raw).digest("hex");
  const bankTxId = await withTenant(db, owner.tenant_id, async (tx) => {
    if (parsed) {
      const ins = await sql<{ id: string }>`
        INSERT INTO bank_transactions (provider_tx_id, reference_code, account_number, direction, amount_vnd, content,
                                       occurred_at, raw_body, body_sha256, match_status)
        VALUES (${parsed.id}, ${parsed.referenceCode}, ${parsed.accountNumber}, ${parsed.direction}, ${parsed.amountVnd},
                ${parsed.content}, ${parsed.occurredAt.toISOString()}::timestamptz, ${text}, ${sha},
                ${parsed.direction === "in" ? "pending" : "ignored"})
        ON CONFLICT (tenant_id, provider, provider_tx_id) DO NOTHING
        RETURNING id`.execute(tx);
      if (ins.rows[0]) return ins.rows[0].id;
      // Gửi lại: dòng đã có (có thể còn `pending` nếu lần khớp trước bị lỗi) — thử khớp lại, bộ khớp tự bỏ qua nếu đã xử lý.
      const prior = await tx
        .selectFrom("bank_transactions")
        .select("id")
        .where("provider", "=", "sepay")
        .where("provider_tx_id", "=", parsed.id)
        .executeTakeFirstOrThrow();
      return prior.id;
    }
    await sql`
      INSERT INTO bank_transactions (account_number, raw_body, body_sha256, match_status)
      VALUES (${acct.slice(0, 64)}, ${text}, ${sha}, 'invalid')
      ON CONFLICT (tenant_id, body_sha256) WHERE provider_tx_id IS NULL DO NOTHING`.execute(tx);
    return null;
  });
  // Bản thô đã lưu bền. Khớp là bước sau: lỗi ở đây KHÔNG làm webhook thất bại. Giao dịch còn `pending` được quét lại ngay
  // ở lần webhook kế tiếp của trung tâm (và bởi job đối soát, T-015) — không để giao dịch kẹt `pending` vô hạn.
  try {
    if (bankTxId) await matchTransaction(db, owner.tenant_id, bankTxId);
    await matchPending(db, owner.tenant_id, SWEEP_LIMIT);
  } catch (err) {
    console.error("khớp giao dịch thất bại, để lại pending:", err instanceof Error ? err.message : "lỗi");
  }
  if (!parsed) throw new HttpError(400, "invalid_payload"); // đã lưu bản thô để điều tra
  return [200, SUCCESS_BODY];
}
