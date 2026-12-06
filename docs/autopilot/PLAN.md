# docs/autopilot/PLAN.md — english-center-manager · Giai đoạn 1 (MVP vòng tiền + điểm danh)

> Giai đoạn sản phẩm: 1 (C-001)
> Duyệt: D-008 (phiên chính tự duyệt) · Spec gốc: docs/specs/SPEC-thu-hoc-phi.md (F-002…F-005) · Blueprint: BLUEPRINT.md (web-app + education, S, 80 MUST)
> Nghiên cứu: docs/research/2026-12-06-tich-hop-va-kha-thi.md

## Mục tiêu của kế hoạch này
Khi xong, chủ trung tâm thử được trên bản dev với dữ liệu giả: sinh học phí tháng → phụ huynh "chuyển khoản" (giả lập SePay đúng định dạng) → công nợ tự về 0 → giao dịch lệch vào danh sách để kế toán gán tay → báo cáo đối soát ngày khớp; giáo viên điểm danh trên điện thoại và thấy buổi dạy được ghi công. Chỉ số đo được: tỷ lệ tự gạch nợ trên bộ giao dịch mẫu (M-01).

## Ngân sách (4 con số)
- Số vòng tối đa: để trống — chạy `--single-session` (= max(40, 8 × task chưa làm))
- Ngân sách: chưa đặt — chủ dự án điền (token hoặc tiền); khi dùng ≥ 80% thì bàn giao
- Timeout mỗi lệnh Gate: 900 giây (`XT_RECORD_TIMEOUT`) — test cần dựng PostgreSQL tạm
- Ngày hết hạn: 2026-12-27T00:00:00Z (`--hours` tính từ lúc `loop init`)

## Hạn
| Loại | Ngày | Hậu quả nếu trễ | Cách xử lý khi trễ |
|---|---|---|---|
| Hạn thật | chưa có | — | cắt Should (F-007, F-011) trước, không hạ cổng |
| Hạn mong muốn | 2026-12-27 | nội bộ | re-plan |

## Ủy quyền production (người duyệt một lần ở đây; máy kiểm bằng `xt.py grant-check`, ADR-0022)
> Mặc định chỉ sandbox, không tiền live, không xoá cứng, không xuất PII, không gửi tin thật. Giai đoạn 1 giữ nguyên mặc định:
> không webhook từ tài khoản ngân hàng thật, không gửi Zalo thật, không phát hành hóa đơn thật.
- grant: payments | mode=sandbox | max_per_txn=0 | refund=false
- grant: data_delete | hard_delete=false | max_rows=100
- grant: data_export | pii=false | max_rows=10000
- grant: outbound_messages | live=false | max_per_hour=0
- grant: auth_crypto | custom_crypto=false
- grant: secrets | read_values=false

## Điểm dừng bắt buộc về hành động (việc cần người — `xt.py loop defer`/`loop block`; ADR-0018, ADR-0019 của khung)
- Xoá/đổi/xuất dữ liệu người dùng thật, migration phá vỡ trên production, drop cột/bảng
- Tiền thật, thanh toán thật, đăng ký dịch vụ trả phí/nhập khoá thật, gửi tin tới người dùng thật
- Merge PR ngoại lệ cứng khi `merge_hard_exceptions: human` (giai đoạn 1 đang `auto` — D-007)
- Riêng dự án: nối webhook với tài khoản SePay/ngân hàng thật; gửi ZNS thật; phát hành hóa đơn điện tử thật trên MISA (có giá trị pháp lý, hủy phải lập biên bản); nạp danh sách học viên/phụ huynh thật
- Riêng dự án: luật học phí (Q-1) và luật lương (Q-2) — agent dùng mặc định trong SPEC và ghi D-NNN, nhưng **trình chủ trung tâm xác nhận** khi `stage submit`
- (Deploy/publish, sửa cấu hình cổng/CI/hook kèm lý do, thêm phụ thuộc **không** dừng)
- (Spec hở, chọn công nghệ/thiết kế **không** dừng: phiên chính tự quyết, `xt.py loop decide` → D-NNN)

## Thứ tự & lý do
1. Lát 0 — nền và nghiệm thu: khoá bộ nghiệm thu độc lập trước khi code (factory bước 1) để "xong" là do máy nói.
2. Lát 1 — danh mục & phân quyền: mọi thứ khác cần học viên/lớp/vai trò; phân quyền theo quan hệ là MUST giáo dục (IND-EDU-004) — rủi ro RK-004.
3. Lát 2 — sổ công nợ & học phí: lõi tiền, bất biến sổ cái phải có trước khi có tiền vào (D-003) — rủi ro RK-001.
4. Lát 3 — SePay & tự gạch nợ: giá trị chính (M-01) — rủi ro RK-002.
5. Lát 4 — đối soát & E2E luồng A/B: đóng vòng tiền, có bằng chứng trình duyệt.
6. Lát 5 — điểm danh & chấm công: đầu vào học phí theo buổi và lương.
7. Lát 6 — lương (Should) và cổng phụ huynh (Should): cắt trước nếu trễ.
8. Lát 7 — trình MVP.

## Task

### Lát 0 — Nền và nghiệm thu (F-000)
- [x] `T-001` Điền AGENTS.md §1/§9, PROGRESS.md; cổng đầy đủ xanh trên starter (F-000; files: AGENTS.md, PROGRESS.md) — Gate: `.xtemplates/scripts/dev-task.sh gate`
- [ ] `T-002` Bộ nghiệm thu độc lập cho SPEC-thu-hoc-phi do `acceptance-author` viết từ SPEC + hợp đồng; khai `acceptance_paths`/`acceptance`/`acceptance_report` trong xt.yaml; `acceptance lock` phải đỏ trước khi có mã (F-002…F-005; sau: T-001; files: test/acceptance/, docs/autopilot/ACCEPTANCE.paths, xt.yaml) — Gate: `python3 .xtemplates/scripts/xt.py acceptance check --json`

### Lát 1 — Danh mục & phân quyền (F-001)
- [x] `T-003` Migration danh mục: branches, courses, classes, students, guardians, student_guardians, teachers, enrollments — RLS theo tenant, có `down` (F-001; sau: T-001; files: src/migrations/0006_catalog.ts, test/catalog.test.ts) — Gate: `pnpm test test/catalog.test.ts`
- [x] `T-004` Vai trò kế toán/quản lý/giáo viên/phụ huynh + phân quyền theo quan hệ: giáo viên chỉ lớp mình trong thời gian phân công, phụ huynh chỉ con mình; lệnh `scripts/bootstrap-tenant.ts` và `POST /v1/users` đúng docs/api/API-CONTRACT-thu-hoc-phi.md §1, §3 (IND-EDU-004; sau: T-003; topo: review; exec: deep; files: src/authz.ts, src/migrations/0007_roles.ts, scripts/bootstrap-tenant.ts, test/authz.test.ts) — Gate: `pnpm test test/authz.test.ts`
- [x] `T-005` Đồng ý của người đại diện cho học viên < 16 tuổi trước khi lưu dữ liệu ngoài tối thiểu; mặc định riêng tư (IND-EDU-001, IND-EDU-002, IND-EDU-008; sau: T-003; files: src/consent.ts, src/migrations/0008_consent.ts, test/consent.test.ts) — Gate: `pnpm test test/consent.test.ts`
- [x] `T-006` Thay giao diện ghi chú mẫu bằng khung ứng dụng (đăng nhập, menu theo vai) + API/UI danh mục + nhập CSV học viên có kiểm lỗi từng dòng; cập nhật contract (F-001; sau: T-004; files: src/server.ts, src/app-ui/, src/notes-ui.ts, src/notes-ui/, contract/, test/catalog-api.test.ts, test/contract.test.ts, test/notes-ui.test.ts) — Gate: `pnpm test test/catalog-api.test.ts test/contract.test.ts`

### Lát 2 — Sổ công nợ & học phí (F-002, F-003)
- [x] `T-007` Sổ công nợ append-only (ghi nợ/ghi có/bút toán đảo), số dư dẫn xuất, bất biến tổng; VND số nguyên (D-003; sau: T-003; exec: deep; files: src/ledger.ts, src/migrations/0009_ledger.ts, test/ledger.test.ts) — Gate: `pnpm test test/ledger.test.ts`
- [x] `T-008` Engine luật học phí thuần TS: theo tháng / theo khoá / theo buổi, giảm trừ %/số tiền, làm tròn theo luật trung tâm; bảng ca test theo SPEC §3 (F-002, S-003; sau: T-001; files: src/tuition/, test/tuition-rules.test.ts) — Gate: `pnpm test test/tuition-rules.test.ts`
- [x] `T-009` Sinh phiếu thu theo kỳ, lũy đẳng theo (học viên, ghi danh, kỳ), mã thanh toán duy nhất có chữ số kiểm; hủy phiếu = bút toán đảo (F-002, S-001, S-004; sau: T-007, T-008; files: src/invoicing.ts, src/migrations/0010_invoices.ts, test/invoicing.test.ts) — Gate: `pnpm test test/invoicing.test.ts`
- [x] `T-010` API + UI kế toán: chạy sinh học phí kỳ, xem phiếu, công nợ theo học viên, tuổi nợ (F-003; sau: T-006, T-009; files: src/billing-api.ts, src/app-ui/billing/, test/billing-api.test.ts) — Gate: `pnpm test test/billing-api.test.ts`

### Lát 3 — SePay & tự gạch nợ (F-004)
- [x] `T-011` Endpoint `POST /v1/webhooks/sepay`: xác thực HMAC-SHA256 trên raw body (`X-SePay-Signature`, `X-SePay-Timestamp` ±300 s, so sánh hằng thời gian — D-009), giới hạn kích thước, lưu bền bản thô rồi mới trả HTTP 200 + `{"success": true}`, lũy đẳng theo id giao dịch SePay (trùng vẫn trả thành công) (F-004, S-005, S-006; sau: T-001; topo: review; files: src/sepay/webhook.ts, src/migrations/0011_bank_tx.ts, test/sepay-webhook.test.ts) — Gate: `pnpm test test/sepay-webhook.test.ts`
- [x] `T-012` Bộ khớp: trích mã thanh toán từ nội dung, đúng số tiền → ghi có + đóng phiếu; thiếu/thừa/không mã/mã lạ/phiếu đã đóng → tạo mục lệch; an toàn khi gửi trùng và đồng thời (D-005, S-001, S-002, S-007; sau: T-009, T-011; exec: deep; files: src/matching.ts, test/matching.test.ts) — Gate: `pnpm test test/matching.test.ts`
- [ ] `T-013` Giả lập SePay cho dev: `scripts/sepay-sim.ts` gửi payload đúng định dạng tài liệu (tham số mã, số tiền, nội dung tự do) (F-004; sau: T-011; files: scripts/sepay-sim.ts, test/sepay-sim.test.ts) — Gate: `pnpm test test/sepay-sim.test.ts`

### Lát 4 — Đối soát & E2E (F-005)
- [ ] `T-014` Danh sách giao dịch lệch: gán tay vào phiếu, tách một giao dịch cho nhiều phiếu, đánh dấu "hoàn tiền ngoài hệ thống", ghi chú; nhật ký người thao tác (F-005, S-002; sau: T-012; topo: review; files: src/exceptions.ts, src/app-ui/exceptions/, test/exceptions.test.ts) — Gate: `pnpm test test/exceptions.test.ts`
- [ ] `T-015` Đối soát ngày theo giờ Việt Nam: job worker chốt ngày, tổng tiền vào = đã gạch + lệch đang mở + lệch đã xử lý; nhập sao kê CSV để bù giao dịch bị lỡ webhook, chống tính trùng chéo nguồn; báo cáo + khoá ngày (F-005, S-008, S-009; sau: T-012; files: src/reconciliation.ts, src/migrations/0012_reconciliation.ts, test/reconciliation.test.ts) — Gate: `pnpm test test/reconciliation.test.ts`
- [ ] `T-016` E2E trình duyệt luồng A (thu tự động) và B (lệch → gán tay), phiên mới đọc lại; axe trên các màn kế toán (R-001, R-002; sau: T-010, T-013, T-014, T-015; files: tests_e2e/) — Gate: `bash tests_e2e/preview.sh`

### Lát 5 — Điểm danh & chấm công (F-006)
- [ ] `T-017` Lịch buổi học theo lớp + điểm danh (có mặt/vắng có phép/vắng không phép) trên màn 360 px; giáo viên chỉ lớp mình (F-006, R-003; sau: T-004, T-006; files: src/attendance.ts, src/migrations/0013_sessions.ts, src/app-ui/attendance/, test/attendance.test.ts) — Gate: `pnpm test test/attendance.test.ts`
- [ ] `T-018` Chấm công giáo viên từ buổi đã dạy (xác nhận của quản lý), nối học phí "theo buổi" với điểm danh (F-006, F-002; sau: T-009, T-017; files: src/timesheet.ts, test/timesheet.test.ts) — Gate: `pnpm test test/timesheet.test.ts`

### Lát 6 — Lương và cổng phụ huynh (Should: F-007, F-011)
- [ ] `T-019` Engine lương: buổi dạy × đơn giá + phụ cấp − khấu trừ; kỳ lương nháp → khoá; điều chỉnh sau khoá là bút toán (F-007, R-003; sau: T-018; exec: deep; files: src/payroll/, src/migrations/0014_payroll.ts, test/payroll.test.ts) — Gate: `pnpm test test/payroll.test.ts`
- [ ] `T-020` Cổng phụ huynh: xem công nợ của con, mã QR chuyển khoản có sẵn số tiền + nội dung mã thanh toán (F-011; sau: T-010; files: src/app-ui/parent/, src/parent-api.ts, test/parent-api.test.ts) — Gate: `pnpm test test/parent-api.test.ts`

### Lát 7 — Trình MVP
- [ ] `T-021` Dữ liệu giả (1 trung tâm, 2 cơ sở, 6 lớp, 60 học viên, 8 giáo viên, 1 tháng giao dịch có 10% lệch) + bản dev có receipt + `docs/ops/SETUP-ONCE.md` (sau: T-016, T-018; files: ops/dev/seed.mjs, docs/ops/) — Gate: `python3 .xtemplates/scripts/xt.py deploy run --env dev --json`

## Phụ thuộc ngoài
| Việc | Bên ngoài | Ngày cam kết | Kế hoạch B |
|---|---|---|---|
| Luật học phí, luật lương, 3 tháng bảng tính mẫu (ẩn danh) | Chủ trung tâm / kế toán | trước Lát 2 | dùng mặc định trong SPEC, ghi D-NNN, trình xác nhận khi submit |
| Tài khoản SePay gói có API (STARTUP từ 120.000đ/tháng) + liên kết ngân hàng của pháp nhân + secret HMAC + tiền tố mã `HP` | Chủ trung tâm | trước GĐ2 | giả lập (D-004) |
| Zalo OA xác thực + tài khoản ZBS nạp trước + AppID + mẫu tin duyệt (2–3 ngày làm việc/mẫu) | Chủ trung tâm | trước GĐ2 | gửi email/SMS hoặc chỉ cổng phụ huynh |
| MISA meInvoice (hợp đồng, chữ ký số) + ứng dụng trên MISA Developer Portal (cần GPKD, chờ duyệt) + AMIS Kế toán | Chủ trung tâm / MISA | trước GĐ2 | xuất file Excel nhập MISA thủ công |
| Ý kiến pháp lý: chuyển dữ liệu xuyên biên giới khi dùng Cloudflare (Luật 91/2025 Điều 20), loại hóa đơn học phí | Luật sư / kế toán | trước GĐ2 | VPS đặt tại Việt Nam (ADR-0001) |
| Tài khoản Cloudflare + tên miền | Chủ trung tâm | trước GĐ2 | Docker Compose trên VPS |

## Ước lượng
| Task | P50 | P90 |
|---|---|---|
| T-001…T-002 | 1 ngày | 2 ngày |
| T-003…T-006 | 3 ngày | 6 ngày |
| T-007…T-010 | 4 ngày | 8 ngày |
| T-011…T-013 | 2,5 ngày | 5 ngày |
| T-014…T-016 | 3 ngày | 6 ngày |
| T-017…T-018 | 2,5 ngày | 5 ngày |
| T-019…T-020 | 3 ngày | 6 ngày |
| T-021 | 1 ngày | 2 ngày |
Tổng: P50 ≈ 20 ngày-người · P85 ≈ 35 ngày-người (không cộng P50 làm ngày hứa; một người + agent, thời gian chờ chủ trung tâm trả lời Q-1/Q-2 không tính).
