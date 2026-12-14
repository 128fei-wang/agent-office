(function () {
  "use strict";
  const body = document.body;
  if (!body || !body.classList.contains("ao-apple")) return;

  const KEY = "agent-office.sidebar.v1";
  const toggle = document.getElementById("aoSidebarToggle");
  const more = document.getElementById("aoMore");

  function setSidebar(hidden, persist) {
    body.classList.toggle("ao-sidebar-hidden", !!hidden);
    if (toggle) toggle.setAttribute("aria-pressed", hidden ? "false" : "true");
    if (persist) {
      try { localStorage.setItem(KEY, hidden ? "hidden" : "shown"); } catch (err) {}
    }
  }

  let saved = "shown";
  try { saved = localStorage.getItem(KEY) || "shown"; } catch (err) {}
  setSidebar(saved === "hidden", false);

  if (toggle) {
    toggle.addEventListener("click", function () {
      setSidebar(!body.classList.contains("ao-sidebar-hidden"), true);
    });
  }

  window.addEventListener("keydown", function (event) {
    if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
      event.preventDefault();
      setSidebar(!body.classList.contains("ao-sidebar-hidden"), true);
    }
  });

  function closeMore() {
    if (more) more.removeAttribute("open");
  }

  if (more) {
    document.addEventListener("click", function (event) {
      if (!more.contains(event.target)) closeMore();
      else if (event.target.closest(".ao-more-menu button")) closeMore();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeMore();
    });
  }
})();
