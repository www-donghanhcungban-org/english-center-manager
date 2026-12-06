# english-center-manager

> Hệ thống quản lý vận hành trung tâm tiếng Anh cho một chủ trung tâm (có thể nhiều cơ sở). Người dùng: phụ huynh, giáo viên, kế toán, quản lý trung tâm. Chức năng: tự sinh học phí theo luật của trung tâm và theo dõi công nợ học viên; điểm danh học viên và chấm công giáo viên; tính lương giáo viên chính xác từ chấm công; KPI giáo viên dựa trên lịch sử truy cập và mức sử dụng hệ thống; nhận webhook chuyển khoản SePay, tự gạch nợ khi khớp mã công nợ, giao dịch lệch vào danh sách cần xử lý; đối soát hằng ngày; gửi thông báo học phí và nhắc nợ cho phụ huynh qua Zalo; đồng bộ doanh số và hóa đơn sang MISA. Triển khai trên Cloudflare, mã nguồn trên GitHub.

Tài liệu dự án: [PROJECT.md](PROJECT.md) · tiến độ: [PROGRESS.md](PROGRESS.md).

## Bắt đầu

1. Vào thư mục dự án: `cd english-center-manager`
2. Cài phụ thuộc: `pnpm install --frozen-lockfile`
3. Chạy bản dev: `pnpm dev`, rồi mở http://127.0.0.1:4317
4. Mở agent trong thư mục dự án và gọi `/factory` (Claude Code); host khác đọc `AGENTS.md`
5. Xem tiến độ trên trình duyệt: `python3 .xtemplates/scripts/xt.py app`
6. Luật và quyết định: `AGENTS.md`, `PROJECT.md`, `BLUEPRINT.md`

---

Áp dụng từ phiên bản v3.39.0 của dự án X-Templates (https://github.com/www-donghanhcungban-org/X-Templates).
