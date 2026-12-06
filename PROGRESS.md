# PROGRESS.md — english-center-manager

> Giai đoạn hiện tại: G5 Xây dựng, giai đoạn sản phẩm 1 (C-001) — Lát 0 (một phần) + Lát 1 xong · Cập nhật: 2026-12-06 · Nhánh: feat/lat-1-danh-muc

## Đang làm
- Lát 1 (T-003…T-006) xong: danh mục, vai trò + phân quyền, đồng ý trẻ em, API + giao diện danh mục, nhập CSV. PR lát 1 chờ rà (T-004 có `topo: review`).
- Còn treo: T-002 (bộ nghiệm thu độc lập) đã hoãn `loop defer`; nhánh `feat/lat-0-nen-va-nghiem-thu` có 137 ca đỏ chưa khoá, KHÔNG merge trước khi khoá.

## Tiếp theo
1. Mở PR lát 1 (nháp → sẵn sàng), `pr next`, `merge-watch`
2. Lát 2: T-007 sổ công nợ → T-008 học phí → T-009 phiếu → T-010 API/UI kế toán
3. T-002: hoàn tất + `acceptance lock` bằng tác giả độc lập (Opus hoặc người) — bắt buộc trước `stage submit` và trước dữ liệu thật
4. Chủ trung tâm trả lời Q-1 (luật học phí), Q-2 (luật lương), Q-3 (tiền thừa/thiếu) trong `PROJECT.md` §10

## Quyết định
- D-001…D-011: xem `docs/autopilot/DECISIONS.md` (hồ sơ/quy mô, tenant, tiền số nguyên, adapter + outbox, khớp bằng mã, phạm vi MVP, HMAC SePay, đích GĐ2, hợp đồng v2)
- D-012: `class_assignments` (khoảng thời gian) thay `classes.teacher_id`; `students.status` thêm `pending`; đồng ý/hồ sơ mở rộng ở bảng riêng
- Nợ kỹ thuật chấp nhận: `merge_hard_exceptions: auto` ở giai đoạn 1 (chỉ dữ liệu giả) — trả trước khi nạp dữ liệu thật (D-007); chạy cục bộ Node 22 + PostgreSQL 16, CI (Node 24 + PG 17) mới là kết quả chuẩn; `src/notes-ui*` còn lại là mã chết (bị `src/app-ui` che ở `/`) — dọn khi lát 7

## Bàn giao phiên
- Nhánh `feat/lat-1-danh-muc` (từ main `022a720`): T-003 `5552b25`, T-004 `75afdc3`, T-005 `00da46a`, T-006 `dc5f0ed` · CI: chưa chạy
- Lệnh kiểm nhanh: `export DATABASE_URL=… && pnpm test` → 125 test xanh cục bộ; `python3 .xtemplates/scripts/xt.py loop status --json`
- Đang chặn: không
- Việc dở chưa commit: không
- Câu hỏi cần người: Q-1…Q-8 `PROJECT.md` §10; T-002 cần tác giả nghiệm thu độc lập
