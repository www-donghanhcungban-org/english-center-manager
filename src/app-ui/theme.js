// Chạy đồng bộ trong <head>: đặt theme trước khi trang vẽ lần đầu (không nháy). Lựa chọn nhớ ở localStorage; chưa chọn thì theo hệ điều hành.
(() => {
  const KEY = "theme";
  const media = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const stored = () => {
    try {
      const v = localStorage.getItem(KEY);
      return v === "light" || v === "dark" ? v : "";
    } catch {
      return "";
    }
  };
  const apply = () => {
    const choice = stored();
    root.dataset.theme = choice || (media.matches ? "dark" : "light");
    root.dataset.themeChoice = choice || "auto";
    document
      .querySelector("meta[name=theme-color]")
      ?.setAttribute("content", getComputedStyle(root).getPropertyValue("--surface-page").trim());
    document.dispatchEvent(new CustomEvent("themechange"));
  };
  globalThis.setThemeChoice = (choice) => {
    try {
      if (choice === "light" || choice === "dark") localStorage.setItem(KEY, choice);
      else localStorage.removeItem(KEY);
    } catch {}
    apply();
  };
  apply();
  media.addEventListener("change", apply);
  addEventListener("storage", apply);
})();
