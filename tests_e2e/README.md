---
title: Kiểm thử bản dev của dự án bằng trình duyệt
kind: index
updated: 2026-11-25
---

# Kiểm thử bản dev

Từ gốc repo với mã đã commit, chạy lệnh sau trên Linux x86_64 có CPython 3.15, Node 24 và Docker Compose v2. Lần đầu cần mạng để tải phụ thuộc, Chromium và image. Cổng 4317 trên loopback cần trống hoặc thuộc bản dev hiện tại của dự án.

```bash
bash tests_e2e/preview.sh
```

Lệnh tạo venv tạm, dựng artifact, triển khai ứng dụng và PostgreSQL, rồi mở Chromium. Bài kiểm trong `tests_e2e/pack_preview.py` đăng nhập, tạo ghi chú và đọc lại đúng ID qua một phiên trình duyệt mới. Khi đạt, kết quả nằm ở `dist/preview-browser.json`, kèm digest để đối chiếu với `docs/ops/DEPLOYS.json`. Tham số `--output FILE` đổi nơi lưu. Khi chạy lại, lệnh lưu bản kết quả trước ở file có đuôi `.previous.*`.

Mở <http://127.0.0.1:4317/> sau khi kiểm thử để dùng bản dev. Chạy `node scripts/dev-preview.mjs credentials` ở terminal riêng để xem tài khoản và `node scripts/dev-preview.mjs stop` để dừng dịch vụ.

Workflow `.github/workflows/dev-preview.yml` gọi cùng lệnh trên pull request và cho phép chạy thủ công bằng **Actions → dev-preview → Run workflow**. Artifact `dev-preview-evidence` chứa kết quả browser và receipt. Để chỉ chạy thủ công, bỏ sự kiện `pull_request` trong workflow của dự án.


## Ma trận giao diện của starter

Repo khung chạy `python3 tests_e2e/pack_ui.py` sau khi cài Playwright theo tệp khoá và khởi chạy Chromium bằng `prepare-chromium.sh`. Runner dựng starter trong thư mục tạm, kiểm [cặp tương phản](../src/notes-ui/contrast-pairs.txt) và mở UI ở 1280, 390, 320 CSS px. Chromium đi hết các bước bằng bàn phím. Bản kiểm lưu ảnh và kết quả axe của trang đăng nhập, đang tải, rỗng, lỗi và lưu thành công. Hai đối chứng cố ý gây tràn ngang ở 320 px và xóa nhãn trường email.

Trên starter đã scaffold, `python3 tests_e2e/pack_preview.py --ui-matrix THU_MUC_MOI --axe TEP_AXE_DA_GHIM` chạy ma trận trên HTML/CSS/JS của starter với phản hồi API xác định. Lệnh `--output FILE` ở trên vẫn chạy trên bản dev đã triển khai thật và ghi biên nhận riêng.

## Luồng thu học phí (T-016)
`tests_e2e/pack_collection.py` kiểm trên trình duyệt thật, ở bản đang phục vụ: **A** phụ huynh chuyển khoản đúng mã + đúng số tiền → phiếu tự "Đã thu"; **B** chuyển khoản không có mã → mục lệch → kế toán gán tay vào phiếu; **phiên mới** đọc lại (phiếu đã thu, sổ công nợ = 0, mục lệch đã đóng); **axe** (WCAG 2.2 AA) ở màn hoá đơn, công nợ, giao dịch lệch (mở bảng xử lý), đối soát × 1280 và 390 px. Webhook được ký bằng bí mật của chính bản dev (không chạm SePay/ngân hàng thật); dữ liệu mỗi lần chạy có hậu tố riêng nên chạy lại được.
- `bash tests_e2e/preview.sh` chạy cả luồng danh mục lẫn luồng thu học phí trên bản dev Docker (cần Docker daemon); các bước ghi vào `checks` của biên nhận.
- Chạy riêng với server cục bộ (đã khai số tài khoản `0011223344` cho trung tâm và biết bí mật webhook): `python3 tests_e2e/pack_collection.py --origin http://127.0.0.1:3000 --email … --password … --secret … --account 0011223344` (đặt `XT_E2E_CHROMIUM` nếu dùng Chromium cài sẵn).
- axe 4.14.0 chép nguyên văn ở `tests_e2e/vendor/axe/` (nguồn, checksum: tệp `SOURCE`).

## Luồng điểm danh (T-017)
`tests_e2e/pack_attendance.py`: giáo viên điểm danh trên điện thoại 360 px (chọn trạng thái → lưu → phiên mới đọc lại và sửa), quản lý thêm lịch lặp hằng tuần, kế toán không thấy mục Điểm danh; **chấm công** (T-018): quản lý xác nhận buổi đã dạy, giáo viên xem công của mình, không có nút bỏ xác nhận; axe ở các màn này. Chạy riêng: `python3 tests_e2e/pack_attendance.py --origin http://127.0.0.1:3000 --email … --password …`. `preview.sh` chạy cùng luồng thu học phí.

## Cổng phụ huynh (T-020)
`tests_e2e/pack_parent.py`: phụ huynh trên 360 px thấy khoản cần đóng, mã thanh toán và mã VietQR (khi tài khoản nhận tiền có `bank_bin`), chuyển khoản đúng mã qua webhook ký → phiên mới thấy hết nợ; axe ở cả hai trạng thái. Chạy riêng: `python3 tests_e2e/pack_parent.py --origin … --email … --password … --secret … --account 0011223344`. Mã QR đã được giải mã độc lập bằng OpenCV từ ảnh chụp trình duyệt (xem test/qr.test.ts).

`tests_e2e/pack_payroll.py`: lương giáo viên (T-019) trên 360 px — quản lý thấy cảnh báo buổi chưa có đơn giá, khai đơn giá, thêm phụ cấp, khoá kỳ; sau khoá công của tháng không bỏ xác nhận được (409 `period_locked`); giáo viên chỉ thấy phiếu của mình ở kỳ đã khoá; axe ở các màn này. Mỗi lần chạy dùng một tháng quá khứ chưa khoá nên chạy lặp được. Chạy riêng: `python3 tests_e2e/pack_payroll.py --origin … --email … --password …`.
