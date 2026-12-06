# PROJECT.md — english-center-manager

## Ý tưởng gốc

> Hệ thống quản lý vận hành trung tâm tiếng Anh cho một chủ trung tâm (có thể nhiều cơ sở). Người dùng: phụ huynh, giáo viên, kế toán, quản lý trung tâm. Chức năng: tự sinh học phí theo luật của trung tâm và theo dõi công nợ học viên; điểm danh học viên và chấm công giáo viên; tính lương giáo viên chính xác từ chấm công; KPI giáo viên dựa trên lịch sử truy cập và mức sử dụng hệ thống; nhận webhook chuyển khoản SePay, tự gạch nợ khi khớp mã công nợ, giao dịch lệch vào danh sách cần xử lý; đối soát hằng ngày; gửi thông báo học phí và nhắc nợ cho phụ huynh qua Zalo; đồng bộ doanh số và hóa đơn sang MISA. Triển khai trên Cloudflare, mã nguồn trên GitHub.

Nguồn: sơ đồ "Workflow trung tâm tiếng Anh — GitHub + Cloudflare + SePay + Zalo + MISA" chủ dự án gửi ngày 2026-12-06.

## Khung

- Vấn đề: Kế toán trung tâm mất nhiều giờ mỗi tháng để tính học phí, dò sao kê ngân hàng gạch nợ từng học viên và tính lương giáo viên bằng Excel; sai sót và nợ sót xảy ra mà không ai thấy ngay.
- Người dùng: Kế toán và quản lý của một trung tâm tiếng Anh (1–5 cơ sở); phụ huynh và giáo viên là người dùng thứ cấp.
- Một chỉ số: Tỷ lệ giao dịch chuyển khoản học phí được tự gạch nợ đúng, không cần người can thiệp (mục tiêu ≥ 90% sau 1 tháng chạy thật).
- Không làm: Không thay phần mềm kế toán (MISA vẫn là sổ kế toán chính thức); không có LMS/bài giảng/thi trực tuyến; không giữ hay chuyển tiền (chỉ đọc giao dịch đến); không có app di động riêng ở giai đoạn 1.

> Cổng G0: tự duyệt D-001…D-007 ngày 2026-12-06 (mặc định khung — chưa chủ xác nhận) · Cổng G1: chưa · Phiên bản tài liệu: 1

## 0. Loại dự án & hồ sơ
- Hồ sơ (`xt.py list profiles`): `web-app`
- Gói ngành (0..n): `education` (người học có thể < 16 tuổi). Không dùng `fintech`: ứng dụng không giữ/chuyển tiền — D-001.
- Quy mô: **S** cho giai đoạn 1 (MVP chạy dữ liệu giả) → **M** bắt buộc trước khi nạp dữ liệu thật (người dùng thật ngoài nhóm phát triển + tiền thật + dữ liệu trẻ em). Đo 2026-12-06: S = 80 MUST, M = 493 MUST, L = 1.181 MUST.
- Blueprint: `python3 .xtemplates/scripts/xt.py compose --profile web-app --industry education --feature auth --feature payment --feature pii --scale S --out BLUEPRINT.md`

### Cấu hình ghép blueprint

Mỗi khối là một đơn vị phát hành. Điền trước khi ghép và giữ ghi chú ở ngoài khối. `null` đánh dấu mục chưa xác minh. `pack` có thể là `null` khi chỉ dùng Core.

~~~json
{
  "schema": 1,
  "unit": "english-center-manager",
  "owner": null,
  "review_on": "2027-01-15",
  "profile": "web-app",
  "industries": ["education"],
  "features": ["auth", "payment", "pii"],
  "pack": "web-api-ts",
  "use": "Vận hành nội bộ trung tâm (kế toán, quản lý, giáo viên) + cổng phụ huynh xem công nợ",
  "data_class": "Dữ liệu cá nhân cơ bản của học viên (có trẻ < 16 tuổi), phụ huynh, giáo viên; dữ liệu lương",
  "money": "Đọc giao dịch chuyển khoản đến qua SePay; không giữ, không chuyển tiền",
  "multi_team": false,
  "contract_sla": false,
  "external_audit": false,
  "scale": "S",
  "reason": "Giai đoạn 1 chỉ dữ liệu giả, một người phát triển; nâng M trước khi có người dùng thật, tiền thật, dữ liệu trẻ em thật (D-001)",
  "admin": null
}
~~~

Nếu có người vận hành, điền `admin` với `mode` (`existing`, `cms`, `business`, `combined`), `tool`, `operator`, `tasks`, `data_scope`, `high_impact_actions`, `risk_owner`, `recovery` và `review_on`. Với từng tác vụ, ghi vai trò, đối tượng và kết quả cần kiểm. Khi chưa khảo sát, giữ `admin: null`. Nếu không có tác vụ quản trị, lưu kết luận và lý do trong phần phạm vi.

`admin: null` — chưa khảo sát. Dự kiến `mode: business` (giao diện nghiệp vụ riêng cho kế toán/quản lý); tác vụ tác động cao cần khảo sát: hủy/đảo phiếu thu, gán tay giao dịch lệch, khoá kỳ lương, sửa đơn giá lương.

## 1. Vấn đề & người dùng
- Vấn đề: Kế toán phải đối chiếu thủ công sao kê ngân hàng với danh sách học phí; nội dung chuyển khoản của phụ huynh không thống nhất nên khó biết ai đã đóng. Lương giáo viên tính từ bảng chấm công rời rạc, dễ sai và khó giải trình.
- Người dùng mục tiêu: (1) Kế toán trung tâm — dùng hằng ngày; (2) Quản lý trung tâm — xem báo cáo, duyệt; (3) Giáo viên — điểm danh, xem công/lương; (4) Phụ huynh — nhận thông báo, xem công nợ, chuyển khoản đúng mã.
- JTBD: Khi đến kỳ thu học phí, tôi (kế toán) muốn hệ thống tự sinh phiếu thu và tự gạch nợ khi phụ huynh chuyển khoản, để cuối ngày tôi chỉ phải xử lý vài giao dịch lệch thay vì dò cả sao kê.
- Hiện trạng: Excel + sao kê ngân hàng + nhắn Zalo cá nhân (giả định — chưa đo; cần chủ trung tâm cung cấp số giờ/tháng và số lỗi gặp).
- Bằng chứng nhu cầu: sơ đồ workflow của chủ dự án (2026-12-06). Chưa có phỏng vấn kế toán — RK-001.
- Giải pháp thay thế / đối thủ: chưa khảo sát (các phần mềm quản lý trung tâm có sẵn trên thị trường VN) — làm ở G1 trước khi đầu tư giai đoạn 2. Lý do tự làm: luật học phí/lương riêng của trung tâm và tích hợp SePay/MISA theo ý chủ.

## 2. Chỉ số thành công
| ID | Chỉ số (công thức: tử số / mẫu số / cửa sổ) | Baseline (ngày) | Mục tiêu | Hạn | Sự kiện đo |
|---|---|---|---|---|---|
| M-01 | Giao dịch tự gạch nợ đúng / tổng giao dịch học phí đến / 30 ngày | chưa đo — đo khi chạy thật | ≥ 90% | 30 ngày sau go-live | `payment.auto_matched`, `payment.exception_created` |
| M-02 | Thời gian kế toán xử lý đối soát cuối ngày | chưa đo — hỏi kế toán ở G1 | ≤ 15 phút/ngày | 30 ngày sau go-live | `reconciliation.closed` (thời điểm mở → đóng) |
| M-03 | Sai lệch bảng lương phát hiện sau khi chốt | chưa đo | 0 khoản/kỳ | kỳ lương thứ 2 | `payroll.adjustment_after_close` |
| M-04 | Công nợ quá hạn > 30 ngày / tổng phải thu | chưa đo | giảm 50% so với baseline | 90 ngày sau go-live | báo cáo tuổi nợ |

## 3. Phạm vi MVP (MoSCoW)
Giai đoạn 1 = vòng tiền + điểm danh (D-006). Tích hợp ngoài chạy bằng giả lập (D-004).

| ID | Tính năng | Mức | Spec | Ước lượng P50–P90 | Ghi chú |
|---|---|---|---|---|---|
| F-001 | Danh mục: cơ sở, khoá/lớp, học viên, phụ huynh, giáo viên, ghi danh; nhập CSV | Must | docs/specs/SPEC-danh-muc.md (viết ở lát 1) | 2–4 ngày | phân quyền theo vai (IND-EDU-004) |
| F-002 | Luật học phí + tự sinh phiếu thu theo kỳ (theo tháng / theo khoá / theo buổi), giảm trừ | Must | docs/specs/SPEC-thu-hoc-phi.md | 3–6 ngày | luật cụ thể chờ chủ trung tâm — câu hỏi mở Q-1 |
| F-003 | Sổ công nợ học viên append-only, tuổi nợ | Must | docs/specs/SPEC-thu-hoc-phi.md | 1–3 ngày | D-003 |
| F-004 | Webhook SePay: xác thực, lũy đẳng, khớp mã → tự gạch nợ; lệch → danh sách xử lý | Must | docs/specs/SPEC-thu-hoc-phi.md | 2–4 ngày | D-005; giả lập theo định dạng tài liệu |
| F-005 | Đối soát hằng ngày + xử lý giao dịch lệch (gán tay, hoàn, ghi chú) | Must | docs/specs/SPEC-thu-hoc-phi.md | 2–3 ngày | |
| F-006 | Điểm danh học viên theo buổi + chấm công giáo viên (buổi dạy) | Must | docs/specs/SPEC-diem-danh.md (viết ở lát 3) | 2–4 ngày | đầu vào của F-002 (theo buổi) và F-007 |
| F-007 | Payroll giáo viên: buổi dạy × đơn giá + phụ cấp/khấu trừ, khoá kỳ | Should | docs/specs/SPEC-luong.md (viết ở lát 4) | 3–5 ngày | luật lương chờ chủ — Q-2; thuế TNCN/BHXH chỉ xuất số, không quyết toán |
| F-008 | Thông báo học phí/nhắc nợ qua Zalo ZNS (outbox) | Won't ở GĐ1 → GĐ2 | — | 3–5 ngày + thời gian duyệt mẫu | cần OA xác thực + mẫu ZNS được duyệt |
| F-009 | Phát hành hóa đơn điện tử + đồng bộ doanh thu sang MISA | Won't ở GĐ1 → GĐ2 | — | 4–8 ngày + thời gian đăng ký đối tác | cần tài khoản MISA meInvoice/AMIS |
| F-010 | KPI giáo viên (chỉ số nghiệp vụ trước, log truy cập sau) | Won't ở GĐ1 → GĐ3 | — | 3–5 ngày | giám sát người lao động — cần thông báo/căn cứ pháp lý |
| F-011 | Cổng phụ huynh: xem công nợ, mã QR chuyển khoản đúng mã | Should | — | 2–3 ngày | giúp M-01 tăng mạnh |
| F-012 | Triển khai Cloudflare (staging/production) | Won't ở GĐ1 → GĐ2 | — | 2–4 ngày | GĐ1 chạy bản dev Docker của gói |

Tổng nỗ lực Must / tổng: ≈ 12–24 / 32–58 ngày ≈ 40% (≤ 60%).

### Không làm (Won't — lúc này)
- LMS, bài tập, thi trực tuyến, chấm điểm — ngoài vấn đề chính; nếu làm sẽ kéo thêm IND-EDU-005/010.
- Thu hộ/ví/cổng thanh toán thẻ — chỉ nhận chuyển khoản ngân hàng qua SePay.
- Quyết toán thuế TNCN, BHXH — xuất số liệu cho kế toán xử lý trên MISA.
- App di động native — web responsive đủ cho giáo viên điểm danh trên điện thoại.

## 4. Luồng người dùng chính (bắt buộc có E2E)
1. Luồng A — R-001 thu học phí tự động: kế toán chạy "sinh học phí tháng" → phiếu thu có mã thanh toán duy nhất → phụ huynh chuyển khoản ghi mã → webhook SePay (giả lập) → công nợ học viên về 0 → báo cáo đối soát ngày ghi "khớp".
2. Luồng B — R-002 giao dịch lệch: chuyển khoản sai mã/thiếu tiền → vào danh sách lệch → kế toán gán tay cho đúng phiếu → công nợ cập nhật, nhật ký ghi người gán.
3. Luồng C — R-003 điểm danh → lương: giáo viên điểm danh buổi học trên điện thoại → buổi dạy được ghi công → cuối kỳ quản lý xem bảng lương nháp và khoá kỳ.

## 5. Yêu cầu phi chức năng
| Nhóm | Ngưỡng | Nguồn ngưỡng | Cách đo |
|---|---|---|---|
| Đúng tiền | 0 lệch giữa tổng sổ công nợ và tổng phiếu thu − tổng ghi có; mỗi giao dịch SePay xử lý đúng một lần | D-003, D-005 | test bất biến sổ cái + test gửi trùng webhook |
| Hiệu năng | Webhook phản hồi p95 < 1 s (SePay chờ phản hồi — giá trị timeout xem docs/research) | docs/research/2026-12-06-tich-hop-va-kha-thi.md | test tải nhẹ ở GĐ2 |
| Bảo mật | Blueprint S toàn bộ MUST ở GĐ1; M trước dữ liệu thật; webhook xác thực bằng khoá, so sánh hằng thời gian | BLUEPRINT.md | `blueprint-status --strict --run` |
| Tiếp cận | WCAG 2.2 AA (IND-EDU-009) | BLUEPRINT.md | axe trong E2E |
| Nền tảng/thiết bị | Chrome/Safari/Edge 2 bản gần nhất; điện thoại ≥ 360 px cho màn điểm danh | — | E2E 2 kích thước màn hình |

## 6. Dữ liệu & pháp lý
- Có dữ liệu cá nhân? **có** — họ tên, ngày sinh học viên (có trẻ em), SĐT/Zalo phụ huynh, lương giáo viên. Không thu thập giấy tờ/ảnh trẻ em (IND-EDU-008).
- Có tiền thật / thanh toán? **có, gián tiếp** — đọc giao dịch đến từ SePay; không giữ/chuyển tiền.
- Luật áp dụng (chi tiết, nguồn, ngày kiểm ở `docs/research/2026-12-06-tich-hop-va-kha-thi.md`):

| Văn bản (số hiệu đầy đủ) | Hiệu lực | URL | Ghi chú "kiểm tra văn bản sửa đổi" |
|---|---|---|---|
| Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 | 01/01/2026 | https://congbaocdn.chinhphu.vn/CongBaoCP/VanBan/2025/6/45578/57730-1-2025971-97291-2025-qh15.pdf | Đ9 đồng ý theo từng mục đích; Đ20 chuyển dữ liệu xuyên biên giới (gồm dùng nền tảng ngoài lãnh thổ, hồ sơ 60 ngày, không miễn DN nhỏ); Đ23 báo vi phạm 72 giờ; Đ24 trẻ em — cha mẹ thực hiện quyền; Đ25 người lao động phải biết rõ biện pháp thu dữ liệu |
| Nghị định 356/2025/NĐ-CP (thay NĐ 13/2023) | 01/01/2026 | https://congbaocdn.chinhphu.vn/180507251028987904/2026/1/17/356signed-1768638052103952849513.pdf | Đ4 dữ liệu nhạy cảm gồm lịch sử giao dịch tài khoản ngân hàng, dữ liệu theo dõi hành vi; Đ6 lưu bằng chứng đồng ý; Đ12 hợp đồng với nhà cung cấp cloud |
| Nghị định 123/2020/NĐ-CP sửa đổi bởi NĐ 70/2025/NĐ-CP | NĐ 70: 01/06/2025 | https://datafiles.chinhphu.vn/cpp/files/vbpq/2025/3/70-nd-cp.signed.pdf | Dịch vụ thu tiền trước → lập hóa đơn tại thời điểm thu tiền |
| Thông tư 32/2025/TT-BTC | 01/06/2025 | https://chinhphu.vn/?pageid=27160&docid=213855 | Thay TT 78/2021 — (chưa xác minh toàn văn) |
| Luật Thuế GTGT số 48/2024/QH15 (đã sửa đổi) | 01/07/2025 | https://datafiles.chinhphu.vn/cpp/files/vbpq/2026/02/12-vbhn-vpqh.pdf | Đ5 k13 dạy học không chịu thuế GTGT — điều kiện giấy phép Sở GD&ĐT cho trung tâm ngoại ngữ (chưa xác minh) |

Chi tiết và phần chưa xác minh: `docs/research/2026-12-06-tich-hop-va-kha-thi.md` §4 (kiểm 2026-12-06).

- DPIA: bắt buộc trước giai đoạn 2 (`docs/DPIA.md` theo mẫu `.xtemplates/framework/templates/DPIA.md`) — dữ liệu trẻ em + dữ liệu lương.

## 7. Stack & kiến trúc (tóm tắt — chi tiết ở ADR)
| Thành phần | Lựa chọn | Phiên bản (ngày xác minh) | ADR |
|---|---|---|---|
| Runtime/ngôn ngữ | Node.js + TypeScript (gói web-api-ts) | theo `package.json` và `.xtemplates/framework/templates/packs/web-api-ts/pack.json` (2026-12-06) | D-001 |
| CSDL | PostgreSQL 17, RLS theo tenant | pack.json (2026-12-06) | D-001, D-002 |
| Hàng đợi/tác vụ nền | `src/worker.ts` của gói (lease, lũy đẳng) — outbox Zalo/MISA, đối soát ngày | — | D-004 |
| Triển khai | GĐ1: Docker Compose dev của gói · GĐ2: Cloudflare (phương án ở `docs/adr/0001-trien-khai-cloudflare.md`) | xem tài liệu nghiên cứu | ADR-0001 |
| Tích hợp | SePay webhook · Zalo ZNS · MISA meInvoice — qua adapter | xem tài liệu nghiên cứu | D-004 |

## 8. Giả định, rủi ro, ràng buộc
| Giả định | Cách kiểm chứng | Hạn | RK / bằng chứng |
|---|---|---|---|
| Phụ huynh sẽ ghi đúng mã thanh toán trong nội dung chuyển khoản | Cổng phụ huynh có QR điền sẵn nội dung (F-011); đo M-01 tháng đầu | GĐ2 | RK-002 |
| Luật học phí/lương của trung tâm mô tả được thành quy tắc rõ ràng | Phỏng vấn kế toán + lấy 3 tháng bảng tính thật (ẩn danh) làm ca test | trước lát 2 | RK-001 |
| Chủ trung tâm đăng ký được Zalo OA xác thực + mẫu ZNS và tài khoản MISA | Chủ dự án bắt đầu thủ tục song song với GĐ1 | trước GĐ2 | RK-003 |
| Một người vibe code đủ chất lượng cho hệ thống có tiền | Cổng máy: test bất biến, nghiệm thu khoá, blueprint, review PR; trình MVP cho chủ thử | mỗi lát | RK-004 |
| Triển khai trên Cloudflare chấp nhận được về pháp lý (Luật 91/2025 Đ20) | Ý kiến luật sư + hồ sơ chuyển dữ liệu xuyên biên giới; đường lùi VPS trong nước | trước GĐ2 | RK-005, ADR-0001 |

- Ràng buộc cứng: GitHub + Cloudflare (chủ dự án chọn); SePay, Zalo, MISA là tích hợp bắt buộc.
- Hạn thật (có hậu quả ngoài): chưa có · Hạn mong muốn: chưa có.
- Duyệt thiết kế: không
  - Đổi thành `khách` khi hợp đồng đòi khách duyệt bản thiết kế trước khi code UI (`UX-DS-023`; máy chặn task `(ui: yes)` tới khi người ghi duyệt). Dòng trên chỉ ghi một chữ `không` hoặc `khách`; giá trị khác máy coi là `khách`; đã có `docs/autopilot/DESIGN.json` (đã trình) thì máy coi là `khách` bất kể dòng này.

## 9. Các bên
| Vai trò | Tên | Quyết định gì | Kênh | Người thay thế |
|---|---|---|---|---|
| Chủ dự án / chủ trung tâm | (chưa điền) | phạm vi, luật học phí/lương, duyệt giai đoạn, tài khoản SePay/Zalo/MISA | GitHub issue/PR | — |
| Kế toán | (chưa điền) | xác nhận quy trình đối soát, ca test thật | — | — |
| Phát triển (một người + AI agent) | (chưa điền) | kỹ thuật, theo D-NNN | GitHub | — |

## 10. Câu hỏi mở
- [ ] Q-1 Luật học phí: thu theo tháng, theo khoá hay theo buổi? Nghỉ có phép có trừ/bù không? Giảm trừ anh chị em, học bổng, đóng trước nhiều tháng? — [chặn lát 2] — tạm theo mặc định trong SPEC-thu-hoc-phi
- [ ] Q-2 Luật lương giáo viên: đơn giá theo buổi/giờ/lớp? Phụ cấp, thưởng, phạt đi muộn? Giáo viên nước ngoài có khác? — [chặn lát 4]
- [ ] Q-3 Tiền thừa/thiếu khi chuyển khoản: giữ làm số dư trả trước, hay luôn vào danh sách lệch? — [không chặn] — tạm: luôn vào danh sách lệch (D-005)
- [ ] Q-4 Mẫu/loại hóa đơn đang dùng trên MISA (HĐ GTGT "KCT" hay hóa đơn bán hàng)? NĐ 70/2025: học phí thu trước phải lập hóa đơn tại thời điểm thu tiền — [không chặn GĐ1]
- [ ] Q-5 KPI giáo viên gồm những chỉ số nào; có cần theo dõi log truy cập không, và đã thông báo cho giáo viên chưa? — [không chặn GĐ1]
- [ ] Q-6 Bao nhiêu cơ sở, học viên, giáo viên hiện tại? (để chọn gói Cloudflare/Postgres và ước chi phí) — [không chặn]
- [ ] Q-7 Trung tâm là doanh nghiệp hay hộ kinh doanh, có giấy phép Sở GD&ĐT không? Chấp nhận lập hồ sơ chuyển dữ liệu xuyên biên giới khi dùng Cloudflare, hay muốn máy chủ đặt tại Việt Nam? — [chặn GĐ2] — ADR-0001
- [ ] Q-8 Tiền tố mã thanh toán thống nhất với SePay: mặc định `HP` + 7 ký tự số và chữ — [không chặn] — SPEC §4
