// Harness nghiệm thu: tạo database mới, migrate, bootstrap trung tâm, chạy server, dọn dẹp.
// Chỉ dùng HTTP + các lệnh khởi động ở API-CONTRACT-thu-hoc-phi.md §1. Không import mã src/.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { Json } from "./util.ts";

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export interface Res {
  status: number;
  headers: Headers;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: Json;
  ms: number;
}

export interface HttpOptions {
  token?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function runNode(args: string[], env: NodeJS.ProcessEnv, timeoutMs = 90_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: PROJECT_ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Lệnh node ${args.join(" ")} quá ${timeoutMs} ms`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Chọn cổng trống: mở rồi đóng một server tạm trên cổng 0. */
export function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("Không lấy được cổng tạm"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

export class App {
  baseUrl = "";
  secret = `acc-secret-${randomBytes(12).toString("hex")}`;
  databaseUrl = "";
  dbName = "";
  private adminUrl = "";
  private child: ChildProcess | null = null;
  private exited: Promise<void> | null = null;
  private logs = "";

  /** Gọi HTTP tới server đang chạy. */
  async http(method: string, pathname: string, options: HttpOptions = {}): Promise<Res> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    let body: string | undefined;
    if (options.rawBody !== undefined) {
      body = options.rawBody;
    } else if (options.body !== undefined) {
      body = JSON.stringify(options.body);
    }
    if (body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
    if (options.token !== undefined) headers.Authorization = `Bearer ${options.token}`;
    const started = Date.now();
    const response = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, headers: response.headers, text, json, ms: Date.now() - started };
  }

  /**
   * Đánh dấu tài khoản ngân hàng đã xác minh thẳng trong DB (fixture, không qua webhook thật —
   * AUD-SEC-001/D-026): các kịch bản nghiệm thu khác không kiểm tra luồng xác minh, chỉ cần tài khoản
   * đã sẵn sàng định tuyến webhook như trước khi có tính năng này.
   */
  async markBankAccountVerified(accountNumber: string): Promise<void> {
    const client = new pg.Client({ connectionString: this.databaseUrl });
    await client.connect();
    try {
      // verification_code là NOT NULL (migration 0019) — API chỉ ẩn nó khi verified_at khác null, không xoá cột.
      await client.query("UPDATE bank_accounts SET verified_at = now() WHERE account_number = $1", [
        accountNumber,
      ]);
    } finally {
      await client.end();
    }
  }

  async login(email: string, password: string): Promise<string> {
    const res = await this.http("POST", "/v1/login", { body: { email, password } });
    if (res.status !== 200 || typeof res.json?.token !== "string") {
      throw new Error(`Đăng nhập ${email} thất bại: ${res.status} ${res.text}`);
    }
    return res.json.token as string;
  }

  /** Chạy `node scripts/bootstrap-tenant.ts` (§1) và đọc dòng JSON cuối. */
  async bootstrapTenant(
    name: string,
    email: string,
    password: string,
  ): Promise<{ tenant_id: string; user_id: string }> {
    const result = await runNode(
      ["scripts/bootstrap-tenant.ts", "--name", name, "--email", email, "--password", password],
      { DATABASE_URL: this.databaseUrl },
    );
    if (result.code !== 0) {
      throw new Error(
        `bootstrap-tenant thoát ${result.code}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
      );
    }
    const lines = result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const parsed = JSON.parse(lines[lines.length - 1] ?? "") as { tenant_id?: string; user_id?: string };
    if (typeof parsed.tenant_id !== "string" || typeof parsed.user_id !== "string") {
      throw new Error(`bootstrap-tenant in sai định dạng: ${result.stdout}`);
    }
    return { tenant_id: parsed.tenant_id, user_id: parsed.user_id };
  }

  /** Dựng database mới, migrate, chạy server. Lỗi giữa chừng thì dọn rồi ném lại. */
  async start(label: string): Promise<void> {
    const adminUrl = process.env.DATABASE_URL;
    if (adminUrl === undefined || adminUrl === "") {
      throw new Error(
        "DATABASE_URL chưa đặt: bộ nghiệm thu cần máy chủ PostgreSQL (vai trò có CREATEDB) để tạo database thử",
      );
    }
    this.adminUrl = adminUrl;
    this.dbName = `acc_${label.toLowerCase().replace(/[^a-z0-9]/g, "")}_${randomBytes(4).toString("hex")}`;
    try {
      const admin = new pg.Client({ connectionString: adminUrl });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE "${this.dbName}"`);
      } finally {
        await admin.end();
      }
      const url = new URL(adminUrl);
      url.pathname = `/${this.dbName}`;
      this.databaseUrl = url.toString();

      const migrate = await runNode(["src/migrate.ts", "up"], { DATABASE_URL: this.databaseUrl });
      if (migrate.code !== 0) {
        throw new Error(
          `migrate up thoát ${migrate.code}\nstdout: ${migrate.stdout}\nstderr: ${migrate.stderr}`,
        );
      }

      const port = await pickFreePort();
      this.baseUrl = `http://127.0.0.1:${port}`;
      const child = spawn(process.execPath, ["src/server.ts"], {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          DATABASE_URL: this.databaseUrl,
          PORT: String(port),
          SEPAY_WEBHOOK_SECRET: this.secret,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.child = child;
      child.stdout?.on("data", (chunk) => (this.logs += chunk));
      child.stderr?.on("data", (chunk) => (this.logs += chunk));
      this.exited = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.once("error", () => resolve());
      });
      await this.waitHealthy();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async waitHealthy(): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (this.child !== null && this.child.exitCode !== null) {
        throw new Error(`server thoát sớm (${this.child.exitCode})\n${this.logs}`);
      }
      try {
        const res = await fetch(`${this.baseUrl}/healthz`);
        if (res.status === 200) return;
      } catch {
        // server chưa nghe cổng
      }
      await sleep(150);
    }
    throw new Error(`GET /healthz không trả 200 trong 60 s\n${this.logs}`);
  }

  /** Tắt server rồi DROP DATABASE. An toàn khi gọi nhiều lần hoặc khi khởi động dở. */
  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (child !== null && child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([this.exited, sleep(5_000)]);
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await Promise.race([this.exited, sleep(5_000)]);
      }
    }
    if (this.dbName !== "" && this.adminUrl !== "") {
      const dbName = this.dbName;
      this.dbName = "";
      const admin = new pg.Client({ connectionString: this.adminUrl });
      await admin.connect();
      try {
        await admin.query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
          [dbName],
        );
        await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await admin.end();
      }
    }
  }
}

export async function startApp(label: string): Promise<App> {
  const app = new App();
  await app.start(label);
  return app;
}
