# PROGRESS.md — english-center-manager

> Giai đoạn hiện tại: G4 Lập kế hoạch xong → G5 Xây dựng (giai đoạn sản phẩm 1, C-001) · Cập nhật: 2026-12-06 16:40 UTC · Nhánh: main

## Đang làm
- Chưa bắt đầu code. Kế hoạch giai đoạn 1 đã tự duyệt (D-008), chờ phiên `/autopilot` hoặc `/factory` đầu tiên.

## Tiếp theo
1. `T-001` Điền tài liệu còn trống + cổng đầy đủ xanh trên starter (Gate: `.xtemplates/scripts/dev-task.sh gate`)
2. `T-002` Khoá bộ nghiệm thu SPEC-thu-hoc-phi (Gate: `python3 .xtemplates/scripts/xt.py acceptance check --json`)
3. Chủ trung tâm trả lời Q-1 (luật học phí) và Q-2 (luật lương) trong `PROJECT.md` §10 trước Lát 2 / Lát 6
4. Cổng sắp tới: trình MVP (`stage submit`) — còn thiếu: toàn bộ Lát 0–7 của `docs/autopilot/PLAN.md`

## Quyết định
- 2026-12-06 D-001…D-007: hồ sơ/quy mô, tenant, mô hình tiền, tích hợp giả lập, quy tắc khớp, phạm vi MVP, merge — `docs/autopilot/DECISIONS.md`
- 2026-12-06 D-008: duyệt PLAN giai đoạn 1 — `docs/autopilot/PLAN.md`
- 2026-12-06 D-009 webhook SePay xác thực HMAC-SHA256; D-010 + ADR-0001 (proposed): đích GĐ2 Cloudflare Containers, chốt sau spike + ý kiến pháp lý Luật 91/2025 Đ20 — `docs/adr/0001-trien-khai-cloudflare.md`
- 2026-12-06 Nghiên cứu + đánh giá khả thi: `docs/research/2026-12-06-tich-hop-va-kha-thi.md`
- Nợ kỹ thuật chấp nhận: `merge_hard_exceptions: auto` trong giai đoạn 1 — lý do: chỉ dữ liệu giả — hạn trả: trước khi nạp dữ liệu thật (D-007)

## Bàn giao phiên
- Commit cuối trên nhánh chính: `b99879fef6c66336a0a6b1cc502a99ea3c1bda33` (khởi tạo từ gói; commit kế hoạch nằm ngay sau) · CI: chưa chạy
- Lệnh kiểm nhanh: `python3 .xtemplates/scripts/xt.py plan waves --plan docs/autopilot/PLAN.md --max 4` → exit 0 lúc 16:35 (21 task, 8 đợt)
- Đang chặn: không
- Việc dở chưa commit: không
- Câu hỏi cần người: Q-1…Q-8 trong `PROJECT.md` §10 — hỏi chủ trung tâm (Q-7 cần luật sư/kế toán)
