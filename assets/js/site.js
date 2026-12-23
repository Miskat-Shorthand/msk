window.MSK_API_URL = "https://script.google.com/macros/s/AKfycbx56NY8Z9U_kw4E2F_6pjsWSmATgheLC43QgH1rHO7atFoWNg_pqyi5XwQEkKdgqQSt/exec";
window.MSK_CACHE_KEY = "miskat-data-cache-v3";

window.mskFetchData = function () {
  if (window._mskP)
    return window._mskP;

  function readStored() {
    try {
      var raw = localStorage.getItem(window.MSK_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeStored(text) {
    try {
      if (localStorage.getItem(window.MSK_CACHE_KEY) !== text)
        localStorage.setItem(window.MSK_CACHE_KEY, text);
    } catch (e) { }
  }

  function parseData(text) {
    var data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new Error("Invalid data");
    return data;
  }

  try {
    localStorage.removeItem("miskat-data-cache-v1");
    localStorage.removeItem("miskat-data-cache-v2");
  } catch (e) { }

  window._mskP = fetch(window.MSK_API_URL)
    .then(function (res) {
      if (!res.ok)
        throw new Error("HTTP " + res.status);
      return res.text();
    })
    .then(function (text) {
      var data = parseData(text);
      writeStored(text);
      return data;
    })
    .catch(function (err) {
      var stored = readStored();
      if (stored)
        return stored;
      window._mskP = null;
      throw err;
    });

  return window._mskP;
};
/** The editor sign-in kept by editor.html, or null when signed out or expired. */
window.mskEditorSession = function () {
  try {
    var session = JSON.parse(localStorage.getItem("miskat-editor-session"));
    return session && session.token && session.expires > Date.now() ? session : null;
  } catch (e) {
    return null;
  }
};
/** Shows either the sign-in button or the signed-in editor in the header. */
window.mskShowAccount = function () {
  var session = window.mskEditorSession();
  document.querySelectorAll("[data-account]").forEach(function (link) {
    link.hidden = link.getAttribute("data-account") !== (session ? "in" : "out");
  });
  document.querySelectorAll(".account__initial").forEach(function (initial) {
    initial.textContent = session ? String(session.email || "").charAt(0) : "";
  });
};
window.mskShowAccount();
(function () {
  var STORAGE_KEY = "miskat-theme";
  function applyStoredTheme() {
    var saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  }
  applyStoredTheme();
  document.addEventListener("DOMContentLoaded", function () {
    var themeBtn = document.getElementById("themeToggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", function () {
        var current = document.documentElement.getAttribute("data-theme");
        var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
        var isDark = current ? current === "dark" : prefersDark;
        var next = isDark ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next);
        localStorage.setItem(STORAGE_KEY, next);
      });
    }
    var navToggle = document.getElementById("navToggle");
    var sidebar = document.getElementById("sidebar");
    var backdrop = document.getElementById("sidebarBackdrop");
    var navClose = document.getElementById("navClose");
    function openSidebar() {
      if (sidebar)
        sidebar.classList.add("open");
      if (backdrop)
        backdrop.classList.add("open");
      if (navToggle)
        navToggle.setAttribute("aria-expanded", "true");
      if (navClose)
        navClose.focus();
    }
    function closeSidebar() {
      if (navToggle && sidebar && sidebar.contains(document.activeElement))
        navToggle.focus();
      if (sidebar)
        sidebar.classList.remove("open");
      if (backdrop)
        backdrop.classList.remove("open");
      if (navToggle)
        navToggle.setAttribute("aria-expanded", "false");
    }
    if (navToggle) {
      navToggle.addEventListener("click", function () {
        var isOpen = sidebar && sidebar.classList.contains("open");
        if (isOpen)
          closeSidebar();
        else
          openSidebar();
      });
    }
    if (backdrop)
      backdrop.addEventListener("click", closeSidebar);
    if (navClose)
      navClose.addEventListener("click", closeSidebar);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && sidebar && sidebar.classList.contains("open"))
        closeSidebar();
    });
    if (sidebar) {
      sidebar.querySelectorAll("a").forEach(function (a) {
        a.addEventListener("click", closeSidebar);
      });
    }
    var here = decodeURIComponent(location.pathname.split("/").pop()) || "index.html";
    var parents = { "article.html": "articles.html", "unit.html": "l&p.html", "editor.html": "articles.html" };
    var current = document.querySelector('.sidebar-list a[href="' + (parents[here] || here) + '"]');
    if (current) {
      current.classList.add("active");
      if (!parents[here])
        current.setAttribute("aria-current", "page");
    }
  });
})();

/** An icon from the same icons.svg that the page itself uses. */
window.mskIcon = function (name) {
  var ns = "http://www.w3.org/2000/svg";
  var file = document.querySelector("use").getAttribute("href").split("#")[0];
  var svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  var use = document.createElementNS(ns, "use");
  use.setAttribute("href", file + "#" + name);
  svg.appendChild(use);
  return svg;
};
