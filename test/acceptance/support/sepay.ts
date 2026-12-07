// Dựng và ký webhook SePay đúng như API-CONTRACT-thu-hoc-phi.md §5.
import { createHmac } from "node:crypto";
import type { App, Res } from "./harness.ts";

let idCounter = 500_000;
let refCounter = 1000;
let markerCounter = 1;

/** id giao dịch SePay duy nhất trong một file test. */
export const nextTxId = (): number => idCounter++;
/** referenceCode duy nhất trong một file test (không dạng mã HP). */
export const nextRef = (): string => `FTX${refCounter++}Q`;
/** Dấu nhận diện giao dịch trong `content` (không giống mã thanh toán). */
export const nextMarker = (): string => `mk${markerCounter++}z`;

export interface SepayTx {
  id: number;
  gateway: string;
  transactionDate: string;
  accountNumber: string;
  code: string | null;
  content: string;
  transferType: "in" | "out";
  transferAmount: number;
  accumulated: number;
  subAccount: string | null;
  referenceCode: string;
  description: string;
}

export const DEFAULT_TX_DATE = "2027-01-05 10:15:00";

export function buildPayload(accountNumber: string, tx: Partial<SepayTx> = {}): SepayTx {
  const content = tx.content ?? "";
  return {
    id: tx.id ?? nextTxId(),
    gateway: tx.gateway ?? "MBBank",
    transactionDate: tx.transactionDate ?? DEFAULT_TX_DATE,
    accountNumber: tx.accountNumber ?? accountNumber,
    code: tx.code === undefined ? null : tx.code,
    content,
    transferType: tx.transferType ?? "in",
    transferAmount: tx.transferAmount ?? 0,
    accumulated: tx.accumulated ?? 0,
    subAccount: tx.subAccount === undefined ? null : tx.subAccount,
    referenceCode: tx.referenceCode ?? nextRef(),
    description: tx.description ?? content,
  };
}

export function signBody(secret: string, timestamp: number | string, body: string): string {
  const mac = createHmac("sha256", secret);
  mac.update(Buffer.from(`${timestamp}.`, "utf8"));
  mac.update(Buffer.from(body, "utf8"));
  return `sha256=${mac.digest("hex")}`;
}

export interface WebhookSend {
  /** Thân sẽ được JSON.stringify nếu không có rawBody. */
  payload?: object;
  /** Thân gửi đi đúng từng byte. */
  rawBody?: string;
  /** Chuỗi dùng để ký (mặc định = thân gửi đi). */
  signedBody?: string;
  timestamp?: number | string;
  signature?: string;
  omitTimestamp?: boolean;
  omitSignature?: boolean;
  secret?: string;
}

export function sendWebhook(app: App, options: WebhookSend): Promise<Res> {
  const raw = options.rawBody ?? JSON.stringify(options.payload);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const signed = options.signedBody ?? raw;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (!options.omitTimestamp) headers["X-SePay-Timestamp"] = String(timestamp);
  if (!options.omitSignature) {
    headers["X-SePay-Signature"] =
      options.signature ?? signBody(options.secret ?? app.secret, timestamp, signed);
  }
  return app.http("POST", "/v1/webhooks/sepay", { rawBody: raw, headers });
}
