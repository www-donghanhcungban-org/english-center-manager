---
status: proposed
implementation-status: not-started
date: 2026-12-06
decision-makers: phiên chính (đề xuất); chủ dự án chốt trước giai đoạn 2
consulted: tài liệu nghiên cứu docs/research/2026-12-06-tich-hop-va-kha-thi.md
informed: chủ trung tâm
---

# ADR-0001: Giữ ứng dụng dạng container Node + PostgreSQL di động; đích giai đoạn 2 mặc định Cloudflare Containers, chốt sau spike và ý kiến pháp lý

## Bối cảnh và vấn đề (Context and Problem Statement)
Chủ dự án muốn triển khai trên Cloudflare. Ứng dụng dựng từ gói `web-api-ts`: Node + TypeScript, máy chủ `node:http`, PostgreSQL với RLS theo tenant, worker job lũy đẳng (D-001, D-002). Sổ công nợ cần transaction nhiều bước, khoá dòng và ràng buộc chặt (D-003). Luật 91/2025/QH15 Điều 20 coi việc "sử dụng nền tảng ở ngoài lãnh thổ" để xử lý dữ liệu thu tại Việt Nam là chuyển dữ liệu xuyên biên giới, phải nộp hồ sơ đánh giá tác động trong 60 ngày và không có miễn trừ cho doanh nghiệp nhỏ. Giai đoạn 1 chạy bản dev Docker Compose của gói, nên quyết định này chỉ ràng buộc giai đoạn 2.

## Yếu tố quyết định (Decision Drivers)
- Đúng tiền: transaction tương tác, `SELECT … FOR UPDATE`, RLS — không được hạ khi đổi nền tảng.
- Pháp lý: dữ liệu trẻ em và lịch sử giao dịch ngân hàng (dữ liệu nhạy cảm theo NĐ 356/2025 Điều 4); vị trí xử lý và lưu trữ ảnh hưởng nghĩa vụ Điều 20.
- Một người vận hành: ít thành phần, có quay lui, ít viết lại mã.
- Chủ dự án đã chọn Cloudflare (ràng buộc mềm).

## Các phương án đã cân nhắc (Considered Options)
1. Cloudflare Containers chạy nguyên image Node của gói + PostgreSQL có quản lý (TLS)
2. Cloudflare Workers (`nodejs_compat`) + Hyperdrive + PostgreSQL có quản lý
3. Cloudflare Workers + D1
4. VPS/máy chủ đặt tại Việt Nam chạy Docker Compose (ứng dụng + PostgreSQL), Cloudflare chỉ làm DNS (không proxy dữ liệu) hoặc không dùng

## Quyết định (Decision Outcome)
Đề xuất **phương án 1** làm đích mặc định, **phương án 4** là đường lùi pháp lý; loại phương án 3. Chốt (`status: accepted`) chỉ khi đủ hai điều kiện trước giai đoạn 2: (a) spike triển khai image hiện có lên Containers kết nối PostgreSQL qua TLS chạy xanh bộ test + smoke; (b) ý kiến pháp lý về Điều 20 cho cấu hình đã chọn (vị trí PostgreSQL, Cloudflare có xử lý dữ liệu hay chỉ phân giải DNS). Nếu ý kiến pháp lý đòi xử lý trong nước hoặc chi phí tuân thủ hồ sơ 60 ngày không chấp nhận được, chọn phương án 4.

Lý do: phương án 1 chạy được mã của gói gần như nguyên vẹn (không phải viết lại lớp HTTP, không đổi driver), giữ nguyên PostgreSQL/RLS mà sổ công nợ cần; phương án 2 phải chuyển `node:http` sang handler `fetch` và kiểm Kysely trên Workers (tài liệu Cloudflare không nhắc Kysely); phương án 3 mâu thuẫn D-002/D-003.

Phiên bản/nguồn đã xác minh (2026-12-06, chi tiết và URL ở tài liệu nghiên cứu §5):
- Cloudflare Containers GA ngày 13/04/2026, cần gói Workers Paid; instance tới `standard-4` (4 vCPU, 12 GiB, 20 GB đĩa); 50 GB lưu image/tài khoản.
- Hyperdrive hỗ trợ node-postgres (`pg` ≥ 8.16.3, bắt buộc `nodejs_compat`), bắt buộc TLS; ~20 kết nối origin ở gói Free.
- D1: không cho BEGIN/COMMIT (chỉ `batch()`), mỗi DB đơn luồng, tối đa 10 GB.
- Giá Workers Paid, PostgreSQL có quản lý: (chưa xác minh).

### Hệ quả (Consequences)
- Tốt: mã giai đoạn 1 không phụ thuộc nền tảng; đổi đích chỉ là đổi lệnh `deploy_<env>` trong `xt.yaml`; rollback theo artifact có digest của gói.
- Xấu / đánh đổi chấp nhận: thêm chi phí gói Workers Paid và PostgreSQL có quản lý; phải lập hồ sơ chuyển dữ liệu xuyên biên giới nếu PostgreSQL hoặc xử lý đặt ngoài Việt Nam; chưa có câu trả lời về cách Containers kết nối PostgreSQL trong mạng riêng (Hyperdrive/Tunnel) — spike phải làm rõ.
- Việc phải làm tiếp: PLAN giai đoạn 2 thêm task spike Containers + task DPIA/hồ sơ Điều 20; PROJECT Q-7.

### Xác nhận (Confirmation)
- Giai đoạn 1: `rg -n "cloudflare|wrangler" src/ package.json` không có kết quả (mã không khoá vào nền tảng).
- Giai đoạn 2: `xt.yaml` có `deploy_staging`/`smoke_staging`/`digest_staging`; `python3 .xtemplates/scripts/xt.py deploy run --env staging --json` xanh; ADR này đổi `status: accepted` (hoặc ADR mới thay thế) kèm link ý kiến pháp lý.

## Ưu / nhược từng phương án (Pros and Cons of the Options)
### 1. Cloudflare Containers + PostgreSQL có quản lý
- Tốt: chạy image Node hiện có; giữ PostgreSQL/RLS/transaction; đúng ý chủ dự án; GA.
- Trung lập: tính phí theo CPU hoạt động; cần gói Paid.
- Xấu: thành phần mới với một người vận hành; dữ liệu đi qua nền tảng ngoài lãnh thổ (Điều 20); kết nối DB riêng cần làm rõ.

### 2. Workers + Hyperdrive + PostgreSQL
- Tốt: rẻ khi tải thấp, khởi động nhanh, Hyperdrive giữ pool.
- Trung lập: `pg` là driver được khuyến nghị.
- Xấu: viết lại lớp HTTP từ `node:http`; worker job nền của gói (lease, vòng lặp) không hợp mô hình request; Kysely chưa xác minh; Hyperdrive Free ~20 kết nối; cùng vấn đề Điều 20.

### 3. Workers + D1
- Tốt: rẻ nhất, không vận hành DB, Time Travel 30 ngày.
- Xấu: không transaction tương tác, không khoá dòng, không RLS, ghi đơn luồng — trái D-002/D-003; phải viết lại tầng dữ liệu.

### 4. VPS tại Việt Nam + Docker Compose
- Tốt: gần nguyên bản dev của gói; dữ liệu ở trong nước — giảm rủi ro Điều 20; chi phí dự đoán được.
- Trung lập: có thể vẫn dùng Cloudflare cho DNS.
- Xấu: tự vá hệ điều hành, sao lưu, giám sát; không đúng mong muốn "deploy trên Cloudflare" của chủ dự án.
