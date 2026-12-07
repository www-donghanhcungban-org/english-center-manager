// Cổng UI/UX (scripts/check-ui-ux-guard.ts): fixture xấu phải đỏ, fixture dùng token phải xanh, giao diện thật phải sạch.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkCss, checkHtml, checkJs } from "../scripts/check-ui-ux-guard.ts";

const REQUIRED = `
@media (prefers-reduced-motion: reduce) { * { animation: none; } }
@media (forced-colors: active) { button { border: 1px solid CanvasText; } }
@media (prefers-contrast: more) { :root { --x: var(--y); } }
`;
const rules = (css: string) => checkCss("t.css", REQUIRED + css).map((v) => v.rule.split(" ")[0]);

describe("cổng UI/UX: CSS", () => {
  it("bắt màu cứng ngoài :root nhưng cho phép trong token", () => {
    expect(rules(":root { --c: #fff; } a { color: #fff; }")).toEqual(["UX-DS-002"]);
    expect(rules(":root { --c: #fff; } a { color: var(--c); }")).toEqual([]);
  });
  it("bắt giá trị ngoài thang cách/cỡ chữ/bo góc/bóng", () => {
    expect(rules("a { padding: 13px; }")).toEqual(["UX-DS-005"]);
    expect(rules("a { margin: 0 auto; padding: var(--space-2) 0; }")).toEqual([]);
    expect(rules("a { font-size: 14px; }")).toEqual(["UX-DS-005"]);
    expect(rules("a { box-shadow: 0 1px 2px #000; }").includes("UX-DS-005")).toBe(true);
    expect(rules("a { border-radius: 50%; }")).toEqual([]);
  });
  it("bắt transition all, thuộc tính layout và thời lượng cứng", () => {
    expect(rules("a { transition: all 1s; }").includes("UX-VISUAL-003")).toBe(true);
    expect(rules("a { transition: width var(--t); }")).toEqual(["UX-VISUAL-003"]);
    expect(rules("a { transition: opacity 120ms; }")).toEqual(["UX-VISUAL-004"]);
    expect(rules("a { transition: opacity var(--motion-fast) var(--e); }")).toEqual([]);
  });
  it("bắt outline tắt, !important, media max-width và điểm ngắt lạ", () => {
    expect(rules("a:focus { outline: none; }")).toEqual(["UX-A11Y-005"]);
    expect(rules("a { color: var(--c) !important; }")).toEqual(["!important"]);
    expect(rules("@media (max-width: 40rem) { a { margin: 0; } }")).toEqual(["UX-RESP-011"]);
    expect(rules("@media (min-width: 37rem) { a { margin: 0; } }")).toEqual(["UX-RESP-012"]);
    expect(rules("@media (min-width: 40rem) { a { margin: 0; } }")).toEqual([]);
  });
  it("đòi khối giảm chuyển động, forced-colors và tương phản cao", () => {
    expect(
      checkCss("t.css", "a { margin: 0; }")
        .map((v) => v.rule.split(" ")[0])
        .sort(),
    ).toEqual(["UX-A11Y-026", "UX-DS-017", "UX-VISUAL-001"]);
  });
});

describe("cổng UI/UX: JS và HTML", () => {
  it("bắt confirm gốc, màu cứng, emoji, tabindex dương", () => {
    expect(checkJs("a.js", "if (confirm('x')) go();").length).toBe(1);
    expect(checkJs("a.js", 'el.style = "#fff";').length).toBe(1);
    expect(checkJs("a.js", 'x.setAttribute("fill", "#000"); // ui-guard: fixed').length).toBe(0);
    expect(checkJs("a.js", 'const t = "Xong ✅";').length).toBe(1);
    expect(checkJs("a.js", 'el("a", { tabindex: "2" })').length).toBe(1);
    expect(checkJs("a.js", 'el("h1", { tabindex: "-1" })').length).toBe(0);
  });
  it("HTML đòi lang=vi, color-scheme, skip link và cấm chặn zoom", () => {
    const good =
      '<html lang="vi"><meta name="color-scheme" content="light dark"><a class="skip-link" href="#v">Bỏ qua</a>';
    expect(checkHtml("i.html", good)).toEqual([]);
    expect(checkHtml("i.html", `${good}<meta name="viewport" content="user-scalable=no">`).length).toBe(1);
    expect(checkHtml("i.html", "<html>").length).toBe(3);
  });
});

describe("giao diện thật", () => {
  const read = (f: string) => readFileSync(new URL(`../src/app-ui/${f}`, import.meta.url), "utf8");
  it("không vi phạm luật nào", () => {
    const found = [
      ...checkCss("app.css", read("app.css")),
      ...checkJs("app.js", read("app.js")),
      ...checkJs("theme.js", read("theme.js")),
      ...checkHtml("index.html", read("index.html")),
    ];
    expect(found).toEqual([]);
  });
});
