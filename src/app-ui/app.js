// Khung ứng dụng: đăng nhập, menu theo vai trò (từ /v1/me), danh mục. Mọi chữ do máy chủ trả về đi qua textContent.
const $ = (id) => document.getElementById(id);
const statusLine = $("status");
let token = "";
let me = null;

const MENUS = {
  manager: [
    "students",
    "classes",
    "attendance",
    "timesheet",
    "payroll",
    "invoices",
    "receivables",
    "exceptions",
    "reconcile",
    "branches",
    "teachers",
    "users",
  ],
  accountant: ["invoices", "receivables", "exceptions", "reconcile", "students", "classes"],
  teacher: ["attendance", "timesheet", "payroll", "classes", "students"],
  parent: ["students", "ledger"],
};
const ROLE_LABEL = { manager: "Quản lý", accountant: "Kế toán", teacher: "Giáo viên", parent: "Phụ huynh" };
const TITLES = {
  students: {
    manager: "Học viên",
    accountant: "Học viên",
    teacher: "Học viên của tôi",
    parent: "Con của tôi",
  },
  classes: { manager: "Lớp học", accountant: "Lớp học", teacher: "Lớp của tôi", parent: "Lớp của con" },
  attendance: { manager: "Điểm danh", teacher: "Điểm danh" },
  timesheet: { manager: "Chấm công", teacher: "Công của tôi" },
  payroll: { manager: "Lương", teacher: "Phiếu lương" },
  invoices: { manager: "Phiếu học phí", accountant: "Phiếu học phí" },
  receivables: { manager: "Công nợ", accountant: "Công nợ" },
  exceptions: { manager: "Giao dịch lệch", accountant: "Giao dịch lệch" },
  reconcile: { manager: "Đối soát ngày", accountant: "Đối soát ngày" },
  ledger: { parent: "Học phí của con" },
  branches: { manager: "Cơ sở" },
  teachers: { manager: "Giáo viên" },
  users: { manager: "Tài khoản" },
};
const STATUS_LABEL = { active: "Đang học", pending: "Chờ người đại diện", inactive: "Đã nghỉ" };
const RULE_LABEL = { monthly: "Theo tháng", course: "Trọn khoá", per_session: "Theo buổi" };
const ERRORS = {
  unauthorized: "Phiên đã hết hạn. Hãy đăng nhập lại.",
  forbidden: "Bạn không có quyền thực hiện việc này.",
  not_found: "Không tìm thấy.",
  invalid_input: "Dữ liệu chưa hợp lệ. Hãy kiểm tra lại các ô.",
  invalid_csv: "Tệp CSV không đọc được hoặc thiếu cột full_name, birth_date.",
  too_many_rows: "Tệp quá dài (tối đa 2000 dòng).",
  invalid_state: "Thao tác không phù hợp với trạng thái hiện tại.",
  period_locked: "Kỳ hoặc ngày này đã khoá. Không sửa được số liệu đã khoá.",
  conflict: "Dữ liệu đã tồn tại.",
  email_taken: "Email đã được dùng.",
  busy: "Dịch vụ đang bận. Vui lòng thử lại sau.",
};
const ATTENDANCE_LABEL = { present: "Có mặt", excused_notice: "Vắng có phép", absent: "Vắng không phép" };
const INVOICE_STATUS = { unpaid: "Chưa thu", paid: "Đã thu", void: "Đã hủy" };
const BUCKET_LABEL = {
  current: "Chưa đến hạn",
  "1-30": "Quá hạn 1–30 ngày",
  "31-60": "Quá hạn 31–60 ngày",
  "61-90": "Quá hạn 61–90 ngày",
  "90+": "Quá hạn trên 90 ngày",
};
const REASON_LABEL = {
  underpaid: "Chuyển thiếu tiền",
  overpaid: "Chuyển thừa tiền",
  no_code: "Không có mã thanh toán",
  unknown_code: "Mã không đúng hoặc không có phiếu",
  multiple_codes: "Nhiều mã trong nội dung",
  already_paid: "Phiếu đã thu hoặc đã hủy",
  possible_duplicate: "Nghi trùng giao dịch",
};
const EXC_STATUS = {
  open: "Chờ xử lý",
  assigned: "Đã gán phiếu",
  refunded_offline: "Đã hoàn tiền ngoài hệ thống",
  ignored: "Đã bỏ qua",
};
const KIND_LABEL = { debit: "Ghi nợ", credit: "Thu", reversal: "Đảo bút toán" };
const money = (n) => `${new Intl.NumberFormat("vi-VN").format(n)} ₫`;
const IMPORT_ERRORS = {
  required: "bắt buộc",
  too_long: "quá dài",
  invalid_char: "có ký tự không hợp lệ",
  invalid_date: "ngày không hợp lệ (YYYY-MM-DD)",
  out_of_range: "ngày ngoài phạm vi",
  unknown_branch: "không có cơ sở này",
  duplicate: "đã có học viên này",
  wrong_column_count: "sai số cột",
};

function report(message, error = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle("error", error);
}

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  node.append(...kids);
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICONS = {
  students: [
    "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20",
    "M10 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z",
    "M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35",
    "M15.5 4.7a3.5 3.5 0 0 1 0 6.6",
  ],
  classes: [
    "M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5Z",
    "M20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5Z",
  ],
  attendance: [
    "M9 11.5 11 13.5 15.5 9",
    "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z",
  ],
  timesheet: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 7.5V12l3 2"],
  payroll: [
    "M4 7.5A2.5 2.5 0 0 1 6.5 5H19v3",
    "M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 1 4 7.5Z",
    "M16 13.5h.01",
  ],
  invoices: ["M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z", "M14 3v5h5", "M9 13h6", "M9 17h4"],
  receivables: ["M12 3v18", "M6 7h12", "M6 7l-3 7a3 3 0 0 0 6 0Z", "M18 7l-3 7a3 3 0 0 0 6 0Z", "M8 21h8"],
  exceptions: [
    "M10.3 4.1 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.1a2 2 0 0 0-3.4 0Z",
    "M12 9.5v4",
    "M12 17h.01",
  ],
  reconcile: ["M20 11a8 8 0 0 0-14-4.5L4 9", "M4 4v5h5", "M4 13a8 8 0 0 0 14 4.5L20 15", "M20 20v-5h-5"],
  branches: [
    "M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16",
    "M15 10h4a1 1 0 0 1 1 1v10",
    "M3 21h18",
    "M8 8h3",
    "M8 12h3",
    "M8 16h3",
  ],
  teachers: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z", "M5 20a7 7 0 0 1 14 0", "M16.5 14.5 18 16l3-3"],
  users: ["M12 3 4.5 6v5.5c0 4.5 3.1 8 7.5 9.5 4.4-1.5 7.5-5 7.5-9.5V6Z", "M9.5 12 11.5 14l3.5-4"],
  ledger: [
    "M4 7.5A2.5 2.5 0 0 1 6.5 5H19v3",
    "M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 1 4 7.5Z",
    "M16 13.5h.01",
  ],
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    width: "20",
    height: "20",
    "aria-hidden": "true",
    focusable: "false",
    class: "icon",
  }))
    svg.setAttribute(k, v);
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

class ApiError extends Error {
  constructor(status, code) {
    super(ERRORS[code] ?? "Yêu cầu chưa hoàn tất. Vui lòng thử lại.");
    this.status = status;
    this.code = code;
  }
}

async function api(path, body) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    redirect: "error",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) signOut("Phiên đã hết hạn. Hãy đăng nhập lại.");
    throw new ApiError(res.status, json.error);
  }
  return json;
}

async function guarded(task, working = "Đang xử lý…") {
  const buttons = document.querySelectorAll("button");
  for (const b of buttons) b.disabled = true;
  report(working);
  try {
    await task();
  } catch (e) {
    report(e instanceof TypeError ? "Mất kết nối. Hãy kiểm tra mạng và thử lại." : e.message, true);
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

function signOut(message = "") {
  token = "";
  me = null;
  $("login-form").reset();
  $("view").replaceChildren();
  $("menu").replaceChildren();
  $("login-status-slot").append(statusLine);
  $("login-panel").hidden = false;
  $("workspace").hidden = true;
  $("who").hidden = true;
  report(message, Boolean(message));
}

const BADGE_TONE = new Map([
  ...[INVOICE_STATUS.paid, EXC_STATUS.assigned, ATTENDANCE_LABEL.present, STATUS_LABEL.active].map((t) => [
    t,
    "ok",
  ]),
  ...[INVOICE_STATUS.unpaid, EXC_STATUS.open, STATUS_LABEL.pending, ATTENDANCE_LABEL.excused_notice].map(
    (t) => [t, "wait"],
  ),
  ...[INVOICE_STATUS.void, EXC_STATUS.ignored, STATUS_LABEL.inactive, EXC_STATUS.refunded_offline].map(
    (t) => [t, "off"],
  ),
  [ATTENDANCE_LABEL.absent, "bad"],
]);

function cell(c) {
  if (c instanceof Node) return el("td", {}, c);
  const text = String(c);
  const tone = BADGE_TONE.get(text);
  return tone ? el("td", {}, el("span", { class: `badge ${tone}`, text })) : el("td", { text });
}

function table(headers, rows, emptyText) {
  if (rows.length === 0) return el("p", { class: "muted empty", text: emptyText });
  const head = el("tr", {}, ...headers.map((h) => el("th", { scope: "col", text: h })));
  const body = rows.map((r) => el("tr", {}, ...r.map(cell)));
  // Bảng rộng hơn màn hình cuộn ngang: vùng cuộn phải focus được bằng bàn phím (axe: scrollable-region-focusable).
  return el(
    "div",
    { class: "table-wrap", tabindex: "0", role: "region", "aria-label": "Bảng dữ liệu, cuộn ngang được" },
    el("table", {}, el("thead", {}, head), el("tbody", {}, ...body)),
  );
}

function field(id, label, attrs = {}) {
  const input =
    attrs.tag === "select" ? el("select", { id }) : el(attrs.tag ?? "input", { id, ...attrs.attrs });
  return [el("label", { for: id, text: label }), input];
}

function branchSelect(id, branches) {
  const [label, select] = field(id, "Cơ sở", { tag: "select" });
  select.append(...branches.map((b) => el("option", { value: b.id, text: b.name })));
  return [label, select];
}

const VIEWS = {
  async branches(view) {
    const { items } = await api("/v1/branches");
    const form = el(
      "form",
      { class: "card", method: "post" },
      el("h2", { text: "Thêm cơ sở" }),
      ...field("b-name", "Tên cơ sở", { attrs: { required: "", maxlength: "200" } }),
      el("button", { type: "submit", class: "primary", text: "Thêm" }),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        await api("/v1/branches", { name: $("b-name").value.trim() });
        await show("branches");
        report("Đã thêm cơ sở.");
      });
    });
    view.append(
      form,
      el(
        "div",
        { class: "card" },
        table(
          ["Cơ sở"],
          items.map((b) => [b.name]),
          "Chưa có cơ sở nào.",
        ),
      ),
    );
  },

  async teachers(view) {
    const { items } = await api("/v1/teachers");
    const form = el(
      "form",
      { class: "card", method: "post" },
      el("h2", { text: "Thêm giáo viên" }),
      ...field("t-name", "Họ tên", { attrs: { required: "", maxlength: "200" } }),
      el("button", { type: "submit", class: "primary", text: "Thêm" }),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        await api("/v1/teachers", { full_name: $("t-name").value.trim() });
        await show("teachers");
        report("Đã thêm giáo viên.");
      });
    });
    view.append(
      form,
      el(
        "div",
        { class: "card" },
        table(
          ["Họ tên"],
          items.map((t) => [t.full_name]),
          "Chưa có giáo viên nào.",
        ),
      ),
    );
  },

  async users(view) {
    const form = el(
      "form",
      { class: "card", method: "post" },
      el("h2", { text: "Tạo tài khoản" }),
      ...field("u-email", "Email", {
        attrs: { type: "email", required: "", maxlength: "320", autocomplete: "off" },
      }),
      ...field("u-pass", "Mật khẩu (từ 12 ký tự)", {
        attrs: {
          type: "password",
          required: "",
          minlength: "12",
          maxlength: "1000",
          autocomplete: "new-password",
        },
      }),
    );
    const [roleLabel, role] = field("u-role", "Vai trò", { tag: "select" });
    role.append(...Object.entries(ROLE_LABEL).map(([v, t]) => el("option", { value: v, text: t })));
    form.append(roleLabel, role, el("button", { type: "submit", class: "primary", text: "Tạo" }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        await api("/v1/users", {
          email: $("u-email").value.trim(),
          password: $("u-pass").value,
          role: role.value,
        });
        form.reset();
        report("Đã tạo tài khoản.");
      });
    });
    view.append(form);
  },

  async classes(view) {
    const [{ items }, branches] = await Promise.all([
      api("/v1/classes"),
      me.role === "manager" ? api("/v1/branches") : { items: [] },
    ]);
    if (me.role === "manager") {
      const form = el(
        "form",
        { class: "card", method: "post" },
        el("h2", { text: "Thêm lớp" }),
        ...branchSelect("c-branch", branches.items),
        ...field("c-name", "Tên lớp", { attrs: { required: "", maxlength: "200" } }),
      );
      const [typeLabel, type] = field("c-type", "Cách tính học phí", { tag: "select" });
      type.append(
        ...Object.entries(RULE_LABEL)
          .filter(([v]) => v !== "per_session")
          .map(([v, t]) => el("option", { value: v, text: t })),
      );
      const [amountLabel, amount] = field("c-amount", "Số tiền (đồng)", {
        attrs: { type: "number", min: "0", step: "1", required: "", inputmode: "numeric" },
      });
      const [monthsLabel, months] = field("c-months", "Số tháng của khoá", {
        attrs: { type: "number", min: "1", max: "120", step: "1" },
      });
      monthsLabel.hidden = months.hidden = true;
      type.addEventListener("change", () => {
        monthsLabel.hidden = months.hidden = type.value !== "course";
        months.required = type.value === "course";
      });
      const [sessLabel, sess] = field("c-sessions", "Ngày học (mỗi dòng một ngày, YYYY-MM-DD)", {
        tag: "textarea",
        attrs: { rows: "4" },
      });
      form.append(
        typeLabel,
        type,
        amountLabel,
        amount,
        monthsLabel,
        months,
        sessLabel,
        sess,
        el("button", { type: "submit", class: "primary", text: "Thêm lớp" }),
      );
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        guarded(async () => {
          const value = Number($("c-amount").value);
          const rule =
            type.value === "course"
              ? { type: "course", total_vnd: value, months: Number(months.value) }
              : { type: "monthly", amount_vnd: value };
          const sessions = sess.value.split(/\s+/).filter(Boolean);
          await api("/v1/classes", {
            branch_id: $("c-branch").value,
            name: $("c-name").value.trim(),
            tuition_rule: rule,
            sessions,
          });
          await show("classes");
          report("Đã thêm lớp.");
        });
      });
      view.append(form);
    }
    const fmt = new Intl.NumberFormat("vi-VN");
    const rows = items.map((c) => [
      c.name,
      RULE_LABEL[c.tuition_rule.type] ?? "",
      `${fmt.format(c.tuition_rule.amount_vnd ?? c.tuition_rule.total_vnd ?? 0)} đ`,
    ]);
    view.append(el("div", { class: "card" }, table(["Lớp", "Học phí", "Số tiền"], rows, "Chưa có lớp nào.")));
  },

  async students(view) {
    const { items } = await api("/v1/students");
    if (me.role === "manager") {
      const { items: branches } = await api("/v1/branches");
      const form = el(
        "form",
        { class: "card", method: "post" },
        el("h2", { text: "Thêm học viên" }),
        ...branchSelect("s-branch", branches),
        ...field("s-name", "Họ tên", { attrs: { required: "", maxlength: "200" } }),
        ...field("s-birth", "Ngày sinh", { attrs: { type: "date", required: "" } }),
        el("button", { type: "submit", class: "primary", text: "Thêm" }),
      );
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        guarded(async () => {
          const r = await api("/v1/students", {
            branch_id: $("s-branch").value,
            full_name: $("s-name").value.trim(),
            birth_date: $("s-birth").value,
          });
          await show("students");
          report(
            r.status === "pending"
              ? "Đã thêm. Học viên dưới 16 tuổi cần liên kết phụ huynh để kích hoạt."
              : "Đã thêm học viên.",
          );
        });
      });
      const importCard = el(
        "form",
        { class: "card", method: "post" },
        el("h2", { text: "Nhập từ CSV" }),
        el("p", {
          class: "muted",
          text: "Cột bắt buộc: full_name, birth_date (YYYY-MM-DD); cột branch là tên cơ sở.",
        }),
        ...branchSelect("i-branch", branches),
      );
      const [csvLabel, csv] = field("i-csv", "Dán nội dung CSV", {
        tag: "textarea",
        attrs: { rows: "6", spellcheck: "false" },
      });
      const result = el("div", { id: "i-result", "aria-live": "polite" });
      const showResult = (r, dry) => {
        const box = $("i-result");
        box.replaceChildren(
          el("p", {
            text: `${dry ? "Kiểm tra: " : "Đã nhập: "}${r.created} dòng hợp lệ, ${r.errors.length} dòng lỗi.`,
          }),
          r.errors.length
            ? table(
                ["Dòng", "Cột", "Lỗi"],
                r.errors.map((x) => [x.row, x.field, IMPORT_ERRORS[x.error] ?? x.error]),
                "",
              )
            : el("span"),
        );
      };
      const run = (dry) =>
        guarded(async () => {
          const r = await api("/v1/students/import", {
            csv: csv.value,
            branch_id: $("i-branch").value,
            dry_run: dry,
          });
          if (!dry) await show("students"); // tải lại danh sách rồi mới hiện kết quả (view dựng lại)
          showResult(r, dry);
          report(!dry && r.created > 0 ? `Đã nhập ${r.created} học viên.` : "");
        });
      importCard.append(
        csvLabel,
        csv,
        el("button", { type: "button", text: "Kiểm tra trước", onclick: () => run(true) }),
        el("button", { type: "submit", class: "primary", text: "Nhập" }),
        result,
      );
      importCard.addEventListener("submit", (e) => {
        e.preventDefault();
        run(false);
      });
      view.append(el("div", { class: "grid" }, form, importCard));
    }
    const rows = items.map((s) => [s.full_name, s.birth_date, STATUS_LABEL[s.status] ?? s.status]);
    view.append(
      el(
        "div",
        { class: "card" },
        table(
          ["Họ tên", "Ngày sinh", "Trạng thái"],
          rows,
          me.role === "parent" ? "Chưa có con được liên kết với tài khoản này." : "Chưa có học viên nào.",
        ),
      ),
    );
  },
  async invoices(view) {
    const students = (await api("/v1/students")).items;
    const names = new Map(students.map((x) => [x.id, x.full_name]));
    const month = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
    const form = el("form", { class: "card", method: "post" }, el("h2", { text: "Sinh phiếu học phí" }));
    const [pl, period] = field("g-period", "Kỳ (YYYY-MM)", {
      attrs: { value: month, pattern: "\\d{4}-(0[1-9]|1[0-2])", maxlength: "7", required: "" },
    });
    form.append(pl, period, el("button", { type: "submit", class: "primary", text: "Sinh phiếu" }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        const r = await api("/v1/invoices/generate", { period: $("g-period").value.trim() });
        await show("invoices");
        report(`Đã sinh ${r.created} phiếu mới, bỏ qua ${r.skipped} phiếu đã có.`);
      });
    });
    const items = (await api("/v1/invoices")).items;
    const rows = items.map((i) => [
      names.get(i.student_id) ?? "",
      i.period,
      money(i.amount_vnd),
      INVOICE_STATUS[i.status] ?? i.status,
      i.payment_code,
      i.status === "unpaid"
        ? el("button", {
            type: "button",
            class: "quiet",
            text: "Hủy phiếu",
            "aria-label": `Hủy phiếu kỳ ${i.period} của ${names.get(i.student_id) ?? ""}`,
            onclick: () =>
              guarded(async () => {
                await api(`/v1/invoices/${i.id}/void`, {});
                await show("invoices");
                report("Đã hủy phiếu.");
              }),
          })
        : "",
    ]);
    view.append(
      form,
      el(
        "div",
        { class: "card" },
        table(["Học viên", "Kỳ", "Số tiền", "Trạng thái", "Mã chuyển khoản", ""], rows, "Chưa có phiếu nào."),
      ),
    );
  },

  async receivables(view) {
    const r = await api("/v1/receivables");
    view.append(
      el(
        "div",
        { class: "card" },
        el("p", { text: `Tổng nợ tính đến ${r.as_of}: ${money(r.total_vnd)}` }),
        table(
          ["Nhóm tuổi nợ", "Số phiếu", "Số tiền"],
          r.buckets.map((b) => [BUCKET_LABEL[b.bucket] ?? b.bucket, b.count, money(b.total_vnd)]),
          "",
        ),
      ),
      el(
        "div",
        { class: "card" },
        el("h2", { text: "Học viên còn nợ" }),
        table(
          ["Học viên", "Còn nợ", "Kỳ cũ nhất", "Số ngày quá hạn"],
          r.items.map((i) => [i.full_name, money(i.unpaid_vnd), i.oldest_period, i.days_overdue]),
          "Không có khoản nợ nào.",
        ),
      ),
    );
  },

  async exceptions(view) {
    const [students, unpaid, filterReason, filterStatus] = [
      (await api("/v1/students")).items,
      (await api("/v1/invoices?status=unpaid")).items,
      sessionStorage.getItem("exc-reason") ?? "",
      sessionStorage.getItem("exc-status") ?? "open",
    ];
    const names = new Map(students.map((x) => [x.id, x.full_name]));
    const query = [filterStatus && `status=${filterStatus}`, filterReason && `reason=${filterReason}`]
      .filter(Boolean)
      .join("&");
    const items = (await api(`/v1/payment-exceptions${query ? `?${query}` : ""}`)).items;
    const filters = el("form", { class: "card", method: "get" });
    const [sl, status] = field("f-status", "Trạng thái", { tag: "select" });
    status.append(
      el("option", { value: "", text: "Tất cả" }),
      ...Object.entries(EXC_STATUS).map(([v, t]) => el("option", { value: v, text: t })),
    );
    status.value = filterStatus;
    const [rl, reason] = field("f-reason", "Lý do", { tag: "select" });
    reason.append(
      el("option", { value: "", text: "Tất cả" }),
      ...Object.entries(REASON_LABEL).map(([v, t]) => el("option", { value: v, text: t })),
    );
    reason.value = filterReason;
    filters.append(sl, status, rl, reason, el("button", { type: "submit", text: "Lọc" }));
    filters.addEventListener("submit", (e) => {
      e.preventDefault();
      sessionStorage.setItem("exc-status", $("f-status").value);
      sessionStorage.setItem("exc-reason", $("f-reason").value);
      guarded(() => show("exceptions"), "Đang tải…").then(() => report(""));
    });
    const panel = el("div", { id: "exc-panel", "aria-live": "polite" });
    const invoiceLabel = (i) =>
      `${names.get(i.student_id) ?? "?"} · ${i.period} · ${money(i.amount_vnd)} · ${i.payment_code}`;
    const openPanel = (x) => {
      const rows = el("div", { id: "alloc-rows" });
      const addRow = (invoiceId, amount) => {
        const n = rows.children.length;
        const sel = el("select", { "aria-label": `Phiếu ${n + 1}` });
        sel.append(
          el("option", { value: "", text: "— chọn phiếu chưa thu —" }),
          ...unpaid.map((i) => el("option", { value: i.id, text: invoiceLabel(i) })),
        );
        sel.value = invoiceId ?? "";
        const amt = el("input", {
          type: "number",
          min: "1",
          step: "1",
          inputmode: "numeric",
          value: String(amount),
          "aria-label": `Số tiền phiếu ${n + 1} (đồng)`,
        });
        rows.append(el("div", { class: "alloc-row" }, sel, amt));
      };
      addRow(x.invoice_id && unpaid.some((i) => i.id === x.invoice_id) ? x.invoice_id : "", x.amount_vnd);
      const note = el("textarea", { id: "exc-note", rows: "2", maxlength: "2000", "aria-label": "Ghi chú" });
      const assign = () =>
        guarded(async () => {
          const allocations = [...rows.children].map((r) => ({
            invoice_id: r.querySelector("select").value,
            amount_vnd: Number(r.querySelector("input").value),
          }));
          if (allocations.some((a) => !a.invoice_id)) throw new Error("Hãy chọn phiếu cho từng dòng.");
          const total = allocations.reduce((n, a) => n + a.amount_vnd, 0);
          if (total !== x.amount_vnd)
            throw new Error(`Tổng ${money(total)} phải bằng số tiền giao dịch ${money(x.amount_vnd)}.`);
          await api(`/v1/payment-exceptions/${x.id}/assign`, {
            allocations,
            note: note.value.trim() || undefined,
          });
          await show("exceptions");
          report("Đã gán giao dịch vào phiếu.");
        });
      const resolve = (outcome) =>
        guarded(async () => {
          if (!note.value.trim()) throw new Error("Hãy ghi chú lý do.");
          await api(`/v1/payment-exceptions/${x.id}/resolve`, { outcome, note: note.value.trim() });
          await show("exceptions");
          report("Đã ghi nhận.");
        });
      panel.replaceChildren(
        el(
          "div",
          { class: "card", role: "group", "aria-label": "Xử lý giao dịch lệch" },
          el("h2", { text: `Xử lý giao dịch ${money(x.amount_vnd)}` }),
          el("p", { class: "muted", text: `${x.transaction_day} · ${x.content}` }),
          el("p", {
            text: "Gán vào phiếu (thêm dòng để tách cho nhiều phiếu; tổng phải bằng số tiền giao dịch):",
          }),
          rows,
          el("button", { type: "button", class: "quiet", text: "Thêm phiếu", onclick: () => addRow("", 1) }),
          el("label", { for: "exc-note", text: "Ghi chú" }),
          note,
          el("button", { type: "button", class: "primary", text: "Gán vào phiếu", onclick: assign }),
          el("button", {
            type: "button",
            text: "Đã hoàn tiền ngoài hệ thống",
            onclick: () => resolve("refunded_offline"),
          }),
          el("button", {
            type: "button",
            text: "Bỏ qua (không phải học phí)",
            onclick: () => resolve("ignored"),
          }),
        ),
      );
      panel.scrollIntoView?.({ block: "nearest" });
      $("exc-note").focus();
    };
    const rows = items.map((x) => [
      x.transaction_day,
      money(x.amount_vnd),
      REASON_LABEL[x.reason] ?? x.reason,
      x.content,
      EXC_STATUS[x.status] ?? x.status,
      x.status === "open"
        ? el("button", {
            type: "button",
            class: "quiet",
            text: "Xử lý",
            "aria-label": `Xử lý giao dịch ${money(x.amount_vnd)} ngày ${x.transaction_day}`,
            onclick: () => openPanel(x),
          })
        : (x.note ?? ""),
    ]);
    view.append(
      filters,
      el(
        "div",
        { class: "card" },
        table(
          ["Ngày", "Số tiền", "Lý do", "Nội dung chuyển khoản", "Trạng thái", ""],
          rows,
          "Không có giao dịch lệch nào.",
        ),
      ),
      panel,
    );
  },

  async attendance(view) {
    const vnToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const day = sessionStorage.getItem("att-day") || vnToday;
    const sessions = (await api(`/v1/sessions?from=${day}&to=${day}`)).items;
    const form = el("form", { class: "card", method: "get" }, el("h2", { text: "Buổi học trong ngày" }));
    const [dl, dayInput] = field("att-day", "Ngày (giờ Việt Nam)", {
      attrs: { type: "date", value: day, required: "" },
    });
    form.append(dl, dayInput, el("button", { type: "submit", text: "Xem" }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      sessionStorage.setItem("att-day", $("att-day").value);
      guarded(() => show("attendance"), "Đang tải…").then(() => report(""));
    });
    const panel = el("div", { id: "att-panel", "aria-live": "polite" });
    const open = async (s) => {
      const detail = await api(`/v1/classes/${s.class_id}/sessions/${s.session_date}`);
      const groups = detail.roster.map((r) => {
        const set = el("fieldset", { class: "att-student" }, el("legend", { text: r.full_name }));
        for (const [value, label] of Object.entries(ATTENDANCE_LABEL)) {
          const input = el("input", { type: "radio", name: `att-${r.student_id}`, value });
          if (r.status === value) input.checked = true;
          if (!detail.editable) input.disabled = true;
          set.append(el("label", { class: "att-opt" }, input, el("span", { text: label })));
        }
        return set;
      });
      const save = () =>
        guarded(async () => {
          const marks = detail.roster
            .map((r) => ({
              student_id: r.student_id,
              status: document.querySelector(`input[name="att-${r.student_id}"]:checked`)?.value,
            }))
            .filter((m) => m.status);
          if (marks.length === 0) throw new Error("Hãy chọn trạng thái cho ít nhất một học viên.");
          await api(`/v1/classes/${s.class_id}/sessions/${s.session_date}/attendance`, { marks });
          await show("attendance");
          report(`Đã lưu điểm danh ${marks.length}/${detail.roster.length} học viên.`);
        });
      const allPresent = () => {
        for (const r of detail.roster) {
          const none = !document.querySelector(`input[name="att-${r.student_id}"]:checked`);
          if (none)
            document.querySelector(`input[name="att-${r.student_id}"][value="present"]`).checked = true;
        }
      };
      panel.replaceChildren(
        el(
          "div",
          { class: "card", role: "group", "aria-label": "Điểm danh buổi học" },
          el("h2", { text: `${detail.class_name} · ${detail.session_date}` }),
          detail.roster.length === 0
            ? el("p", { class: "muted", text: "Chưa có học viên nào đang học lớp này vào ngày này." })
            : el("div", {}, ...groups),
          detail.editable
            ? el(
                "div",
                { class: "att-actions" },
                el("button", { type: "button", text: "Đánh dấu số còn lại có mặt", onclick: allPresent }),
                el("button", { type: "button", class: "primary", text: "Lưu điểm danh", onclick: save }),
              )
            : el("p", { class: "muted", text: "Buổi học chưa diễn ra, chưa điểm danh được." }),
        ),
      );
      panel.scrollIntoView?.({ block: "nearest" });
    };
    const list = sessions.length
      ? el(
          "ul",
          { class: "plain att-sessions" },
          ...sessions.map((s) =>
            el(
              "li",
              {},
              el("button", {
                type: "button",
                class: "att-session",
                text: `${s.class_name} — ${s.marked}/${s.enrolled} học viên đã điểm danh`,
                onclick: () => guarded(() => open(s), "Đang tải…").then(() => report("")),
              }),
            ),
          ),
        )
      : el("p", { class: "muted", text: "Không có buổi học nào trong ngày này." });
    view.append(form, el("div", { class: "card" }, list), panel);
    if (me.role !== "manager") return;
    const classes = (await api("/v1/classes")).items;
    const add = el(
      "form",
      { class: "card", method: "post" },
      el("h2", { text: "Thêm buổi học vào lịch lớp" }),
    );
    const [cl, cls] = field("s-class", "Lớp", { tag: "select" });
    cls.append(...classes.map((c) => el("option", { value: c.id, text: c.name })));
    const [fl, from] = field("s-from", "Buổi đầu (ngày)", {
      attrs: { type: "date", value: day, required: "" },
    });
    const [ul, until] = field("s-until", "Lặp hằng tuần đến ngày (để trống = chỉ một buổi)", {
      attrs: { type: "date" },
    });
    add.append(
      cl,
      cls,
      fl,
      from,
      ul,
      until,
      el("button", { type: "submit", class: "primary", text: "Thêm buổi" }),
    );
    add.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        const dates = [];
        const last = $("s-until").value || $("s-from").value;
        for (let d = new Date(`${$("s-from").value}T00:00:00Z`); d <= new Date(`${last}T00:00:00Z`); ) {
          dates.push(d.toISOString().slice(0, 10));
          d = new Date(d.getTime() + 7 * 86_400_000);
        }
        if (dates.length === 0 || dates.length > 400) throw new Error("Khoảng ngày chưa hợp lệ.");
        const r = await api(`/v1/classes/${$("s-class").value}/sessions`, { dates });
        await show("attendance");
        report(`Đã thêm ${r.created} buổi, bỏ qua ${r.skipped} buổi đã có.`);
      });
    });
    view.append(add);
  },

  async timesheet(view) {
    const vnToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const month = sessionStorage.getItem("ts-month") || vnToday.slice(0, 7);
    const first = `${month}-01`;
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
      .toISOString()
      .slice(0, 10);
    const isManager = me.role === "manager";
    const sheets = (await api(`/v1/timesheet?from=${first}&to=${last}`)).items;
    const form = el("form", { class: "card", method: "get" }, el("h2", { text: "Tháng" }));
    const [ml, monthInput] = field("ts-month", "Tháng chấm công", {
      attrs: { type: "month", value: month, required: "" },
    });
    form.append(ml, monthInput, el("button", { type: "submit", text: "Xem" }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      sessionStorage.setItem("ts-month", $("ts-month").value);
      guarded(() => show("timesheet"), "Đang tải…").then(() => report(""));
    });
    view.append(form);
    if (isManager) {
      const pending = (await api(`/v1/timesheet/pending?from=${first}&to=${last}`)).items;
      const allTeachers = pending.some((p) => p.teachers.length === 0)
        ? (await api("/v1/teachers")).items.filter((t) => t.active)
        : [];
      const rows = pending.map((p, i) => {
        const options = p.teachers.length
          ? p.teachers.map((t) => [t.teacher_id, t.full_name])
          : allTeachers.map((t) => [t.id, t.full_name]);
        const sel = el("select", {
          id: `ts-t-${i}`,
          "aria-label": `Giáo viên dạy ${p.class_name} ngày ${p.session_date}`,
        });
        sel.append(
          ...(options.length ? options : [["", "— chưa có giáo viên —"]]).map(([v, t]) =>
            el("option", { value: v, text: t }),
          ),
        );
        return [
          p.session_date,
          p.class_name,
          p.marked,
          sel,
          el("button", {
            type: "button",
            class: "quiet",
            text: "Xác nhận đã dạy",
            "aria-label": `Xác nhận đã dạy ${p.class_name} ngày ${p.session_date}`,
            onclick: () =>
              guarded(async () => {
                if (!sel.value) throw new Error("Hãy chọn giáo viên dạy buổi này.");
                await api(`/v1/classes/${p.class_id}/sessions/${p.session_date}/confirm`, {
                  teacher_id: sel.value,
                });
                await show("timesheet");
                report("Đã xác nhận buổi dạy.");
              }),
          }),
        ];
      });
      view.append(
        el(
          "div",
          { class: "card" },
          el("h2", { text: "Chờ xác nhận" }),
          el("p", { class: "muted", text: "Buổi đã diễn ra và đã có điểm danh nhưng chưa tính công." }),
          table(["Ngày", "Lớp", "Đã điểm danh", "Giáo viên", ""], rows, "Không có buổi nào chờ xác nhận."),
        ),
      );
    }
    if (sheets.length === 0) {
      view.append(
        el(
          "div",
          { class: "card" },
          el("p", { class: "muted", text: "Chưa có buổi dạy nào được xác nhận trong tháng này." }),
        ),
      );
      return;
    }
    for (const sheet of sheets) {
      view.append(
        el(
          "div",
          { class: "card" },
          el("h2", { text: `${sheet.teacher_name}: ${sheet.count} buổi` }),
          table(
            isManager ? ["Ngày", "Lớp", ""] : ["Ngày", "Lớp"],
            sheet.sessions.map((x) => {
              const cells = [x.session_date, x.class_name];
              if (!isManager) return cells;
              return [
                ...cells,
                el("button", {
                  type: "button",
                  class: "quiet",
                  text: "Bỏ xác nhận",
                  "aria-label": `Bỏ xác nhận ${x.class_name} ngày ${x.session_date}`,
                  onclick: () =>
                    guarded(async () => {
                      await api(`/v1/classes/${x.class_id}/sessions/${x.session_date}/unconfirm`, {});
                      await show("timesheet");
                      report("Đã bỏ xác nhận.");
                    }),
                }),
              ];
            }),
            "",
          ),
        ),
      );
    }
  },

  async payroll(view) {
    const vnToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const lastMonth = new Date(Date.UTC(Number(vnToday.slice(0, 4)), Number(vnToday.slice(5, 7)) - 2, 1))
      .toISOString()
      .slice(0, 7);
    const month = sessionStorage.getItem("pay-month") || lastMonth;
    const isManager = me.role === "manager";
    const form = el("form", { class: "card", method: "get" }, el("h2", { text: "Tháng" }));
    const [ml, monthInput] = field("pay-month", "Tháng tính lương", {
      attrs: { type: "month", value: month, required: "" },
    });
    form.append(ml, monthInput, el("button", { type: "submit", text: "Xem" }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      sessionStorage.setItem("pay-month", $("pay-month").value);
      guarded(() => show("payroll"), "Đang tải…").then(() => report(""));
    });
    view.append(form);
    let pay;
    try {
      pay = await api(`/v1/payroll/${month}`);
    } catch (err) {
      if (!isManager && err.code === "not_found") {
        view.append(
          el("div", { class: "card" }, el("p", { class: "muted", text: "Tháng này chưa chốt lương." })),
        );
        return;
      }
      throw err;
    }
    const locked = pay.status === "locked";
    view.append(
      el(
        "div",
        { class: "card" },
        el("h2", { text: `Lương tháng ${month}` }),
        el("p", {
          class: locked ? "" : "muted",
          text: locked
            ? `Đã khoá lúc ${new Date(pay.locked_at).toLocaleString("vi-VN")}. Số liệu không đổi được nữa.`
            : "Bản nháp: tính lại theo công đã xác nhận mỗi lần xem.",
        }),
        isManager ? el("p", { text: `Tổng thực lĩnh: ${money(pay.total_net_vnd)}` }) : "",
      ),
    );
    if (pay.items.length === 0) {
      view.append(
        el(
          "div",
          { class: "card" },
          el("p", { class: "muted", text: "Chưa có buổi dạy nào được tính công." }),
        ),
      );
    }
    for (const i of pay.items) {
      const card = el(
        "div",
        { class: "card" },
        el("h2", { text: `${i.teacher_name}: ${money(i.net_vnd)}` }),
        table(
          ["Buổi dạy", "Lương buổi", "Phụ cấp", "Khấu trừ", "Thực lĩnh"],
          [[i.sessions, money(i.base_vnd), money(i.allowance_vnd), money(i.deduction_vnd), money(i.net_vnd)]],
          "",
        ),
      );
      if (i.unpriced_sessions > 0) {
        card.append(
          el("p", {
            class: "warn",
            role: "alert",
            text: `${i.unpriced_sessions} buổi chưa có đơn giá. Hãy khai đơn giá trước khi khoá kỳ.`,
          }),
        );
      }
      if (i.net_vnd < 0) {
        card.append(
          el("p", { class: "warn", role: "alert", text: "Thực lĩnh đang âm. Hãy kiểm tra khấu trừ." }),
        );
      }
      if (i.adjustments.length > 0) {
        card.append(
          table(
            isManager && !locked ? ["Khoản", "Nội dung", "Số tiền", ""] : ["Khoản", "Nội dung", "Số tiền"],
            i.adjustments.map((a) => {
              const cells = [a.kind === "allowance" ? "Phụ cấp" : "Khấu trừ", a.label, money(a.amount_vnd)];
              if (!isManager || locked) return cells;
              return [
                ...cells,
                el("button", {
                  type: "button",
                  class: "quiet",
                  text: "Gỡ",
                  "aria-label": `Gỡ khoản ${a.label} của ${i.teacher_name}`,
                  onclick: () =>
                    guarded(async () => {
                      await api(`/v1/payroll/${month}/adjustments/${a.id}/remove`, {});
                      await show("payroll");
                      report("Đã gỡ khoản.");
                    }),
                }),
              ];
            }),
            "",
          ),
        );
      }
      card.append(
        el(
          "details",
          {},
          el("summary", { text: "Các buổi đã tính" }),
          table(
            ["Ngày", "Lớp", "Đơn giá"],
            i.detail.map((x) => [
              x.session_date,
              x.class_name,
              x.rate_vnd === null ? "Chưa có đơn giá" : money(x.rate_vnd),
            ]),
            "",
          ),
        ),
      );
      view.append(card);
    }
    if (!isManager) return;
    const teachers = (await api("/v1/teachers")).items.filter((t) => t.active);
    const options = (select) =>
      select.append(...teachers.map((t) => el("option", { value: t.id, text: t.full_name })));
    if (!locked) {
      const adj = el(
        "form",
        { class: "card", method: "post" },
        el("h2", { text: "Thêm phụ cấp hoặc khấu trừ" }),
      );
      const [tl, ts] = field("pa-teacher", "Giáo viên", { tag: "select" });
      options(ts);
      const [kl, ks] = field("pa-kind", "Loại", { tag: "select" });
      ks.append(
        el("option", { value: "allowance", text: "Phụ cấp" }),
        el("option", { value: "deduction", text: "Khấu trừ" }),
      );
      const [ll, li] = field("pa-label", "Nội dung", { attrs: { required: "", maxlength: "200" } });
      const [al, ai] = field("pa-amount", "Số tiền (đồng)", {
        attrs: { type: "number", min: "1", max: "1000000000", step: "1", required: "", inputmode: "numeric" },
      });
      adj.append(
        tl,
        ts,
        kl,
        ks,
        ll,
        li,
        al,
        ai,
        el("button", { type: "submit", class: "primary", text: "Thêm khoản" }),
      );
      adj.addEventListener("submit", (e) => {
        e.preventDefault();
        guarded(async () => {
          await api(`/v1/payroll/${month}/adjustments`, {
            teacher_id: ts.value,
            kind: ks.value,
            label: li.value.trim(),
            amount_vnd: Number(ai.value),
          });
          await show("payroll");
          report("Đã thêm khoản.");
        });
      });
      view.append(adj);
      view.append(
        el(
          "div",
          { class: "card" },
          el("h2", { text: "Khoá kỳ lương" }),
          el("p", {
            class: "muted",
            text: "Chỉ khoá được tháng đã qua, khi không còn buổi chờ xác nhận công, mọi buổi đều có đơn giá và không ai bị âm. Sau khi khoá không sửa công hay phụ cấp của tháng này nữa.",
          }),
          el("button", {
            type: "button",
            class: "primary",
            text: `Khoá lương tháng ${month}`,
            onclick: () =>
              guarded(async () => {
                if (
                  !confirm(
                    `Khoá lương tháng ${month}? Sau khi khoá không sửa được công và phụ cấp của tháng này.`,
                  )
                )
                  return;
                try {
                  await api(`/v1/payroll/${month}/lock`, {});
                } catch (err) {
                  if (err.code === "invalid_state") {
                    throw new Error(
                      "Chưa khoá được: kiểm tra tháng đã kết thúc chưa, còn buổi chờ xác nhận công, buổi chưa có đơn giá, lương âm, hoặc tháng không có buổi dạy nào.",
                    );
                  }
                  throw err;
                }
                await show("payroll");
                report("Đã khoá kỳ lương.");
              }),
          }),
        ),
      );
    }
    const rateForm = el(
      "form",
      { class: "card", method: "post" },
      el("h2", { text: "Đơn giá một buổi dạy" }),
      el("p", {
        class: "muted",
        text: "Khai lại cùng ngày áp dụng sẽ thay số tiền (khi chưa có kỳ lương nào từ tháng đó bị khoá).",
      }),
    );
    const [rtl, rts] = field("pr-teacher", "Giáo viên", { tag: "select" });
    options(rts);
    const [rl, ri] = field("pr-rate", "Đơn giá (đồng/buổi)", {
      attrs: { type: "number", min: "1", max: "100000000", step: "1", required: "", inputmode: "numeric" },
    });
    const [rfl, rfi] = field("pr-from", "Áp dụng từ ngày", { attrs: { type: "date", required: "" } });
    rateForm.append(
      rtl,
      rts,
      rl,
      ri,
      rfl,
      rfi,
      el("button", { type: "submit", class: "primary", text: "Lưu đơn giá" }),
    );
    rateForm.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        await api(`/v1/teachers/${rts.value}/rates`, {
          rate_vnd: Number(ri.value),
          effective_from: rfi.value,
        });
        await show("payroll");
        report("Đã lưu đơn giá.");
      });
    });
    view.append(rateForm);
    const history = [];
    for (const t of teachers) {
      for (const r of (await api(`/v1/teachers/${t.id}/rates`)).items) {
        history.push([t.full_name, r.effective_from, money(r.rate_vnd)]);
      }
    }
    view.append(
      el(
        "div",
        { class: "card" },
        el("h2", { text: "Lịch sử đơn giá" }),
        table(["Giáo viên", "Từ ngày", "Đơn giá"], history, "Chưa khai đơn giá nào."),
      ),
    );
  },

  async reconcile(view) {
    const vnToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const day = sessionStorage.getItem("rec-day") || vnToday;
    const r = await api(`/v1/reconciliation/${day}`);
    const form = el("form", { class: "card", method: "get" }, el("h2", { text: "Đối soát theo ngày" }));
    const [dl, dayInput] = field("r-day", "Ngày (giờ Việt Nam)", {
      attrs: { type: "date", value: day, required: "" },
    });
    form.append(dl, dayInput, el("button", { type: "submit", text: "Xem" }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      sessionStorage.setItem("rec-day", $("r-day").value);
      guarded(() => show("reconcile"), "Đang tải…").then(() => report(""));
    });
    const lines = [
      ["Tổng tiền vào", r.total_in_vnd],
      ["Đã tự gạch nợ", r.auto_matched_vnd],
      ["Đã gán tay", r.manually_assigned_vnd],
      ["Lệch đang mở", r.open_exceptions_vnd],
      ["Lệch đã xử lý (hoàn/bỏ qua)", r.resolved_other_vnd],
    ].map(([k, v]) => [k, money(v)]);
    const closeCard = el(
      "div",
      { class: "card" },
      el("p", { text: r.locked ? `Ngày ${day} đã khoá.` : `Ngày ${day} chưa khoá.` }),
    );
    if (!r.locked) {
      const warn = r.open_exceptions_vnd > 0;
      const confirmBox = el("input", { type: "checkbox", id: "r-confirm" });
      if (warn) {
        closeCard.append(
          el("p", {
            class: "muted",
            text: `Còn ${money(r.open_exceptions_vnd)} giao dịch lệch chưa xử lý. Sau khi khoá, những giao dịch này không xử lý được nữa (cần bút toán điều chỉnh).`,
          }),
          confirmBox,
          el("label", { for: "r-confirm", text: "Tôi hiểu và vẫn muốn khoá ngày" }),
        );
      }
      closeCard.append(
        el("button", {
          type: "button",
          class: "primary",
          text: "Khoá ngày",
          onclick: () =>
            guarded(async () => {
              if (warn && !$("r-confirm").checked) throw new Error("Hãy tick xác nhận trước khi khoá ngày.");
              await api(`/v1/reconciliation/${day}/close`, {});
              await show("reconcile");
              report("Đã khoá ngày.");
            }),
        }),
      );
    }
    const importCard = el(
      "form",
      { class: "card", method: "post" },
      el("h2", { text: "Nhập sao kê (bù giao dịch lỡ webhook)" }),
      el("p", {
        class: "muted",
        text: "Cột: reference_code, transaction_date (YYYY-MM-DD HH:mm:ss), account_number, amount_vnd, content, transfer_type (in/out).",
      }),
    );
    const [cl, csv] = field("r-csv", "Dán nội dung CSV", {
      tag: "textarea",
      attrs: { rows: "6", spellcheck: "false" },
    });
    importCard.append(
      cl,
      csv,
      el("button", { type: "submit", class: "primary", text: "Nhập sao kê" }),
      el("div", { id: "r-result", "aria-live": "polite" }),
    );
    importCard.addEventListener("submit", (e) => {
      e.preventDefault();
      guarded(async () => {
        const out = await api("/v1/bank-transactions/import", { csv: $("r-csv").value });
        await show("reconcile");
        $("r-result").textContent =
          `Đã nhập ${out.created} dòng mới, bỏ qua ${out.skipped} dòng trùng, ${out.flagged} dòng thành giao dịch lệch.`;
        report("");
      });
    });
    view.append(
      form,
      el("div", { class: "card" }, table(["Khoản", "Số tiền"], lines, "")),
      closeCard,
      importCard,
    );
  },

  async ledger(view) {
    const pay = await api("/v1/parent/payments");
    if (pay.children.length === 0) {
      view.append(el("p", { class: "muted", text: "Chưa có con được liên kết với tài khoản này." }));
      return;
    }
    const qrSvg = (qr, label) => {
      const ns = "http://www.w3.org/2000/svg";
      const quiet = 4;
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", `${-quiet} ${-quiet} ${qr.size + 2 * quiet} ${qr.size + 2 * quiet}`);
      svg.setAttribute("class", "qr");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", label);
      const back = document.createElementNS(ns, "rect");
      for (const [k, v] of Object.entries({
        x: -quiet,
        y: -quiet,
        width: qr.size + 2 * quiet,
        height: qr.size + 2 * quiet,
        fill: "#fff",
      }))
        back.setAttribute(k, String(v));
      const dark = document.createElementNS(ns, "path");
      dark.setAttribute("d", qr.path);
      dark.setAttribute("fill", "#000");
      svg.append(back, dark);
      return svg;
    };
    const transfer = (inv) => {
      const label = `Mã QR chuyển khoản ${money(inv.outstanding_vnd)}, nội dung ${inv.payment_code}`;
      const lines = [
        el("p", { text: `Học phí kỳ ${inv.period}: ${money(inv.amount_vnd)}` }),
        ...(inv.outstanding_vnd < inv.amount_vnd
          ? [
              el("p", {
                text: `Còn phải đóng: ${money(inv.outstanding_vnd)} (đã ghi nhận ${money(inv.amount_vnd - inv.outstanding_vnd)})`,
              }),
            ]
          : []),
        el("p", {
          class: "muted",
          text: pay.bank
            ? `Chuyển khoản tới ${pay.bank.gateway ? `${pay.bank.gateway} · ` : ""}số tài khoản ${pay.bank.account_number}`
            : "Trung tâm chưa khai tài khoản nhận tiền. Hãy liên hệ trung tâm.",
        }),
        el(
          "p",
          {},
          "Nội dung chuyển khoản (ghi đúng để được gạch nợ tự động): ",
          el("strong", { class: "code", text: inv.payment_code }),
        ),
      ];
      return el("div", { class: "invoice-pay" }, ...lines, inv.qr ? qrSvg(inv.qr, label) : el("span"));
    };
    for (const k of pay.children) {
      const l = await api(`/v1/students/${k.student_id}/ledger`);
      view.append(
        el(
          "div",
          { class: "card" },
          el("h2", { text: k.full_name }),
          el("p", { text: `Còn nợ: ${money(l.balance_vnd)}` }),
          ...(k.invoices.length
            ? [el("h3", { text: "Cần đóng" }), ...k.invoices.map(transfer)]
            : [el("p", { class: "muted", text: "Không có khoản nào cần đóng." })]),
          el("h3", { text: "Sổ phát sinh" }),
          table(
            ["Loại", "Số tiền"],
            l.entries.map((x) => [KIND_LABEL[x.kind] ?? x.kind, money(x.amount_vnd)]),
            "Chưa có phát sinh.",
          ),
        ),
      );
    }
  },
};

async function show(name) {
  const view = $("view");
  // Mỗi lần mở màn có một vùng chứa riêng: màn cũ còn đang tải dữ liệu khi người dùng chuyển màn thì
  // phần vẽ muộn của nó rơi vào vùng đã bị gỡ khỏi DOM, không chen vào màn mới.
  const panel = el("div", { class: "view-body" });
  view.replaceChildren(el("h1", { text: TITLES[name][me.role] }), panel);
  for (const b of $("menu").children) b.toggleAttribute("aria-current", b.dataset.view === name);
  for (const b of $("menu").children) if (b.dataset.view === name) b.setAttribute("aria-current", "page");
  await VIEWS[name](panel);
}

function openWorkspace() {
  $("content-status-slot").append(statusLine);
  $("login-panel").hidden = true;
  $("workspace").hidden = false;
  $("who").hidden = false;
  $("role-label").textContent = ROLE_LABEL[me.role];
  const names = MENUS[me.role];
  $("menu").replaceChildren(
    ...names.map((n) =>
      el(
        "button",
        {
          type: "button",
          "data-view": n,
          onclick: () => guarded(() => show(n), "Đang tải…").then(() => report("")),
        },
        icon(n),
        el("span", { text: TITLES[n][me.role] }),
      ),
    ),
  );
}

$("login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  guarded(async () => {
    const r = await fetch("/v1/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: $("email").value.trim(), password: $("password").value }),
      credentials: "omit",
      redirect: "error",
    });
    if (r.status === 401) throw new Error("Email hoặc mật khẩu chưa đúng.");
    if (!r.ok)
      throw new Error(ERRORS[(await r.json().catch(() => ({}))).error] ?? "Đăng nhập chưa hoàn tất.");
    token = (await r.json()).token;
    $("password").value = "";
    me = await api("/v1/me");
    openWorkspace();
    await show(MENUS[me.role][0]);
    report("");
  }, "Đang đăng nhập…");
});
$("logout").addEventListener("click", () => signOut("Đã đăng xuất."));
const themeColor = getComputedStyle(document.documentElement).getPropertyValue("--surface-page").trim();
document.querySelector("meta[name=theme-color]")?.setAttribute("content", themeColor);
