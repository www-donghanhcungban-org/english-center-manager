// Giả lập SePay cho môi trường dev (D-004): gửi webhook ĐÚNG định dạng tài liệu SePay, ký HMAC bằng SEPAY_WEBHOOK_SECRET của
// chính máy này tới API của chính dự án — không chạm SePay/ngân hàng thật. Mặc định chỉ gửi tới localhost (`--allow-remote` để
// gửi tới môi trường dev khác của dự án).
// Dùng: SEPAY_WEBHOOK_SECRET=… node scripts/sepay-sim.ts --account 0011223344 --invoice-code HP7K3M9Q2 --amount 1800000
//   [--content "…"] [--id N] [--ref FT…] [--out] [--url http://127.0.0.1:3000] [--bad-signature] [--allow-remote]
// In đúng một dòng JSON `{"status","body"}`; thoát 0 khi nhận `{"success": true}`, 1 khi không, 2 khi thiếu cấu hình/đầu vào sai.
import { randomInt } from "node:crypto";
import { parseArgs } from "node:util";
import { extractPaymentCodes } from "../src/matching.ts";
import { signWebhook } from "../src/sepay/webhook.ts";

export interface SimOptions {
  url: string;
  secret: string;
  accountNumber: string;
  amountVnd: number;
  content: string;
  id?: number;
  referenceCode?: string | null;
  transferType?: "in" | "out";
  at?: Date; // mặc định: bây giờ
  badSignature?: boolean;
  allowRemote?: boolean;
}

export class SimError extends Error {}

let lastId = 0;
// id tăng dần, không trùng trong một tiến trình và giữa các lần chạy lệnh (SePay: số nguyên, không đổi khi gửi lại).
// mili giây × 1000 + số ngẫu nhiên nhỏ: ~1,8e15 < 2^53; hai lần chạy cùng một giây vẫn khác id.
export function nextSimId(now = Date.now()): number {
  lastId = Math.max(lastId + 1, Math.floor(now) * 1000 + randomInt(1000));
  return lastId;
}

const pad = (n: number) => String(n).padStart(2, "0");

// `transactionDate` của SePay: `YYYY-MM-DD HH:mm:ss` theo giờ Việt Nam (UTC+7).
export function vnTimestamp(at: Date): string {
  const t = new Date(at.getTime() + 7 * 3600_000);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
}

export function buildPayload(o: SimOptions): Record<string, unknown> {
  const id = o.id ?? nextSimId();
  const found = extractPaymentCodes(o.content).codes[0];
  return {
    id,
    gateway: "Vietcombank",
    transactionDate: vnTimestamp(o.at ?? new Date()),
    accountNumber: o.accountNumber,
    code: found ?? null, // SePay: null khi nội dung không khớp mẫu mã thanh toán đã cấu hình
    content: o.content,
    transferType: o.transferType ?? "in",
    transferAmount: o.amountVnd,
    accumulated: 0,
    subAccount: null,
    referenceCode: o.referenceCode === undefined ? `SIM${id}` : o.referenceCode,
    description: `BankAPINotify ${o.content}`,
  };
}

function checkTarget(url: string, allowRemote: boolean): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new SimError("--url không hợp lệ");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SimError("--url phải là http(s)");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (!local && !allowRemote)
    throw new SimError("chỉ gửi tới localhost; dùng --allow-remote cho môi trường dev khác");
  return u;
}

export async function sendSepayWebhook(o: SimOptions): Promise<{ status: number; body: unknown }> {
  if (o.secret.length < 16) throw new SimError("SEPAY_WEBHOOK_SECRET phải dài ít nhất 16 ký tự");
  if (!Number.isSafeInteger(o.amountVnd) || o.amountVnd < 1)
    throw new SimError("--amount phải là số nguyên đồng dương");
  const target = checkTarget(o.url, o.allowRemote === true);
  const raw = JSON.stringify(buildPayload(o));
  const ts = Math.floor(Date.now() / 1000);
  const good = signWebhook(o.secret, ts, raw);
  const res = await fetch(new URL("/v1/webhooks/sepay", target), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sepay-timestamp": String(ts),
      "x-sepay-signature": o.badSignature ? `sha256=${"0".repeat(64)}` : good,
    },
    body: raw,
    redirect: "error",
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // giữ nguyên chuỗi
  }
  return { status: res.status, body };
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    strict: true,
    options: {
      url: { type: "string" },
      account: { type: "string" },
      amount: { type: "string" },
      content: { type: "string" },
      "invoice-code": { type: "string" },
      id: { type: "string" },
      ref: { type: "string" },
      out: { type: "boolean" },
      "bad-signature": { type: "boolean" },
      "allow-remote": { type: "boolean" },
    },
  }).values;
}

export function parseSimArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): SimOptions {
  let values: ReturnType<typeof parse>;
  try {
    values = parse(argv);
  } catch (err) {
    throw new SimError(err instanceof Error ? err.message : "tham số không hợp lệ");
  }
  const secret = env.SEPAY_WEBHOOK_SECRET;
  if (!secret) throw new SimError("thiếu SEPAY_WEBHOOK_SECRET");
  if (!values.account) throw new SimError("cần --account");
  if (!values.amount || !/^[0-9]{1,15}$/.test(values.amount))
    throw new SimError("--amount phải là số nguyên đồng dương");
  if (values.id !== undefined && !/^[0-9]{1,15}$/.test(values.id))
    throw new SimError("--id phải là số nguyên dương");
  const code = values["invoice-code"];
  const content = values.content ?? (code ? `CHUYEN TIEN ${code} SIMULATOR` : "");
  return {
    url: values.url ?? "http://127.0.0.1:3000",
    secret,
    accountNumber: values.account,
    amountVnd: Number(values.amount),
    content,
    ...(values.id !== undefined ? { id: Number(values.id) } : {}),
    ...(values.ref !== undefined ? { referenceCode: values.ref } : {}),
    transferType: values.out ? "out" : "in",
    badSignature: values["bad-signature"] === true,
    allowRemote: values["allow-remote"] === true,
  };
}

if (import.meta.main) {
  try {
    const r = await sendSepayWebhook(parseSimArgs(process.argv.slice(2)));
    console.log(JSON.stringify(r));
    const ok = r.status === 200 && (r.body as { success?: unknown })?.success === true;
    process.exitCode = ok ? 0 : 1;
  } catch (err) {
    if (err instanceof SimError) {
      console.error(err.message);
      process.exitCode = 2;
    } else if (err instanceof TypeError) {
      console.error(`không gửi được: ${err.cause instanceof Error ? err.cause.message : err.message}`); // fetch: không kết nối được
      process.exitCode = 2;
    } else {
      throw err;
    }
  }
}
