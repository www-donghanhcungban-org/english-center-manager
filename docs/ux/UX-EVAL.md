# UX-EVAL — đối chiếu mô-đun `06-design-ux` với `src/app-ui/`

Ngày: 2026-12-07 · Nguồn yêu cầu: `.xtemplates/framework/06-design-ux/` (156 mục `UX-*` trong `BLUEPRINT-BACKLOG.md`, chưa nằm trong `BLUEPRINT.md`). Bảng này **không tick** backlog; nó chỉ nói mục nào đã có bằng chứng chạy lại được, mục nào chưa.

## Lệnh kiểm
| Lệnh | Đo gì |
|---|---|
| `pnpm lint` | Biome + `scripts/check-ui-ux-guard.ts` (token, `transition: all`, emoji, `max-width` media, mốc breakpoint, `confirm()/alert()`, `backdrop-filter`…) — 0 vi phạm |
| `pnpm test` | gồm `test/ui-ux-guard.test.ts` (8 ca) và `test/app-ui.test.ts` (4 tài sản, CSP) |
| `python3 .xtemplates/scripts/xt.py contrast src/app-ui/app.css --pairs src/app-ui/contrast-pairs.txt` | 82 cặp màu sáng + tối, WCAG 2.2 AA |
| `bash tests_e2e/preview.sh` | trình duyệt thật trên bản dev; `tests_e2e/pack_ux.py` ghi từng bước kèm ID `UX-*` |

## Đã có bằng chứng (`pack_ux.py` trừ khi ghi khác)
- **Theme/token:** UX-DS-003/004/007/008/009/017 (sáng/tối/tự động, không nháy, nhớ lựa chọn, `prefers-contrast: more`; contrast-pairs).
- **A11y:** UX-A11Y-001/002/006/012/013/014/016/019/020/023/025/026/028 — axe wcag22aa 0 lỗi ở 12 màn × 4 cấu hình, đăng nhập × 6 cấu hình, chữ 200%, hộp thoại; liên kết bỏ qua; focus vào `h1`; tiêu đề riêng; forced-colors; reduced-motion.
- **Trạng thái:** UX-STATE-002/003/004/005/006/007/008/015 — khung chờ, rỗng (thật vs do lọc), lỗi + Thử lại, chống bấm đúp, xác nhận bằng `<dialog>`, mất mạng.
- **Nội dung:** UX-CONTENT-003/004/011/015 (nhãn động từ + đối tượng, lỗi không lộ nội bộ, ngày vi-VN); NFC trong `app.js` (`nfc()`), chưa có test riêng.
- **Responsive:** UX-RESP-001/002/003/006/014/016/017 — 320/360/390/1280, vùng bấm ≥ 44 px, chữ ô nhập ≥ 16 px, xoay màn hình giữ dữ liệu, safe-area, viewport cho phép zoom.
- **Visual:** UX-VISUAL-001, UX-VISUAL-011 (`check:ui-ux-guard` nằm trong `pnpm lint`).

## Lỗi thật mà lượt đo này bắt được (đã sửa)
1. `prefers-contrast: more` bị theme tối che (selector nặng hơn) → khối phải gồm `:root[data-theme="dark"]`.
2. Menu cuộn ngang đẩy tràn 13 px ở 360 px (`1fr` thay vì `minmax(0, 1fr)`).
3. `#menu` / `.sidebar` cuộn được nhưng không focus được bằng bàn phím (axe `scrollable-region-focusable`).
4. `prefers-reduced-motion` không tắt được khung chờ (`*` thua `.skeleton-line` về độ đặc hiệu).

## Chưa làm / không áp dụng
- **Không áp dụng:** `UX-AI-*` (không có tính năng AI), `UX-VIZ-*` (không có biểu đồ), ảnh responsive (không có ảnh).
- **Chưa làm:** Lighthouse CI (UX-VISUAL-005), visual regression ảnh chụp (UX-VISUAL-008), `cspell --locale vi` (UX-CONTENT-009), `docs/GLOSSARY.md` (UX-CONTENT-008), kiểm IME/dán ở ô đăng nhập (UX-A11Y-009, UX-CONTENT-014), thử trên thiết bị có tai thỏ thật, đọc bằng trình đọc màn hình thật (axe chỉ bắt được một phần). Hầu hết là SHOULD; chưa tick backlog cho đến khi có lệnh kiểm riêng.
