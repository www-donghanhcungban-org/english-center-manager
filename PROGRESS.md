# PROGRESS.md — english-center-manager

> Giai đoạn hiện tại: G5 Xây dựng, giai đoạn sản phẩm 1 (C-001) — Lát 1–9 + T-002 xong · Cập nhật: 2026-12-07 · Nhánh: main

## Đang làm
- Lát 1–9 (T-003…T-021) đã merge vào main qua PR #3–#12: danh mục/phân quyền, sổ công nợ/học phí/phiếu, SePay webhook + đối soát, điểm danh, cổng phụ huynh, chấm công, lương, dữ liệu giả demo.
- T-002 (bộ nghiệm thu độc lập) xong và đã merge (PR #13, `2afab17`): 151 ca (S-001..S-009 + S-010/AC-010 bất biến sổ cái), khoá `docs/autopilot/ACCEPTANCE.json` (lock A-001), `xt.py acceptance check` sạch.
- Đã trả nợ review PR #13 ngay trong PR (không để treo): bom hẹn giờ ngày cố định trong S-008 (D-021), câu chữ D-020 không chính xác (sửa + ghi FB-001 phản hồi khung).

## Tiếp theo
1. `blueprint-status` còn 76/80 mục MUST chưa tick (phần lớn `BASE-*`: cấu hình, dữ liệu, gate nền) — chạy `/audit` để xác minh từng mục: đã đạt thì tick kèm `— Kiểm:`, chưa đạt thì lên kế hoạch sửa.
2. Trả các nợ review 🟠 còn treo từ trước (xem `docs/autopilot/DECISIONS.md`/PR cũ): chặn/xác nhận gán `possible_duplicate`, tách hoá đơn cho phép dòng vượt số còn phải thu, ngoại lệ chưa ghi với phiếu đích, N+1 lịch sử đơn giá lương, form lương chỉ liệt kê giáo viên `active`, thiếu test biên múi giờ khoá kỳ.
3. Chủ trung tâm trả lời Q-1 (luật học phí), Q-2 (luật lương, D-018 tạm), Q-3 (tiền thừa/thiếu) trong `PROJECT.md` §10.
4. Trước dữ liệu thật: trả nợ D-007 (`merge_hard_exceptions: auto` → `human`); nối webhook SePay/Zalo ZNS/MISA thật là điểm dừng cần người (xem `AGENTS.md` §6).

## Quyết định
- D-001…D-018: xem `docs/autopilot/DECISIONS.md` (hồ sơ/quy mô, tenant, tiền số nguyên, adapter + outbox, khớp bằng mã, phạm vi MVP, HMAC SePay, luật lương D-018 tạm…).
- D-019: khoá bộ nghiệm thu đã có sẵn bằng `--existing` (bản nháp có trước mã).
- D-020: gắn S-010/AC-010 cho test bất biến sổ cái, hẹp `acceptance_paths` đúng file có testcase JUnit (support/*.ts và vitest.acceptance.config.ts không còn được băm/khoá — hạn chế thật của công cụ, đã ghi FB-001).
- D-021: bỏ ngày lịch cố định gây va chạm trong S-008 (reviewer độc lập PR #13 phát hiện).
- D-022: mở thêm một lượt sửa (`pr rethink`) cho PR #13 thay vì ghi nợ review, vì đã sửa thật trong code.
- Nợ kỹ thuật chấp nhận: `merge_hard_exceptions: auto` ở giai đoạn 1 (chỉ dữ liệu giả) — trả trước khi nạp dữ liệu thật (D-007); `src/notes-ui*` là mã chết (bị `src/app-ui` che ở `/`) — dọn khi có lát dọn dẹp.

## Bàn giao phiên
- `main` tại `2afab17` (PR #13 merged), sạch, không nhánh/worktree dở dang (đã xoá các nhánh lát 2–9 cũ sau squash-merge và nhánh/worktree acceptance).
- Lệnh kiểm nhanh: `pnpm lint && pnpm typecheck` (sạch); bộ nghiệm thu: `DATABASE_URL=… pnpm exec vitest run --config vitest.acceptance.config.ts` → 151/151; `python3 .xtemplates/scripts/xt.py acceptance check` → sạch; `python3 .xtemplates/scripts/xt.py blueprint-status BLUEPRINT.md` → 76 MUST chưa tick.
- Đang chặn: không.
- Việc dở chưa commit: không (`docs/ops/DEPLOYS.json` cố ý chưa track — bằng chứng deploy cục bộ).
- Câu hỏi cần người: Q-1…Q-8 ở `PROJECT.md` §10 (học phí, lương, tiền thừa/thiếu…).
