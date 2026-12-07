# DESIGN.md — giao diện `src/app-ui/`

Nguồn thật là token trong `src/app-ui/app.css` (`:root`); tài liệu này chỉ ghi nguyên tắc.

## Ràng buộc cứng
- CSP `default-src 'none'; script-src 'self'; style-src 'self'` (`src/app-ui.ts`): không CDN, không phông/biểu tượng ngoài, không `style=` nội tuyến. Chỉ phông hệ thống và SVG vẽ bằng thuộc tính (`d`, `viewBox`), không có tệp tài nguyên mới.
- Không đổi `id` mà `tests_e2e/pack_*.py` chọn: `#login-panel`, `#login-form`, `#email`, `#password`, `#workspace`, `#menu` (nút `button[data-view]`), `#view`, `#status`, `#who`, `#role-label`, `#logout`. Dòng `#status` được JS chuyển giữa `#login-status-slot` và `#content-status-slot`.
- Vùng bấm cao ít nhất 44 px; dùng được ở 360 px (điểm danh, chấm công trên điện thoại).
- Landmark: màn đăng nhập là một `main`, màn làm việc là `aside` (thanh bên) + `main`; `aside` phải ở cấp cao nhất, không lồng trong `main`.

## Bố cục
- Đăng nhập: hai cột từ 56 rem (nền tối giới thiệu + thẻ đăng nhập), một cột ở màn hẹp.
- Làm việc: thanh bên tối 17 rem (logo, menu theo vai trò có biểu tượng, chip vai trò + Đăng xuất); dưới 56 rem thanh bên thành thanh trên cùng, menu cuộn ngang dạng viên thuốc, dưới 30 rem ẩn chip vai trò.
- Biểu tượng menu: `ICONS` trong `app.js`, nét 1.8, tô bằng `currentcolor`, có `aria-hidden`.

## Token
- Màu nền/chữ: `--surface-*`, `--text-*`, `--border-*`, `--primary*`, `--ring-focus`, `--surface-notice|error`, `--border-error`.
- Thanh bên tối: `--surface-sidebar`, `--text-on-sidebar(-muted)`, `--sidebar-hover|active`, `--ring-focus-on-dark`, `--accent` (vàng, chỉ làm vạch nhấn/biểu tượng).
- Huy hiệu trạng thái trong bảng: `--badge-{ok,warn,off,bad}-{bg,text}`; ánh xạ chữ → tông ở `BADGE_TONE` (`app.js`). Tên lớp tông là `ok|wait|off|bad` (không dùng `warn`, đã là khung cảnh báo).
- Tương phản kiểm bằng `python3 .xtemplates/scripts/xt.py contrast src/app-ui/app.css --pairs src/app-ui/contrast-pairs.txt` (WCAG 2.2 AA); thêm token chữ/nền mới thì thêm cặp vào `contrast-pairs.txt`.
- Bo góc `--radius-sm` 8 px, `--radius-md` 14 px; độ nổi `--shadow-sm`, `--shadow-md`.

## Theme, thang token, chuyển động (mô-đun `06-design-ux`)
- Theme: `data-theme="light|dark"` ở `<html>`, đặt bởi `theme.js` chạy đồng bộ trong `<head>` (không nháy); lựa chọn nhớ ở `localStorage.theme`, chưa chọn thì theo hệ điều hành; nút `.theme-toggle` xoay tự động → sáng → tối. Mọi token màu có bản tối ở `:root[data-theme="dark"]`; khối `prefers-contrast: more` phải liệt kê cả `:root[data-theme="dark"]` (selector theme nặng hơn `:root`).
- Thang: khoảng cách `--space-1…12`, chữ `--text-xs…xl`, `--radius-*`, `--shadow-*`, chuyển động `--motion-fast|pulse|ease`. Không giá trị màu/khoảng cách thô ngoài `:root` (do `scripts/check-ui-ux-guard.ts` canh trong `pnpm lint`).
- Giảm chuyển động: khối `prefers-reduced-motion` đặt token chuyển động về `0s` và tắt `animation` của khung chờ — **không dùng `!important`** (Biome `noImportantStyles`); chuyển động chỉ đi qua token để khối này tắt được hết.
- Bố cục mobile-first: mặc định là thanh trên cùng, `min-width: 56rem` mới lên thanh bên; không dùng `max-width` trong media query; mốc chỉ 30/40/56 rem. Lưới nội dung dùng container query (`.content` là `container-type: inline-size`).
- Ô cuộn được (`#menu`, `.sidebar`) tự nhận `tabindex=0` khi tràn (`syncMenuScroll`) — axe `scrollable-region-focusable`. Phần tử lưới cần `minmax(0, 1fr)` để không đẩy tràn ngang.
- Trạng thái: khung chờ sau 150 ms (dựng ngoài DOM rồi mới thay), thẻ lỗi có "Thử lại", trạng thái rỗng có gợi ý bước tiếp theo, banner mất mạng, hộp thoại xác nhận `<dialog>` (`confirmAction`, mặc định nút an toàn) — không dùng `confirm()/alert()`.
- Biểu mẫu: lỗi gắn vào ô qua `FieldError` (`aria-invalid`, focus), chống bấm đúp (`busy`), văn bản tự do chuẩn hoá NFC, ngày/tháng hiển thị vi-VN (`vnDate`, `vnMonth`). Sau khi chuyển màn focus vào `h1`, tiêu đề trang `<Màn> · Quản lý trung tâm`, hai liên kết bỏ qua.
- Bằng chứng chạy được: `tests_e2e/pack_ux.py` (21 bước ghi ID `UX-*`), `test/ui-ux-guard.test.ts`; bảng đối chiếu ở `docs/ux/UX-EVAL.md`.

## Bài học (đừng lặp lại)
- `prefers-reduced-motion` với `*{animation:none}` **thua** `.skeleton-line{animation}` vì selector `*` có độ đặc hiệu 0 — điều khiển bằng token.
- `grid-template-columns: 1fr auto` cho thanh bên làm menu cuộn ngang đẩy tràn 13 px ở 360 px; phải `minmax(0, 1fr)`.
- Không đặt `transition` cho màu nền/viền của nút: axe đo giữa chừng khi chữ đã đổi trắng còn nền chưa kịp đổi → lỗi `color-contrast`.
- Không dùng `position: sticky` cho thanh nằm ngang phía trên nội dung: che nút khi cuộn → axe `target-size`, che focus (WCAG 2.4.11). Thanh bên dọc `sticky` thì không che gì.
- Biome `noDescendingSpecificity`: khai báo kiểu nút/biểu mẫu chung trước khối khung (`#menu button`, `.sidebar …`).
