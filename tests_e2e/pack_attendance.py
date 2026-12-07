"""Luồng điểm danh trên điện thoại 360 px (T-017): giáo viên điểm danh, phiên mới đọc lại, quản lý thêm lịch, axe.

Dùng chung hàm trợ giúp với pack_collection.py; chạy trên bản đang phục vụ (preview Docker hoặc server cục bộ).
  python3 tests_e2e/pack_attendance.py --origin http://127.0.0.1:3000 --email … --password …
"""

from __future__ import annotations

import argparse
import os
import secrets
import sys
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from playwright.sync_api import Browser, BrowserContext, expect, sync_playwright

from pack_collection import AXE_FILE, Api, CollectionFailure, axe_check, login_ui, open_view, require

VN = timezone(timedelta(hours=7))
PHONE = {"width": 360, "height": 740}


def attendance_flow(
    browser: Browser,
    origin: str,
    new_context: Callable[[Browser], BrowserContext],
    manager: dict[str, str],
    axe_source: str,
) -> list[str]:
    api = Api(origin)
    tag = secrets.token_hex(4)
    token = api.login(manager["email"], manager["password"])
    teacher = {"email": f"gv-{tag}@example.test", "password": secrets.token_urlsafe(18)}
    uid = api.must(201, "POST", "/v1/users", {**teacher, "role": "teacher"}, token)["id"]
    tid = api.must(201, "POST", "/v1/teachers", {"full_name": f"Cô Lan {tag}", "user_id": uid}, token)["id"]
    today = datetime.now(VN).strftime("%Y-%m-%d")
    branch = api.must(201, "POST", "/v1/branches", {"name": f"CS-{tag}"}, token)["id"]
    cls_name = f"Lớp điểm danh {tag}"
    cls = api.must(
        201,
        "POST",
        "/v1/classes",
        {
            "branch_id": branch,
            "name": cls_name,
            "tuition_rule": {"type": "per_session", "amount_vnd": 200000},
            "sessions": [today],
            "teacher_id": tid,
            "teacher_from": "2020-01-01",
        },
        token,
    )["id"]
    names = [f"An {tag}", f"Bình {tag}"]
    for n in names:
        sid = api.must(201, "POST", "/v1/students", {"full_name": n, "birth_date": "2000-01-01", "branch_id": branch}, token)["id"]
        api.must(201, "POST", "/v1/enrollments", {"student_id": sid, "class_id": cls, "start_date": "2020-01-01"}, token)
    done: list[str] = []

    def radio(page, student: str, label: str):
        return page.locator("fieldset.att-student", has_text=student).get_by_label(label, exact=True)

    # Giáo viên trên điện thoại: thấy mục Điểm danh, chọn trạng thái, lưu.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, teacher["email"], teacher["password"])
        expect(page.locator('#menu button[data-view="invoices"]')).to_have_count(0)
        open_view(page, "attendance")
        session = page.get_by_role("button", name=f"{cls_name} — 0/2 học viên đã điểm danh")
        session.click()
        expect(page.locator("#att-panel")).to_contain_text(names[0])
        radio(page, names[0], "Có mặt").check()
        radio(page, names[1], "Vắng có phép").check()
        axe_check(page, axe_source, "360px/điểm danh (giáo viên, bảng điểm danh mở)")
        page.get_by_role("button", name="Lưu điểm danh").click()
        expect(page.locator("#status")).to_contain_text("Đã lưu điểm danh 2/2")
    done.append("giáo viên điểm danh trên 360 px (có axe)")

    # Phiên mới đọc lại: trạng thái đã lưu; sửa một em rồi lưu lại.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, teacher["email"], teacher["password"])
        open_view(page, "attendance")
        page.get_by_role("button", name=f"{cls_name} — 2/2 học viên đã điểm danh").click()
        expect(radio(page, names[0], "Có mặt")).to_be_checked()
        expect(radio(page, names[1], "Vắng có phép")).to_be_checked()
        radio(page, names[1], "Vắng không phép").check()
        page.get_by_role("button", name="Lưu điểm danh").click()
        expect(page.locator("#status")).to_contain_text("Đã lưu điểm danh")
    sessions = api.must(200, "GET", f"/v1/classes/{cls}/sessions/{today}", token=token)
    got = {r["full_name"]: r["status"] for r in sessions["roster"]}
    require(got == {names[0]: "present", names[1]: "absent"}, f"điểm danh trong CSDL sai: {got}")
    done.append("phiên mới đọc lại và sửa điểm danh")

    # Chấm công (T-018): quản lý xác nhận buổi đã dạy → công của giáo viên; giáo viên xem công của mình trên điện thoại.
    teacher_name = f"Cô Lan {tag}"
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, manager["email"], manager["password"])
        open_view(page, "timesheet")
        pending = page.locator("table tbody tr", has_text=cls_name)
        expect(pending).to_have_count(1)
        axe_check(page, axe_source, "360px/chấm công (quản lý, có buổi chờ)")
        pending.get_by_role("button", name="Xác nhận đã dạy").click()
        expect(page.locator("#status")).to_contain_text("Đã xác nhận buổi dạy")
        expect(page.locator(".card", has_text=f"{teacher_name}: 1 buổi")).to_be_visible()
        expect(page.locator("table tbody tr", has_text=cls_name).get_by_role("button", name="Xác nhận đã dạy")).to_have_count(0)
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, teacher["email"], teacher["password"])
        open_view(page, "timesheet")
        expect(page.locator(".card", has_text=f"{teacher_name}: 1 buổi")).to_be_visible()
        expect(page.get_by_role("button", name="Bỏ xác nhận")).to_have_count(0)  # giáo viên chỉ xem
        axe_check(page, axe_source, "360px/công của tôi (giáo viên)")
    done.append("chấm công: quản lý xác nhận buổi dạy, giáo viên xem công của mình (có axe)")

    # Quản lý thêm lịch lặp hằng tuần; kế toán không có mục Điểm danh.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, manager["email"], manager["password"])
        open_view(page, "attendance")
        page.locator("#s-class").select_option(cls)
        page.locator("#s-from").fill((datetime.now(VN) + timedelta(days=7)).strftime("%Y-%m-%d"))
        page.locator("#s-until").fill((datetime.now(VN) + timedelta(days=21)).strftime("%Y-%m-%d"))
        page.get_by_role("button", name="Thêm buổi").click()
        expect(page.locator("#status")).to_contain_text("Đã thêm 3 buổi")
        axe_check(page, axe_source, "360px/điểm danh (quản lý)")
    acct = {"email": f"kt-{tag}@example.test", "password": secrets.token_urlsafe(18)}
    api.must(201, "POST", "/v1/users", {**acct, "role": "accountant"}, token)
    with new_context(browser) as ctx:
        page = ctx.new_page()
        login_ui(page, origin, acct["email"], acct["password"])
        expect(page.locator('#menu button[data-view="attendance"]')).to_have_count(0)
    done.append("quản lý thêm lịch lặp 3 buổi; kế toán không thấy mục Điểm danh")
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
            steps = attendance_flow(browser, a.origin, lambda b: b.new_context(), {"email": a.email, "password": a.password}, axe_source)
        except (CollectionFailure, AssertionError) as exc:
            print(f"attendance: {exc}", file=sys.stderr)
            return 1
        finally:
            browser.close()
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
