---
title: Việc chỉ chủ trung tâm làm một lần
kind: runbook
updated: 2026-12-06
---

# Việc chỉ chủ trung tâm làm một lần

Giai đoạn 1 chạy hoàn toàn trên máy của dự án, không cần tài khoản ngoài. Sang giai đoạn 2 (dùng thật) có những việc chỉ chủ trung tâm làm được: mở tài khoản, ký hợp đồng, trả lời ba câu hỏi nghiệp vụ. Tài liệu này gom chúng ở một chỗ. Không việc nào ở đây chặn giai đoạn 1.

## 1. Xem thử ngay, không cần tài khoản nào

Cần Linux x86_64 có Docker Compose v2, Node 24 và CPython 3.15 (xem `tests_e2e/README.md`). Từ gốc repo:

```bash
bash tests_e2e/preview.sh                    # dựng bản dev, nạp dữ liệu giả, chạy kiểm bằng trình duyệt
node scripts/dev-preview.mjs credentials     # xem tài khoản đăng nhập (terminal riêng)
node scripts/dev-preview.mjs stop            # dừng
```

Mở <http://127.0.0.1:4317/> và đăng nhập bằng tài khoản `owner@example.test` (quản lý). Dữ liệu giả (`ops/dev/demo-data.ts`) gồm 2 cơ sở, 6 lớp (4 theo tháng/trọn khoá, 2 theo buổi), 8 giáo viên, 60 học viên, điểm danh và chấm công của tháng trước, 60 phiếu học phí, 55 giao dịch ngân hàng giả (5 giao dịch lệch ≈ 9%: thiếu tiền, thừa tiền, không mã, mã lạ) và bảng lương nháp để thử khoá kỳ. Muốn bản dev trống: đặt `XT_DEMO_DATA=0` cho dịch vụ `app` trong `ops/dev/compose.yaml`.

Các thử nghiệm nên làm: giao dịch lệch → gán tay vào phiếu; đối soát ngày → khoá; chấm công → lương → khoá kỳ (sau khoá không sửa được công của tháng đó); phụ huynh xem khoản cần đóng kèm mã QR. Tài khoản `parent` và `teacher` tạo ở màn **Tài khoản** (quản lý).

## 2. Ba câu hỏi cần chủ trung tâm trả lời

Agent đã chọn mặc định an toàn và ghi lại; chủ trung tâm xác nhận hoặc sửa trước khi dùng thật (`PROJECT.md` mục câu hỏi mở):

| Câu | Nội dung | Mặc định đang dùng |
|---|---|---|
| Q-1 | Luật học phí: tính theo tháng, trọn khoá, theo buổi; giảm giá; học viên vào giữa tháng | Hợp đồng API §3 (làm tròn xuống đồng, giảm % trước giảm tiền, kết quả 0 thì không sinh phiếu) |
| Q-2 | Luật lương: theo buổi hay giờ hay lớp; phụ cấp, phạt đi muộn; giáo viên nước ngoài | D-018: đơn giá theo buổi có ngày hiệu lực, phụ cấp/khấu trừ nhập tay, khoá kỳ bất biến (hợp đồng §12) |
| Q-3 | Tiền thừa/thiếu khi chuyển khoản | D-005: luôn vào danh sách lệch để kế toán xử lý, không tự gạch |

Gửi kèm 3 tháng bảng tính mẫu (đã ẩn danh) để đối chiếu với kết quả của hệ thống.

## 3. Tài khoản và hợp đồng bên ngoài (giai đoạn 2)

Chưa việc nào dưới đây được làm. Mỗi dòng có kế hoạch B, nên chưa mở được thì dự án vẫn chạy.

| Việc | Bạn làm | Khi nào | Nếu chưa có |
|---|---|---|---|
| SePay gói có API, liên kết ngân hàng của pháp nhân | Mở tài khoản, liên kết ngân hàng, tạo khoá HMAC (≥ 16 ký tự), chọn tiền tố mã `HP` | Trước khi nhận tiền thật | Giả lập `scripts/sepay-sim.ts` (D-004) |
| Zalo OA xác thực + ZBS | Xác thực OA, nạp tiền, gửi duyệt mẫu tin (2–3 ngày làm việc mỗi mẫu) | Trước khi gửi nhắc phí | Cổng phụ huynh, hoặc email/SMS |
| MISA meInvoice | Hợp đồng, chữ ký số, ứng dụng trên MISA Developer Portal (cần GPKD, chờ duyệt) | Trước khi phát hành hóa đơn | Xuất file Excel nhập MISA thủ công |
| Ý kiến pháp lý | Luật sư/kế toán: chuyển dữ liệu xuyên biên giới nếu dùng Cloudflare (Luật 91/2025 Điều 20); loại hóa đơn học phí (Q-4) | Trước khi chọn nơi đặt máy chủ | VPS đặt tại Việt Nam (`docs/adr/0001-trien-khai-cloudflare.md`) |
| Cloudflare + tên miền | Mở tài khoản, trỏ tên miền | Sau ý kiến pháp lý | Docker Compose trên VPS |

Khi có khoá, đặt vào biến môi trường của nơi chạy hoặc file `.env` cục bộ (đã gitignore). **Không dán khoá vào chat, commit hay log.** Biến đang dùng: `DATABASE_URL`, `SEPAY_WEBHOOK_SECRET`; tuỳ chọn `PORT`, `LOGIN_CONCURRENCY`, `PG_CONNECT_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`. Nhóm `ZALO_*`, `MISA_*` sẽ thêm ở giai đoạn 2.

## 4. Trước khi nạp dữ liệu thật

Dự án dừng ở các điểm sau và chờ bạn (AGENTS.md §6):

1. Nối webhook với tài khoản SePay/ngân hàng thật.
2. Nạp dữ liệu học viên, phụ huynh thật. Cần đã có cách thông báo và lấy đồng ý của người giám hộ cho học viên dưới 16 tuổi (hệ thống chặn ghi danh khi chưa có).
3. Gửi Zalo ZNS thật; phát hành hóa đơn điện tử thật trên MISA.
4. Bộ nghiệm thu độc lập (T-002) cần được một người viết độc lập khoá trước khi có dữ liệu thật.
5. Bản dev dùng tài khoản và dữ liệu giả; **không tái dùng mật khẩu bản dev cho bản thật.**

Tạo trung tâm thật và quản lý đầu tiên (trên CSDL của bạn, mật khẩu ≥ 20 ký tự):

```bash
DATABASE_URL=… node scripts/bootstrap-tenant.ts --name "<tên trung tâm>" --email <email> --password <mật khẩu>
```

## 5. Sao lưu và khôi phục

Chưa có quy trình sao lưu thật vì chưa có dữ liệu thật. Trước điểm dừng số 2 phải có `pg_dump` định kỳ, đã thử khôi phục một lần, và đặt trong `docs/ops/`. Sổ công nợ chỉ thêm, không sửa; sai sót được sửa bằng bút toán đảo, không xoá dòng.
