// Phục vụ giao diện ứng dụng (src/app-ui/): chỉ bốn tài sản có trong bản dựng; đường dẫn từ trình duyệt không bao giờ thành đường dẫn tệp.
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";

const entries = [
  ["/", "index.html", "text/html"],
  ["/app.css", "app.css", "text/css"],
  ["/app.js", "app.js", "text/javascript"],
  ["/theme.js", "theme.js", "text/javascript"],
] as const;
const assets = new Map<string, { source: URL; content: Buffer; mime: string }>(
  entries.map(([path, file, mime]) => {
    const source = new URL(`./app-ui/${file}`, import.meta.url);
    return [path, { source, content: readFileSync(source), mime }];
  }),
);

export function serveAppUi(
  method: string | undefined,
  path: string,
  res: ServerResponse,
  live = false,
): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  const asset = assets.get(path);
  if (!asset) return false;
  const content = live ? readFileSync(asset.source) : asset.content;
  res.writeHead(200, {
    "content-type": `${asset.mime}; charset=utf-8`,
    "content-length": content.length,
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(method === "HEAD" ? undefined : content);
  return true;
}
