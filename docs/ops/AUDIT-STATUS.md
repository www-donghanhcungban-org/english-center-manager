# AUDIT-STATUS — english-center-manager

> Cập nhật: 2026-12-07 · Báo cáo gần nhất: `docs/ops/AUDIT-REPORT-2026-12-07.md`

## Nhóm

| # | Mã | Nhóm | Trạng thái | SHA | Ngày | Ghi chú |
|---|---|---|---|---|---|---|
| 1 | ARCH | Kiến trúc & ranh giới | đã quét | b108b888f746 | 2026-12-07 | |
| 2 | SEC | Bảo mật | đã quét | b108b888f746 | 2026-12-07 | |
| 3 | CODE | Chất lượng mã | đã quét | b108b888f746 | 2026-12-07 | |
| 4 | TEST | Kiểm thử | đã quét | b108b888f746 | 2026-12-07 | |
| 5 | PERF | Hiệu năng | rút gọn | b108b888f746 | 2026-12-07 | chưa biết: k6/Lighthouse không có — chỉ đọc mã |
| 6 | A11Y | A11y & UX | đã quét | b108b888f746 | 2026-12-07 | axe thật chạy trên CI (dev-preview), không chạy được cục bộ |
| 7 | DEP | Phụ thuộc | đã quét | b108b888f746 | 2026-12-07 | |
| 8 | CI | CI/CD | đã quét | b108b888f746 | 2026-12-07 | |
| 9 | DOC | Tài liệu | đã quét | b108b888f746 | 2026-12-07 | |
| 10 | DATA | Dữ liệu | đã quét | b108b888f746 | 2026-12-07 | |
| 11 | CFG | Cấu hình & bí mật | đã quét | b108b888f746 | 2026-12-07 | |
| 12 | XFEAT | Thống nhất chéo tính năng | đã quét | b108b888f746 | 2026-12-07 | |
| 13 | HAR | Harness & quy trình agent | đã quét | b108b888f746 | 2026-12-07 | |

## Phát hiện

| ID | Mức | Trạng thái | Tóm tắt | Bằng chứng | Gate | Ghi chú |
|---|---|---|---|---|---|---|
| AUD-SEC-001 | 🟠 | mở | Trung tâm khai số tài khoản ngân hàng trước (chưa xác minh chủ) giữ số; webhook ghi giao dịch vào sổ của trung tâm đó dù số dự kiến thuộc trung tâm khác | đo được: xác minh độc lập tái hiện (`src/bank-accounts-api.ts:28-75`, `src/sepay/webhook.ts:171-193`) | `test/parent-api.test.ts` thêm ca: số chưa xác minh → webhook không ghi vào tenant khai | hạ từ 🔴: chỉ khai thác được khi ≥ 2 trung tâm (D-002 giai đoạn 1 = 1 trung tâm); lên 🔴 khi mở nhiều trung tâm |
| AUD-CODE-001 | 🟠 | mở | `GET /v1/receivables` cộng `amount_vnd` gốc của phiếu `unpaid`, bỏ qua tiền đã gán tay một phần — lệch với sổ cái/cổng phụ huynh/bộ khớp | đo được: xác minh độc lập tái hiện — receivables=1.800.000₫ vs ledger/parent/matcher=800.000₫ (`src/billing-api.ts:158-202` vs `src/invoicing.ts:209`) | `test/billing-api.test.ts`: thêm ca gán thiếu, kỳ vọng `unpaid_vnd` = số còn phải thu | |
| AUD-CODE-002 | 🟠 | mở | Không có API kết thúc ghi danh / cho học viên nghỉ — học viên nghỉ vẫn bị sinh phiếu mỗi kỳ | đo được: xác minh độc lập tái hiện (`src/catalog-api.ts:484-500`; chỉ có `POST /v1/enrollments`) | thêm `POST /v1/enrollments/{id}/end`; test: kỳ sau `end_date` không sinh phiếu | ảnh hưởng chéo: điểm danh (`attendance.ts:60`), quyền xem (`authz.ts:69,89`) |
| AUD-TEST-001 | 🟠 | mở | Bộ nghiệm thu khoá (`test/acceptance/**`, S-001…S-010) không chạy trong CI — job `pack-acceptance` chạy `dev-task.sh test`, bị `vitest.config.ts:9` loại | đo được: xác minh độc lập — log CI thật PR #19 `29 passed`, 0 file trong `test/acceptance/`; chạy cục bộ `9 passed, 151 tests` | đổi bước CI sang `dev-task.sh acceptance` (chạm CI → cần review, ADR-0095) | |
| AUD-HAR-001 | 🟠 | mở | `AGENTS.md`/`CLAUDE.md` khẳng định guard chặn commit ghi tên model/URL phiên AI, nhưng `xt.yaml:91 ai_attribution: ""` nên guard không chặn (chỉ bật khi `forbid`) — lịch sử đã có 14 commit `Co-Authored-By` + 5 `Claude-Session` | đo được: xác minh độc lập — chạy guard trực tiếp trên message có attribution → không chặn khi `ai_attribution` rỗng, chặn khi `forbid` | đặt `ai_attribution: forbid` ở `xt.yaml` (cần review) hoặc sửa AGENTS/CLAUDE khớp quyết định thật + ghi D-NNN | không rewrite lịch sử |
| AUD-SEC-002 | 🟢 | mở | `/v1/notes` không kiểm vai trò — mọi vai đọc/ghi được ghi chú chung tenant | đo được: `src/server.ts:131-177` chỉ gọi `principal()` | gỡ route hoặc thêm `requireRole(manager, accountant)` | dữ liệu mẫu của gói khởi tạo, UI không gọi; hạ từ 🟠 sau xác minh |
| AUD-SEC-003 | 🟢 | mở | `SEPAY_WEBHOOK_SECRET` dùng chung toàn hệ thống — nếu mỗi trung tâm tự cấu hình SePay riêng thì biết được secret của trung tâm khác | suy luận: `docs/autopilot/DECISIONS.md:92-93`, `src/sepay/webhook.ts` | đổi sang secret theo tenant trước khi nạp dữ liệu thật | D-013 đã hẹn giai đoạn 2; chưa tái hiện |
| AUD-SEC-004 | 🟢 | mở | Đăng nhập không giới hạn theo tài khoản/IP, chỉ semaphore 2 chỗ mỗi tiến trình — dò mật khẩu song song qua nhiều instance | suy luận: `src/server.ts:28,91,274` | thêm giới hạn theo email/IP ở tầng ứng dụng hoặc edge | mật khẩu tối thiểu 12 ký tự giảm rủi ro |
| AUD-SEC-005 | 🟢 | mở | Không có logout/thu hồi phiên ở server — token lộ vẫn dùng được tới 12 giờ | suy luận: `src/server.ts:170-178`, `src/auth.ts:14` | thêm bảng/khoá thu hồi token | |
| AUD-SEC-006 | 🟢 | mở | `POST /v1/users` kiểm trùng email toàn hệ thống, không theo tenant — dò được email đã dùng ở tenant khác qua 409 vs 201 | suy luận: `src/server.ts:125-126` | kiểm trùng theo tenant, hoặc trả cùng mã lỗi bất kể tồn tại | |
| AUD-CFG-001 | 🟢 | mở | `scripts/bootstrap-tenant.ts` nhận `--password` qua argv — lộ trong `ps`/lịch sử shell | suy luận: `scripts/bootstrap-tenant.ts:1,12-24` | đổi sang đọc stdin hoặc biến môi trường | |
| AUD-CFG-002 | 🟢 | mở | `DB_POOL_MAX` sai thì âm thầm lùi về 3, trong khi các biến khác ném lỗi ngay — không nhất quán fail-fast | suy luận: `src/server.ts:273-274` vs `src/db.ts:316-325` | validate và ném lỗi như các biến khác | |
| AUD-CFG-003 | 🟢 | mở | Không bắt buộc TLS khi kết nối DB trong mã; `sslmode=require` chỉ ở tài liệu | suy luận: `src/db.ts:343-348` | ép `sslmode=require` trong code khi không phải localhost | |
| AUD-DEP-001 | 🟢 | mở | Dependabot chỉ theo dõi github-actions — thiếu npm/pip/docker | đo được: `.github/dependabot.yml:6-20` | thêm 3 ecosystem còn lại | |
| AUD-DEP-002 | 🟢 | mở | `xt.yaml audit: ""` — release-check không chạy audit phụ thuộc; `pnpm audit` chỉ ở job không bắt buộc | đo được: `xt.yaml:60`, `pack-acceptance.yml:48-49` | khai `audit` trong `xt.yaml`, thêm vào `release-check` | |
| AUD-DEP-003 | 🟢 | mở | Phiên bản Node lệch nhau giữa workflow (trôi `24`) và composite action/Dockerfile (ghim `24.22.3`) | đo được: `pack-acceptance.yml:46`, `xt-ci-tools/action.yml:8` | ghim cùng một phiên bản mọi nơi | |
| AUD-CI-001 | 🟢 | mở | Steward merge bằng `GITHUB_TOKEN` không dispatch lại Secret scan/pack-acceptance — hai workflow chưa chạy trên main từ 4cdcc7f; Secret scan gần nhất trên main đang failure (7 giả dương đã allowlist) | đo được: `gh run list --branch main` | chạy lại thủ công sau steward-merge, hoặc đổi token | |
| AUD-CI-002 | 🟢 | mở | `pr-steward.yml:45` liệt kê 3 tên workflow không tồn tại và thiếu `pack-acceptance`/`dev-preview` trong `workflow_run.workflows` — steward chờ lịch 10 phút thay vì được đánh thức | đo được: `.github/workflows/pr-steward.yml:45` | sửa danh sách tên khớp `.github/workflows/*.yml` thật | |
| AUD-ARCH-001 | 🟢 | mở | `statement-import.ts` import `parseVnTime` từ `sepay/webhook.ts` — lớp miền phụ thuộc vào adapter HTTP | đo được: `src/statement-import.ts:9` | tách hàm thời gian dùng chung sang module riêng | |
| AUD-ARCH-002 | 🟢 | mở | Job đối soát định kỳ không được lên lịch ở đâu (không cron, Vercel không có worker) | đo được: grep `ops/dev/compose.yaml`, `docs/ops/VERCEL.md` | thêm Vercel Cron hoặc GitHub Actions schedule gọi `scripts/reconcile.ts` | |
| AUD-CODE-003 | 🟢 | mở | `checkInvariant` (sổ cái) là đồng nhất thức luôn `.ok`, không thể đỏ khi sai số tiền | suy luận: `src/ledger.ts:87-100` | thêm so sánh với tổng kỳ vọng độc lập | |
| AUD-CODE-004 | 🟢 | mở | Webhook muộn trùng dòng sao kê coi là khoản mới (`possible_duplicate`) rồi gán tay vẫn qua được bất biến sổ cái | suy luận: `test/acceptance/INV-bat-bien-so-cai.test.ts:144,269-311` | chặn gán tay khi `reason=possible_duplicate` chưa xác nhận | liên quan nợ review cũ #1 |
| AUD-CODE-005 | 🟢 | mở | `scheduleReconciliation` dùng khoá lũy đẳng = ngày — ngày `failed` không bao giờ được thử lại | suy luận: `src/reconciliation.ts:120`, `src/worker.ts:22-27` | thêm đường thử lại thủ công hoặc đổi khoá | |
| AUD-CODE-006 | 🟢 | mở | `entries()` cắt ở 1000 dòng không báo cho bên gọi; `balance` vẫn tính trên toàn sổ → lệch hiển thị | suy luận: `src/ledger.ts:82`, `src/billing-api.ts:120-130` | trả cờ `truncated` hoặc phân trang | liên quan AUD-XFEAT-004 |
| AUD-CODE-007 | 🟢 | mở | Hủy phiếu đã gán tay một phần vẫn giữ `credit` gắn vào phiếu `void` → số dư âm, không hiện ở báo cáo tuổi nợ | suy luận: `src/invoicing.ts:280-300` | gỡ hoặc hoàn credit khi hủy phiếu | liên quan Q-3 (tiền thừa/thiếu) |
| AUD-DATA-001 | 🟢 | mở | Luồng trạng thái `payment_exceptions` chỉ giữ ở ứng dụng, không có trigger DB — mục lệch quay `open` rồi gán lại có thể ghi hai lần | suy luận: `src/migrations/0012_matching.ts:264` | thêm trigger luồng trạng thái như `bank_tx_status_flow` | |
| AUD-DATA-002 | 🟢 | mở | Thiếu index `ledger_entries(invoice_id)` dù truy vấn theo cột này ở mỗi webhook/mỗi phiếu | suy luận: `src/migrations/0009_ledger.ts:26` | thêm migration index CONCURRENTLY | |
| AUD-DATA-003 | 🟢 | mở | `teacher_rates`: trigger khoá lương (0018) chỉ chặn UPDATE, không chặn INSERT đơn giá mới với `effective_from` rơi vào kỳ đã khoá | suy luận: `src/migrations/0018_payroll_hardening.ts:204` | mở rộng trigger chặn cả INSERT | |
| AUD-HAR-002 | 🟢 | mở | Không bật sandbox — guard không chặn được tiến trình con/mạng | đo được: `xt.py doctor` `[sandbox]` | bật `sandbox.enabled` hoặc chạy trong devcontainer | |
| AUD-HAR-003 | 🟢 | mở | Chưa xác minh attestation phát hành của khung X-Templates | đo được: `xt.py doctor` `[provenance]` | xác minh attestation theo tag | |
| AUD-HAR-004 | 🟢 | mở | `xt.yaml` chưa khai `deploy_env_pass` (dev thừa kế mọi biến phiên) và `tmp_prefix` rỗng (`tmp-clean` exit 2) | đo được: `xt.py doctor` `[xt-yaml]` | khai cả hai khoá | |
| AUD-HAR-005 | 🟢 | mở | `PROGRESS.md` bàn giao ở `2afab17`, HEAD đã đi thêm 6 PR (#14–#19) chưa ghi | đo được: `git log --oneline 2afab17..HEAD` | cập nhật PROGRESS.md mỗi bàn giao | `progress-check` không bắt được việc này |
| AUD-HAR-006 | 🟢 | mở | `docs/ops/DEPLOYS.json` chưa track, chưa có trong `.gitignore` — dễ lọt vào `git add -A` | đo được: `git check-ignore` không khớp | thêm vào `.gitignore` hoặc track có chủ ý | |
| AUD-DOC-001 | 🟢 | mở | README còn câu "đã lập kế hoạch, chưa code" và "bộ test của gói starter" dù đã 19 PR/18 migration | đo được: `README.md:5,25` | cập nhật mô tả | |
| AUD-DOC-002 | 🟢 | mở | Mục "Bắt đầu phát triển" của README không chạy được từ đầu (thiếu migrate + tạo tenant) | suy luận: `README.md:23-27` | trỏ sang `docs/ops/SETUP-ONCE.md` hoặc bổ sung bước | |
| AUD-DOC-003 | 🟢 | mở | README nhắc X-Templates ngoài dòng ghi nguồn | đo được: `README.md:42`, `xt.py doctor` `[github-text]` | sửa theo WF-DOC-021 | |
| AUD-DOC-004 | 🟢 | mở | README dùng `plan waves --max 4`, trái `AGENTS.md` tối đa 3 việc cùng lúc | đo được: so hai file | sửa README khớp AGENTS.md | |
| AUD-DOC-005 | 🟢 | mở | `tests_e2e/README.md` mô tả sai `pack_preview` (còn nhắc notes) và trỏ sai tên file (`pack_ui.py` không tồn tại) | đo được: `tests_e2e/README.md:15,24` | cập nhật mô tả đúng mã hiện tại | |
| AUD-DOC-006 | 🟢 | mở | `API-CONTRACT` thiếu 9 route đã có trong mã/openapi, thiếu field `allocations` | đo được: so bảng route với `src/*-api.ts`/`contract/openapi.json` | bổ sung các route và field | |
| AUD-DOC-007 | 🟢 | mở | `SETUP-ONCE.md` thiếu biến môi trường `DB_POOL_MAX`, `XT_DEMO_DATA` | đo được: grep `process.env` | bổ sung bảng biến môi trường | |
| AUD-XFEAT-001 | 🟢 | mở | Mã lỗi không thống nhất (`body_too_large`/`payload_too_large`, `invalid_email`/`invalid_input`, `email_taken`/`conflict`, `invalid_json` thay vì 422) | đo được: grep `HttpError(` | thống nhất theo một bảng mã lỗi | UI hiện câu chung khi không khớp `ERRORS` |
| AUD-XFEAT-002 | 🟢 | mở | Ký hiệu tiền lệch: `₫` (đa số) vs `đ` (màn Lớp học) | đo được: `app.js:87` vs `app.js:567` | dùng chung một hàm định dạng tiền | |
| AUD-XFEAT-003 | 🟢 | mở | Định dạng ngày/tháng không thống nhất: ISO thô, múi giờ máy vs cố định +7, text vs `type=month` | đo được: `app.js:1245,1249,1388,1391,527,691,1215` | dùng chung `vnDate`/`vnMonth` mọi nơi | |
| AUD-XFEAT-004 | 🟢 | mở | Nhiều danh sách API cắt ở 1000 dòng không báo, không phân trang (học viên, phiếu, mục lệch, sổ cái) | suy luận: `catalog-api.ts:149,241`, `billing-api.ts:91`, `exceptions.ts:69`, `ledger.ts:82` | thêm phân trang hoặc cờ `truncated` | trùng gốc với AUD-CODE-006 |
| AUD-A11Y-001 | 🟢 | mở | Mất focus sau khi gửi form/xác nhận dialog — `guarded()` dựng lại view, phần tử đang focus bị gỡ | suy luận: `app.js:406-412,723-727` | giữ/khôi phục focus sau `show()` | WCAG 2.4.3 |
| AUD-A11Y-002 | 🟢 | mở | Lỗi 422 từ server không gắn `FieldError`/`aria-invalid`/focus; thông báo hiện dưới bảng | suy luận: cần tái hiện bằng form thật | nối lỗi server vào `FieldError` | trên 360px phải cuộn mới thấy |
| AUD-A11Y-003 | 🟢 | mở | Sổ phát sinh của phụ huynh thiếu cột ngày/kỳ | đo được: `src/billing-api.ts:123-129` bỏ `at`; `app.js:1646-1649` | trả và hiển thị `at` | |
| AUD-A11Y-004 | 🟢 | mở | Mọi bảng đều `role=region tabindex=0` kể cả không tràn, cùng `aria-label` → landmark trùng tên, thừa điểm Tab | suy luận: `app.js:377-381` | chỉ thêm khi tràn (như menu đã làm) | axe `landmark-unique` không chạy vì CI chỉ bật tag WCAG |
| AUD-A11Y-005 | 🟢 | mở | Trang đăng nhập: h2 phần giới thiệu đứng trước h1 "Đăng nhập" | đo được: `index.html:25,32` | đổi thứ tự heading | |
| AUD-PERF-001 | 🟢 | mở | N+1: tải lịch sử đơn giá từng giáo viên tuần tự ở màn Lương | suy luận: `app.js:1452-1457` | thêm endpoint gộp hoặc gắn vào `GET /v1/teachers` | trùng nợ review cũ #4 |
| AUD-PERF-002 | 🟢 | mở | Một số màn gọi API tuần tự thay vì song song | suy luận: `app.js:775-785,687,703,586-588` | dùng `Promise.all` | |
| AUD-PERF-003 | 🟢 | mở | Một số đường ghi xử lý từng dòng trong vòng lặp (ổn ở quy mô S, nợ ở M) | suy luận: `invoicing.ts:74+`, `parent-api.ts:31-50`, `statement-import.ts:117`, `attendance.ts:115` | gộp truy vấn khi lên quy mô M | |
| AUD-PERF-004 | 🟢 | mở | Tài sản tĩnh (app.js ~68 KB) phục vụ `no-store`, không nén | đo được: `wc -c`, `gzip -c`; `app-ui.ts:31-33` | bật nén (gzip/brotli) ở tầng phục vụ | chưa biết Vercel có tự nén không |
| AUD-PERF-005 | 🟢 | mở | p95 webhook, bundle, Lighthouse chưa đo được — thiếu k6/Lighthouse, `xt.yaml perf: ""` | chưa biết: không có k6/Lighthouse trong môi trường quét | cài công cụ, khai `perf` trong `xt.yaml` | |
