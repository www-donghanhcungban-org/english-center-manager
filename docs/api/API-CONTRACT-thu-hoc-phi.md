# API-CONTRACT — Thu học phí · phiên bản API v1 · hợp đồng phiên bản 2 · 2026-12-06

> Spec gốc: docs/specs/SPEC-thu-hoc-phi.md (F-002…F-005) · Đây là **hợp đồng công khai** cho bộ nghiệm thu độc lập (T-002): bài nghiệm thu chỉ dùng HTTP và các lệnh khởi động ghi dưới đây, không import mã `src/`, không đọc/ghi bảng DB trực tiếp (trừ tạo/xoá cơ sở dữ liệu thử).
> File máy đọc `contract/openapi.json` sẽ được mở rộng ở T-006/T-010/T-011 theo đúng hợp đồng này; lệch → sửa tài liệu này trước, rồi khoá lại bằng `acceptance amend`.

## 1. Chạy ứng dụng để nghiệm thu
- Cơ sở dữ liệu: bài thử tự tạo một database mới trên máy chủ ở `DATABASE_URL` (vai trò có `CREATEDB`), chạy `node src/migrate.ts up` với `DATABASE_URL` trỏ database đó.
- Tạo trung tâm + quản lý đầu tiên bằng lệnh: `node scripts/bootstrap-tenant.ts --name <tên> --email <email> --password <mật khẩu ≥ 20 ký tự>`; in một dòng JSON `{"tenant_id":"<uuid>","user_id":"<uuid>"}` rồi thoát 0. Người tạo có vai trò `manager`.
- Khởi động: `node src/server.ts` với env `DATABASE_URL`, `PORT` (cổng trống do bài thử chọn), `SEPAY_WEBHOOK_SECRET` (chuỗi bài thử chọn). Sẵn sàng khi `GET /healthz` trả 200.
- Mọi thời điểm trong dữ liệu do bài thử đưa vào (payload webhook, `period`, `start_date`); ứng dụng không được phụ thuộc đồng hồ máy để ra kết quả của các scenario. Ngoại lệ duy nhất: khoá ngày đối soát so `day` với **hôm nay giờ Việt Nam** (§6 `close`), nên bài thử khoá ngày dùng ngày đã qua tính từ hôm nay chứ không dùng ngày cố định.

## 2. Nguyên tắc chung
- JSON UTF-8. ID là UUID. Tiền: số nguyên đồng Việt Nam, trường tên `*_vnd`, luôn ≥ 0 (số không hợp lệ → 422).
- Xác thực: `POST /v1/login` `{"email","password"}` → 200 `{"token":"..."}` (đã có); các endpoint dưới đây dùng `Authorization: Bearer <token>`, trừ webhook SePay.
- Vai trò: `manager` (quản lý), `accountant` (kế toán), `teacher` (giáo viên), `parent` (phụ huynh). Thiếu/sai token → 401. Sai vai trò → 403. Tài nguyên ngoài phạm vi quan hệ của người gọi → 404 (không lộ tồn tại). Mọi tài nguyên thuộc đúng một trung tâm; người của trung tâm khác không thấy gì → 404.
- Lỗi: `{"error":"<mã>"}` với mã ở SPEC §6 (`unauthorized`, `payload_too_large`, `invalid_payload`, `period_locked`, `not_found`, `forbidden`, `invalid_input`).

## 3. Thiết lập dữ liệu (vai trò `manager`)
| Method | Path | Body | Thành công |
|---|---|---|---|
| POST | `/v1/users` | `{"email","password","role"}` role ∈ `accountant`,`manager`,`teacher`,`parent` | 201 `{"id"}` |
| POST | `/v1/branches` | `{"name"}` | 201 `{"id"}` |
| POST | `/v1/bank-accounts` | `{"account_number","gateway"?,"bank_bin"?}` — tài khoản nhận tiền của trung tâm; webhook dùng để biết giao dịch thuộc trung tâm nào; `bank_bin` = mã BIN 6 số của ngân hàng (để dựng QR, §10); số đã được dùng (ở bất kỳ trung tâm nào) → 409 `conflict`. Tạo xong ở trạng thái **chờ xác minh** (AUD-SEC-001, D-026): webhook chỉ định tuyến giao dịch cho trung tâm khi nội dung chuyển khoản chứa đúng `verification_code` trả về ở đây (khi đó tự xác minh ngay); chưa khớp mã thì coi như số chưa ai khai (không ghi gì cho trung tâm đã tạo) | 201 `{"id","verified":false,"verification_code","verify_hint"}` |
| DELETE | `/v1/bank-accounts/{id}` | thu hồi tài khoản đã khai (nhầm số, khai hớt số của trung tâm khác chưa xác minh, hoặc không dùng nữa) — chỉ `manager`, chỉ của trung tâm mình, id không thuộc trung tâm → 404 | 200 `{"id"}` |
| POST | `/v1/teachers` | `{"full_name","user_id"?}` — hồ sơ giáo viên của trung tâm; `user_id` (tuỳ chọn) = `id` do `POST /v1/users` trả về cho tài khoản `role=teacher` cùng trung tâm, để tài khoản đó đăng nhập thấy lớp của mình; `user_id` không tồn tại, của trung tâm khác hoặc không phải `teacher` → 422 `invalid_input`; một tài khoản `teacher` chỉ gắn với **một** hồ sơ giáo viên: gắn lần hai cùng `user_id` → 409 `conflict`; chỉ `manager` gọi được (vai khác → 403) | 201 `{"id"}` |
| POST | `/v1/classes` | `{"branch_id","name","tuition_rule","sessions":["YYYY-MM-DD",…],"teacher_id"?}` — `sessions` là danh sách ngày buổi học đã lên lịch; `teacher_id` (tuỳ chọn) = `id` do **`POST /v1/teachers`** trả về (hồ sơ giáo viên), KHÔNG phải `id` của `POST /v1/users`; `teacher_id` không tồn tại hoặc của trung tâm khác → 404 `not_found`, id có định dạng sai → 422 `invalid_input` | 201 `{"id"}` |
| POST | `/v1/students` | `{"full_name","birth_date":"YYYY-MM-DD","branch_id"}` (bài thử dùng học viên ≥ 16 tuổi tại ngày thử, trừ khi scenario nói khác) | 201 `{"id"}` |
| POST | `/v1/students/{id}/guardians` | `{"user_id"}` — liên kết tài khoản `parent` với học viên | 201 |
| POST | `/v1/enrollments` | `{"student_id","class_id","start_date"}` | 201 `{"id"}` |
| POST | `/v1/enrollments/{id}/discounts` | `{"kind":"percent"\|"amount","value":<số nguyên>,"label"}` | 201 |

`tuition_rule` là một trong:
- `{"type":"monthly","amount_vnd":N}` — mỗi kỳ (tháng) một khoản N.
- `{"type":"course","total_vnd":N,"months":M}` — thu một lần ở kỳ đầu tiên của học viên (kỳ chứa `start_date`), các kỳ sau không sinh phiếu.
- `{"type":"per_session","amount_vnd":N}` — N × số buổi tính phí trong kỳ: mọi buổi trong `sessions` thuộc kỳ và từ `start_date` (đến `end_date` nếu có), trừ buổi có điểm danh `excused_notice` của chính học viên đó (§9, §11 mục 1). Buổi chưa điểm danh, `present`, `absent` đều tính phí. Phiếu đã sinh không đổi khi điểm danh sửa về sau (**chưa thuộc bộ nghiệm thu T-002**).

Tính tiền một phiếu (đồng, số nguyên), theo thứ tự: (1) cơ sở = `amount_vnd` (monthly) hoặc `total_vnd` (course); (2) monthly với `start_date` nằm trong kỳ: cơ sở = làm tròn xuống `amount_vnd × buổi còn lại / tổng buổi của kỳ`, trong đó buổi còn lại = số ngày trong `sessions` thuộc kỳ và ≥ `start_date`; (3) trừ các giảm giá `percent` (cộng dồn phần trăm, làm tròn xuống đồng); (4) rồi trừ các giảm giá `amount`; (5) kết quả < 0 thì 0. Kết quả 0 → **không sinh phiếu**, ghi nhận bỏ qua. *Mặc định chờ chủ trung tâm xác nhận (Q-1).*

## 4. Học phí và công nợ (vai trò `accountant` hoặc `manager`, trừ khi ghi khác)
| Method | Path | Mô tả | Thành công |
|---|---|---|---|
| POST | `/v1/invoices/generate` | `{"period":"YYYY-MM","class_id"?}` — sinh phiếu cho mọi ghi danh còn hiệu lực trong kỳ (chưa có phiếu kỳ đó); chạy lại an toàn, kể cả song song | 200 `{"created":n,"skipped":m}` |
| GET | `/v1/invoices?student_id=&period=&status=` | danh sách phiếu | 200 `{"items":[{"id","student_id","enrollment_id","period","amount_vnd","status","payment_code"}]}` — `status` ∈ `unpaid`,`paid`,`void` |
| POST | `/v1/invoices/{id}/void` | hủy phiếu chưa thu bằng bút toán đảo | 200 `{"status":"void"}`; phiếu đã `paid` → 409 `invalid_state` |
| GET | `/v1/students/{id}/ledger` | sổ công nợ học viên. Người gọi: `accountant`/`manager`; `parent` chỉ của con mình | 200 `{"balance_vnd":N,"entries":[{"kind":"debit"\|"credit"\|"reversal","amount_vnd","source":"invoice"\|"bank_tx"\|"manual","source_ref","invoice_id"}]}` |

- `payment_code`: khớp `^HP[0-9A-HJKMNP-TV-Z]{7}$` (chữ Crockford base32 viết hoa, bỏ I, L, O, U; ký tự cuối là ký tự kiểm), duy nhất trong trung tâm, không chứa dữ liệu cá nhân.
- `balance_vnd` = tổng `debit` − tổng `credit` − tổng `reversal`: số tiền học viên còn nợ. Sinh phiếu → ghi một `debit` bằng `amount_vnd`; thu tiền khớp → một `credit`; hủy phiếu → một `reversal` bằng `debit` gốc. Sổ chỉ thêm, không sửa/xoá.

## 5. Webhook SePay (không dùng Bearer)
`POST /v1/webhooks/sepay`, `Content-Type: application/json`.
- Header bắt buộc: `X-SePay-Timestamp` (Unix giây) và `X-SePay-Signature: sha256=<hex>` với `hex = HMAC-SHA256(SEPAY_WEBHOOK_SECRET, "<timestamp>.<raw_body>")` tính trên đúng byte thân yêu cầu. Thiếu header, sai chữ ký, hoặc timestamp lệch giờ máy chủ quá 300 giây → 401 `{"error":"unauthorized"}`, không lưu gì. Thân > 64 KiB → 413.
- Thân (theo tài liệu SePay đã xác minh, `docs/research/2026-12-06-tich-hop-va-kha-thi.md` §1): `{"id":<int>,"gateway","transactionDate":"YYYY-MM-DD HH:mm:ss" (giờ Việt Nam),"accountNumber","code":<string|null>,"content","transferType":"in"|"out","transferAmount":<int>,"accumulated":<int>,"subAccount":<string|null>,"referenceCode","description"}`. Trung tâm được xác định bằng `accountNumber` đã khai ở `/v1/bank-accounts`; không khớp trung tâm nào → vẫn 200 `{"success":true}` nhưng không ghi gì vào dữ liệu của bất kỳ trung tâm (ghi log vận hành).
- Thành công — **kể cả khi giao dịch trùng id đã xử lý, giao dịch tiền ra, hoặc tạo mục lệch** — luôn: HTTP 200, `{"success":true}`, trong vòng 30 giây. Chỉ trả khi đã lưu bền bản ghi giao dịch.
- Ứng dụng tự trích mã thanh toán từ `content` (không tin riêng trường `code`): tìm chuỗi khớp `HP[0-9A-HJKMNP-TV-Z]{7}` không phân biệt hoa/thường, hợp lệ khi ký tự kiểm đúng và có phiếu tương ứng.

Kết quả xử lý một giao dịch `in`:
| Điều kiện | Kết quả |
|---|---|
| đúng một mã hợp lệ, phiếu `unpaid`, `transferAmount` = `amount_vnd` | một `credit` ở sổ, phiếu `paid`, giao dịch `matched` |
| đúng một mã hợp lệ nhưng số tiền nhỏ hơn / lớn hơn | mục lệch `underpaid` / `overpaid`; sổ và phiếu không đổi |
| không có mã trong `content` | mục lệch `no_code` |
| có chuỗi dạng mã nhưng sai ký tự kiểm hoặc không có phiếu | mục lệch `unknown_code` |
| hai mã khác nhau trở lên | mục lệch `multiple_codes` |
| mã hợp lệ nhưng phiếu đã `paid` hoặc `void` | mục lệch `already_paid` |
| giao dịch `out` | chỉ lưu; không mục lệch, không đổi sổ |

## 6. Giao dịch lệch và đối soát (`accountant`/`manager`)
| Method | Path | Mô tả | Thành công |
|---|---|---|---|
| GET | `/v1/payment-exceptions?status=open` | danh sách | 200 `{"items":[{"id","bank_tx_id","reason","status","amount_vnd","content","transaction_day":"YYYY-MM-DD"}]}`; `reason` ∈ `underpaid`,`overpaid`,`no_code`,`unknown_code`,`multiple_codes`,`already_paid`,`possible_duplicate`; `status` ∈ `open`,`assigned`,`refunded_offline`,`ignored` |
| POST | `/v1/payment-exceptions/{id}/assign` | `{"invoice_id","note"}` — gán tay vào phiếu `unpaid`; ghi một `credit` bằng số tiền giao dịch, nguồn `manual`; phiếu `paid` nếu đủ tiền | 200 `{"status":"assigned"}`; `teacher`/`parent` gọi → 403; ngày giao dịch đã khoá → 409 `period_locked` |
| POST | `/v1/payment-exceptions/{id}/resolve` | `{"outcome":"refunded_offline"\|"ignored","note"}` | 200 |
| GET | `/v1/reconciliation/{day}` | `day` = `YYYY-MM-DD` theo giờ Việt Nam | 200 `{"day","total_in_vnd","auto_matched_vnd","manually_assigned_vnd","open_exceptions_vnd","resolved_other_vnd","locked":bool}`; luôn `total_in_vnd` = tổng bốn khoản còn lại |
| POST | `/v1/reconciliation/{day}/close` | khoá ngày; kiểm quyền (403) đi trước kiểm đầu vào; `day` sai định dạng hoặc **ở tương lai theo giờ Việt Nam** (`day` > hôm nay giờ VN) → 422 `invalid_input` (hôm nay và ngày đã qua khoá được) | 200 `{"locked":true}` |
| POST | `/v1/bank-transactions/import` | bù giao dịch bị lỡ webhook: `{"items":[{"reference_code","transaction_date":"YYYY-MM-DD HH:mm:ss","account_number","amount_vnd","content","transfer_type"}]}` | 200 `{"created":n,"skipped":m,"flagged":k}` |

- Nhập sao kê: mỗi dòng đi qua đúng bộ khớp ở §5. Dòng trùng một giao dịch đã có (cùng `reference_code`, cùng số tiền, cùng ngày giờ VN) → `skipped`. Nếu một webhook về muộn trùng `reference_code` + số tiền + ngày với giao dịch đã nhập từ sao kê → không ghi `credit` thứ hai; tạo mục lệch `possible_duplicate`.
- Giờ giao dịch lưu UTC; ngày đối soát = ngày theo giờ Việt Nam (UTC+7) của `transactionDate`/`transaction_date`.

## 7. Phân quyền tóm tắt
| Hành động | manager | accountant | teacher | parent |
|---|---|---|---|---|
| thiết lập dữ liệu §3 | có | không (403) | không | không |
| sinh/xem/hủy phiếu, xử lý lệch, đối soát §4–§6 | có | có | không | không |
| xem sổ công nợ | mọi học viên | mọi học viên | không | chỉ con mình (khác → 404) |

## 8. Quy ước bổ sung (hợp đồng v2 — chốt các chỗ tác giả nghiệm thu nêu mơ hồ, D-011)
1. **Giảm giá:** các `percent` cộng số học (10% + 5% = 15%) rồi áp một lần: `sau_% = cơ_sở − floor(cơ_sở × tổng_% / 100)`; tổng % > 100 → 422 `invalid_input` khi tạo discount; `value` âm hoặc không nguyên → 422 `invalid_input`.
2. **`source_ref` của sổ:** không bao giờ null. `source = invoice` → id phiếu; `bank_tx` → id bản ghi giao dịch ngân hàng (duy nhất cho mỗi giao dịch; một giao dịch tạo tối đa một `credit`); `manual` → id mục lệch được gán.
3. **Nhập sao kê** `{"created","skipped","flagged"}`: `created` = số dòng tạo thành giao dịch mới (gồm cả dòng thành mục lệch); `skipped` = số dòng trùng giao dịch đã có; `flagged` = số dòng trong `created` đã sinh mục lệch. Khớp trùng sao kê: cùng `reference_code`, cùng số tiền và cùng **ngày** theo giờ Việt Nam.
4. **Thứ tự lý do lệch khi nhiều điều kiện cùng đúng:** `multiple_codes` (≥ 2 mã *khác nhau*; cùng một mã lặp lại chỉ tính một) → `unknown_code` → `already_paid` → `underpaid`/`overpaid`.
5. **Webhook thân sai:** thiếu trường bắt buộc, sai kiểu, `transferAmount` không phải số nguyên dương → 400 `{"error":"invalid_payload"}` (khác nguyên tắc 422 của các endpoint khác; bản thô vẫn lưu để điều tra, không đổi sổ). Chỉ sau khi chữ ký hợp lệ.
6. **Gán tay (`assign`):** ghi một `credit` bằng đúng số tiền giao dịch, phiếu `paid` khi tổng `credit` ≥ `amount_vnd`, ngược lại vẫn `unpaid`. Phiếu không còn `unpaid` (`paid`/`void`) → 409 `invalid_state`. Mục lệch đã `assigned`/`resolved` được gán lại → 409 `invalid_state`. `resolve` ở ngày đã khoá → 409 `period_locked` như `assign`.
7. **Tập hợp của báo cáo đối soát:** `total_in_vnd` = tổng giao dịch `in` có ngày giờ VN thuộc `day`. `auto_matched_vnd` = đã tự gạch; `manually_assigned_vnd` = mục lệch `assigned`; `open_exceptions_vnd` = mục lệch `open`; `resolved_other_vnd` = mục lệch `refunded_offline` hoặc `ignored`. Giao dịch `out` không tính.
8. **Danh sách:** GĐ1 không phân trang, tối đa 1000 dòng; bỏ trống `status` = mọi trạng thái; `student_id` của trung tâm khác → 200 `{"items":[]}`; `/students/{id}/ledger` của trung tâm khác → 404.
9. **Phiếu `void`** vẫn chiếm chỗ của (ghi danh, kỳ): `generate` lại bỏ qua (`skipped`), không tạo phiếu mới. Cấp lại phiếu sau hủy là việc của lát sau.
10. **Lỗi đầu vào các endpoint khác:** `period` sai định dạng, tiền không nguyên/âm → 422 `invalid_input`. Phiếu 0 đ do giảm giá đủ tính vào `skipped`.
11. **Chưa thuộc bộ T-002** (bổ sung bằng `acceptance amend` khi làm): webhook tới ngày đã khoá; thời gian phản hồi p95; ghi bản thô khi `invalid_payload`; job đối soát tự chạy; lỗi DB giữa chừng.

## 9. Điểm danh theo buổi (F-006, T-017; hợp đồng v3 — thêm, không đổi các mục trước)
Buổi học = một dòng `(lớp, ngày)` trong lịch của lớp (§3 `sessions`). Vai trò: `manager` (mọi lớp) và `teacher` (chỉ lớp mình **đang được phân công vào ngày của buổi** — buổi trước ngày phân công hoặc sau ngày kết thúc phân công là 404); `accountant`/`parent` → 403.
| Method | Path | Mô tả | Thành công |
|---|---|---|---|
| POST | `/v1/classes/{id}/sessions` | `manager`: `{"dates":["YYYY-MM-DD",…]}` (1–400 ngày) thêm ngày học vào lịch lớp; ngày đã có bỏ qua | 200 `{"created":n,"skipped":m}` |
| GET | `/v1/sessions?from=&to=&class_id=` | buổi học trong khoảng ngày giờ VN (gồm hai đầu; mặc định hôm nay; tối đa 62 ngày) của các lớp người gọi thấy được | 200 `{"items":[{"class_id","class_name","session_date","enrolled","marked"}]}` — sắp theo ngày rồi tên lớp |
| GET | `/v1/classes/{id}/sessions/{day}` | buổi + danh sách điểm danh | 200 `{"class_id","class_name","session_date","editable":bool,"roster":[{"student_id","full_name","status":null\|"present"\|"excused_notice"\|"absent"}]}` |
| POST | `/v1/classes/{id}/sessions/{day}/attendance` | `{"marks":[{"student_id","status"}]}` (1–200 dòng) ghi hoặc sửa điểm danh | 200 cùng dạng GET sau khi ghi |

- `roster` = học viên có ghi danh hiệu lực vào `day` (`start_date ≤ day ≤ end_date`, `end_date` null = còn học), sắp theo tên. `status: null` = chưa điểm danh.
- Trạng thái: `present` có mặt · `excused_notice` vắng có phép, báo trước ≥ 24 giờ (không tính phí theo buổi) · `absent` vắng không phép (vẫn tính phí). Trùng `attendance` của engine học phí (§3, SPEC-thu-hoc-phi).
- Ghi: toàn bộ hoặc không gì cả. Học viên ngoài `roster`, trùng `student_id` trong một lô, `status` lạ, lô rỗng/quá dài → 422 `invalid_input`, không ghi dòng nào. Buổi ở tương lai (`day` > hôm nay giờ VN) → 409 `invalid_state` (`editable:false`). Gửi lại đúng trạng thái đang có không đổi gì (giữ người và giờ ghi); đổi trạng thái thì cập nhật người/giờ ghi.
- `day` không phải ngày hợp lệ, lớp lạ, lớp ngoài phạm vi, lớp không có buổi ngày đó → 404 (không lộ tồn tại). Khoảng `from`/`to` sai, `from` > `to`, hoặc dài hơn 62 ngày → 422.

## 10. Cổng phụ huynh và tài khoản nhận tiền (F-011, T-020; hợp đồng v3 — thêm)
| Method | Path | Mô tả | Thành công |
|---|---|---|---|
| GET | `/v1/bank-accounts` | `manager`/`accountant` xem tài khoản nhận tiền của trung tâm mình | 200 `{"items":[{"id","account_number","gateway":string\|null,"bank_bin":string\|null,"verified":boolean,"verification_code":string\|null}]}` — `verification_code` chỉ khác `null` khi `verified:false` |
| GET | `/v1/parent/payments` | chỉ `parent` (vai khác → 403): các khoản còn phải đóng của **con mình** | 200 `{"bank":{"account_number","gateway","bank_bin"}\|null,"children":[{"student_id","full_name","balance_vnd","invoices":[{"id","period","amount_vnd","outstanding_vnd","payment_code","qr":{"payload","size","path"}\|null}]}]}` |

- `invoices` chỉ gồm phiếu `unpaid` (phiếu `paid`/`void` không hiện), sắp theo kỳ; `children` sắp theo tên. Con của phụ huynh khác, của trung tâm khác không bao giờ xuất hiện.
- `bank` = tài khoản nhận tiền cũ nhất của trung tâm (`null` nếu chưa khai). Nội dung chuyển khoản = `payment_code` của phiếu — bộ khớp ở §5 dựa vào đúng mã này.
- `outstanding_vnd` = `amount_vnd` − tổng ghi có đã vào phiếu (khác `amount_vnd` khi kế toán đã gán tay một phần; phiếu vẫn `unpaid`). **Bộ khớp tự động cũng so với số còn phải thu này**: chuyển đúng phần còn lại → tự gạch, chuyển lại số gốc → `overpaid` vào danh sách lệch.
- `qr` = mã VietQR (chuẩn NAPAS 247) có sẵn số tiền `outstanding_vnd` và nội dung `payment_code`, dựng tại máy chủ: `payload` là chuỗi nội dung QR (kết thúc bằng CRC-16/CCITT-FALSE), `size` số module mỗi cạnh, `path` là SVG path với đơn vị = một module (máy khách tự vẽ, thêm viền trống 4 module). `qr = null` khi tài khoản chưa khai `bank_bin` hoặc số tài khoản không dựng được QR (khi đó giao diện chỉ hiện hướng dẫn bằng chữ: số tài khoản, số tiền, nội dung).

## 11. Chấm công giáo viên (F-006, T-018; hợp đồng v3 — thêm)
Công = buổi học đã diễn ra mà **quản lý xác nhận** do giáo viên nào dạy. Đây là đầu vào duy nhất của bảng lương (T-019).
| Method | Path | Mô tả | Thành công |
|---|---|---|---|
| GET | `/v1/timesheet/pending?from=&to=` | `manager`: buổi đã qua (≤ hôm nay giờ VN), đã có điểm danh, chưa xác nhận; mặc định từ ngày 1 của tháng hiện tại đến hôm nay | 200 `{"items":[{"class_id","class_name","session_date","marked":n,"teachers":[{"teacher_id","full_name"}]}]}` — `teachers` = người được phân công lớp vào ngày đó (gợi ý) |
| POST | `/v1/classes/{id}/sessions/{day}/confirm` | `manager`: `{"teacher_id"?}` xác nhận buổi đã dạy | 200 `{"class_id","session_date","teacher_id","teacher_name","confirmed_at"}` |
| POST | `/v1/classes/{id}/sessions/{day}/unconfirm` | `manager`: bỏ xác nhận | 200 `{"status":"unconfirmed"}` |
| GET | `/v1/timesheet?from=&to=&teacher_id=` | `manager` xem mọi giáo viên; `teacher` chỉ thấy công của chính mình (bỏ qua `teacher_id` của người khác → danh sách rỗng); mặc định từ ngày 1 của tháng đến hôm nay | 200 `{"items":[{"teacher_id","teacher_name","count":n,"sessions":[{"class_id","class_name","session_date"}]}]}` — sắp theo tên giáo viên rồi ngày |

1. **Điều kiện xác nhận:** buổi tồn tại (không → 404); không ở tương lai và đã có ít nhất một dòng điểm danh (không → 409 `invalid_state`). Giáo viên mặc định = người được phân công lớp vào `day`; có 0 hoặc ≥ 2 người thì phải gửi `teacher_id` (thiếu → 422 `invalid_input`). `teacher_id` lạ hoặc đã `active:false` → 422.
2. **Một buổi một bản ghi:** xác nhận lại cùng giáo viên → 200 (lũy đẳng, không đổi gì); khác giáo viên → 409 `invalid_state` — phải `unconfirm` rồi `confirm` lại (dạy thay cũng đi đường này). `unconfirm` buổi chưa xác nhận → 404.
3. Khoảng `from`–`to` tối đa 93 ngày, sai định dạng/đảo ngược/quá dài → 422. Vai `accountant`, `parent` → 403 mọi endpoint này; `teacher` chỉ được `GET /v1/timesheet`.
4. Điểm danh vẫn sửa được sau khi xác nhận, kể cả sau khi kỳ lương khoá (điểm danh không ảnh hưởng tiền lương; công đã xác nhận mới là đầu vào lương, và khoá của kỳ chặn đổi công — §12).

## 12. Lương giáo viên (F-007, T-019; hợp đồng v3 — thêm)
Lương tháng = Σ đơn giá của từng buổi đã **xác nhận công** (§11) + phụ cấp − khấu trừ. Đơn giá theo ngày hiệu lực; mô hình mặc định tạm theo D-018 (chờ chủ trung tâm xác nhận, Q-2). Kỳ là tháng `YYYY-MM` (giờ Việt Nam).
| Method | Path | Mô tả | Thành công |
|---|---|---|---|
| POST | `/v1/teachers/{id}/rates` | `manager`: `{"rate_vnd":1..100000000,"effective_from":"YYYY-MM-DD"}` — đơn giá một buổi từ ngày đó; cùng `effective_from` đã có thì thay số tiền | 201 `{"effective_from","rate_vnd"}` (tạo mới) · 200 cùng thân (đã thay hoặc không đổi) |
| GET | `/v1/teachers/{id}/rates` | `manager`: lịch sử đơn giá, sắp theo ngày hiệu lực | 200 `{"items":[{"effective_from","rate_vnd"}]}` |
| GET | `/v1/payroll/{period}` | `manager`: bảng lương (bản nháp tính lại mỗi lần, hoặc bản đã khoá); `teacher`: chỉ dòng của mình và chỉ khi kỳ đã khoá | 200 `{"period","status":"draft"\|"locked","locked_at":null\|ts,"total_net_vnd","items":[{"teacher_id","teacher_name","sessions","unpriced_sessions","base_vnd","allowance_vnd","deduction_vnd","net_vnd","adjustments":[{"id","kind","label","amount_vnd"}],"detail":[{"class_id","class_name","session_date","rate_vnd"}]}]}` |
| POST | `/v1/payroll/{period}/adjustments` | `manager`: `{"teacher_id","kind":"allowance"\|"deduction","label":1..200 ký tự,"amount_vnd":1..1000000000}` | 201 `{"id"}` |
| POST | `/v1/payroll/{period}/adjustments/{adjId}/remove` | `manager`: gỡ một dòng phụ cấp/khấu trừ | 200 `{"status":"removed"}` |
| POST | `/v1/payroll/{period}/lock` | `manager`: khoá kỳ, chụp ảnh bất biến | 200 `{"status":"locked","locked_at"}` |

1. **Đơn giá của buổi** = đơn giá có `effective_from` lớn nhất mà ≤ ngày buổi học (ngày hiệu lực dùng giá mới). Buổi chưa có đơn giá nào được đếm ở `unpriced_sessions`, **không tính 0 ngầm**; khai lại **cùng ngày hiệu lực** là sửa số tiền (200) và chỉ được khi chưa có kỳ nào từ tháng của ngày đó trở đi bị khoá (nếu đã → 409 `period_locked`).
2. **Khoá kỳ:** chỉ kỳ đã trôi qua hết (kỳ ≥ tháng hiện tại → 409 `invalid_state`); từ chối 409 `invalid_state` khi kỳ không có buổi dạy nào, còn buổi **đã điểm danh nhưng chưa xác nhận công** (xem `/v1/timesheet/pending`), còn buổi chưa có đơn giá, hoặc lương ròng của ai đó âm (sửa trước rồi khoá). Khoá lũy đẳng (gọi lại trả `locked_at` cũ). Bản đã khoá chỉ thêm: trigger chặn UPDATE/DELETE/TRUNCATE cả với vai chủ DB.
3. **Sau khoá**, xác nhận/bỏ xác nhận buổi và thêm/gỡ phụ cấp-khấu trừ của tháng đó trả 409 `period_locked` (cả khi ghi thẳng DB — trigger). Đổi đơn giá sau khoá không làm đổi phiếu đã khoá. Điều chỉnh cho kỳ đã khoá = một dòng phụ cấp/khấu trừ ở kỳ đang mở.
4. Kỳ sai định dạng/`id` không phải UUID → 404; `teacher_id` của trung tâm khác hoặc không tồn tại → 422. Vai `accountant`, `parent` → 403; `teacher` chỉ được `GET /v1/payroll/{period}` (kỳ nháp → 404).

