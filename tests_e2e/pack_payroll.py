"""Luồng lương giáo viên (T-019): quản lý khai đơn giá, thêm phụ cấp, khoá kỳ; giáo viên xem phiếu lương trên 360 px; axe.

Dùng chung hàm trợ giúp với pack_collection.py. Mỗi lần chạy lấy một tháng quá khứ chưa từng khoá (kỳ đã khoá không mở lại được),
nên chạy lặp trên cùng một CSDL vẫn đúng.
  python3 tests_e2e/pack_payroll.py --origin http://127.0.0.1:3000 --email … --password …
"""

from __future__ import annotations

import argparse
import os
import secrets
import sys
from collections.abc import Callable

from playwright.sync_api import Browser, BrowserContext, expect, sync_playwright

from pack_collection import AXE_FILE, Api, CollectionFailure, axe_check, login_ui, open_view, require

PHONE = {"width": 360, "height": 740}


def free_month(api: Api, token: str) -> str:
    for _ in range(60):
        month = f"{2005 + secrets.randbelow(15)}-{1 + secrets.randbelow(12):02d}"
        if api.must(200, "GET", f"/v1/payroll/{month}", token=token)["status"] == "draft":
            return month
    raise CollectionFailure("không tìm được tháng chưa khoá để chạy luồng lương")


def payroll_flow(
    browser: Browser,
    origin: str,
    new_context: Callable[[Browser], BrowserContext],
    manager: dict[str, str],
    axe_source: str,
) -> list[str]:
    api = Api(origin)
    tag = secrets.token_hex(4)
    token = api.login(manager["email"], manager["password"])
    month = free_month(api, token)
    teacher = {"email": f"gv-l-{tag}@example.test", "password": secrets.token_urlsafe(18)}
    uid = api.must(201, "POST", "/v1/users", {**teacher, "role": "teacher"}, token)["id"]
    name = f"Cô Mai {tag}"
    tid = api.must(201, "POST", "/v1/teachers", {"full_name": name, "user_id": uid}, token)["id"]
    branch = api.must(201, "POST", "/v1/branches", {"name": f"CS-L-{tag}"}, token)["id"]
    days = [f"{month}-04", f"{month}-11", f"{month}-18"]
    cls = api.must(
        201,
        "POST",
        "/v1/classes",
        {
            "branch_id": branch,
            "name": f"Lớp lương {tag}",
            "tuition_rule": {"type": "monthly", "amount_vnd": 1},
            "sessions": days,
            "teacher_id": tid,
            "teacher_from": "2000-01-01",
        },
        token,
    )["id"]
    sid = api.must(201, "POST", "/v1/students", {"full_name": f"HV {tag}", "birth_date": "1990-01-01", "branch_id": branch}, token)["id"]
    api.must(201, "POST", "/v1/enrollments", {"student_id": sid, "class_id": cls, "start_date": "2000-01-01"}, token)
    for d in days:
        api.must(200, "POST", f"/v1/classes/{cls}/sessions/{d}/attendance", {"marks": [{"student_id": sid, "status": "present"}]}, token)
        api.must(200, "POST", f"/v1/classes/{cls}/sessions/{d}/confirm", {"teacher_id": tid}, token)
    done: list[str] = []

    # Quản lý trên điện thoại: chưa có đơn giá → cảnh báo, khai đơn giá, thêm phụ cấp, khoá.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, manager["email"], manager["password"])
        open_view(page, "payroll")
        page.locator("#pay-month").fill(month)
        page.get_by_role("button", name="Xem bảng lương", exact=True).click()
        page.wait_for_function("() => !document.querySelector('#view')?.textContent.includes('Đang tải')")
        card = page.locator(".card", has_text=f"{name}:")
        expect(card.get_by_role("alert")).to_contain_text("3 buổi chưa có đơn giá")
        page.locator("#pr-teacher").select_option(label=name)
        page.locator("#pr-rate").fill("200000")
        page.locator("#pr-from").fill("2000-01-01")
        page.get_by_role("button", name="Lưu đơn giá").click()
        expect(page.locator("#status")).to_contain_text("Đã lưu đơn giá")
        card = page.locator(".card", has_text=f"{name}:")
        expect(card.locator("h2")).to_contain_text("600.000")
        page.locator("#pa-teacher").select_option(label=name)
        page.locator("#pa-kind").select_option("allowance")
        page.locator("#pa-label").fill("Phụ cấp xăng xe")
        page.locator("#pa-amount").fill("50000")
        page.get_by_role("button", name="Thêm khoản").click()
        expect(page.locator("#status")).to_contain_text("Đã thêm khoản")
        expect(page.locator(".card", has_text=f"{name}:").locator("h2")).to_contain_text("650.000")
        axe_check(page, axe_source, "360px/lương (quản lý, bản nháp)")
        lock = page.get_by_role("button", name=f"Khoá lương tháng {month}")
        dialog = page.locator("dialog.confirm")
        lock.click()  # Esc là hủy: không khoá, focus về nút đã mở (UX-A11Y-014, UX-STATE-008)
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("button", name="Chưa khoá")).to_be_focused()
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(lock).to_be_focused()
        expect(page.locator("#view")).not_to_contain_text("Đã khoá lúc")
        lock.click()
        dialog.get_by_role("button", name="Khoá kỳ lương").click()
        expect(page.locator("#status")).to_contain_text("Đã khoá kỳ lương")
        expect(page.locator("#view")).to_contain_text("Đã khoá lúc")
        expect(page.get_by_role("button", name="Khoá lương tháng", exact=False)).to_have_count(0)
        expect(page.get_by_role("button", name="Lưu đơn giá")).to_be_visible()
        axe_check(page, axe_source, "360px/lương (quản lý, đã khoá)")
    done.append("quản lý khai đơn giá, thêm phụ cấp, khoá kỳ lương trên 360 px (có axe)")

    # Sau khoá: công của tháng đó không bỏ xác nhận được (409), và phiên mới thấy bản khoá giữ nguyên.
    status, out = api.call("POST", f"/v1/classes/{cls}/sessions/{days[0]}/unconfirm", {}, token)
    require(status == 409 and out.get("error") == "period_locked", f"bỏ xác nhận sau khoá phải 409 period_locked: {status} {out}")
    locked = api.must(200, "GET", f"/v1/payroll/{month}", token=token)
    mine = [i for i in locked["items"] if i["teacher_id"] == tid]
    require(len(mine) == 1 and mine[0]["net_vnd"] == 650000, f"phiếu khoá sai: {mine}")
    done.append("sau khoá không sửa được công (409 period_locked); phiếu đọc lại đúng 650.000 ₫")

    # Giáo viên: chỉ thấy phiếu của mình, ở kỳ đã khoá; kỳ nháp không có phiếu.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, teacher["email"], teacher["password"])
        open_view(page, "payroll")
        page.locator("#pay-month").fill(month)
        page.get_by_role("button", name="Xem bảng lương", exact=True).click()
        page.wait_for_function("() => !document.querySelector('#view')?.textContent.includes('Đang tải')")
        expect(page.locator(".card", has_text=f"{name}:").locator("h2")).to_contain_text("650.000")
        expect(page.locator("#view")).to_contain_text("Phụ cấp xăng xe")
        expect(page.locator("#pr-rate")).to_have_count(0)
        expect(page.get_by_role("button", name="Khoá lương", exact=False)).to_have_count(0)
        axe_check(page, axe_source, "360px/phiếu lương (giáo viên)")
        draft = free_month(api, token)
        page.locator("#pay-month").fill(draft)
        page.get_by_role("button", name="Xem bảng lương", exact=True).click()
        expect(page.locator("#view")).to_contain_text("Tháng này chưa chốt lương")
    done.append("giáo viên xem phiếu lương của mình trên 360 px (có axe); kỳ chưa chốt không có phiếu")
    return done


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--origin", required=True)
    p.add_argument("--email", required=True)
    p.add_argument("--password", default=os.environ.get("E2E_PASSWORD"))
    a = p.parse_args()
    if not a.password:
        p.error("cần --password hoặc E2E_PASSWORD")
    axe_source = AXE_FILE.read_text(encoding="utf-8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("XT_E2E_CHROMIUM") or None)
        try:
            steps = payroll_flow(browser, a.origin, lambda b: b.new_context(), {"email": a.email, "password": a.password}, axe_source)
        except (CollectionFailure, AssertionError) as exc:
            print(f"payroll: {exc}", file=sys.stderr)
            return 1
        finally:
            browser.close()
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
