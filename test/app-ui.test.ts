// Giao diện ứng dụng (T-006): tài sản được phục vụ đúng, có CSP chặt, không đọc đường dẫn tuỳ ý; app.js không dựng HTML từ dữ liệu.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.ts";
import { dropDatabase, freshDatabase, serve } from "./helpers.ts";

let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db));
});
afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("tài sản giao diện", () => {
  it.each([
    ["/", "text/html"],
    ["/app.css", "text/css"],
    ["/app.js", "text/javascript"],
    ["/theme.js", "text/javascript"],
  ])("%s được phục vụ với kiểu %s và tiêu đề bảo mật", async (path, mime) => {
    const res = await fetch(base + path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain(mime);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("trang chủ là khung ứng dụng (không còn là sổ tay mẫu)", async () => {
    const html = await (await fetch(base)).text();
    expect(html).toContain("Quản lý trung tâm");
    expect(html).toContain('href="/app.css"');
    expect(html).not.toContain("Sổ tay nhóm");
  });

  it("HEAD không có thân; POST không bị chặn bởi tài sản (rơi sang 404 của API)", async () => {
    const head = await fetch(`${base}/app.js`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await fetch(`${base}/app.js`, { method: "POST" })).status).toBe(404);
  });

  it("đường dẫn lạ không ra tệp: ../ và tệp nguồn không được phục vụ", async () => {
    for (const p of [
      "/../package.json",
      "/%2e%2e/package.json",
      "/app-ui/app.js",
      "/index.html",
      "/src/server.ts",
    ]) {
      expect((await fetch(base + p)).status, p).toBe(404);
    }
  });
});

describe("mã giao diện", () => {
  const js = readFileSync(new URL("../src/app-ui/app.js", import.meta.url), "utf8");
  it("không dựng HTML từ chuỗi (innerHTML/outerHTML/insertAdjacentHTML/document.write/eval)", () => {
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });
  it("mọi vai trò đều có menu và tiêu đề cho mọi mục menu của mình", () => {
    const menus = /const MENUS = (\{[\s\S]*?\n\});/.exec(js)?.[1] ?? "";
    for (const role of ["manager", "accountant", "teacher", "parent"]) expect(menus).toContain(role);
    // giáo viên/phụ huynh không có mục ghi (tài khoản, cơ sở, giáo viên)
    const line = (role: string) => new RegExp(`${role}: \\[([^\\]]*)\\]`).exec(menus)?.[1] ?? "";
    for (const role of ["teacher", "parent", "accountant"])
      expect(line(role)).not.toMatch(/users|branches|teachers/);
  });
});
