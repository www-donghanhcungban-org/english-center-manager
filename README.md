# english-center-manager

Hệ thống vận hành trung tâm tiếng Anh: học phí tự sinh theo luật của trung tâm, sổ công nợ học viên, tự gạch nợ khi phụ huynh chuyển khoản (SePay), đối soát hằng ngày, điểm danh và chấm công, lương giáo viên. Các giai đoạn sau thêm thông báo Zalo ZNS, hóa đơn điện tử và đồng bộ MISA, KPI giáo viên, triển khai Cloudflare.

> Trạng thái: **đã lập kế hoạch, chưa code** — giai đoạn sản phẩm 1 (MVP chạy dữ liệu giả). Tiến độ: [PROGRESS.md](PROGRESS.md).

## Tài liệu

| Tài liệu | Nội dung |
|---|---|
| [PROJECT.md](PROJECT.md) | Vấn đề, người dùng, chỉ số, phạm vi MVP, pháp lý, rủi ro, câu hỏi mở cho chủ trung tâm |
| [docs/research/2026-12-06-tich-hop-va-kha-thi.md](docs/research/2026-12-06-tich-hop-va-kha-thi.md) | Đánh giá khả thi "một người vibe code", nghiên cứu SePay / Zalo / MISA / Cloudflare / luật có nguồn và ngày kiểm |
| [docs/autopilot/PLAN.md](docs/autopilot/PLAN.md) | Kế hoạch giai đoạn 1: 21 task, 8 lát, mỗi task có lệnh Gate máy kiểm |
| [docs/specs/SPEC-thu-hoc-phi.md](docs/specs/SPEC-thu-hoc-phi.md) | Đặc tả luồng tiền: học phí → công nợ → SePay → đối soát |
| [docs/autopilot/DECISIONS.md](docs/autopilot/DECISIONS.md) | Quyết định D-NNN và lý do |
| [docs/adr/](docs/adr/) | Quyết định kiến trúc (triển khai Cloudflare) |
| [BLUEPRINT.md](BLUEPRINT.md) | 80 yêu cầu MUST (web-app + giáo dục, quy mô S) phải đạt trước khi phát hành |

## Bắt đầu phát triển

Cần Node 24, pnpm, CPython ≥ 3.13, Docker (PostgreSQL cho test).

```bash
pnpm install --frozen-lockfile
pnpm test                       # bộ test của gói starter
pnpm dev                        # http://127.0.0.1:3000 (cần DATABASE_URL)
python3 .xtemplates/scripts/xt.py plan waves --plan docs/autopilot/PLAN.md --max 4
```

Với Claude Code: mở thư mục dự án và gọi `/factory` (toàn vòng đời) hoặc `/autopilot` (chạy PLAN hiện tại). Luật cho agent: [AGENTS.md](AGENTS.md).

## Lộ trình

| Giai đoạn | Nội dung | Điều kiện vào |
|---|---|---|
| 1 — MVP (dữ liệu giả) | Danh mục, phân quyền, học phí, sổ công nợ, webhook SePay giả lập, tự gạch nợ, giao dịch lệch, đối soát ngày, điểm danh, chấm công, (lương, cổng phụ huynh) | đã mở |
| 2 — Hoàn thiện, phát hành | Blueprint quy mô M, DPIA, Zalo ZNS, MISA meInvoice, SePay thật, triển khai Cloudflare, audit | chủ trung tâm duyệt MVP + có tài khoản SePay/Zalo OA/MISA/Cloudflare |
| 3 — Tối ưu, vận hành | KPI giáo viên, đo M-01…M-04 trên số liệu thật, tối ưu | đã chạy thật ≥ 1 tháng |

---

Áp dụng từ phiên bản v3.39.0 của dự án X-Templates (https://github.com/www-donghanhcungban-org/X-Templates).
