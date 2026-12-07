# SPEC-thu-hoc-phi — Học phí tự sinh, sổ công nợ, tự gạch nợ SePay, đối soát ngày

| Trường | Giá trị |
|---|---|
| ID tính năng | F-002, F-003, F-004, F-005 (yêu cầu gốc: R-001, R-002) |
| Trạng thái | Draft |
| Phiên bản | 3 — thay đổi: xem cuối file |
| Chủ spec | phiên chính (agent) · Duyệt bởi: chưa — chủ trung tâm xác nhận luật học phí (Q-1) khi trình MVP |
| Hồ sơ/quy mô | web-app + education / S |

Quyết định nền: D-003 (tiền số nguyên, sổ append-only), D-004 (adapter + giả lập), D-005 (quy tắc khớp), D-009 (xác thực webhook HMAC-SHA256). Định dạng webhook SePay và cách xác thực: `docs/research/2026-12-06-tich-hop-va-kha-thi.md` §1 — mọi trường dùng ở đây phải khớp tài liệu đó; tài liệu đổi thì sửa SPEC trước khi sửa mã.

## 1. User story
Là kế toán trung tâm, tôi muốn hệ thống tự sinh phiếu thu học phí mỗi kỳ và tự gạch nợ khi phụ huynh chuyển khoản đúng mã, để cuối ngày tôi chỉ xử lý các giao dịch lệch và đóng sổ đối soát trong vài phút.

## 2. Tiêu chí chấp nhận (Given/When/Then)
| Tiêu chí | Scenario | Test |
|---|---|---|
| `AC-001` | S-001 | chuyển khoản đúng mã + đúng số tiền → phiếu "đã thu", số dư học viên = 0 |
| `AC-002` | S-002 | sai mã / thiếu / thừa tiền → mục lệch, phiếu giữ nguyên, sổ không đổi |
| `AC-003` | S-003 | bảng ca luật học phí cho ra đúng số tiền từng dòng |
| `AC-004` | S-004 | chạy sinh học phí cùng kỳ hai lần → không phiếu trùng |
| `AC-005` | S-005 | webhook thiếu/sai chữ ký HMAC hoặc timestamp lệch > 5 phút → 401, không lưu gì |
| `AC-006` | S-006 | cùng một giao dịch SePay gửi lại (kể cả đồng thời) → ghi có đúng một lần |
| `AC-007` | S-007 | phụ huynh/giáo viên không xem/sửa được công nợ học viên khác |
| `AC-008` | S-008 | đối soát ngày: tổng tiền vào = đã gạch + lệch; ngày đã khoá không đổi được |
| `AC-009` | S-009 | giao dịch bị lỡ webhook được bù từ sao kê, không bị tính hai lần khi webhook đến muộn |
| `AC-010` | S-010 | bất biến sổ cái (§7 "Đúng tiền") giữ đúng sau một chuỗi thao tác ngẫu nhiên dài, có seed cố định |

### S-001 Thu đúng mã, đúng tiền (đường chính)
- Given học viên "An" có phiếu thu kỳ 2027-01 số tiền 1.800.000 đ, mã thanh toán `HP7K3M9Q2`, trạng thái "chưa thu"
- When SePay gửi webhook giao dịch tiền vào 1.800.000 đ, nội dung "CHUYEN TIEN HP7K3M9Q2 NGUYEN VAN AN"
- Then sổ công nợ có một bút toán ghi có 1.800.000 đ tham chiếu id giao dịch SePay; phiếu "đã thu"; số dư của An = 0; webhook nhận HTTP 200, `Content-Type: application/json`, body đúng `{"success": true}` trong < 30 giây (điều kiện thành công của SePay — tài liệu nghiên cứu §1)

### S-002 Giao dịch lệch (Scenario Outline)
- Given phiếu `HP7K3M9Q2` 1.800.000 đ "chưa thu"
- When webhook tiền vào với <nội dung> và <số tiền>
- Then tạo mục lệch lý do <lý do>, phiếu không đổi, sổ không có bút toán mới, webhook vẫn nhận phản hồi thành công (đã lưu, không để SePay gửi lại)
- Examples:

| nội dung | số tiền | lý do |
|---|---|---|
| "HP7K3M9Q2" | 1.500.000 | `underpaid` |
| "HP7K3M9Q2" | 2.000.000 | `overpaid` |
| "hoc phi be An" | 1.800.000 | `no_code` |
| "HP0000000" | 1.800.000 | `unknown_code` (sai chữ số kiểm hoặc không tồn tại) |
| "HP7K3M9Q2 HP8B2C4D5" | 3.600.000 | `multiple_codes` |
| "HP7K3M9Q2" (phiếu đã thu) | 1.800.000 | `already_paid` |
| giao dịch tiền ra | 1.800.000 | bỏ qua, chỉ lưu thô (`transfer_out`) |

### S-003 Luật học phí (Scenario Outline — mặc định chờ chủ xác nhận Q-1)
- Given luật của lớp là <luật>, học viên có <dữ kiện>
- When sinh học phí kỳ tháng 2027-01
- Then số tiền phiếu = <kết quả> (đồng, số nguyên)
- Examples:

| luật | dữ kiện | kết quả |
|---|---|---|
| theo tháng 1.800.000 | ghi danh cả tháng | 1.800.000 |
| theo tháng 1.800.000 | ghi danh từ ngày 16/01 (tháng 31 ngày, 8 buổi, còn 4 buổi) | 900.000 (tính theo buổi còn lại, D mặc định) |
| theo buổi 200.000 | 8 buổi lịch, 1 vắng có phép báo trước ≥ 24 h | 1.400.000 |
| theo buổi 200.000 | 8 buổi lịch, 1 vắng không phép | 1.600.000 |
| theo tháng 1.800.000 | giảm anh chị em 10% | 1.620.000 |
| theo tháng 1.800.000 | học bổng 500.000 + giảm 10% | 1.120.000 (trừ % trước, trừ số tiền sau; D mặc định) |
| theo khoá 5.400.000 (3 tháng) | đóng một lần | 5.400.000 ở kỳ đầu, kỳ sau 0 (không sinh phiếu) |
| theo tháng 1.800.000 | giảm 100% | không sinh phiếu 0 đ; ghi nhật ký miễn |

### S-004 Sinh lại cùng kỳ
- Given đã sinh học phí kỳ 2027-01 cho lớp A
- When kế toán chạy lại sinh học phí kỳ 2027-01 cho lớp A (kể cả hai lần đồng thời)
- Then không tạo phiếu mới cho học viên đã có phiếu kỳ đó; học viên mới ghi danh sau lần chạy trước thì được tạo phiếu; báo cáo "tạo n, bỏ qua m"

### S-005 Xác thực webhook
- Given secret HMAC cấu hình trên server (`SEPAY_WEBHOOK_SECRET`); SePay ký `HMAC-SHA256(secret, "{timestamp}.{raw_body}")`, gửi `X-SePay-Signature: sha256={hex}` và `X-SePay-Timestamp` (Unix giây)
- When yêu cầu tới `POST /v1/webhooks/sepay` thiếu một trong hai header, chữ ký sai, chữ ký tính trên body đã parse lại thay vì raw body, timestamp lệch giờ server > 300 giây, hoặc thân > 64 KiB
- Then 401 (xác thực) / 413 (kích thước), không ghi bản thô, không lộ lý do chi tiết; so sánh chữ ký bằng hằng thời gian (`timingSafeEqual`) trên raw body đúng byte

### S-006 Gửi lại và đồng thời
- Given giao dịch SePay id `92704` đã xử lý
- When SePay gửi lại cùng id (retry), hoặc hai yêu cầu cùng id tới đồng thời
- Then đúng một bản ghi giao dịch, tối đa một bút toán ghi có; các lần sau vẫn trả HTTP 200 + `{"success": true}` mà không xử lý lại (SePay coi phản hồi khác là lỗi và gửi lại, kể cả khi admin bấm phát lại)

### S-007 Phân quyền
- Given phụ huynh P chỉ liên kết với học viên An; giáo viên G dạy lớp A
- When P xem công nợ của học viên Bình; G gọi API gán tay giao dịch lệch
- Then 404 cho P (không lộ tồn tại), 403 cho G; chỉ vai kế toán/quản lý xem và xử lý giao dịch lệch

### S-008 Đối soát ngày
- Given ngày 2027-01-05 (giờ Việt Nam, UTC+7) có 40 giao dịch tiền vào
- When job đối soát chạy sau 23:59 giờ Việt Nam hoặc kế toán bấm "chốt ngày"
- Then báo cáo: tổng tiền vào = tổng đã tự gạch + tổng gán tay + tổng lệch còn mở (khớp từng đồng); khi kế toán khoá ngày, mọi thay đổi sau đó vào ngày khác bằng bút toán điều chỉnh, ngày đã khoá không đổi số

### S-009 Giao dịch bị lỡ webhook
- Given SePay gửi webhook giao dịch `referenceCode` = `FT27005ABC` 8 lần trong ~33 phút đều thất bại (server sập) và đánh dấu Failed
- When kế toán nhập sao kê ngân hàng (CSV) của ngày đó ở giai đoạn 1 — hoặc job đối soát kéo danh sách giao dịch từ API SePay ở giai đoạn 2
- Then giao dịch thiếu được tạo với nguồn `statement_import`/`sepay_pull`, đi qua cùng bộ khớp (S-001/S-002); giao dịch đã có (trùng `provider_tx_id`, hoặc trùng `referenceCode` + số tiền + ngày) bị bỏ qua; nếu sau đó webhook phát lại tới muộn với cùng `referenceCode` thì không tạo ghi có thứ hai — mục trùng nghi vấn vào danh sách lệch `possible_duplicate`

### S-010 Bất biến sổ cái dưới chuỗi thao tác ngẫu nhiên (§7 "Đúng tiền")
- Given nhiều học viên, lớp và phiếu thu đã tạo
- When chạy một chuỗi dài thao tác ngẫu nhiên có seed cố định (thu đúng, sai mã, thiếu/thừa tiền, gửi lại, gửi đồng thời, nhập sao kê, webhook muộn, gán tay, hủy phiếu…), kiểm bất biến sau mỗi thao tác
- Then với mọi học viên: `balance_vnd = Σdebit − Σcredit − Σreversal`; mỗi giao dịch SePay sinh ≤ 1 ghi có; mỗi phiếu có đúng một debit; phiếu void có đúng một reversal bằng debit gốc

## 3. Ca biên (bắt buộc rà đủ 8 nhóm)
| Nhóm | Ca cụ thể | Hành vi mong đợi | Scenario |
|---|---|---|---|
| Rỗng/null | nội dung CK rỗng; `code` của SePay null | `no_code` (tự trích mã từ nội dung, không tin riêng trường `code`) | S-002 |
| Cực đại/độ dài | nội dung dài, số tiền > 2^53 | lưu thô; số tiền dùng bigint/chuỗi số, từ chối giá trị không phải số nguyên dương | S-002 |
| Trùng lặp/idempotency | SePay retry; chạy sinh học phí 2 lần | một bản ghi, một bút toán | S-004, S-006 |
| Song song | 2 webhook cùng id; 2 webhook khác id cùng một phiếu | khoá theo id giao dịch; phiếu chỉ đóng một lần, giao dịch thứ hai `already_paid` | S-006 |
| Mất mạng giữa chừng | lỗi DB sau khi nhận webhook | không trả thành công khi chưa lưu bền bản thô → SePay gửi lại | S-006 |
| Thời gian/múi giờ | giao dịch 23:59:30 giờ VN; `transactionDate` không có múi giờ | lưu UTC; diễn giải `transactionDate` theo giờ Việt Nam; ngày đối soát theo giờ VN | S-008 |
| Quyền | phụ huynh, giáo viên, kế toán cơ sở khác | xem S-007; kế toán thấy mọi cơ sở trong tenant (D-002) | S-007 |
| Tiền/đơn vị | giảm % ra số lẻ | đồng, số nguyên; làm tròn xuống tới đồng (D mặc định, chờ Q-1) | S-003 |

## 4. Dữ liệu
| Thực thể | Trường | Kiểu | Ràng buộc | Ai đọc/ghi |
|---|---|---|---|---|
| `invoices` | id, tenant_id, student_id, enrollment_id, period (YYYY-MM), amount_vnd, payment_code, status, created_by | uuid, bigint | unique(tenant_id, enrollment_id, period); unique(tenant_id, payment_code); amount_vnd > 0 | kế toán ghi; phụ huynh đọc của con |
| `ledger_entries` | id, tenant_id, student_id, invoice_id?, kind (debit/credit/reversal), amount_vnd, source (invoice/bank_tx/manual), source_ref, actor, at | bigint > 0 | chỉ INSERT (quyền DB không có UPDATE/DELETE) | hệ thống, kế toán |
| `bank_transactions` | id, tenant_id, provider (`sepay`), source (`webhook`/`statement_import`/`sepay_pull`), provider_tx_id, reference_code, raw jsonb, amount_vnd, direction, content, occurred_at, received_at, match_status | | unique(tenant_id, provider, provider_tx_id) khi có; chỉ mục (tenant_id, reference_code, amount_vnd, occurred_at::date) để phát hiện trùng chéo nguồn | hệ thống ghi; kế toán đọc |
| `payment_exceptions` | id, tenant_id, bank_tx_id, reason, status (open/assigned/refunded_offline/ignored), resolved_by, note | | một mở/giao dịch | kế toán/quản lý |
| `reconciliation_days` | tenant_id, day (giờ VN), totals jsonb, locked_at, locked_by | | unique(tenant_id, day) | kế toán |

- Thay đổi schema: migration 0009–0012 (có `down`), xem PLAN T-007, T-009, T-011, T-015.
- Mã thanh toán: tiền tố `HP` + 6 ký tự Crockford base32 (bỏ I, L, O, U) + 1 ký tự kiểm; không chứa dữ liệu cá nhân; duy nhất trong tenant.

## 5. Giao diện / API
- Hợp đồng API: `contract/openapi.json` (thêm `/v1/invoices`, `/v1/students/{id}/ledger`, `/v1/webhooks/sepay`, `/v1/payment-exceptions`, `/v1/reconciliation/{day}`) — cập nhật ở T-006/T-010/T-011.
- Trạng thái UI: đang tải / rỗng / lỗi / thành công cho mọi màn kế toán; danh sách lệch có bộ lọc lý do.
- Tiếp cận: WCAG 2.2 AA (IND-EDU-009); số tiền hiển thị định dạng `1.800.000 ₫`.

## 6. Lỗi
| Mã lỗi | Khi nào | HTTP/exit code | Thông điệp cho người dùng | Scenario |
|---|---|---|---|---|
| `unauthorized` | webhook thiếu header, sai chữ ký, timestamp lệch > 300 s | 401 | — (máy gọi) | S-005 |
| `payload_too_large` | thân > 64 KiB | 413 | — | S-005 |
| `invalid_payload` | thiếu trường bắt buộc/sai kiểu | 400 (lưu bản thô để điều tra) | — | S-002 |
| `period_locked` | sửa phiếu/ngày đã khoá | 409 | "Kỳ/ngày đã khoá — tạo bút toán điều chỉnh" | S-008 |
| `not_found` | xem dữ liệu ngoài quyền | 404 | "Không tìm thấy" | S-007 |

## 7. Yêu cầu phi chức năng của tính năng
| Thuộc tính | Ngưỡng | Nguồn | Cách đo |
|---|---|---|---|
| Đúng tiền | bất biến Σghi nợ − Σghi có − Σđảo = Σsố dư; mỗi giao dịch ≤ 1 ghi có | D-003, D-005 | test thuộc tính (nhiều chuỗi sự kiện ngẫu nhiên) |
| Thời gian phản hồi webhook | p95 < 1 s, luôn < 30 s (SePay tính quá 30 s là lỗi); khớp có thể chạy sau khi đã lưu bền | tài liệu nghiên cứu §1 | test |
| Dấu vết | mọi thao tác tay (gán, hoàn, khoá) có người + thời điểm + lý do | IND-EDU-005 (tinh thần append-only) | test |

## 8. Hành vi AI (nếu tính năng dùng model)
- Không dùng model. Nội dung chuyển khoản là đầu vào không tin cậy: chỉ trích mã theo biểu thức chính quy, không diễn giải.

## Thay đổi
- v1 2026-12-06: bản đầu (phiên chính) — luật học phí ở S-003 là mặc định chờ Q-1.
- v2 2026-12-06: theo nghiên cứu đã xác minh — xác thực HMAC-SHA256 (D-009), phản hồi `{"success": true}` kể cả khi trùng, thêm S-009/AC-009 bù giao dịch bị lỡ sau ~33 phút retry.
- v3 2026-12-07: thêm S-010/AC-010 gắn ID kịch bản cho test thuộc tính bất biến sổ cái đã có ở §7 "Đúng tiền" (D-020) — không đổi luật nghiệp vụ, chỉ đặt tên cho ca đã yêu cầu từ v1 để bộ khoá nghiệm thu (`acceptance lock`) nhận diện được file kiểm bất biến.
