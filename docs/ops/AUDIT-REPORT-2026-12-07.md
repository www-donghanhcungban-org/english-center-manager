# AUDIT-REPORT — english-center-manager · 2026-12-07

> Commit: `b108b888f746b35d8bf62e81821c4c3f350bf54e` · Phạm vi: toàn bộ 13 nhóm · Người quét: 3 `reviewer` song song (cụm SEC/CFG/DEP/CI; cụm ARCH/CODE/TEST/DATA; cụm DOC/HAR/XFEAT/A11Y/PERF) · Xác minh đối kháng: `reviewer-alt` (opus/xhigh, cụm SEC) + `reviewer` thứ hai (opus, 4 mục còn lại)
> `xt.py audit check docs/ops/AUDIT-STATUS.md` → exit 0 (xem §3)

## 1. Tóm tắt

| Mức | Mở | Đã sửa | Chấp nhận | Bác bỏ |
|---|---|---|---|---|
| 🔴 | 0 | | | |
| 🟠 | 5 | | | |
| 🟢 | 40 | | | |

Kết luận một câu: **không có 🔴 — không chặn phát hành ở quy mô hiện tại (1 trung tâm, dữ liệu giả)**; 5 🟠 cần sửa trước khi mở nhiều trung tâm hoặc nạp dữ liệu thật (AUD-SEC-001 lên 🔴 ngay khi có ≥ 2 trung tâm).

Hai nghi vấn ban đầu được báo 🔴 (chiếm số tài khoản ngân hàng) và một 🟠 khác (`/v1/notes`) đã được `reviewer-alt` tái hiện độc lập và **hạ mức** sau khi đo điều kiện khai thác thật (xem §4). Bốn nghi vấn 🟠 còn lại (CODE-001, CODE-002, TEST-001, HAR-001) được một `reviewer` thứ hai tái hiện độc lập và **giữ nguyên mức**.

## 2. Phạm vi và tín hiệu

`xt.py audit plan` (2026-12-07): 223 file · python 8, js/ts 114, shell 17 · test 43 · UI 4 · CSDL 18 · CI 10 workflow. 13/13 nhóm áp dụng. Công cụ có: gitleaks, ruff/mypy/biome/tsc/shellcheck, coverage/vitest, pip-audit/npm, xt:ci-check, xt:progress-check, xt:blueprint-status. Công cụ thiếu (→ `chưa biết` cho phần tương ứng): lint-imports/depcruise, semgrep/osv-scanner/bandit, vulture/eslint/knip/jscpd, pytest/jest, k6/lighthouse, playwright/axe (chạy được qua CI dev-preview, không chạy được cục bộ), actionlint/zizmor, lychee.

## 3. Lệnh đã chạy

| Nhóm | Lệnh | Exit | Kết quả chính |
|---|---|---|---|
| CODE | `pnpm lint` | 0 | biome 145 tệp, `ui-ux-guard` 0 vi phạm |
| CODE | `pnpm typecheck` | 0 | `tsc -p tsconfig.json` sạch |
| TEST | test không cần DB (5 tệp) | 0 | 63/63 đạt |
| TEST | bộ nghiệm thu cục bộ (`vitest.acceptance.config.ts`) | 0 | 9 tệp, 151/151 đạt |
| SEC | `gitleaks detect --redact` (74 commit) | 0 | không có bí mật |
| SEC | `gitleaks dir` (cây làm việc) | 0 | không có bí mật |
| DEP | `pnpm audit --audit-level low` | 0 | không có lỗ hổng |
| DEP | `pip_audit --require-hashes -r tests_e2e/requirements.txt` | 0 | không có lỗ hổng |
| CI | `xt.py ci-check` | 0 | ghim SHA, quyền, timeout, không secret trên PR |
| A11Y | `xt.py contrast app.css --pairs contrast-pairs.txt` | 0 | 82 cặp, 0 đỏ; +4 cặp tự kiểm thêm ≥ 5.97:1 |
| HAR | `xt.py doctor --json` | 0 (4 warn) | provenance, xt-yaml (deploy_env_pass), sandbox, github-text |
| HAR | `xt.py blueprint-status BLUEPRINT.md` | — | MUST đạt 4, còn 76 (không mới trong audit này) |
| CODE/SEC | HTTP thật trên Postgres tạm (xác minh AUD-SEC-001, AUD-SEC-002) | 0 | tái hiện được cả hai, mức hạ sau đo |
| CODE (xác minh) | HTTP thật trên Postgres tạm (AUD-CODE-001, AUD-CODE-002) | 0 | tái hiện được, giữ 🟠 |
| HAR (xác minh) | chạy trực tiếp `guard.py commit-msg` với `ai_attribution` rỗng vs `forbid` | 0/1 | xác nhận AUD-HAR-001 |

## 4. Phát hiện chi tiết (🟠)

### AUD-SEC-001 🟠 Khai số tài khoản ngân hàng trước (chưa xác minh chủ) chiếm quyền nhận webhook
- **Bằng chứng:** đo được — `src/bank-accounts-api.ts:28-75` chỉ kiểm vai trò + định dạng số, không chứng minh quyền sở hữu; ai khai trước giữ số (dòng 59-60), không có API thu hồi; `src/sepay/webhook.ts:171-193` định tuyến theo `account_number` rồi ghi vào `withTenant(owner.tenant_id)`.
- **Tái hiện:** 1. Trung tâm B khai số `0011223344` (dự kiến của A, A chưa khai) → 201. 2. A khai cùng số → 409, A không có đường gỡ. 3. Webhook ký đúng cho số đó, nội dung có mã phiếu của A → 200, ghi vào sổ B, không vào A. 4. Quản lý B đọc được nội dung/số tiền/mã phiếu của phụ huynh A qua `/v1/payment-exceptions`; phiếu của A không được gạch nợ.
- **Xác minh đối kháng:** `reviewer-alt` (opus/xhigh) — tái hiện được đúng kịch bản trên qua HTTP thật (Postgres tạm, container đã xoá); nhánh "số đã thuộc tenant khác" (not "dự kiến") không chiếm được (409). Hạ từ 🔴 xuống 🟠: điều kiện khai thác cần ≥ 2 trung tâm, trong khi D-002 giới hạn giai đoạn 1 ở 1 trung tâm; nạn nhân thấy ngay (409) khi tự khai sau. **Lên 🔴 khi triển khai từ 2 trung tâm trở lên hoặc tenant tự đăng ký.**
- **Đề xuất sửa:** trạng thái "chờ xác minh" cho số tài khoản mới; không định tuyến webhook cho số chưa xác minh; xác minh bằng giao dịch thử có mã thách thức qua webhook đã ký, hoặc duyệt thủ công bởi người vận hành; thêm API thu hồi số. **Gate:** `test/parent-api.test.ts` — ca "số chưa xác minh" không được webhook ghi vào tenant khai.

### AUD-CODE-001 🟠 Báo cáo công nợ đếm sai khi đã gán tay một phần
- **Bằng chứng:** đo được — `src/billing-api.ts:158` (và `:172,179,184,202`) cộng `amount_vnd` gốc của phiếu `unpaid`, không trừ `credit` đã gán; `src/invoicing.ts:209`, `src/parent-api.ts:47`, `src/matching.ts:123`, `src/exceptions.ts:157` đều trừ đúng.
- **Tái hiện:** phiếu 1.800.000 → webhook/mục lệch `underpaid` 1.000.000 → gán tay vào phiếu → `GET /v1/receivables` trả 1.800.000, trong khi sổ cái/cổng phụ huynh/bộ khớp đều ra 800.000.
- **Xác minh đối kháng:** `reviewer` thứ hai (opus) — tái hiện lại đúng số qua HTTP thật trên Postgres tạm: `receivables_item_unpaid_vnd=1800000` vs `ledger_balance_vnd=parent_balance_vnd=800000`. Giữ 🟠 (không 🔴: sổ cái và việc gạch nợ vẫn đúng, chỉ báo cáo sai).
- **Đề xuất sửa:** LEFT JOIN tổng `credit` theo `invoice_id` trong truy vấn (tránh N+1), dùng `amount_vnd - credited`. **Gate:** `test/billing-api.test.ts` — ca gán thiếu, kỳ vọng `unpaid_vnd` = số còn phải thu.

### AUD-CODE-002 🟠 Không có đường kết thúc ghi danh
- **Bằng chứng:** đo được — `src/catalog-api.ts:484-500` chỉ có `POST /v1/enrollments`; grep `updateTable("enrollments"|"students")` không có route nào đặt `end_date`/`inactive`. `src/invoicing.ts:159-161` đã lọc theo `end_date`/`status`, nghĩa là mô hình dữ liệu hỗ trợ sẵn, chỉ thiếu API.
- **Tái hiện:** mọi phương án thử (`PATCH/PUT/DELETE /v1/enrollments/:id`, `/students/:id/deactivate`…) đều 404; đặt `end_date` thẳng trong DB (đối chứng) thì kỳ sau không sinh phiếu — xác nhận lỗ hổng chỉ ở tầng API.
- **Xác minh đối kháng:** `reviewer` thứ hai — tái hiện lại toàn bộ danh sách 404; xác nhận ảnh hưởng chéo tới điểm danh (`attendance.ts:60`) và quyền xem (`authz.ts:69,89`). Giữ 🟠.
- **Đề xuất sửa:** thêm `POST /v1/enrollments/{id}/end {end_date}` (vai manager), kiểm `end_date >= start_date`. **Gate:** test ca biên (trong kỳ / sau kỳ / trước `start_date`).

### AUD-TEST-001 🟠 Bộ nghiệm thu khoá không được CI chạy
- **Bằng chứng:** đo được — chuỗi `pack-acceptance.yml:56-60` → `dev-task.sh test` → `xt.yaml:9 test: "pnpm test"` → `vitest.config.ts:9 exclude: ["test/acceptance/**"]`. Lệnh đúng (`xt.yaml:72 acceptance:`) không được workflow nào gọi.
- **Tái hiện:** `gh run view` (PR #19, run 47792324657) → `29 passed`, 0 file trong `test/acceptance/`; chạy cục bộ `--config vitest.acceptance.config.ts` → `9 passed, 151 tests`, exit 0 (bật ngay không làm CI đỏ).
- **Xác minh đối kháng:** `reviewer` thứ hai — chạy lại cùng lệnh, cùng kết quả. Giữ 🟠: bộ khoá S-001…S-010/INV không bảo vệ PR nào dù tên job gợi ý có.
- **Đề xuất sửa:** thêm bước `dev-task.sh acceptance` vào job `pack-acceptance` (chạm CI → cần review, ADR-0095). **Gate:** PR sửa logic tiền cố ý sai một test S-00x phải làm job đỏ.

### AUD-HAR-001 🟠 Cam kết chặn ghi công AI không khớp cấu hình thật
- **Bằng chứng:** đo được — `xt.yaml:91 ai_attribution: ""`; `guard.py` chỉ chặn khi giá trị là `forbid`; `AGENTS.md:26`/`CLAUDE.md:6` khẳng định guard chặn. Lịch sử: 14 commit `Co-Authored-By: Claude…`, 5 commit có `Claude-Session:`/URL phiên.
- **Tái hiện:** chạy `guard.py commit-msg` trực tiếp với message chứa attribution — không chặn khi `ai_attribution` rỗng (repo thật), chặn khi đặt `forbid` (thư mục tạm đối chứng).
- **Xác minh đối kháng:** `reviewer` thứ hai — chạy lại đúng hai kịch bản, cùng kết quả. Giữ 🟠.
- **Đề xuất sửa:** đặt `ai_attribution: forbid` (chạm `xt.yaml` → cần review) hoặc sửa AGENTS.md/CLAUDE.md khớp quyết định thật kèm D-NNN. Không rewrite lịch sử đã đẩy.

## 5. Kế hoạch sửa theo đợt (tự duyệt — D-023)

Quyết định D-023 (ADR-0008, phiên chính tự duyệt): thứ tự đợt theo tác động thật (tiền → bảo mật đa-tenant hoãn được vì giai đoạn 1 chỉ 1 trung tâm → quy trình), mỗi đợt ≤ 1 PR, 🟠 trước 🟢.

| Đợt | Phát hiện | PR dự kiến | Gate của đợt |
|---|---|---|---|
| 1 | AUD-CODE-001 | fix(billing): báo cáo công nợ trừ tiền đã gán một phần | `pnpm test -- billing-api` + test mới |
| 2 | AUD-TEST-001 | ci(gate): chạy bộ nghiệm thu khoá trong pack-acceptance | CI xanh, `test/acceptance/**` xuất hiện trong log |
| 3 | AUD-HAR-001 | chore(guard): khớp `ai_attribution` với cam kết trong AGENTS.md (hoặc ngược lại) + D-NNN | `xt.py doctor` sạch mục liên quan |
| 4 | AUD-CODE-002 | feat(catalog): thêm API kết thúc ghi danh | test ca biên mới |
| 5 | AUD-SEC-001 | fix(sepay): số tài khoản chờ xác minh trước khi nhận webhook | test parent-api mới |
| sau | Các 🟢 còn lại | theo lô, ưu tiên XFEAT (tiền/ngày) và A11Y (focus, heading) | theo từng Gate ở AUDIT-STATUS |

## 6. Nợ 🟢 giữ lại (chưa sửa ngay)

39 mục 🟢 + 1 `chưa biết` (AUD-PERF-005) ở `AUDIT-STATUS.md` — chưa có chủ/hạn cụ thể, sẽ phân cho các đợt sau §5. Nợ kỹ thuật đã chấp nhận từ trước vẫn còn nguyên và được xác nhận lại trong audit này: `merge_hard_exceptions: auto` (D-007, trả trước khi nạp dữ liệu thật), `src/notes-ui*` mã chết, cùng 6 nợ review đã biết ở PROGRESS.md (gán `possible_duplicate` không chặn, tách phân bổ vượt số còn phải thu, mục lệch không lưu phiếu đích, N+1 lịch sử đơn giá lương = AUD-PERF-001, form lương chỉ liệt kê giáo viên active, thiếu test biên múi giờ khoá kỳ).
