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

## Bài học (đừng lặp lại)
- Không đặt `transition` cho màu nền/viền của nút: axe đo giữa chừng khi chữ đã đổi trắng còn nền chưa kịp đổi → lỗi `color-contrast`.
- Không dùng `position: sticky` cho thanh nằm ngang phía trên nội dung: che nút khi cuộn → axe `target-size`, che focus (WCAG 2.4.11). Thanh bên dọc `sticky` thì không che gì.
- Biome `noDescendingSpecificity`: khai báo kiểu nút/biểu mẫu chung trước khối khung (`#menu button`, `.sidebar …`).
