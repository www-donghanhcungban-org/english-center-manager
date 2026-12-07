# PROGRESS.md — english-center-manager

> Giai đoạn hiện tại: G5 Xây dựng, giai đoạn sản phẩm 1 (C-001) — Lát 1…7 có bằng chứng máy; còn T-002 (nghiệm thu độc lập) và merge · Cập nhật: 2026-12-07 · Nhánh: feat/lat-2-so-cong-no (xếp chồng trên feat/lat-1-danh-muc)

## Đang làm
- Mọi việc tự làm được đã xong: T-003…T-015, T-017…T-020 có bằng chứng và `loop verify --all` XANH (18 Gate + 4 lệnh kiểm blueprint). Cục bộ: 27 file / 393 test, `tsc` và `biome ci` sạch.
- 2026-12-07 (máy có Docker): T-021 `deploy run --env dev` → deployed, smoke exit 0; T-016 `bash tests_e2e/preview.sh` exit 0, ra `dist/preview-browser.json` (luồng danh mục + thu học phí A/B). Chạy được là nhờ cài `libnspr4 libnss3 libasound2t64` cho Chromium. Còn cảnh báo vô hại "Task was destroyed but pending" lúc dọn dẹp E2E.
- Lỗi thật do E2E trình duyệt lộ ra, đã sửa ở c65b476: `show()` trong `src/app-ui/app.js` để màn cũ đang tải chen bảng vào màn mới (race); nay mỗi lần mở màn có vùng chứa riêng. `pack_preview.preview_request` chỉ bỏ qua lỗi "has been closed" khi đóng context.
- `scripts/test-with-postgres.sh` (152a896): không có `DATABASE_URL` mà Docker chạy được thì tự dựng Postgres tạm (trước chỉ ở CI) — gate trước commit không có biến này nên trước đó luôn đỏ cục bộ.
- Chờ người: T-002 bộ nghiệm thu độc lập (nhánh `feat/lat-0-nen-va-nghiem-thu`, 137 ca đỏ, CHƯA khoá, không merge).
- Review độc lập T-014 và T-019 (opus/xhigh) xong; mọi 🟠 đã sửa (commit 8659a6a, migration 0018) và có đột biến bị test bắt. Còn lại ở mức 🟢 (chưa làm): chặn/xác nhận gán mục `possible_duplicate`; tách phiếu cho phép dòng vượt số còn phải thu; mục lệch chưa ghi phiếu đích; lịch sử đơn giá gọi N+1; form lương chỉ liệt kê giáo viên `active`; chưa test biên múi giờ khoá kỳ.
- Chạy thử bản nháp nghiệm thu T-002 (read-only, worktree riêng) trên mã hiện tại: 27/137 đỏ → 1 lỗi THẬT của app đã sửa: webhook tài khoản lạ trả 404, hợp đồng §3 nói 200 `{success:true}` không ghi gì (thiếu số tài khoản/thân hỏng vẫn 400); có test hồi quy. 26 ca còn lại là lỗi/giả định của chính bản nháp, đã kiểm bằng thí nghiệm ở worktree, **không sửa nhánh T-002** — ghi cho tác giả độc lập: (a) `S-005` thân ~60 KB bị nhân đôi vì `description` mặc định = `content` (120 KB > 64 KiB); (b) 20 ca `S-007` truyền *id người dùng* làm `teacher_id` của lớp, app dùng `teachers.id` (bỏ `teacher_id` thì 20/20 xanh; hợp đồng §3 chưa nói rõ); (c) 5 ca `S-008` dùng ngày cố định 2027-01/02 — là tương lai theo đồng hồ hiện tại (2026-12) nên khoá ngày bị từ chối 422; đổi sang quá khứ thì 17/17 xanh, tức bản nháp chỉ xanh sau 2027-02-10.

## Tiếp theo
1. **Người merge PR #2 rồi #3 trên GitHub.** `pr-steward` không tự merge được: repo private gói Free nên API ruleset/branch protection trả 403, steward báo "không đọc được ruleset nhánh đích" và giữ WAIT. Lối ra: nâng GitHub Pro, chuyển repo public, hoặc đổi `merge_actor` (khoá chỉ chủ dự án đặt). PR #2 đã có review sạch ở head `05f4461`, SHA `pnpm/action-setup` v6.1.1 = `73e4699` đã xác minh.
2. Khi #3 merge: `gh pr ready` cho PR đáy rồi mở PR cho từng lát tiếp (nhánh `feat/lat-2-so-cong-no` đã đẩy, chưa có PR), `pr next`
3. `loop` đang `inactive` (trạng thái `.autopilot/` không nằm trong git, mất cùng phiên cloud): muốn `loop record` T-016/T-021 thì `loop init` lại; bằng chứng hiện có là receipt `docs/ops/DEPLOYS.json` (chưa commit, gắn với head) và `dist/preview-browser.json`
4. T-002: tác giả độc lập (Opus hoặc người) hoàn tất + `acceptance lock` — bắt buộc trước `stage submit` và trước dữ liệu thật
5. Chủ trung tâm xác nhận Q-1 (luật học phí), Q-2 (luật lương, D-018), Q-3 (tiền thừa/thiếu) — xem `docs/ops/SETUP-ONCE.md`

## Quyết định
- D-001…D-011: hồ sơ/quy mô, tenant, tiền số nguyên, adapter + outbox, khớp bằng mã, phạm vi MVP, HMAC SePay, đích GĐ2, hợp đồng v2 (`docs/autopilot/DECISIONS.md`)
- D-012 `class_assignments` theo khoảng thời gian · D-013 tenant theo tài khoản ngân hàng · D-014 khoá ngày đối soát · D-015 điểm danh · D-016 mã QR tự viết trong repo (không thêm phụ thuộc) · D-017 xác nhận công · D-018 mô hình lương (tạm, chờ Q-2)
- Nợ kỹ thuật chấp nhận: `merge_hard_exceptions: auto` ở giai đoạn 1 (chỉ dữ liệu giả) — phải đổi sang `human` trước khi nạp dữ liệu thật (D-007); chạy cục bộ Node 22 + PostgreSQL 16, CI (Node 24 + PG 17) mới là kết quả chuẩn; `src/notes-ui*` KHÔNG chết (gói E2E `pack_ui_matrix.py` còn dùng qua `pack_preview.py`) — chỉ tách khi bỏ gói đó; chưa có chính sách thời hạn lưu dữ liệu (IND-EDU-008); bút toán điều chỉnh cho giao dịch lệch ở ngày đã khoá chưa có; thêm phụ thuộc mới bị bộ phân loại từ chối nên dùng mã tự viết

## Bàn giao phiên
- Nhánh `feat/lat-2-so-cong-no` chứa lát 2…6 + T-021 (đầu nhánh: xem `git log -1`); PR #3 (lát 1) đang nháp; PR #2 là Dependabot · CI: chưa chạy cho lát 2…6
- Lệnh kiểm nhanh: `pnpm test` (tự dựng Postgres Docker nếu không có `DATABASE_URL`; `pg_dump` cục bộ không có nên test `restore` cần `PG_TOOLS_CONTAINER`, script đã đặt khi tự dựng) → 393 test xanh; `pnpm typecheck`; `pnpm lint`; `bash tests_e2e/preview.sh`
- Đang chặn: merge PR #2/#3 (người, xem Tiếp theo 1), tác giả nghiệm thu độc lập (T-002)
- Việc dở chưa commit: `docs/ops/DEPLOYS.json` (receipt deploy, cố ý không commit vì gắn với head)
- Câu hỏi cần người: Q-1…Q-8 `PROJECT.md` §10; mở khoá T-002; cách merge (Tiếp theo 1)
