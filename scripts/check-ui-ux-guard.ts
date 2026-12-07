// Cổng UI/UX bằng máy (UX-DS-002/005, UX-VISUAL-003/004/006/011, UX-RESP-011, UX-A11Y-005/016/024): đọc src/app-ui/*.{css,js,html}.
// Chạy: `node scripts/check-ui-ux-guard.ts` (exit 1 khi có vi phạm). Luật và lý do: DESIGN.md.
import { readFileSync } from "node:fs";

export type Violation = { file: string; line: number; rule: string; text: string };

const MEDIA_MIN_WIDTHS = new Set(["30rem", "40rem", "56rem"]);
const SCALED = /^(margin|padding)(-[a-z]+)*$|^(gap|row-gap|column-gap|font-size|border-radius)$/;
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
const EMOJI = /\p{Extended_Pictographic}/u;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

type Decl = { selectors: string[]; prop: string; value: string; line: number };

function parse(css: string): { decls: Decl[]; media: { text: string; line: number }[] } {
  const decls: Decl[] = [];
  const media: { text: string; line: number }[] = [];
  const stack: string[] = [];
  let buf = "";
  let line = 1;
  let bufLine = 1;
  const flush = () => {
    const text = buf.trim();
    buf = "";
    const idx = text.indexOf(":");
    if (!text || idx < 0) return;
    decls.push({
      selectors: [...stack],
      prop: text.slice(0, idx).trim().toLowerCase(),
      value: text.slice(idx + 1).trim(),
      line: bufLine,
    });
  };
  for (const ch of css) {
    if (ch === "\n") line++;
    if (ch === "{") {
      const sel = buf.trim();
      if (sel.startsWith("@media")) media.push({ text: sel, line: bufLine });
      stack.push(sel);
      buf = "";
    } else if (ch === ";") {
      flush();
    } else if (ch === "}") {
      flush();
      stack.pop();
    } else {
      if (buf.trim() === "") bufLine = line;
      buf += ch;
    }
  }
  return { decls, media };
}

const stripFns = (v: string) => v.replace(/\b(?:var|env)\([^)]*\)/g, " ");

function offScale(prop: string, value: string): boolean {
  const rest = stripFns(value);
  if (prop === "font-size") return !/^\s*(inherit|initial)?\s*$/.test(rest);
  if (prop === "box-shadow") return !/^[\s,]*(none)?[\s,]*$/.test(rest);
  for (const [, n, unit] of rest.matchAll(/(-?\d*\.?\d+)([a-z%]*)/g)) {
    if (Number(n) === 0 || unit === "%") continue;
    return true;
  }
  return false;
}

export function checkCss(file: string, source: string): Violation[] {
  const css = stripComments(source);
  const { decls, media } = parse(css);
  const out: Violation[] = [];
  const add = (line: number, rule: string, text: string) => out.push({ file, line, rule, text });
  for (const d of decls) {
    const inRoot = d.selectors.some((s) => s.startsWith(":root"));
    const text = `${d.prop}: ${d.value}`;
    if (!inRoot) {
      if (COLOR.test(d.value)) add(d.line, "UX-DS-002 màu cứng ngoài token", text);
      if (d.prop === "font-family" && !/^var\(--font-[a-z-]+\)$/.test(d.value))
        add(d.line, "UX-DS-005 font-family phải là var(--font-*)", text);
      if (SCALED.test(d.prop) || d.prop === "box-shadow") {
        if (offScale(d.prop, d.value)) add(d.line, "UX-DS-005 giá trị ngoài thang token", text);
      }
    }
    if (d.prop === "outline" && /^(none|0)\b/.test(d.value)) add(d.line, "UX-A11Y-005 outline bị tắt", text);
    if (/!important/.test(d.value)) add(d.line, "!important", text);
    if ((d.prop === "transition" || d.prop === "transition-property") && d.value !== "none") {
      for (const part of d.value.split(",")) {
        const tokens = stripFns(part).trim().split(/\s+/).filter(Boolean);
        const name = tokens[0] ?? "";
        const bare = part.trim().split(/\s+/)[0] ?? "";
        if (bare === "all" || !/^(transform|opacity)$/.test(bare) || name === "")
          add(d.line, "UX-VISUAL-003 chỉ chuyển transform/opacity, không `all`", text);
        if (/\d+m?s\b/.test(stripFns(part))) add(d.line, "UX-VISUAL-004 thời lượng phải là token", text);
      }
    }
    if (d.prop === "animation" || d.prop === "animation-duration") {
      if (/\d+m?s\b/.test(stripFns(d.value))) add(d.line, "UX-VISUAL-004 thời lượng phải là token", text);
    }
  }
  for (const m of media) {
    if (/max-width/.test(m.text)) add(m.line, "UX-RESP-011 CSS phải mobile-first (min-width)", m.text);
    for (const [, w] of m.text.matchAll(/min-width:\s*([\d.]+rem)/g))
      if (!MEDIA_MIN_WIDTHS.has(w ?? "")) add(m.line, "UX-RESP-012 điểm ngắt ngoài 30/40/56rem", m.text);
    if (/min-width:\s*[\d.]+px/.test(m.text)) add(m.line, "UX-RESP-012 điểm ngắt phải dùng rem", m.text);
  }
  if (!/@media \(prefers-reduced-motion: reduce\)/.test(css))
    add(1, "UX-VISUAL-001 thiếu khối prefers-reduced-motion", file);
  if (!/@media \(forced-colors: active\)/.test(css)) add(1, "UX-A11Y-026 thiếu khối forced-colors", file);
  if (!/@media \(prefers-contrast: more\)/.test(css)) add(1, "UX-DS-017 thiếu khối prefers-contrast", file);
  if (EMOJI.test(css)) add(1, "UX-VISUAL-006 emoji trong CSS", file);
  return out;
}

export function checkJs(file: string, source: string): Violation[] {
  const out: Violation[] = [];
  source.split("\n").forEach((text, i) => {
    const add = (rule: string) => out.push({ file, line: i + 1, rule, text: text.trim() });
    const code = text.replace(/\/\/.*$/, "");
    if (COLOR.test(code) && !text.includes("ui-guard: fixed")) add("UX-DS-002 màu cứng trong JS");
    if (/\b(?:confirm|alert|prompt)\(/.test(code)) add("UX-STATE-008 hộp thoại gốc của trình duyệt");
    if (EMOJI.test(text)) add("UX-VISUAL-006 emoji trong JS");
    if (/tabindex["']?\s*[:=]\s*["']?[1-9]/.test(code)) add("UX-A11Y-024 tabindex > 0");
    if (/\.substr(ing)?\(/.test(code)) add("UX-CONTENT-013 cắt chuỗi bằng substring");
    if (/transition:\s*all|style\.transition/.test(code)) add("UX-VISUAL-003 transition động");
  });
  return out;
}

export function checkHtml(file: string, source: string): Violation[] {
  const out: Violation[] = [];
  const add = (rule: string, text: string) => out.push({ file, line: 1, rule, text });
  if (/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?![\d.])/.test(source))
    add("UX-A11Y-016 chặn zoom", "meta viewport");
  if (/tabindex\s*=\s*["']?[1-9]/.test(source)) add("UX-A11Y-024 tabindex > 0", "html");
  if (!/<html[^>]*\blang="vi"/.test(source)) add("UX-A11Y-012 thiếu lang=vi", "html");
  if (!/<meta name="color-scheme" content="light dark"/.test(source))
    add("UX-DS-009 thiếu meta color-scheme", "head");
  if (!/class="skip-link"/.test(source)) add("UX-A11Y-020 thiếu liên kết bỏ qua", "body");
  if (EMOJI.test(source)) add("UX-VISUAL-006 emoji trong HTML", "html");
  return out;
}

function main(): number {
  const dir = new URL("../src/app-ui/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const found = [
    ...checkCss("app.css", read("app.css")),
    ...checkJs("app.js", read("app.js")),
    ...checkJs("theme.js", read("theme.js")),
    ...checkHtml("index.html", read("index.html")),
  ];
  for (const v of found) console.error(`${v.file}:${v.line}: ${v.rule} — ${v.text}`);
  console.log(found.length === 0 ? "ui-ux-guard: 0 vi phạm" : `ui-ux-guard: ${found.length} vi phạm`);
  return found.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exit(main());
