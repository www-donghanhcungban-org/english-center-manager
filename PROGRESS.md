# PROGRESS.md — english-center-manager

> Giai đoạn hiện tại: G5 Xây dựng, giai đoạn sản phẩm 1 (C-001) — Lát 1…6 xong, Lát 7 (T-021) chờ máy có Docker · Cập nhật: 2026-12-06 · Nhánh: feat/lat-2-so-cong-no (xếp chồng trên feat/lat-1-danh-muc)

## Đang làm
- Mọi việc tự làm được đã xong: T-003…T-015, T-017…T-020 có bằng chứng và `loop verify --all` XANH (18 Gate + 4 lệnh kiểm blueprint). Cục bộ: 27 file / 393 test, `tsc` và `biome ci` sạch.
- Chờ người (3 việc, đã `loop defer`): T-002 bộ nghiệm thu độc lập (nhánh `feat/lat-0-nen-va-nghiem-thu`, 137 ca đỏ, CHƯA khoá, không merge); T-016 và T-021 cần Docker daemon để chạy `preview.sh` / `xt.py deploy run --env dev` và lấy receipt (đã chạy thật seed + 5 gói E2E trình duyệt kèm axe trên PostgreSQL cục bộ).
- Review độc lập T-014 và T-019 (opus/xhigh) xong; mọi 🟠 đã sửa (commit 8659a6a, migration 0018) và có đột biến bị test bắt. Còn lại ở mức 🟢 (chưa làm): chặn/xác nhận gán mục `possible_duplicate`; tách phiếu cho phép dòng vượt số còn phải thu; mục lệch chưa ghi phiếu đích; lịch sử đơn giá gọi N+1; form lương chỉ liệt kê giáo viên `active`; chưa test biên múi giờ khoá kỳ.
- Chạy thử bản nháp nghiệm thu T-002 (read-only, worktree riêng) trên mã hiện tại: 27/137 đỏ → 1 lỗi THẬT của app đã sửa: webhook tài khoản lạ trả 404, hợp đồng §3 nói 200 `{success:true}` không ghi gì (thiếu số tài khoản/thân hỏng vẫn 400); có test hồi quy. 26 ca còn lại là lỗi/giả định của chính bản nháp, đã kiểm bằng thí nghiệm ở worktree, **không sửa nhánh T-002** — ghi cho tác giả độc lập: (a) `S-005` thân ~60 KB bị nhân đôi vì `description` mặc định = `content` (120 KB > 64 KiB); (b) 20 ca `S-007` truyền *id người dùng* làm `teacher_id` của lớp, app dùng `teachers.id` (bỏ `teacher_id` thì 20/20 xanh; hợp đồng §3 chưa nói rõ); (c) 5 ca `S-008` dùng ngày cố định 2027-01/02 — là tương lai theo đồng hồ hiện tại (2026-12) nên khoá ngày bị từ chối 422; đổi sang quá khứ thì 17/17 xanh, tức bản nháp chỉ xanh sau 2027-02-10.

## Tiếp theo
1. Quyết định PR #2 (Dependabot, `pnpm/action-setup` 6.1.0→6.1.1, chưa xác minh được SHA do 403) — PR #3 (lát 1) chỉ `ready` được khi #2 xong
2. Khi #3 merge: mở PR cho từng lát tiếp (đã làm sẵn ở nhánh cục bộ/đã đẩy), `pr next`, `merge-watch`
3. Máy có Docker: `bash tests_e2e/preview.sh` → receipt T-016/T-021; xong thì `loop record` hai task đó
4. T-002: tác giả độc lập (Opus hoặc người) hoàn tất + `acceptance lock` — bắt buộc trước `stage submit` và trước dữ liệu thật
5. Chủ trung tâm xác nhận Q-1 (luật học phí), Q-2 (luật lương, D-018), Q-3 (tiền thừa/thiếu) — xem `docs/ops/SETUP-ONCE.md`

## Quyết định
- D-001…D-011: hồ sơ/quy mô, tenant, tiền số nguyên, adapter + outbox, khớp bằng mã, phạm vi MVP, HMAC SePay, đích GĐ2, hợp đồng v2 (`docs/autopilot/DECISIONS.md`)
- D-012 `class_assignments` theo khoảng thời gian · D-013 tenant theo tài khoản ngân hàng · D-014 khoá ngày đối soát · D-015 điểm danh · D-016 mã QR tự viết trong repo (không thêm phụ thuộc) · D-017 xác nhận công · D-018 mô hình lương (tạm, chờ Q-2)
- Nợ kỹ thuật chấp nhận: `merge_hard_exceptions: auto` ở giai đoạn 1 (chỉ dữ liệu giả) — phải đổi sang `human` trước khi nạp dữ liệu thật (D-007); chạy cục bộ Node 22 + PostgreSQL 16, CI (Node 24 + PG 17) mới là kết quả chuẩn; `src/notes-ui*` KHÔNG chết (gói E2E `pack_ui_matrix.py` còn dùng qua `pack_preview.py`) — chỉ tách khi bỏ gói đó; chưa có chính sách thời hạn lưu dữ liệu (IND-EDU-008); bút toán điều chỉnh cho giao dịch lệch ở ngày đã khoá chưa có; thêm phụ thuộc mới bị bộ phân loại từ chối nên dùng mã tự viết

## Bàn giao phiên
- Nhánh `feat/lat-2-so-cong-no` chứa lát 2…6 + T-021 (đầu nhánh: xem `git log -1`); PR #3 (lát 1) đang nháp; PR #2 là Dependabot · CI: chưa chạy cho lát 2…6
- Lệnh kiểm nhanh: `export DATABASE_URL=… && pnpm test` → 393 test xanh cục bộ; `python3 .xtemplates/scripts/xt.py loop status --json`; `loop verify --all`
- Đang chặn: PR #2/#3 (quyết định của chủ), Docker (T-016/T-021), tác giả nghiệm thu độc lập (T-002)
- Việc dở chưa commit: không
- Câu hỏi cần người: Q-1…Q-8 `PROJECT.md` §10; mở khoá T-002; duyệt PR #2
