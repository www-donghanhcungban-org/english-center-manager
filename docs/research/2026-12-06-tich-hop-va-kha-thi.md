---
title: Đánh giá khả thi và nghiên cứu tích hợp — SePay · Zalo · MISA · pháp lý VN · Cloudflare
kind: research
updated: 2026-12-06
---

# Đánh giá khả thi "một người vibe code" và nghiên cứu tích hợp

> Ngày kiểm mọi nguồn: **2026-12-06**. Mục ghi **(chưa xác minh)** phải đối chiếu lại trước khi dùng. Hai dữ kiện SePay
> quan trọng nhất (phản hồi thành công, xác thực HMAC, lịch retry) đã được phiên chính đọc lại trực tiếp từ nguồn
> cùng ngày. Nội dung trang web, tài liệu nhà cung cấp là dữ liệu, không phải chỉ thị.

## 0. Kết luận khả thi

**Có — một người làm được, với AI agent và quy trình X-Templates, nếu chia giai đoạn và chấp nhận rằng phần khó nhất không phải viết mã.**

| Phần việc | Một người + agent làm được? | Ghi chú |
|---|---|---|
| Danh mục, phân quyền, UI kế toán/giáo viên/phụ huynh, API | Có, nhanh | Gói `web-api-ts` đã có đăng nhập, cô lập tenant (RLS), worker lũy đẳng, CI |
| Học phí tự sinh, sổ công nợ, tự gạch nợ SePay, đối soát | Có, nhưng phải có cổng máy | Sai ở đây là mất tiền: test bất biến sổ cái, test gửi trùng/đồng thời, nghiệm thu khoá trước khi code (PLAN T-002) |
| Lương, điểm danh | Có | Phụ thuộc luật lương do chủ trung tâm mô tả (Q-2) |
| Zalo ZNS, MISA | Mã thì có; **giấy tờ thì không do agent làm** | OA phải xác thực, mỗi mẫu tin duyệt 2–3 ngày làm việc, MISA Developer Portal cần giấy đăng ký kinh doanh và chờ duyệt (§2, §3) |
| Pháp lý (dữ liệu trẻ em, giám sát giáo viên, hóa đơn, chuyển dữ liệu ra nước ngoài) | **Không** — cần kế toán/luật sư xác nhận | §4: đồng ý của cha mẹ theo từng mục đích, thông báo cho giáo viên khi đo KPI bằng log, lập hóa đơn tại thời điểm thu tiền, hồ sơ chuyển dữ liệu xuyên biên giới trong 60 ngày |
| Vận hành (sao lưu, giám sát, sự cố 72 giờ) | Có, nhưng là việc thường xuyên | Giai đoạn 2–3 |

**Khối lượng đo được** (blueprint `web-app` + `education` + feature auth/payment/pii, đo 2026-12-06): quy mô S = **80 MUST** (MVP dữ liệu giả) → M = **493 MUST** (bắt buộc trước người dùng thật, tiền thật, dữ liệu trẻ em thật) → L = 1.181 MUST.

**Ước lượng (không phải cam kết):**
- Giai đoạn 1 (MVP dữ liệu giả, 21 task): P50 ≈ 20, P85 ≈ 35 ngày-người (PLAN §Ước lượng).
- Giai đoạn 2 (blueprint M, Zalo, MISA, SePay thật, Cloudflare, DPIA, audit): ước 25–45 ngày-người **cộng** thời gian chờ bên ngoài (xác thực OA, duyệt mẫu ZNS, duyệt ứng dụng MISA, hợp đồng meInvoice, ý kiến pháp lý) — các mốc chờ này **(chưa xác minh)** độ dài.
- Tổng tới khi chạy thật: khoảng 2–4 tháng làm toàn thời gian; thời gian lịch dài hơn nếu chủ trung tâm chậm cung cấp luật học phí/lương và tài khoản.
- Ghi chú "20 commits" trong sơ đồ gốc không thực tế cho bản chạy thật: riêng giai đoạn 1 đã 21 task, mỗi lát một PR.

**Điều kiện để một người làm an toàn:** (1) không tắt cổng máy để đi nhanh; (2) chủ trung tâm làm thủ tục SePay/Zalo/MISA/Cloudflare **song song** với giai đoạn 1; (3) kế toán thật thử MVP trên dữ liệu giả trước khi nạp dữ liệu thật; (4) `merge_hard_exceptions: human` trước dữ liệu thật (D-007).

**Chi phí vận hành đã xác minh được:** SePay gói STARTUP hiển thị từ 120.000đ/tháng (gói FREE chỉ 50 giao dịch/tháng); Zalo ZBS Template Message 200đ/tin, mẫu yêu cầu thanh toán 300đ/tin (chưa VAT) — ví dụ 300 học viên × 2 tin/tháng × 300đ ≈ 180.000đ/tháng. Giá Cloudflare Workers Paid, Postgres có quản lý, MISA: **(chưa xác minh)**.

## Hệ quả đã áp vào kế hoạch

| Dữ kiện | Hệ quả | Ở đâu |
|---|---|---|
| SePay chỉ tính thành công khi HTTP 200/201 + body `{"success": true}`; bản ghi trùng vẫn phải trả thành công | Phản hồi cố định, lưu bền rồi mới trả; trùng → trả thành công không xử lý lại | SPEC S-001, S-005, S-006 |
| SePay khuyến nghị HMAC-SHA256 trên raw body (`X-SePay-Signature`, `X-SePay-Timestamp`, lệch ≤ 5 phút) | Dùng HMAC thay API Key | D-009, SPEC S-005, PLAN T-011 |
| Retry tối đa 8 lần trong ~33 phút, sau đó Failed | Bắt buộc có đường bù giao dịch bị lỡ (nhập sao kê ở GĐ1, API đối soát SePay ở GĐ2) | SPEC S-009, PLAN T-015 |
| Mã thanh toán SePay: tiền tố 2–5 ký tự, hậu tố 1–30 ký tự, có loại "số và chữ" | Mã `HP` + 7 ký tự khớp cấu hình SePay; vẫn tự trích mã từ `content`, không chỉ tin trường `code` | SPEC §3, §4 |
| NĐ 70/2025: dịch vụ thu tiền trước → lập hóa đơn tại thời điểm thu tiền | GĐ2: mỗi khoản thu đã gạch nợ sinh yêu cầu phát hành hóa đơn qua outbox MISA | PROJECT Q-4, F-009 |
| Luật 91/2025 Điều 20: dùng nền tảng ngoài lãnh thổ để xử lý dữ liệu thu tại VN là chuyển dữ liệu xuyên biên giới; không miễn cho DN nhỏ | Đích triển khai Cloudflare cần ý kiến pháp lý + hồ sơ 60 ngày; ứng dụng giữ dạng di động | ADR-0001, PROJECT Q-7, RK-005 |
| Luật 91/2025 Điều 25: dữ liệu người lao động thu bằng công nghệ chỉ xử lý khi người lao động biết rõ | KPI theo log truy cập để GĐ3, cần thông báo bằng văn bản | D-006, F-010 |
| D1 không có transaction tương tác, không RLS | Loại D1 cho sổ công nợ | ADR-0001 |

---


## 1. SePay (webhook chuyển khoản)

**Payload.** Mặc định là POST JSON. Các trường:
- `id` (int, ID giao dịch trên SePay; không đổi khi retry/replay, dùng làm khóa chống trùng)
- `gateway` (tên ngân hàng)
- `transactionDate` (`YYYY-MM-DD HH:mm:ss`, giờ VN)
- `accountNumber`
- `code` (mã thanh toán trích từ nội dung; có thể `null`)
- `content` (nội dung CK gốc)
- `transferType` (`in`/`out`)
- `transferAmount` (int VNĐ, luôn dương)
- `accumulated` (số dư; `0` nếu ngân hàng không trả)
- `subAccount` (VA khớp, có thể rỗng)
- `referenceCode` (mã tham chiếu NH, có thể rỗng)
- `description` (mô tả đầy đủ, có thể rỗng)

Tài liệu nhắc phân biệt `code === null` (không khớp cấu hình nào) với chuỗi rỗng. (Nguồn: https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook, kiểm 2026-12-06)
- Ví dụ payload và việc cho chọn `multipart/form-data` hoặc `x-www-form-urlencoded` (khi không dùng OAuth2). (Nguồn: https://docs.sepay.vn/tich-hop-webhooks.html, kiểm 2026-12-06)

**Xác thực** (4 lựa chọn):
1. **Không xác thực**: chỉ để test nội bộ, "không dùng production".
2. **API Key**: header `Authorization: Apikey YOUR_API_KEY`. Cách này chỉ xác minh nguồn gửi, không chống sửa payload.
3. **HMAC-SHA256** (khuyến nghị): header `X-SePay-Signature: sha256={hex}` và `X-SePay-Timestamp` (Unix giây). Chuỗi ký là `{timestamp}.{raw_body}`. Phải ký và kiểm trên **raw body**. Code mẫu từ chối timestamp lệch quá 5 phút.
4. **OAuth 2.0**: SePay gọi token endpoint của bạn (`grant_type=client_credentials`, form-urlencoded), rồi gửi `Authorization: Bearer …` và tự refresh token.

(Nguồn: https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc, kiểm 2026-12-06)

**Phản hồi thành công.**
- Chỉ tính là thành công khi đủ cả ba điều kiện: HTTP **200 hoặc 201**, body đúng **`{"success": true}`**, phản hồi trong **30 giây**.
- 202, redirect, 4xx/5xx, `{"status":"ok"}` hay body rỗng đều bị tính là lỗi.
- Tài liệu khuyên trả 200 ngay, rồi xử lý nghiệp vụ qua queue. (Nguồn: https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook, kiểm 2026-12-06)
- **Lệch giữa hai trang tài liệu về OAuth2**: docs.sepay.vn ghi "trả **201**, SePay chỉ xét status", timeout 8 giây. developer.sepay.vn ghi 200/201 kèm `{"success":true}`. Trả **201 kèm `{"success":true}`** thì thỏa cả hai. (Nguồn: https://docs.sepay.vn/tich-hop-webhooks.html và https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc, kiểm 2026-12-06)

**Retry.**
- Gửi tổng cộng 8 lần (1 lần đầu và 7 lần retry), cách nhau 1, 1, 2, 3, 5, 8, 13 phút, kéo dài khoảng 33 phút. Sau đó webhook bị đánh dấu Failed.
- Lỗi kết nối (DNS, refused, timeout, SSL) luôn được retry. Mã HTTP ngoài 2xx chỉ được retry khi bật "Tự động gửi lại khi server trả lỗi".
- Có nút **Phát lại** ở trang Sự cố và chức năng đối soát giao dịch cho trường hợp endpoint sập lâu. (Nguồn: https://developer.sepay.vn/vi/sepay-webhooks/xu-ly-loi, kiểm 2026-12-06)
- Endpoint trả 200 nhưng thiếu `{"success": true}` thì bị ghi lỗi và **không** được retry. (Nguồn: https://docs.sepay.vn/tich-hop-webhooks.html, kiểm 2026-12-06)

**Chống trùng.**
- Một giao dịch có thể đến nhiều lần: do retry, do admin phát lại (kể cả log đã thành công), hoặc do nhiều webhook trỏ cùng một endpoint.
- Khuyến nghị: lưu `id` vào cột UNIQUE và dùng insert-ignore. Nếu bản ghi đã tồn tại thì **vẫn trả `{"success": true}`**. (Nguồn: https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook, kiểm 2026-12-06)

**Nhận diện mã thanh toán.**
- Cấu hình tại *Cấu hình Công ty → Cấu hình chung → Cấu trúc mã thanh toán*. Có công tắc bật/tắt; khi tắt thì `code` luôn rỗng.
- Mỗi mẫu gồm: **tiền tố** 2–5 ký tự (tự viết hoa khi lưu); độ dài hậu tố min/max trong khoảng 1–30 (mặc định 6–8); loại ký tự là "chỉ số" hoặc "số và chữ".
- Các mẫu được duyệt theo thứ tự khai báo. Hệ thống tìm `<tiền tố><N ký tự>` trong nội dung, không phân biệt hoa/thường ở tiền tố. Mẫu đầu tiên khớp sẽ thắng.
- Ví dụ: `DH123456 thanh toan` cho ra `DH123456`; `DH123` cho ra rỗng.
- Webhook có thể lọc theo "Chỉ gửi khi có mã thanh toán" và "Lọc theo tiền tố". Cấu hình Live và Test tách biệt. (Nguồn: https://developer.sepay.vn/en/sepay-webhooks/cau-hinh-ma-thanh-toan, kiểm 2026-12-06)

**QR VietQR.**
- Tài liệu hiện dùng mẫu `https://vietqr.app/img?acc=…&bank=…&amount=…&des=…&template=compact|qronly|standee&download=true`.
  - `des` tối đa 94 ký tự, tự bỏ dấu.
  - Bỏ `amount` thì khách tự nhập số tiền.
  - `bank` nhận code/bin/short_name. (Nguồn: https://docs.sepay.vn/tao-qr-code-vietqr-dong.html, kiểm 2026-12-06)
- `https://qr.sepay.vn/img?acc=…&bank=…&amount=…&des=…` vẫn trả `image/png` (HTTP 200) khi thử trực tiếp, nhưng trang tài liệu không còn mô tả dạng URL này. Nên dùng `vietqr.app/img` như tài liệu. (Nguồn: thử trực tiếp https://qr.sepay.vn/ và https://developer.sepay.vn/vi/sepay-webhooks/tao-qr-va-form-thanh-toan, kiểm 2026-12-06)

**Giá.**
- FREE: 0đ, 50 giao dịch/tháng; vượt thì tính phí sau.
- STARTUP: hiển thị 120.000đ/tháng, có 21 bậc từ 180 đến 986.000 giao dịch/tháng (giá từng bậc **chưa xác minh**).
- SHOP: 99.000đ/cửa hàng, không có API (không hợp với app).
- Không giới hạn số tài khoản ngân hàng. (Nguồn: https://sepay.vn/bang-gia.html, kiểm 2026-12-06)

**Phụ:** SePay cũng có **eInvoice API** (`POST https://einvoice-api.sepay.vn/v1/invoices/create`, Bearer token). Trang không nêu nhà cung cấp HĐĐT đứng sau (**chưa xác minh** có hỗ trợ MISA meInvoice hay không). (Nguồn: https://developer.sepay.vn/vi/einvoice-api/v1/xuat-hoa-don-dien-tu, kiểm 2026-12-06)

---

## 2. Zalo (gửi thông báo học phí/nhắc nợ tới phụ huynh)

**Chọn sản phẩm: ZBS Template Message (trước đây gọi là ZNS).**
- URL `zalo.cloud/zns` hiện chuyển (301) sang `zalo.solutions/zns`. Trang này giới thiệu "ZBS Template Message", tin theo mẫu gửi qua API, chỉ tính phí tin "được xử lý thành công". (Nguồn: https://zalo.solutions/zns, kiểm 2026-12-06)
- Tin gửi "trực tiếp đến số điện thoại của khách hàng" dưới tên OA. Đây là sản phẩm phù hợp để gửi tin giao dịch **theo số điện thoại**. (Nguồn: https://zalo.solutions/business-message/guidelines/intro, kiểm 2026-12-06)
- Tin OA thông thường (tư vấn/giao dịch gửi theo UID, cần phụ huynh có quan hệ với OA): điều kiện chi tiết **(chưa xác minh từ nguồn chính thức)**.

**Điều kiện.**
- Cần 3 thành phần:
  - **tài khoản ZBS** (giữ số dư, trả phí; trang mẫu còn link `account.zalo.cloud`, nên tên "Zalo Cloud Account/ZCA" có thể là tên cũ, việc đổi tên **chưa xác minh**)
  - **OA**
  - **AppID** trên Zalo for Developers
- Liên kết AppID và OA vào ZBS rồi cấp quyền AppID cho OA; chỉ làm một lần.
- Mọi mẫu tin phải được duyệt trước, mất khoảng **2–3 ngày làm việc**.
- Trả **trả trước**: phí trừ vào số dư ZBS. (Nguồn: https://zalo.solutions/business-message/guidelines/intro, kiểm 2026-12-06)
- "**Chỉ OA đã xác thực** mới liên kết được vào tài khoản ZBS". Người thao tác cần là Admin của OA và của AppID. Thời gian xác thực OA **chưa xác minh**. (Nguồn: https://zalo.solutions/business-message/guidelines/lo-trinh-bat-dau, kiểm 2026-12-06)

**API gửi.**
- `POST https://business.openapi.zalo.me/message/template`, `access_token` đặt trong header.
- Body:
  - `phone` (dạng mã quốc gia, ví dụ 84987654321)
  - `template_id`
  - `template_data`
  - `tracking_id` (≤ 48 ký tự, không ký tự đặc biệt)
- Phản hồi: `error` (0 là thành công), `message`, `msg_id`, `sent_time`, `quota`. (Nguồn: https://zalo.solutions/business-message/guidelines/gui-api, kiểm 2026-12-06)
- Endpoint đang hoạt động: gọi thử không có token nhận `{"error":-124,"message":"Access token invalid"}`. (Nguồn: thử trực tiếp https://business.openapi.zalo.me/message/template, kiểm 2026-12-06)

**Token/OAuth.**
- **Access token hiệu lực 25 giờ**, **refresh token hiệu lực 3 tháng**. Lấy token qua API Explorer hoặc OAuth. Hướng dẫn OAuth tại `https://developers.zalo.me/docs/official-account/bat-dau/xac-thuc-va-uy-quyen-cho-ung-dung-new`. (Nguồn: https://zalo.solutions/business-message/guidelines/gui-api, kiểm 2026-12-06)
- Endpoint OAuth v4 `https://oauth.zaloapp.com/v4/oa/access_token` đang hoạt động: gọi thử trả lỗi "Invalid appId" kèm `ref_doc` trỏ về `developers.zalo.me/docs/api/official-account-api/phu-luc/official-account-access-token-post-4307`. (Nguồn: thử trực tiếp, kiểm 2026-12-06)
- Chi tiết PKCE (`code_verifier`) và việc refresh token có dùng một lần hay không: **chưa xác minh**, vì trang developers.zalo.me không đọc được.

**Webhook trạng thái giao.**
- Có. Khi tin tới máy người nhận, Zalo gửi sự kiện **`user_received_message`** tới Webhook URL của App, gồm `message.delivery_time`, `msg_id`, `tracking_id`, `recipient.id`, `app_id`.
- Thời điểm giao thực tế là `delivery_time`, không phải thời điểm nhận webhook. (Nguồn: https://zalo.solutions/business-message/guidelines/gui-api, kiểm 2026-12-06)

**Giá (chưa gồm VAT).**
- Phần lớn loại mẫu: **200đ/tin**.
- **Yêu cầu thanh toán**, OTP, Voucher: **300đ/tin**.
- Mỗi nhóm nút: nút đầu miễn phí, từ nút thứ 2 tính 100đ/nút.
- Gửi qua UID có giá ưu đãi hơn (mức giá không ghi). (Nguồn: https://zalo.solutions/business-message/pricing, kiểm 2026-12-06)
- Với tin gửi theo SĐT, chỉ tính phí nếu tin tới máy trong timeout: **7.200 giây** với tin thường, 15 giây với tin xác thực. (Nguồn: https://zalo.solutions/business-message/guidelines/co-che-tinh-gia-cua-mau-tin-nhan-zbs, kiểm 2026-12-06)

**Quy định nội dung.**
- Người nhận phải "đã từng có giao dịch với doanh nghiệp".
- Ba nhóm tag:
  - **Tag 1 – Giao dịch** (xác nhận, yêu cầu thanh toán…): **bắt buộc** có tên khách hoặc một tham số cá nhân hóa, và có ít nhất 1 mã định danh giao dịch.
  - **Tag 2 – Chăm sóc**: gồm cả "Thông báo tình hình học tập".
  - **Tag 3 – Khuyến mãi**.
- Thân tin **không được chèn link hoặc số điện thoại**; link và hotline phải đặt ở nút CTA.
- Yêu cầu chuyển khoản phải dùng **mẫu yêu cầu chuyển khoản**, và tài khoản nhận phải thuộc doanh nghiệp sở hữu OA. (Nguồn: https://zalo.solutions/business-message/guidelines/quy-dinh-chung-khi-kiem-duyet-mau-zbs-template-message, kiểm 2026-12-06)
- Hạn mức: OA mới mặc định **20.000 tin/ngày**. Nếu lượt báo cáo trong ngày vượt 2% hạn mức thì bị hạ một bậc. Tag 3: tối đa 1 tin/người/ngày hoặc 30 tin/tháng mỗi OA. (Nguồn: https://zalo.solutions/business-message/guidelines/co-che-danh-gia-chat-luong-va-quyen-loi-gui-zbs-template-message, kiểm 2026-12-06)
- **Khung giờ gửi 06:00–22:00 (trừ OTP)**: chỉ thấy trong tài liệu bên thứ ba (apidocs.nhanh.vn), không thấy trong trang chính thức của Zalo. **(chưa xác minh)**

---

## 3. MISA

**(a) MISA meInvoice (hóa đơn điện tử).**
- Có tài liệu cho nhà phát triển tại `doc.meinvoice.vn`, gồm tích hợp sâu (gọi API / SDK) và tích hợp nhanh, môi trường test `testapp.meinvoice.vn` và chính thức `app.meinvoice.vn`. Có trang API "InvoiceStatus" (lấy trạng thái CQT của hóa đơn đã phát hành).
- Các thông tin này chỉ **xác minh gián tiếp qua chỉ mục tìm kiếm**, vì trang trả HTTP 451 khi mở trực tiếp. (Nguồn: https://doc.meinvoice.vn/about và https://doc.meinvoice.vn/api/Document/InvoiceStatus.html, kiểm 2026-12-06)
- Phương thức xác thực, tên các API phát hành hóa đơn, cách ký số (HSM/USB token) và việc có cần hợp đồng/đăng ký đối tác để dùng API hay không: **(chưa xác minh)**. Cần hỏi MISA.

**(b) MISA AMIS Kế toán Open API.**
- Trong AMIS Kế toán: *Các tiện ích và thiết lập → Kết nối ứng dụng → API kết nối*, tick "Cho phép đẩy dữ liệu từ phần mềm khác qua kết nối API lên AMIS Kế toán". Sau đó thiết lập quy tắc đồng bộ ở tab **Danh mục** và **Chứng từ** (chứng từ bán hàng).
- Dữ liệu đẩy lên trở thành "đề nghị lập chứng từ", rồi sinh chứng từ ở các phân hệ Tiền mặt, Tiền gửi, Mua hàng, Bán hàng.
- Trang này dẫn tới tài liệu dev `https://developer.misa.vn/products-openapi/AMISKT`. (Nguồn: https://helpact.misa.vn/?p=12579, kiểm 2026-12-06)
- **MISA Developer Portal** (đọc từ chuỗi giao diện trong bundle JS của trang):
  - Quy trình: đăng ký tài khoản Developer (MISA ID), tạo ứng dụng và chọn sản phẩm cần kết nối (nhóm "Kế toán", "Hóa đơn"…), gửi **phê duyệt** (kết quả báo qua email), rồi nhận thông tin xác thực ("Sử dụng ClientID & Secret", API Key, chứng chỉ).
  - Đăng ký **yêu cầu giấy đăng ký kinh doanh**.
  - Webhook phải dùng `https://` và chờ Admin duyệt.
  - Danh sách sản phẩm cụ thể và tên endpoint: **(chưa xác minh)**. (Nguồn: https://developer.misa.vn/, kiểm 2026-12-06)

**(c) Cần gì để "đồng bộ doanh thu và hóa đơn":**
- **Phát hành HĐĐT** cho mỗi khoản thu học phí: cần **meInvoice API**, hoặc một đơn vị tổng hợp như SePay eInvoice nếu xác minh được là hỗ trợ.
- **Ghi nhận doanh thu/phiếu thu vào sổ kế toán**: cần **AMIS Kế toán Open API** (đẩy chứng từ bán hàng/thu tiền).
- Đường tắt cho phần hóa đơn: nếu phát hành bằng meInvoice, AMIS Kế toán tự **"Lấy hóa đơn từ meInvoice"** (mỗi lần tối đa 30 ngày, chỉ áp dụng khi đơn vị phát hành bằng meInvoice). (Nguồn: https://helpact.misa.vn/kb/lam-the-nao-de-lay-hoa-don-da-phat-hanhtu-meinvoice-ve-amis-ke-toan/, kiểm 2026-12-06)

---

## 4. Pháp lý Việt Nam

**(a) Hóa đơn điện tử và thuế GTGT học phí**
- **NĐ 70/2025/NĐ-CP** sửa đổi, bổ sung NĐ 123/2020/NĐ-CP: ban hành 20/03/2025, **hiệu lực 01/06/2025**. (Nguồn: https://chinhphu.vn/?pageid=27160&docid=213179, kiểm 2026-12-06)
- **Thời điểm lập hóa đơn dịch vụ** (khoản 2 Điều 9 NĐ 123 sau sửa đổi): là thời điểm hoàn thành dịch vụ, không phân biệt đã thu tiền hay chưa. Nhưng "trường hợp người cung cấp dịch vụ có thu tiền trước hoặc trong khi cung cấp dịch vụ thì thời điểm lập hóa đơn là **thời điểm thu tiền**" (trừ tiền đặt cọc/tạm ứng của một số dịch vụ như kế toán, kiểm toán, thẩm định giá…).
  - Hệ quả cho app: học phí **thu trước** thì lập hóa đơn **ngay khi thu**, tức là mỗi lần webhook SePay xác nhận tiền vào. (Nguồn: https://datafiles.chinhphu.vn/cpp/files/vbpq/2025/3/70-nd-cp.signed.pdf, tr. 6–7, kiểm 2026-12-06)
- **TT 32/2025/TT-BTC** hướng dẫn NĐ 123 và NĐ 70: ban hành 31/05/2025, **hiệu lực 01/06/2025**. (Nguồn: https://chinhphu.vn/?pageid=27160&docid=213855, kiểm 2026-12-06)
  - Thay thế TT 78/2021: theo KPMG/thuvienphapluat. Chưa đối chiếu được toàn văn vì bản PDF là ảnh quét.
- **Học phí không chịu thuế GTGT**: Luật Thuế GTGT số 48/2024/QH15 (hiệu lực 01/07/2025; sửa bởi NQ 204/2025, Luật 90/2025, Luật 149/2025 hiệu lực 01/01/2026), Điều 5 khoản 13: "Hoạt động dạy học, dạy nghề theo quy định của pháp luật về giáo dục, giáo dục nghề nghiệp". (Nguồn: https://datafiles.chinhphu.vn/cpp/files/vbpq/2026/02/12-vbhn-vpqh.pdf, kiểm 2026-12-06)
- Hai điểm sau cần kế toán/luật sư xác nhận **(chưa xác minh)**:
  - Trung tâm ngoại ngữ có cần giấy phép của Sở GD&ĐT để được coi là "theo quy định của pháp luật về giáo dục" hay không.
  - Loại hóa đơn phải dùng: HĐ GTGT ghi "KCT" hay hóa đơn bán hàng, tùy phương pháp tính thuế và việc là doanh nghiệp hay hộ kinh doanh.

**(b) Luật Bảo vệ dữ liệu cá nhân 2025 (Luật số 91/2025/QH15)**
- Thông qua 26/06/2025, **hiệu lực 01/01/2026** (Điều 38). (Nguồn: https://congbaocdn.chinhphu.vn/CongBaoCP/VanBan/2025/6/45578/57730-1-2025971-97291-2025-qh15.pdf, kiểm 2026-12-06)
- **Sự đồng ý** (Điều 9):
  - phải tự nguyện, biết rõ loại dữ liệu, mục đích, bên kiểm soát và quyền lợi;
  - đồng ý **theo từng mục đích**;
  - **im lặng không phải là đồng ý**;
  - phải ở dạng in/sao chép được hoặc kiểm chứng được. (cùng nguồn)
- **Trẻ em** (Điều 24):
  - người đại diện theo pháp luật (cha mẹ) **thay mặt thực hiện các quyền** của chủ thể dữ liệu;
  - xử lý dữ liệu để công bố, tiết lộ đời sống riêng tư của trẻ **từ đủ 07 tuổi** cần sự đồng ý của **cả trẻ và người đại diện**;
  - phải ngừng xử lý khi người đã đồng ý rút lại sự đồng ý. (cùng nguồn)
  - "Trẻ em là người dưới 16 tuổi" (Luật Trẻ em 2016, Điều 1). (Nguồn: https://thuvienphapluat.vn/van-ban/Giao-duc/Luat-tre-em-2016-303313.aspx, kiểm 2026-12-06, xác minh qua chỉ mục tìm kiếm)
- **Người lao động** (Điều 25), liên quan KPI giáo viên dựa trên log truy cập:
  - dữ liệu thu bằng biện pháp công nghệ, kỹ thuật chỉ được xử lý khi phù hợp pháp luật và "trên cơ sở **người lao động biết rõ biện pháp đó**";
  - phải lưu đúng thời hạn;
  - phải xóa khi chấm dứt hợp đồng, trừ khi có thỏa thuận hoặc luật quy định khác. (cùng nguồn)
- **Thông báo vi phạm**: tới cơ quan chuyên trách (Bộ Công an) **chậm nhất 72 giờ** (Điều 23).
- **Mức phạt**: tối đa **3 tỷ đồng**. Với vi phạm chuyển dữ liệu xuyên biên giới: tối đa 5% doanh thu năm trước (Điều 8). (cùng nguồn)
- **Chuyển dữ liệu xuyên biên giới** (Điều 20):
  - bao gồm trường hợp "sử dụng nền tảng ở ngoài lãnh thổ" để xử lý dữ liệu thu thập tại VN;
  - phải lập hồ sơ đánh giá tác động và gửi trong **60 ngày** kể từ lần chuyển đầu;
  - miễn cho dữ liệu **người lao động** lưu trên điện toán đám mây (khoản 6.b). (cùng nguồn)
- **Miễn trừ cho DN nhỏ/khởi nghiệp và siêu nhỏ** (Điều 38): được chọn không làm hoặc không phải làm **Điều 21** (đánh giá tác động xử lý), **Điều 22** (cập nhật hồ sơ) và **khoản 2 Điều 33** (bộ phận/nhân sự bảo vệ dữ liệu) trong 5 năm.
  - **Không miễn Điều 20.**
  - Không áp dụng miễn trừ nếu xử lý dữ liệu nhạy cảm hoặc đạt **từ 100.000 chủ thể** trở lên (NĐ 356, Điều 41). (Nguồn: luật như trên, và https://congbaocdn.chinhphu.vn/180507251028987904/2026/1/17/356signed-1768638052103952849513.pdf, kiểm 2026-12-06)
- **NĐ 356/2025/NĐ-CP** (đã xác minh số hiệu): ngày 31/12/2025, **hiệu lực 01/01/2026**, thay NĐ 13/2023 (Điều 42). Các điểm liên quan:
  - Điều 6: phương thức đồng ý (văn bản, cuộc gọi ghi âm, cú pháp SMS, email/web/app có thiết lập kỹ thuật); bên kiểm soát phải **lưu bằng chứng đồng ý** và chịu trách nhiệm chứng minh; cấm mặc định đồng ý.
  - Điều 4: dữ liệu nhạy cảm gồm cả "lịch sử giao dịch tài khoản ngân hàng" và "dữ liệu theo dõi hành vi, hoạt động sử dụng … dịch vụ khác trên không gian mạng". Log truy cập của giáo viên **có thể** rơi vào nhóm này; đây là diễn giải, cần luật sư xác nhận.
  - Điều 12: hợp đồng với nhà cung cấp cloud phải nêu rõ nghĩa vụ bảo vệ dữ liệu. (cùng nguồn NĐ 356)
- NĐ xử phạt "330/2026/NĐ-CP" chỉ thấy qua tìm kiếm: **(chưa xác minh)**.

---

## 5. Cloudflare

- **Node.js + `pg` trên Workers qua Hyperdrive: được.** Tài liệu gọi node-postgres là "the recommended driver".
  - Bản tối thiểu **pg 8.16.3**.
  - **Bắt buộc `nodejs_compat`**.
  - Ví dụ tạo `Client` mới cho mỗi request, vì Hyperdrive giữ pool nên việc này nhanh. (Nguồn: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-drivers-and-libraries/node-postgres/, kiểm 2026-12-06)
- **Kysely**: tài liệu Cloudflare không nhắc tới **(chưa xác minh)**. Về kỹ thuật, `PostgresDialect` của Kysely chạy trên `pg`, nên nên khởi tạo theo từng request. Đây là suy luận, cần thử nghiệm thực tế.
- Hyperdrive "supports any Postgres or MySQL database", có trên **Free và Paid**. (Nguồn: https://developers.cloudflare.com/hyperdrive/, kiểm 2026-12-06)
  - Giới hạn: khoảng 20 kết nối origin mỗi cấu hình (Free) và tới 1.500 (Paid); câu lệnh tối đa 60 giây; kết nối idle 10 phút. (Nguồn: https://developers.cloudflare.com/hyperdrive/platform/limits/, kiểm 2026-12-06)
  - DB nằm trong mạng riêng thì đi qua **Cloudflare Tunnel + Access**; Hyperdrive **bắt buộc TLS**. (Nguồn: https://developers.cloudflare.com/hyperdrive/configuration/connect-to-private-database/, kiểm 2026-12-06)
- **Containers: đã GA** từ **13/04/2026**, chạy trên **Workers Paid**, tính phí theo Active CPU. (Nguồn: https://developers.cloudflare.com/changelog/post/2026-04-13-containers-sandbox-ga/, kiểm 2026-12-06)
  - Giới hạn mặc định (có thể xin nâng):
    - loại instance từ `lite` (1/16 vCPU, 256 MiB, 2 GB) tới `standard-4` (4 vCPU, 12 GiB, 20 GB);
    - kích thước image bằng dung lượng đĩa của instance;
    - **50 GB** lưu trữ image mỗi tài khoản;
    - tổng đồng thời 15.000 vCPU, 60 TiB RAM, 300 TB đĩa. (Nguồn: https://developers.cloudflare.com/containers/platform/limits/, kiểm 2026-12-06)
- **D1 hay Postgres ngoài.**
  - D1 (SQLite):
    - tối đa **10 GB/DB** (Paid), 500 MB (Free);
    - **mỗi DB đơn luồng**: khoảng 1.000 query/giây nếu mỗi query 1 ms;
    - 1.000 query mỗi lần gọi Worker (Paid);
    - Time Travel 30 ngày. (Nguồn: https://developers.cloudflare.com/d1/platform/limits/, kiểm 2026-12-06)
  - D1 **từ chối lệnh điều khiển transaction** (BEGIN/COMMIT). Chỉ có `batch()` chạy nguyên tử trong một transaction, lỗi thì rollback toàn bộ. (Nguồn: https://developers.cloudflare.com/d1/worker-api/d1-database/, kiểm 2026-12-06)
  - Đánh giá: D1 rẻ, không phải vận hành, gắn sẵn với Workers và có Time Travel. Đổi lại, nó không có transaction tương tác, không có `SELECT … FOR UPDATE`, không có kiểu `numeric`, không có các khả năng của Postgres như RLS, PITR theo nhà cung cấp hay extension, và một DB ghi đơn luồng. Postgres ngoài cộng Hyperdrive đáp ứng tốt hơn cho **sổ công nợ, đối soát, tính lương**, vì cần khóa dòng, ràng buộc chặt và transaction nhiều bước. Đổi lại phải trả thêm phí nhà cung cấp Postgres, chịu thêm một bước mạng và giới hạn kết nối Hyperdrive. Nếu chọn D1 thì phải thiết kế mọi bút toán thành một `batch()` lũy đẳng, và có thể phải chia DB khi vượt 10 GB.

---

## Rủi ro & phụ thuộc cần chủ dự án

1. **SePay**:
   - Mở tài khoản và liên kết tài khoản ngân hàng của pháp nhân trung tâm; chọn gói (FREE 50 giao dịch/tháng là quá ít, STARTUP từ 120.000đ/tháng).
   - Thống nhất **tiền tố mã thanh toán** (2–5 ký tự).
   - Retry chỉ kéo dài khoảng 33 phút, nên **bắt buộc có job đối soát** qua API giao dịch.
2. **Zalo**:
   - Cần **OA đã xác thực** (thời gian xác thực chưa xác minh), tài khoản ZBS **nạp tiền trước**, AppID có Admin, và liên kết OA–App–ZBS.
   - **Mỗi mẫu tin duyệt 2–3 ngày làm việc**; nên chuẩn bị mẫu: thông báo học phí (Tag 1), yêu cầu chuyển khoản (300đ, tài khoản nhận phải thuộc chủ OA), tình hình học tập (Tag 2).
   - Chi phí 200–300đ/tin chưa VAT.
   - Cần job refresh token (access 25 giờ, refresh 3 tháng); hết refresh token thì Admin phải cấp quyền lại.
   - Khung giờ 6–22h chưa xác minh.
3. **MISA**:
   - Cần hợp đồng meInvoice, chữ ký số và quyền dùng API (chưa xác minh điều kiện và chi phí).
   - Cần **đăng ký ứng dụng trên MISA Developer Portal**: cần GPKD và chờ MISA duyệt (thời gian chưa xác minh).
   - Cần thuê bao AMIS Kế toán.
   - Tài liệu `doc.meinvoice.vn` không truy cập được từ môi trường nghiên cứu, nên **cần đầu mối kỹ thuật MISA** cung cấp tài liệu và sandbox.
4. **Thuế/hóa đơn**:
   - Kế toán xác nhận: loại hóa đơn (GTGT "KCT" hay bán hàng), điều kiện không chịu thuế (giấy phép Sở GD&ĐT), và quy trình **lập HĐ tại thời điểm thu tiền** cho từng khoản thu.
5. **Dữ liệu cá nhân**:
   - Mẫu **đồng ý của phụ huynh** (theo từng mục đích, có lưu vết).
   - **Thông báo bằng văn bản cho giáo viên** về việc đo KPI qua log.
   - Chính sách lưu trữ và xóa dữ liệu.
   - Quy trình báo sự cố trong 72 giờ.
   - Host trên Cloudflare hoặc Postgres ở nước ngoài thì có thể **phải nộp hồ sơ chuyển dữ liệu xuyên biên giới trong 60 ngày** (không được miễn cho DN nhỏ); cần luật sư xác nhận phạm vi.
   - Xác định quy mô DN để biết có được miễn đánh giá tác động/DPO hay không.
6. **Cloudflare**:
   - Gói **Workers Paid** (bắt buộc cho Containers; giá **chưa xác minh** trong lần kiểm này).
   - Chọn nhà cung cấp Postgres (TLS, vị trí đặt dữ liệu); nếu DB ở mạng riêng thì cần Tunnel.
   - Hyperdrive Free chỉ khoảng 20 kết nối.
   - Thử nghiệm Kysely + `pg` 8.16.3+ trên Workers trước khi chốt kiến trúc.
