# DESIGN.md — giao diện `src/app-ui/`

Nguồn thật là token trong `src/app-ui/app.css` (`:root`); tài liệu này chỉ ghi nguyên tắc.

## Ràng buộc cứng
- CSP `default-src 'none'; script-src 'self'; style-src 'self'` (`src/app-ui.ts`): không CDN, không phông/biểu tượng ngoài, không `style=` nội tuyến. Chỉ phông hệ thống và SVG cùng nguồn.
- Không đổi `id`, `class`, vai trò ARIA, chữ nút mà `tests_e2e/pack_*.py` chọn theo; đổi giao diện chủ yếu bằng CSS.
- Ít nhất 44 px chiều cao cho vùng bấm; dùng được ở 360 px (điểm danh, chấm công trên điện thoại).

## Token
- Màu: `--surface-*`, `--text-*`, `--border-*`, `--primary*`, `--ring-focus`, `--surface-notice|error`, `--border-error`. Tương phản kiểm bằng `python3 .xtemplates/scripts/xt.py contrast src/app-ui/app.css --pairs src/app-ui/contrast-pairs.txt` (WCAG 2.2 AA); thêm token chữ/nền mới thì thêm cặp vào `contrast-pairs.txt`.
- Bo góc `--radius-sm` 8 px, `--radius-md` 12 px, nút điều hướng/lựa chọn dạng viên thuốc.
- Độ nổi `--shadow-sm` (thẻ, bảng, nút), `--shadow-md` (thẻ đăng nhập).

## Thành phần
- Thanh chức năng `nav`: một hàng cuộn ngang, mục đang chọn tô `--primary` chữ trắng.
- Bảng: khung bo góc, tiêu đề nền `--surface-notice`, hàng rê chuột `--surface-quiet-hover`.
- Thông báo `.status`: vạch trái đậm (xanh = thông tin, đỏ = lỗi).

## Bài học (đừng lặp lại)
- Không đặt `transition` cho màu nền/viền của nút: axe đo giữa chừng khi chữ đã đổi trắng còn nền chưa kịp đổi → lỗi `color-contrast`.
- Không dùng `position: sticky` cho đầu trang: che nút khi cuộn → axe `target-size` đỏ, và che focus (WCAG 2.4.11).
