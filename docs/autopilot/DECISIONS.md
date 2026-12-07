# Nhật ký quyết định tự duyệt

> Ghi bởi `xt.py loop decide`. Phiên chính tự duyệt điểm quyết định theo tiêu chí chất lượng cuối (`LOOP-STOP-018`, ADR-0008 của khung). Người xem lại bất cứ lúc nào; đổi ý → quyết định mới ghi "thay D-NNN", không sửa mục cũ. Chủ dự án quyết đề xuất "Khi chạy thật" bằng `xt.py loop decide-prod` (mục mới), không đổi nhãn dòng cũ.

### D-001 · 2026-12-06T16:18:16+00:00 · Hồ sơ, gói ngành, gói starter và quy mô cho giai đoạn 1?

- Phương án: (1) web-app + education, gói web-api-ts, quy mô S (MVP dữ liệu giả), ghép lại M trước khi có dữ liệu thật · (2) web-app + education + fintech, quy mô M ngay từ đầu · (3) Không dùng gói, tự dựng stack Cloudflare Workers + D1 từ đầu
- Chọn: web-app + education, gói web-api-ts, quy mô S (MVP dữ liệu giả), ghép lại M trước khi có dữ liệu thật
- Lý do (tiêu chí chất lượng cuối): (1) Đúng/an toàn: gói web-api-ts đã có cô lập tenant bằng RLS, đăng nhập, worker job lũy đẳng có test — đúng thứ vòng tiền và webhook cần. Ứng dụng không giữ/chuyển tiền (chỉ đọc giao dịch đến) nên gói fintech (ví, KYC) phần lớn không áp; các mục thanh toán lấy qua --feature payment. (3) S = 80 MUST làm được một người; M = 493 MUST là việc của giai đoạn 2. (mặc định khung — chưa chủ xác nhận)
- Đường lùi: compose --profile web-app --industry education [--industry fintech] --scale M --out BLUEPRINT.md; trạng thái giữ theo ID

### D-002 · 2026-12-06T16:18:17+00:00 · Ranh giới tenant?

- Phương án: (1) Tenant = một trung tâm (thương hiệu); cơ sở/chi nhánh là thực thể trong tenant · (2) Tenant = một cơ sở · (3) Một tenant duy nhất, bỏ RLS
- Chọn: Tenant = một trung tâm (thương hiệu); cơ sở/chi nhánh là thực thể trong tenant
- Lý do (tiêu chí chất lượng cuối): (1) Học viên, công nợ, giáo viên dùng chung giữa các cơ sở của cùng trung tâm; RLS của gói giữ cô lập nếu sau này phục vụ nhiều trung tâm. (2) Giữ đường mở bán dạng SaaS. (mặc định khung — chưa chủ xác nhận)
- Đường lùi: Thêm cột branch_id vào policy RLS nếu cần cô lập theo cơ sở

### D-003 · 2026-12-06T16:18:17+00:00 · Biểu diễn tiền và công nợ?

- Phương án: (1) Số nguyên đồng (VND, bigint), sổ công nợ append-only: phiếu thu = ghi nợ, thanh toán/giảm trừ = ghi có; số dư là dẫn xuất · (2) Cột so_du trên bảng học viên, cập nhật trực tiếp
- Chọn: Số nguyên đồng (VND, bigint), sổ công nợ append-only: phiếu thu = ghi nợ, thanh toán/giảm trừ = ghi có; số dư là dẫn xuất
- Lý do (tiêu chí chất lượng cuối): (1) Không mất dấu vết, đối soát được từng đồng, sửa sai bằng bút toán đảo chứ không sửa số; số nguyên tránh lỗi làm tròn. (3) Kiểm được bằng bất biến: tổng ghi nợ − tổng ghi có = số dư.
- Đường lùi: Thêm bảng snapshot số dư để đọc nhanh; sổ vẫn là nguồn thật

### D-004 · 2026-12-06T16:18:18+00:00 · Tích hợp SePay/Zalo/MISA ở giai đoạn 1 khi chưa có tài khoản thật?

- Phương án: (1) Adapter + outbox; giai đoạn 1 dùng bộ giả lập tự host (webhook SePay giả theo đúng định dạng tài liệu, Zalo/MISA ghi vào outbox giả) · (2) Chờ chủ trung tâm đăng ký đủ tài khoản rồi mới code · (3) Gọi thẳng API thật từ handler
- Chọn: Adapter + outbox; giai đoạn 1 dùng bộ giả lập tự host (webhook SePay giả theo đúng định dạng tài liệu, Zalo/MISA ghi vào outbox giả)
- Lý do (tiêu chí chất lượng cuối): (1) Không gửi tin/hóa đơn thật khi chưa có ủy quyền (grant outbound_messages live=false). (2) Đổi giả lập → thật chỉ là đổi transport. (3) Outbox + worker lũy đẳng của gói chống gửi trùng. Mặc định tự host vì khoá chỉ chủ dự án có.
- Đường lùi: Bật transport thật theo biến môi trường khi có khoá
- Khi chạy thật (đề xuất, chủ dự án quyết ở G7): SePay (webhook API Key), Zalo ZNS qua OA đã xác thực, MISA meInvoice — chủ dự án đăng ký ở giai đoạn 2

### D-005 · 2026-12-06T16:18:18+00:00 · Quy tắc tự gạch nợ từ giao dịch SePay?

- Phương án: (1) Khớp theo mã thanh toán duy nhất của phiếu thu trong nội dung CK; đúng số tiền → gạch; thiếu/thừa/không mã/mã lạ/trùng → danh sách lệch cho kế toán · (2) Khớp mờ theo tên học viên/số điện thoại trong nội dung
- Chọn: Khớp theo mã thanh toán duy nhất của phiếu thu trong nội dung CK; đúng số tiền → gạch; thiếu/thừa/không mã/mã lạ/trùng → danh sách lệch cho kế toán
- Lý do (tiêu chí chất lượng cuối): (1) Cách hiểu chặt hơn: không bao giờ tự đoán khi tiền thật; mọi ca không chắc chắn đi qua người. Idempotent theo id giao dịch SePay. (mặc định khung — chưa chủ xác nhận cách xử lý tiền thừa/thiếu)
- Đường lùi: Thêm luật gạch một phần theo cấu hình trung tâm sau khi chủ duyệt

### D-006 · 2026-12-06T16:18:19+00:00 · Phạm vi giai đoạn 1 (MVP)?

- Phương án: (1) Vòng tiền: danh mục → học phí tự sinh → công nợ → webhook SePay → tự gạch nợ/lệch → đối soát ngày; cộng điểm danh/chấm công; payroll là Should · (2) Làm đủ 8 khối trong sơ đồ cùng lúc
- Chọn: Vòng tiền: danh mục → học phí tự sinh → công nợ → webhook SePay → tự gạch nợ/lệch → đối soát ngày; cộng điểm danh/chấm công; payroll là Should
- Lý do (tiêu chí chất lượng cuối): (1) Vòng tiền là chỗ sai đắt nhất và là giá trị chính; (2) Zalo/MISA phụ thuộc tài khoản và duyệt mẫu bên ngoài nên để giai đoạn 2; KPI theo log truy cập cần cơ sở pháp lý (giám sát người lao động) nên để giai đoạn 3. (4) Chủ trung tâm thử được luồng thật trên dữ liệu giả sớm.
- Đường lùi: Kéo F-008/F-009 lên giai đoạn 1 khi tài khoản sẵn sàng

### D-007 · 2026-12-06T16:18:19+00:00 · merge_hard_exceptions trong giai đoạn 1?

- Phương án: (1) Giữ auto khi chỉ có dữ liệu giả; chuyển human trước khi nạp dữ liệu thật (điều kiện vào giai đoạn 2) · (2) Đặt human ngay
- Chọn: Giữ auto khi chỉ có dữ liệu giả; chuyển human trước khi nạp dữ liệu thật (điều kiện vào giai đoạn 2)
- Lý do (tiêu chí chất lượng cuối): (1) Giai đoạn 1 không có tiền/dữ liệu thật; logic tiền được giữ bởi test bất biến sổ cái + nghiệm thu khoá. (5) Một người làm, merge tay mọi PR chạm tiền làm chậm vòng phản hồi. Rủi ro được chấp nhận có hạn: trước stage 2 bắt buộc đổi.
- Đường lùi: Sửa xt.yaml merge_hard_exceptions: human qua PR do người merge

### D-008 · 2026-12-06T16:22:37+00:00 · Duyệt PLAN giai đoạn 1 (docs/autopilot/PLAN.md, 21 task, 8 lát)?

- Phương án: (1) Duyệt: nghiệm thu khoá trước → danh mục/phân quyền → sổ công nợ/học phí → SePay → đối soát + E2E → điểm danh → lương/cổng phụ huynh (Should) → trình MVP · (2) Làm theo khối chức năng trong sơ đồ, không lát dọc, nghiệm thu sau
- Chọn: Duyệt: nghiệm thu khoá trước → danh mục/phân quyền → sổ công nợ/học phí → SePay → đối soát + E2E → điểm danh → lương/cổng phụ huynh (Should) → trình MVP
- Lý do (tiêu chí chất lượng cuối): (1) Nghiệm thu độc lập khoá trước khi code (factory bước 1) để 'xong' do máy nói; lõi tiền có bất biến trước khi có tiền vào. (2) Should cắt được mà không phá lát trước. (3) Mỗi task ≤ 1–2 ngày, Gate là lệnh test cụ thể, files: không giao trong cùng đợt (plan waves: 8 đợt, 0 chặn). Luật học phí/lương là mặc định chờ Q-1/Q-2.
- Đường lùi: Viết PLAN-<đợt>.md mới; task chưa làm mang theo cùng ID

### D-009 · 2026-12-06T16:32:06+00:00 · Cách xác thực webhook SePay?

- Phương án: (1) HMAC-SHA256 trên raw body (X-SePay-Signature sha256=hex của HMAC(secret, '{timestamp}.{raw_body}'), X-SePay-Timestamp lệch ≤ 300 s), so sánh hằng thời gian · (2) API Key trong header Authorization: Apikey <key> · (3) OAuth 2.0 client_credentials
- Chọn: HMAC-SHA256 trên raw body (X-SePay-Signature sha256=hex của HMAC(secret, '{timestamp}.{raw_body}'), X-SePay-Timestamp lệch ≤ 300 s), so sánh hằng thời gian
- Lý do (tiêu chí chất lượng cuối): (1) SePay khuyến nghị HMAC (xác minh 2026-12-06, developer.sepay.vn/vi/sepay-webhooks/xac-thuc); API Key chỉ xác minh nguồn, không chống sửa payload; timestamp chặn phát lại. (3) Đơn giản hơn OAuth (không phải dựng token endpoint).
- Đường lùi: Thêm chế độ API Key qua cấu hình nếu tài khoản SePay không bật được HMAC

### D-010 · 2026-12-06T16:32:07+00:00 · Đích triển khai giai đoạn 2?

- Phương án: (1) Đề xuất: Cloudflare Containers chạy image Node của gói + PostgreSQL có quản lý; chốt sau spike + ý kiến pháp lý Điều 20; đường lùi VPS tại Việt Nam (ADR-0001, proposed) · (2) Workers + Hyperdrive + PostgreSQL · (3) Workers + D1 · (4) VPS tại Việt Nam ngay từ đầu
- Chọn: Đề xuất: Cloudflare Containers chạy image Node của gói + PostgreSQL có quản lý; chốt sau spike + ý kiến pháp lý Điều 20; đường lùi VPS tại Việt Nam (ADR-0001, proposed)
- Lý do (tiêu chí chất lượng cuối): (1) Giữ PostgreSQL/RLS/transaction cho sổ công nợ; D1 không có transaction tương tác/RLS. Luật 91/2025 Đ20 có thể coi Cloudflare là chuyển dữ liệu xuyên biên giới → cần ý kiến pháp lý trước khi chốt. (2) Mã giai đoạn 1 không khoá nền tảng; đổi đích chỉ đổi deploy_<env>. (3) Containers chạy mã gói gần như nguyên vẹn, Workers phải viết lại lớp HTTP.
- Đường lùi: ADR mới thay ADR-0001 chọn VPS tại Việt Nam hoặc Workers + Hyperdrive

### D-011 · 2026-12-06T16:54:28+00:00 · Chốt các điểm hợp đồng API thu học phí còn mơ hồ do tác giả nghiệm thu nêu (20 điểm)?

- Phương án: (1) Chốt theo cách hiểu chặt hơn và ghi vào hợp đồng v2 §8: giảm % cộng số học rồi áp một lần, source_ref không null, phiếu void vẫn chiếm chỗ, webhook thân sai 400, thứ tự lý do lệch cố định · (2) Để mơ hồ, tác giả tránh assert
- Chọn: Chốt theo cách hiểu chặt hơn và ghi vào hợp đồng v2 §8: giảm % cộng số học rồi áp một lần, source_ref không null, phiếu void vẫn chiếm chỗ, webhook thân sai 400, thứ tự lý do lệch cố định
- Lý do (tiêu chí chất lượng cuối): (1) Cách hiểu chặt hơn cho tiền: không tự tái cấp phiếu đã hủy, không cho credit thứ hai; mọi ca lệch đi qua người. (3) Test được: mỗi điểm trở thành quy ước máy kiểm. Luật giảm giá/làm tròn vẫn là mặc định chờ chủ trung tâm (Q-1).
- Đường lùi: Sửa hợp đồng + acceptance amend với D-NNN mới và reviewer độc lập

### D-012 · 2026-12-06T17:32:56+00:00 · Quyền giáo viên theo thời gian phân công và trạng thái học viên < 16 tuổi: lưu thế nào (lát 1)?

- Phương án: (1) classes.teacher_id một cột + trạng thái active/inactive · (2) bảng class_assignments có from_date/to_date thay classes.teacher_id; students.status thêm 'pending' cho học viên < 16 chưa có người đại diện; hồ sơ mở rộng và đồng ý ở bảng riêng
- Chọn: bảng class_assignments có from_date/to_date thay classes.teacher_id; students.status thêm 'pending' cho học viên < 16 chưa có người đại diện; hồ sơ mở rộng và đồng ý ở bảng riêng
- Lý do (tiêu chí chất lượng cuối): Quyền 'chỉ lớp mình trong thời gian phân công' (IND-EDU-004) và 'không kích hoạt < 16 khi thiếu người đại diện' (IND-EDU-001) cần khoảng thời gian và trạng thái chờ; một cột không biểu diễn được và sẽ buộc kiểm quyền bằng mã rời rạc. Chọn cách chặt hơn, kiểm ở server và có khoá ngoại ghép.
- Đường lùi: Migration đảo (0007/0008 có down): trả classes.teacher_id, bỏ pending; mã chỉ đi qua src/authz.ts và src/consent.ts nên đổi tại hai chỗ.

### D-013 · 2026-12-06T17:55:16+00:00 · Webhook SePay xác định trung tâm (tenant) bằng cách nào, và lưu bản thô thế nào?

- Phương án: (1) Bảng bank_accounts (số tài khoản → tenant) tra sau khi xác thực HMAC bằng một secret toàn hệ thống; bản thô lưu text nguyên byte + sha256 · (2) Mỗi trung tâm một URL/secret riêng (/v1/webhooks/sepay/{tenant}) và bản thô jsonb · (3) Cấu hình một tenant cố định bằng biến môi trường
- Chọn: Bảng bank_accounts (số tài khoản → tenant) tra sau khi xác thực HMAC bằng một secret toàn hệ thống; bản thô lưu text nguyên byte + sha256
- Lý do (tiêu chí chất lượng cuối): (1) Đúng và an toàn: chữ ký kiểm trên byte gốc trước khi chạm DB; tenant lấy từ tài khoản ngân hàng đã đăng ký, không từ dữ liệu người gọi tự khai; text giữ nguyên byte và chịu được \u0000 mà jsonb từ chối (payload sai vẫn lưu được để điều tra, SPEC §6). (3) Giữ đúng đường dẫn hợp đồng /v1/webhooks/sepay; không khoá cứng một tenant. Giai đoạn 1 chạy một secret chung; secret theo từng trung tâm là mở rộng giai đoạn 2.
- Đường lùi: Migration 0011 có down; chuyển sang secret theo tenant bằng cột bank_accounts.secret_ref và tra tenant trước khi kiểm chữ ký

### D-014 · 2026-12-06T18:18:28+00:00 · Khoá ngày đối soát khi còn giao dịch lệch chưa xử lý?

- Phương án: (1) Cho khoá (hợp đồng §8.6: sau khoá, xử lý lệch của ngày đó trả 409 period_locked; UI cảnh báo và đòi xác nhận) · (2) Từ chối khoá khi còn lệch mở · (3) Cho khoá và vẫn cho xử lý lệch cũ ghi vào ngày mở
- Chọn: Cho khoá (hợp đồng §8.6: sau khoá, xử lý lệch của ngày đó trả 409 period_locked; UI cảnh báo và đòi xác nhận)
- Lý do (tiêu chí chất lượng cuối): (1) Đúng theo hợp đồng và S-008 (tổng có cả lệch còn mở; ngày khoá không đổi số); hợp đồng đã khoá nên bộ nghiệm thu độc lập sẽ kiểm đúng hành vi này. Rủi ro kẹt lệch cũ giảm bằng cảnh báo + xác nhận ở UI. Cần bút toán điều chỉnh (backlog lát sau) để xử lý nốt lệch của ngày đã khoá — trình chủ trung tâm ở stage submit.
- Đường lùi: Đổi sang phương án 3: bỏ kiểm period_locked trong openException, ghi nhận ngày điều chỉnh vào bút toán

### D-015 · 2026-12-06T18:29:54+00:00 · Điểm danh: mấy trạng thái, ai được sửa, có cho điểm danh buổi tương lai không?

- Phương án: (1) 3 trạng thái trùng engine học phí (present/excused_notice/absent); quản lý + giáo viên đang dạy vào ngày của buổi; cấm buổi tương lai; sửa lại được (ghi người/giờ) · (2) Thêm trạng thái 'vắng có phép báo muộn'; cho điểm danh trước; khoá sau 24 giờ
- Chọn: 3 trạng thái trùng engine học phí (present/excused_notice/absent); quản lý + giáo viên đang dạy vào ngày của buổi; cấm buổi tương lai; sửa lại được (ghi người/giờ)
- Lý do (tiêu chí chất lượng cuối): (1) đúng và an toàn: ba trạng thái đã có trong engine học phí nên không lệch tiền; 'báo muộn' tính phí như vắng không phép nên là hai trạng thái trùng hệ quả; cấm tương lai chặn ghi công khống · (3) đơn giản, test được · khoá điểm danh theo ngày sẽ thuộc T-018 khi quản lý xác nhận chấm công
- Đường lùi: Thêm giá trị vào CHECK bằng migration mới + enum trong engine; cho phép tương lai bằng bỏ điều kiện editable

### D-016 · 2026-12-06T18:38:48+00:00 · Cổng phụ huynh: dựng mã VietQR thế nào?

- Phương án: (1) Tự dựng chuỗi VietQR (NAPAS) và vẽ QR tại máy chủ bằng bộ mã hoá nhỏ trong repo (không phụ thuộc ngoài); máy khách chỉ vẽ SVG · (2) Nhúng ảnh từ dịch vụ QR bên ngoài (vietqr.app/qr.sepay.vn) bằng URL có số tiền và nội dung · (3) Thêm thư viện qrcode-generator
- Chọn: Tự dựng chuỗi VietQR (NAPAS) và vẽ QR tại máy chủ bằng bộ mã hoá nhỏ trong repo (không phụ thuộc ngoài); máy khách chỉ vẽ SVG
- Lý do (tiêu chí chất lượng cuối): (1) an toàn: số tiền và mã thanh toán không gửi cho bên thứ ba, không phụ thuộc dịch vụ ngoài có thể đổi/ngừng (tài liệu SePay đã đổi dạng URL), CSP default-src 'none' giữ nguyên; thêm phụ thuộc bị bộ phân loại từ chối nên không dùng (3) bộ mã hoá ~280 dòng, kiểm bằng giải mã độc lập OpenCV trên phiên bản 1–10 và ảnh chụp trình duyệt, vector vàng làm test hồi quy
- Đường lùi: Thay src/qr.ts bằng thư viện đã được duyệt; giữ nguyên src/vietqr.ts và hợp đồng GET /v1/parent/payments

### D-017 · 2026-12-06T18:43:51+00:00 · Chấm công giáo viên: ai xác nhận, điều kiện nào, đổi người dạy thế nào?

- Phương án: (1) Quản lý xác nhận từng buổi đã qua và đã có điểm danh; mặc định giáo viên được phân công, dạy thay chỉ rõ teacher_id; đổi người = bỏ xác nhận rồi xác nhận lại · (2) Tự động ghi công cho giáo viên được phân công khi điểm danh; quản lý chỉ sửa ngoại lệ · (3) Giáo viên tự khai công, quản lý duyệt
- Chọn: Quản lý xác nhận từng buổi đã qua và đã có điểm danh; mặc định giáo viên được phân công, dạy thay chỉ rõ teacher_id; đổi người = bỏ xác nhận rồi xác nhận lại
- Lý do (tiêu chí chất lượng cuối): (1) đúng và an toàn: công quyết định lương nên cần một người có thẩm quyền xác nhận, buổi phải có điểm danh làm bằng chứng đã diễn ra, không ghi đè ngầm (cùng buổi khác người → 409); tự ghi công sẽ trả lương cho buổi không dạy · (3) luồng nhỏ, test được, T-019 chỉ đọc teaching_records
- Đường lùi: Thêm cờ tự xác nhận khi điểm danh (migration mới); bảng teaching_records giữ nguyên

### D-018 · 2026-12-06T18:47:24+00:00 · Luật lương giáo viên (Q-2 chưa có trả lời của chủ): mô hình tính và cách khoá kỳ?

- Phương án: (1) Đơn giá theo buổi theo từng giáo viên có hiệu lực theo ngày (lịch sử, không sửa); lương tháng = Σ buổi đã xác nhận × đơn giá tại ngày buổi + phụ cấp − khấu trừ; kỳ nháp tính tại chỗ, khoá = chụp ảnh bất biến (trigger + chỉ INSERT); sau khoá không đổi buổi/phụ cấp của tháng đó (409 period_locked), điều chỉnh là dòng phụ cấp/khấu trừ ở kỳ mở kế tiếp; từ chối khoá khi có buổi chưa có đơn giá hoặc lương ròng âm · (2) Đơn giá theo giờ hoặc theo lớp, thưởng/phạt theo quy tắc cấu hình · (3) Cho sửa dòng lương đã khoá có nhật ký
- Chọn: Đơn giá theo buổi theo từng giáo viên có hiệu lực theo ngày (lịch sử, không sửa); lương tháng = Σ buổi đã xác nhận × đơn giá tại ngày buổi + phụ cấp − khấu trừ; kỳ nháp tính tại chỗ, khoá = chụp ảnh bất biến (trigger + chỉ INSERT); sau khoá không đổi buổi/phụ cấp của tháng đó (409 period_locked), điều chỉnh là dòng phụ cấp/khấu trừ ở kỳ mở kế tiếp; từ chối khoá khi có buổi chưa có đơn giá hoặc lương ròng âm
- Lý do (tiêu chí chất lượng cuối): (1) đúng và an toàn: chỉ một công thức nhỏ, mọi đồng đều truy được về buổi đã xác nhận và đơn giá có hiệu lực; khoá bất biến ở tầng DB nên không sửa lén được kỳ đã trả; từ chối khoá khi thiếu đơn giá hoặc âm là cách hiểu chặt hơn (2) đường lùi: Q-2 trả lời khác (theo giờ/lớp) chỉ cần thêm cột loại đơn giá và đổi hàm tính, dữ liệu công không đổi · (3) giống mẫu khoá ngày đối soát D-014 nên một cách hiểu thống nhất
- Đường lùi: Thêm loại đơn giá bằng migration mới; bảng teaching_records/payroll_lines giữ nguyên; kỳ đã khoá không sửa được nên đổi luật chỉ áp cho kỳ sau

### D-019 · 2026-12-07T06:36:59+00:00 · Khoá bộ nghiệm thu SPEC-thu-hoc-phi khi mã ứng dụng đã có trước bản hoàn tất của bộ: khoá thế nào để vẫn đáng tin?

- Phương án: (1) Khoá bộ hiện có bằng --existing, ghi rõ lịch sử: bản nháp do tác giả độc lập viết từ SPEC và hợp đồng trước khi có mã; bản hoàn tất sửa theo hợp đồng làm rõ, không sửa theo mã · (2) Viết lại bộ từ đầu bằng tác giả khác, không cho chạy thử trên mã
- Chọn: Khoá bộ hiện có bằng --existing, ghi rõ lịch sử: bản nháp do tác giả độc lập viết từ SPEC và hợp đồng trước khi có mã; bản hoàn tất sửa theo hợp đồng làm rõ, không sửa theo mã
- Lý do (tiêu chí chất lượng cuối): (1) đúng và an toàn: bản nháp (commit 7846534) có trước mã lát 2 trở đi; mọi lần sửa sau đều phân xử theo hợp đồng, 3 điểm mơ hồ được làm rõ ở hợp đồng thay vì sửa bài cho khớp mã, và không ca nào bị xoá hay nới assert. (3) viết lại từ đầu tốn công mà không thêm độ tin cậy vì hợp đồng đã được chốt. Bộ chạy 151 ca xanh trên mã hiện tại
- Đường lùi: acceptance amend kèm D-NNN mới nếu người muốn đổi ca; hoặc giao tác giả khác viết lại và khoá lại

### D-020 · 2026-12-07T07:17:35+00:00 · Bất biến sổ cái (SPEC §7 "Đúng tiền") đã có test nhưng không gắn ID kịch bản S-NNN; công cụ acceptance lock chỉ nhận file khi nội dung có S-NNN khớp tiêu đề SPEC và file đó tự mang testcase JUnit — support/*.ts và vitest.acceptance.config.ts không bao giờ có testcase riêng. Khoá sao cho acceptance check sạch (không còn "File chưa thuộc khoá")?

- Phương án: (1) Thêm S-010/AC-010 vào SPEC cho test bất biến đã có, và sửa acceptance_paths liệt kê đúng từng file test (bỏ thư mục test/acceptance và vitest.acceptance.config.ts khỏi phạm vi khoá vì không mang testcase riêng) · (2) Giữ nguyên phạm vi acceptance_paths rộng (cả thư mục + file cấu hình), chấp nhận acceptance check luôn đỏ vì support/config không gắn được scenario
- Chọn: Thêm S-010/AC-010 vào SPEC cho test bất biến đã có, và sửa acceptance_paths liệt kê đúng từng file test (bỏ thư mục test/acceptance và vitest.acceptance.config.ts khỏi phạm vi khoá vì không mang testcase riêng)
- Lý do (tiêu chí chất lượng cuối): (1) đúng và an toàn: SPEC đã yêu cầu test thuộc tính này ở §7 từ v1, chỉ thiếu ID — gắn S-010/AC-010 là đặt tên cho ca đã có, không đổi luật; acceptance_paths hẹp đúng hợp đồng của chính công cụ ("mỗi file cần testcase đã chạy trong JUnit", harness-files.md) nên acceptance check phản ánh đúng thực tế thay vì luôn đỏ vì lý do không thể sửa được. **Sửa lại sau rà (reviewer PR #13):** câu "không hạ ngưỡng nào" ở lần ghi đầu SAI — việc hẹp phạm vi làm `support/*.ts` và `vitest.acceptance.config.ts` không còn được băm/khoá (chỉ 9 file kịch bản + file bất biến được khoá hash); đây là hạn chế thật của công cụ (không file nào thiếu testcase JUnit riêng có thể vào `files` của lock — baseline sẽ báo lỗi), không phải lựa chọn tối ưu, nên đã ghi `<XT> feedback add` về khung. Giảm thiểu hiện tại: hai file này vẫn qua rà PR bình thường (reviewer đã đọc và không thấy chỗ che lỗi); còn thiếu một hàng rào máy cho các lần sửa SAU khi đã merge — backlog riêng, chưa chặn PR này vì S-008 (bug tái hiện được: ngày cố định `2027-01-28` trùng `vnDayAgo(40/41/43/50)` vào một số ngày chạy) đã sửa, là lý do chặn thật duy nhất của reviewer. (3) viết lại từ đầu hoặc chờ công cụ nâng cấp tốn công hơn nhiều so với lợi ích (2) đường lùi: amend chỉ MỞ RỘNG paths chứ không thu hẹp được nên phải sửa trước khi khoá lần đầu
- Đường lùi: acceptance amend với D-NNN mới nếu muốn đổi cách khoanh phạm vi, hoặc sửa SPEC bỏ S-010 nếu chủ dự án không muốn test bất biến này là tiêu chí chấp nhận chính thức; wiring `xt_acceptance.py check --base <SHA ghim>` vào Gate/CI (đề xuất reviewer) là backlog riêng nếu muốn thêm hàng rào cho support/config

### D-021 · 2026-12-07T08:03:26+00:00 · Reviewer doc lap PR so 13 (lock A-001) phat hien S-008-doi-soat-ngay.test.ts dung ngay co dinh "2027-01-28" trung kha nang voi vnDayAgo(40/41/43/50) o cung tenant chia se trong file — vao mot so ngay chay, ngay do da bi khoa boi ca truoc nen ca kiem 403 se do du ma khong doi. Sua the nao?

- Phương án: (1) Thay "2027-01-28" bang vnDayAgo(65) — mot offset chua dung o file nay, loai bo hoan toan ngay lich co dinh · (2) Giu ngay co dinh, chi ghi chu rui ro (khong sua that)
- Chọn: Thay "2027-01-28" bang vnDayAgo(65) — mot offset chua dung o file nay, loai bo hoan toan ngay lich co dinh
- Lý do (tiêu chí chất lượng cuối): (1) dung va an toan: xoa han nguon va cham thay vi chi ne mot lan — moi offset vnDayAgo trong file deu khac nhau (40,41,42,43,49,50,55,65,60,-30,-1,0) nen khong con ca nao phu thuoc lich that; reviewer PR so 13 (lock A-001) xac dinh day la bom hen gio tai hien duoc (tinh ra it nhat 4 ngay cu the se do) (3) sua re hon nhieu so voi sau khi khoa (amend can reviewer doc lap + D-NNN moi moi lan)
- Đường lùi: Neu muon test mot ngay lich cu the that su (khong phai quan he tuong doi), phai tach tenant rieng cho ca do de khong chia se trang thai khoa ngay voi cac ca vnDayAgo khac

### D-022 · 2026-12-07T08:07:41+00:00 · PR #13: reviewer doc lap da bao blocking vi 2 phat hien 🟠 (bom hen gio ngay co dinh trong S-008, va cau chu D-020 khong chinh xac ve pham vi khoa). Da sua ca hai (D-021, sua loi D-020) truoc khi merge thay vi de no mo den cuoi pha — mo them mot luot sua (pr rethink) thay vi pr debt vi day la sua that, khong phai de treo?

- Phương án: (1) Mo pr rethink (trong tran mac dinh max_rethink=1), push ban sua, de reviewer rang sach lai dung tai head moi · (2) Dung pr debt, ghi hai phat hien thanh dong mo trong AUDIT-STATUS.md du da sua trong code
- Chọn: Mo pr rethink (trong tran mac dinh max_rethink=1), push ban sua, de reviewer rang sach lai dung tai head moi
- Lý do (tiêu chí chất lượng cuối): (1) dung va an toan: pr debt doi hoi dong mo cho 🟠/🟢 ngay ca khi da sua, nghich voi thuc te da sua that trong code — rethink phan anh dung: sua that thi review lai cho sach, khong phai ghi no gia (2) van trong tran mac dinh (chua dung lan rethink nao cho PR nay) nen khong pha luat review-1-lan, chi dung dung cho muc dich cua no (3) ket qua cuoi minh bach hon: PR merge voi review sach thuc su, khong con no review treo cho mot PR da dong
- Đường lùi: Neu rethink bi tu choi (vd het tran that su), quay lai pr debt va ghi hai dong mo trong AUDIT-STATUS.md tham chieu PR #13

### D-023 · 2026-12-07T09:33:33+00:00 · Áp dụng mô-đun 06-design-ux ở mức nào cho app-ui (156 mục UX-*, hầu hết SHOULD)?

- Phương án: (1) Làm toàn bộ mục đo được bằng máy trên trình duyệt thật + guard trong pnpm lint; ghi rõ mục chưa làm/không áp dụng · (2) Tick toàn bộ 156 mục backlog ngay
- Chọn: Làm toàn bộ mục đo được bằng máy trên trình duyệt thật + guard trong pnpm lint; ghi rõ mục chưa làm/không áp dụng
- Lý do (tiêu chí chất lượng cuối): Đúng và an toàn: chỉ khai mục có lệnh kiểm chạy lại được (P1); mục AI/biểu đồ không áp dụng; người dùng cần xong UI/UX nhanh để quay lại triển khai Vercel
- Đường lùi: Bỏ scripts/check-ui-ux-guard.ts khỏi pnpm lint và pack_ux khỏi pack_preview; CSS/JS cũ còn trong git (833f9ea)

### D-024 · 2026-12-07T10:16:07+00:00 · Hướng thẩm mỹ cho app-ui (nghiên cứu phông/mẫu dashboard + mockup so sánh)

- Phương án: (1) A: ấm/vàng-nâu, Be Vietnam Pro, giữ sắc thái gần token hiện tại · (2) B: gọn/xanh dương, Inter, mật độ cao kiểu Linear/Stripe/Vercel Geist · (3) Giữ xanh lá hiện tại, chỉ đổi phông + bố cục
- Chọn: B: gọn/xanh dương, Inter, mật độ cao kiểu Linear/Stripe/Vercel Geist
- Lý do (tiêu chí chất lượng cuối): Chủ trung tâm chọn trực tiếp sau khi xem 2 mockup Tổng quan render thật (Playwright, 1280px); B đổi tông màu + phông Inter (OFL-1.1, có subset vietnamese kể cả ₫, tabular-nums), mật độ bảng cao hơn, bo góc nhỏ hơn — khớp mẫu Linear/Stripe/Vercel Geist đã tra nguồn 2026-12-07
- Đường lùi: app.css --root chỉ có token màu/phông; revert = khôi phục token cũ, không đụng HTML/JS

### D-025 · 2026-12-07T10:27:36+00:00 · AUD-HAR-001: ai_attribution rỗng trong xt.yaml nên guard không chặn ghi công AI, trái cam kết ở AGENTS.md/CLAUDE.md — sửa cấu hình khớp tài liệu, hay sửa tài liệu khớp cấu hình?

- Phương án: (1) Đặt ai_attribution: forbid trong xt.yaml — khớp cam kết đã ghi trong AGENTS.md §4/CLAUDE.md · (2) Sửa AGENTS.md/CLAUDE.md bỏ cam kết chặn, ghi nhận trạng thái thật (cho phép ghi công AI)
- Chọn: Đặt ai_attribution: forbid trong xt.yaml — khớp cam kết đã ghi trong AGENTS.md §4/CLAUDE.md
- Lý do (tiêu chí chất lượng cuối): Không có D-NNN nào trước đây chủ ý để trống — đây là lệch cấu hình/tài liệu (oversight), không phải quyết định đã có; theo nguyên tắc không nới cấu hình để phát hiện biến mất, sửa cấu hình khớp tài liệu đã công bố đúng hơn là hạ chuẩn tài liệu; repo private nên rủi ro lộ thấp nhưng vẫn nên khớp lời cam kết
- Đường lùi: đổi ai_attribution về "" trong xt.yaml — một dòng, không ảnh hưởng mã

### D-026 · 2026-12-07T10:43:06+00:00 · AUD-SEC-001: trung tâm khai số trước (kể cả số dự kiến thuộc trung tâm khác) giữ số ngay, webhook định tuyến mà không chứng minh sở hữu — sửa thế nào?

> Đánh số D-026 (không phải D-024 công cụ tự gán): nhánh này tách từ `main` song song với `fix-ai-attribution-guard`
> (đã dùng D-024/D-025) — đánh số theo thứ tự xuất hiện trong sổ tại thời điểm tách nhánh, không theo thứ tự merge
> thật; mỗi nhánh chỉ thấy sổ tại gốc tách của nó. (`fix-receivables-partial-credit`, PR #21, không cần D-NNN mới —
> sửa lỗi tính toán thuần, không phải quyết định hở.)

- Phương án: (1) Thêm trạng thái chờ xác minh + webhook chỉ định tuyến khi nội dung chuyển khoản chứa đúng verification_code (tự xác minh qua chính webhook đã ký); thêm DELETE để thu hồi số khai nhầm/khai hớt · (2) Chặn hẳn: chỉ người vận hành (ngoài API công khai) mới gắn được số tài khoản, quản lý không tự khai
- Chọn: Thêm trạng thái chờ xác minh + webhook chỉ định tuyến khi nội dung chuyển khoản chứa đúng verification_code (tự xác minh qua chính webhook đã ký); thêm DELETE để thu hồi số khai nhầm/khai hớt
- Lý do (tiêu chí chất lượng cuối): Đúng và an toàn: đóng hoàn toàn lỗ khai hớt (giao dịch không còn bị ghi nhầm tenant, xác minh bằng xác-thực-ngẫu-nhiên qua đúng kênh chữ ký HMAC đã có, không thêm kênh phụ) · giữ đường lùi: tài khoản cũ trước migration grandfather thành đã xác minh, không gián đoạn webhook đang chạy · đơn giản, không cần người vận hành thủ công cho mỗi trung tâm (phù hợp D-002 tự phục vụ); phương án 2 an toàn hơn nhưng phá tự phục vụ, đẩy việc cho người vận hành mỗi lần thêm tài khoản — không cần thiết vì phương án 1 đã đóng lỗ hổng
- Đường lùi: Xoá cột verification_code/verified_at (migration down 0019); bỏ đoạn kiểm trong webhook.ts — quay về hành vi cũ (chấp nhận lại rủi ro ở D-002 một trung tâm)
