import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import handler from "../src/server.ts";

// Điểm vào serverless (Vercel): export mặc định là hàm (req, res), không sập khi thiếu cấu hình.
describe("handler serverless", () => {
  let server: Server;
  let base = "";
  const saved = process.env.DATABASE_URL;

  beforeAll(async () => {
    server = createServer(handler);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  });
  afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

  it("thiếu DATABASE_URL → 503 database_not_configured (không sập hàm)", async () => {
    delete process.env.DATABASE_URL;
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: "database_not_configured" });
  });

  it("có DATABASE_URL → phục vụ giao diện và /healthz", async () => {
    if (!saved) return; // chạy trong test-with-postgres.sh luôn có DATABASE_URL
    process.env.DATABASE_URL = saved;
    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok" });
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
  });
});
