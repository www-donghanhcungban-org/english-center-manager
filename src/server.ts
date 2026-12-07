// API HTTP tối giản (node:http, không framework). Hợp đồng: contract/openapi.json — test/contract.test.ts kiểm cả hai
// chiều (không đổi không tương thích so với contract/baseline.json; phản hồi thật có đủ trường bắt buộc).
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { serveAppUi } from "./app-ui.ts";
import { attendanceRoute } from "./attendance-api.ts";
import { createUser, login, ROLES } from "./auth.ts";
import { Forbidden, requireRole } from "./authz.ts";
import { bankAccountsRoute } from "./bank-accounts-api.ts";
import { billingRoute } from "./billing-api.ts";
import { catalogRoute } from "./catalog-api.ts";
import { createDb, type Db, withTenant } from "./db.ts";
import { exceptionsRoute } from "./exceptions-api.ts";
import { HttpError, principal, readJson } from "./http.ts";
import { serveNotesUi } from "./notes-ui.ts";
import { parentRoute } from "./parent-api.ts";
import { payrollRoute } from "./payroll-api.ts";
import { reconciliationRoute } from "./reconciliation-api.ts";
import { handleSepayWebhook, secretFromEnv } from "./sepay/webhook.ts";
import { EMAIL_RE } from "./tenants.ts";
import { hasControlChars } from "./text.ts";
import { timesheetRoute } from "./timesheet-api.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Số `POST /v1/login` chạy scrypt cùng lúc (mỗi lần ~128 MiB + ~0,3 s trên threadpool libuv dùng chung với DNS/fs):
// đầy → 503 `busy` + `retry-after`, không xếp hàng vô hạn (AUD-SEC-532). Ghi đè: env LOGIN_CONCURRENCY.
export const DEFAULT_LOGIN_CONCURRENCY = 2;
const RETRY_AFTER_S = "1";

// Semaphore không chờ: `tryAcquire` trả false khi đầy (người gọi trả 503 ngay), `release` gọi đúng một lần mỗi lần lấy.
export class Slots {
  readonly limit: number;
  #used = 0;
  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error("số chỗ phải là số nguyên ≥ 1");
    }
    this.limit = limit;
  }
  get used(): number {
    return this.#used;
  }
  tryAcquire(): boolean {
    if (this.#used >= this.limit) return false;
    this.#used += 1;
    return true;
  }
  release(): void {
    if (this.#used < 1) throw new Error("release nhiều hơn acquire");
    this.#used -= 1;
  }
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...headers,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(data);
}

function text(body: Record<string, unknown>, key: string, max: number): string {
  const v = body[key];
  if (typeof v !== "string" || v.length < 1 || v.length > max) {
    throw new HttpError(422, `invalid_${key}`);
  }
  return v;
}

interface Ctx {
  db: Db;
  loginSlots: Slots;
}

type Handler = (ctx: Ctx, req: IncomingMessage, id: string) => Promise<[number, unknown]>;

const postLogin: Handler = async ({ db, loginSlots }, req) => {
  // Đọc + kiểm body trước khi giữ chỗ: client gửi chậm không chiếm chỗ của scrypt.
  const body = await readJson(req);
  const email = text(body, "email", 320);
  const password = text(body, "password", 1000);
  if (!loginSlots.tryAcquire()) {
    throw new HttpError(503, "busy", { "retry-after": RETRY_AFTER_S });
  }
  let token: string | null;
  try {
    token = await login(db, email, password);
  } finally {
    loginSlots.release();
  }
  if (!token) {
    throw new HttpError(401, "invalid_credentials");
  }
  return [200, { token }];
};

const MIN_USER_PASSWORD = 12;

const postUser: Handler = async ({ db }, req) => {
  const who = await principal(db, req);
  requireRole(who, "manager");
  const body = await readJson(req);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const role = ROLES.find((r) => r === body.role);
  if (
    !EMAIL_RE.test(email) ||
    hasControlChars(email) ||
    email.length > 320 ||
    password.length < MIN_USER_PASSWORD ||
    password.length > 1000 ||
    !role
  ) {
    throw new HttpError(422, "invalid_input");
  }
  const taken = await db.selectFrom("users").select("id").where("email", "=", email).executeTakeFirst();
  if (taken) throw new HttpError(409, "email_taken");
  const id = await createUser(db, who.tenantId, email, password, role);
  return [201, { id }];
};

const listNotes: Handler = async ({ db }, req) => {
  const who = await principal(db, req);
  const notes = await withTenant(db, who.tenantId, (tx) =>
    tx
      .selectFrom("notes")
      .select(["id", "body", "created_at"])
      .orderBy("created_at", "desc")
      .limit(100)
      .execute(),
  );
  return [200, { notes }];
};

const createNote: Handler = async ({ db }, req) => {
  const who = await principal(db, req);
  const body = text(await readJson(req), "body", 10000);
  const note = await withTenant(db, who.tenantId, (tx) =>
    tx
      .insertInto("notes")
      .values({ body, created_by: who.userId })
      .returning(["id", "body", "created_at"])
      .executeTakeFirstOrThrow(),
  );
  return [201, note];
};

const getNote: Handler = async ({ db }, req, id) => {
  const who = await principal(db, req);
  const note = UUID_RE.test(id)
    ? await withTenant(db, who.tenantId, (tx) =>
        tx.selectFrom("notes").select(["id", "body", "created_at"]).where("id", "=", id).executeTakeFirst(),
      )
    : undefined;
  if (!note) {
    throw new HttpError(404, "not_found"); // tenant khác cũng là 404: không lộ id có tồn tại
  }
  return [200, note];
};

function route(method: string, path: string): [Handler, string] | null {
  if (method === "POST" && path === "/v1/login") return [postLogin, ""];
  if (method === "POST" && path === "/v1/users") return [postUser, ""];
  if (method === "GET" && path === "/v1/notes") return [listNotes, ""];
  if (method === "POST" && path === "/v1/notes") return [createNote, ""];
  const m = /^\/v1\/notes\/([^/]+)$/.exec(path);
  if (method === "GET" && m?.[1]) return [getNote, m[1]];
  return null;
}

function parsePath(url: string | undefined): string {
  try {
    return new URL(url ?? "/", "http://localhost").pathname;
  } catch {
    throw new HttpError(400, "invalid_url");
  }
}

export function loginConcurrencyFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LOGIN_CONCURRENCY;
  if (raw === undefined || raw === "") return DEFAULT_LOGIN_CONCURRENCY;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error("LOGIN_CONCURRENCY phải là số nguyên ≥ 1");
  }
  return Number(raw);
}

export interface AppOptions {
  now?: () => Date; // đồng hồ (test); mặc định giờ hệ thống
  loginConcurrency?: number;
  buildDigest?: string;
  liveAssets?: boolean;
  sepaySecret?: string; // bí mật HMAC webhook SePay; mặc định env SEPAY_WEBHOOK_SECRET; không có → endpoint trả 503
}

export function createApp(db: Db, opts: AppOptions = {}): Server {
  const now = opts.now ?? (() => new Date());
  // Ngày theo giờ Việt Nam (UTC+7, không có giờ mùa hè) — ngày sinh/ngày học/ngày hiệu lực của phân quyền tính theo ngày này.
  const today = () => new Date(now().getTime() + 7 * 3600_000).toISOString().slice(0, 10);
  const sepaySecret = opts.sepaySecret ?? secretFromEnv();
  const ctx: Ctx = { db, loginSlots: new Slots(opts.loginConcurrency ?? loginConcurrencyFromEnv()) };
  return createServer(async (req, res) => {
    // Mọi bước, kể cả parse URL, nằm trong try: llhttp nhận request-target mà WHATWG URL không parse được
    // (`GET http://[::1 HTTP/1.1`) — lỗi lọt ra ngoài handler async là unhandled rejection, Node thoát.
    try {
      const path = parsePath(req.url);
      if (serveAppUi(req.method, path, res, opts.liveAssets)) return;
      if (serveNotesUi(req.method, path, res, opts.liveAssets)) return;
      if (req.method === "GET" && path === "/healthz") {
        send(res, 200, { status: "ok", ...(opts.buildDigest ? { digest: opts.buildDigest } : {}) });
        return;
      }
      if (req.method === "POST" && path === "/v1/webhooks/sepay") {
        const [status, body] = await handleSepayWebhook(db, req, { secret: sepaySecret, now });
        send(res, status, body);
        return;
      }
      const catalog =
        catalogRoute(req.method ?? "", path) ??
        billingRoute(req.method ?? "", path) ??
        exceptionsRoute(req.method ?? "", path) ??
        reconciliationRoute(req.method ?? "", path) ??
        attendanceRoute(req.method ?? "", path) ??
        bankAccountsRoute(req.method ?? "", path) ??
        parentRoute(req.method ?? "", path) ??
        timesheetRoute(req.method ?? "", path) ??
        payrollRoute(req.method ?? "", path);
      if (catalog) {
        const who = await principal(db, req);
        const [status, body] = await catalog[0]({ db, today }, req, who, catalog[1]);
        send(res, status, body);
        return;
      }
      const found = route(req.method ?? "", path);
      if (!found) {
        throw new HttpError(404, "not_found");
      }
      const [status, body] = await found[0](ctx, req, found[1]);
      send(res, status, body);
    } catch (err) {
      if (err instanceof HttpError) {
        send(res, err.status, { error: err.code }, err.headers);
      } else if (err instanceof Forbidden) {
        send(res, 403, { error: "forbidden" });
      } else {
        console.error(err);
        send(res, 500, { error: "internal" });
      }
    }
  });
}

// Điểm vào cho nền tảng serverless (Vercel nạp file này như module nên `import.meta.main` sai và không có gì lắng nghe):
// export mặc định là hàm (req, res). Ứng dụng dựng lười ở lần gọi đầu và tái dùng khi môi trường còn ấm; pool nhỏ vì mỗi
// instance giữ kết nối riêng (đặt DB_POOL_MAX nếu dùng bộ gộp kết nối ở phía DB). Thiếu DATABASE_URL → 503 rõ ràng,
// không sập hàm. Migration không chạy ở đây: chạy `pnpm migrate` với DATABASE_URL trước khi dùng.
let serverless: Server | undefined;
export default function handler(req: IncomingMessage, res: ServerResponse): void {
  const url = process.env.DATABASE_URL;
  if (!url) {
    send(res, 503, { error: "database_not_configured" });
    return;
  }
  const max = Number(process.env.DB_POOL_MAX ?? 3);
  serverless ??= createApp(createDb(url, Number.isSafeInteger(max) && max >= 1 ? max : 3));
  serverless.emit("request", req, res);
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("thiếu DATABASE_URL");
    process.exit(2);
  }
  const port = Number(process.env.PORT ?? 3000);
  const opts: AppOptions = {};
  if (process.env.XT_PREVIEW_BUILD === "1") {
    opts.buildDigest = readFileSync(new URL("../.build-digest", import.meta.url), "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(opts.buildDigest)) throw new Error("Digest bản dev không hợp lệ");
  }
  createApp(createDb(url), opts).listen(port, () => console.log(`nghe :${port}`));
}
