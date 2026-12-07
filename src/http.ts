// Phần dùng chung của lớp HTTP: lỗi có mã, đọc JSON giới hạn kích thước, xác thực Bearer.
import type { IncomingMessage } from "node:http";
import { authenticate, type Principal } from "./auth.ts";
import type { Db } from "./db.ts";

// Handler đã xác thực: máy chủ gọi `principal()` trước rồi đưa `who` vào.
export interface ApiCtx {
  db: Db;
  today: () => string; // YYYY-MM-DD theo giờ Việt Nam
}
export type ApiResult = [number, unknown];
export type AuthedHandler = (
  ctx: ApiCtx,
  req: IncomingMessage,
  who: Principal,
  id: string,
) => Promise<ApiResult>;

export const MAX_BODY = 64 * 1024;

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;
  constructor(status: number, code: string, headers: Record<string, string> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export async function readJson(req: IncomingMessage, maxBody = MAX_BODY): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBody) {
      throw new HttpError(413, "body_too_large");
    }
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // rơi xuống lỗi chung
  }
  throw new HttpError(400, "invalid_json");
}

export async function principal(db: Db, req: IncomingMessage): Promise<Principal> {
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const who = token ? await authenticate(db, token) : null;
  if (!who) {
    throw new HttpError(401, "unauthorized");
  }
  return who;
}
