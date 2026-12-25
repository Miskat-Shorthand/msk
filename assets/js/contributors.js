(function () {
  var SHEET_NAME = "Contributor";
  var NEW_HIGHLIGHT_DAYS = 30;
  var INDEX_LIMIT = 12;
  var TESTIMONIAL_INTERVAL_MS = 6000;
  var COL_PHOTO = "photo";
  var IMAGE_KEYS = [COL_PHOTO];
  var testimonialTimer = null;
  var testimonialIndex = 0;
  var testimonialPaused = false;
  var CANONICAL_COLUMNS = [
    { key: "id", test: /^id[_\s]*\(not-?shown\)$/i },
    { key: "fullName", test: /^full-?name$/i },
    { key: "flag", test: /^flag-?origin-?emoji$/i },
    { key: "status", test: /^membership-?stat\.?$/i },
    { key: "joinDate", test: /^date-?of-?joining$/i },
    { key: "nickname", test: /^nickname$/i },
    { key: "bioEn", test: /^en-?bio$/i },
    { key: "bioId", test: /^id-?bio$/i },
    { key: "bioMs", test: /^ms-?bio$/i },
    { key: COL_PHOTO, test: /^profil-?pic.*$/i },
    { key: "roleEn", test: /^role-?en$/i },
    { key: "roleId", test: /^role-?id$/i },
    { key: "roleMs", test: /^role-?ms$/i },
    { key: "detailedRoleEn", test: /^detailed-?role-?en$/i },
    { key: "detailedRoleId", test: /^detailed-?role-?id$/i },
    { key: "detailedRoleMs", test: /^detailed-?role-?ms$/i },
    { key: "web", test: /^personal-?web$/i },
    { key: "twitter", test: /^twitter-?url$/i },
    { key: "instagram", test: /^instagram-?url$/i },
    { key: "github", test: /^github-?url$/i },
    { key: "locationEn", test: /^location-?en$/i },
    { key: "locationId", test: /^location-?id$/i },
    { key: "locationMs", test: /^location-?ms$/i },
    { key: "skills", test: /^your-?skill\(?s?\)?$/i },
    { key: "eduEn", test: /^en-?edu.*$/i },
    { key: "eduId", test: /^id-?edu.*$/i },
    { key: "eduMs", test: /^ms-?edu.*$/i },
    { key: "quoteEn", test: /^testimonial-?quote-?en$/i },
    { key: "quoteId", test: /^testimonial-?quote-?id$/i },
    { key: "quoteMs", test: /^testimonial-?quote-?ms$/i }
  ];
  function normalizeHeader(h) {
    return (h || "").replace(/^\uFEFF/, "").replace(/\u00A0/g, " ").trim().replace(/\s+/g, " ");
  }
  function canonicalHeader(h) {
    var n = normalizeHeader(h);
    if (!n)
      return null;
    if (/^email/i.test(n))
      return null;
    if (/^[b-d]$/i.test(n))
      return null;
    for (var i = 0; i < CANONICAL_COLUMNS.length; i++) {
      if (CANONICAL_COLUMNS[i].test.test(n))
        return CANONICAL_COLUMNS[i].key;
    }
    return null;
  }
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs)
      Object.keys(attrs).forEach(function (k) {
        if (k === "text")
          e.textContent = attrs[k];
        else
          e.setAttribute(k, attrs[k]);
      });
    (children || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }
  function t(key, fallback) {
    if (window.i18n && window.i18n.t) {
      var val = window.i18n.t(key);
      return (val === key) ? fallback : val;
    }
    return fallback;
  }
  function rowsFromSheetJson(aoa) {
    if (!aoa || !aoa.length)
      return { headers: [], rows: [] };
    var headers = aoa[0].map(function (h) { return canonicalHeader((h || "").toString()); });
    var rows = [];
    aoa.slice(1).forEach(function (r, i) {
      var obj = {};
      headers.forEach(function (h, idx) {
        if (!h)
          return;
        var v = r[idx];
        obj[h] = (v === undefined || v === null) ? "" : String(v).trim();
      });
      if (!obj.fullName)
        return;
      obj.__srcRow = i + 1;
      rows.push(obj);
    });
    return { headers: headers, rows: rows };
  }
  function loadContributorSheet(sd) {
    if (!sd)
      return Promise.resolve({ ok: false, rows: [] });
    var parsed = rowsFromSheetJson(sd.values);
    var imageColIdx = {};
    IMAGE_KEYS.forEach(function (k) { imageColIdx[k] = parsed.headers.indexOf(k); });
    return Promise.resolve(sd.images || {}).then(function (imgMap) {
      parsed.rows.forEach(function (rowObj) {
        IMAGE_KEYS.forEach(function (k) {
          var colIdx = imageColIdx[k];
          if (colIdx === -1)
            return;
          var found = imgMap[rowObj.__srcRow + "_" + colIdx];
          if (found)
            rowObj["__img_" + k] = found;
        });
        rowObj.__photoDataUrl = rowObj.__img_photo;
      });
      return { ok: true, rows: parsed.rows };
    });
  }
  function normStatus(v) {
    var s = (v || "").trim().toLowerCase().replace(/\s+/g, "-");
    return s;
  }
  function daysSinceJoin(joinDateRaw) {
    if (!joinDateRaw)
      return null;
    var d = new Date(joinDateRaw);
    if (isNaN(d.getTime()))
      return null;
    return (Date.now() - d.getTime()) / 86400000;
  }
  function statusRank(row) {
    var status = normStatus(row.status);
    if (status === "active")
      return 10;
    if (status === "new") {
      var days = daysSinceJoin(row.joinDate);
      if (days !== null && days <= NEW_HIGHLIGHT_DAYS)
        return 5;
      return 11;
    }
    return 99;
  }
  function isNewBadge(row) {
    return normStatus(row.status) === "new";
  }
  function buildIndexList(rows) {
    return rows
      .map(function (r, i) { return { row: r, rank: statusRank(r), order: i }; })
      .filter(function (x) { return x.rank < 99; })
      .sort(function (a, b) { return a.rank - b.rank || a.order - b.order; })
      .map(function (x) { return x.row; });
  }
  function buildAboutBuckets(rows) {
    var buckets = { emeritus: [], onHiatus: [], alumni: [] };
    rows.forEach(function (r) {
      var status = normStatus(r.status);
      if (status === "emeritus")
        buckets.emeritus.push(r);
      else if (status === "on-hiatus")
        buckets.onHiatus.push(r);
      else if (status === "alumni")
        buckets.alumni.push(r);
    });
    return buckets;
  }
  function initials(name) {
    var parts = (name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length)
      return "?";
    var a = parts[0].charAt(0);
    var b = parts.length > 1 ? parts[parts.length - 1].charAt(0) : "";
    return (a + b).toUpperCase();
  }
  function currentRole(row) {
    var lang = (window.i18n && window.i18n.lang) ? window.i18n.lang() : "en";
    if (lang === "id")
      return row.roleId || row.roleEn || row.roleMs || "";
    if (lang === "ms")
      return row.roleMs || row.roleEn || row.roleId || "";
    return row.roleEn || row.roleId || row.roleMs || "";
  }
  function currentBio(row) {
    var lang = (window.i18n && window.i18n.lang) ? window.i18n.lang() : "en";
    if (lang === "id")
      return row.bioId || row.bioEn || row.bioMs || "";
    if (lang === "ms")
      return row.bioMs || row.bioEn || row.bioId || "";
    return row.bioEn || row.bioId || row.bioMs || "";
  }
  function currentLocation(row) {
    var lang = (window.i18n && window.i18n.lang) ? window.i18n.lang() : "en";
    if (lang === "id")
      return row.locationId || row.locationEn || row.locationMs || "";
    if (lang === "ms")
      return row.locationMs || row.locationEn || row.locationId || "";
    return row.locationEn || row.locationId || row.locationMs || "";
  }
  function currentQuote(row) {
    var lang = (window.i18n && window.i18n.lang) ? window.i18n.lang() : "en";
    if (lang === "id")
      return row.quoteId || row.quoteEn || row.quoteMs || "";
    if (lang === "ms")
      return row.quoteMs || row.quoteEn || row.quoteId || "";
    return row.quoteEn || row.quoteId || row.quoteMs || "";
  }
  function currentDetailedRole(row) {
    var lang = (window.i18n && window.i18n.lang) ? window.i18n.lang() : "en";
    if (lang === "id")
      return row.detailedRoleId || row.detailedRoleEn || row.detailedRoleMs || "";
    if (lang === "ms")
      return row.detailedRoleMs || row.detailedRoleEn || row.detailedRoleId || "";
    return row.detailedRoleEn || row.detailedRoleId || row.detailedRoleMs || "";
  }
  var EDU_LOGO_RE = /^\[\s*(https?:\/\/[^\]\s]+)\s*\]\s*(.*)$/i;
  function parseEduCell(raw) {
    if (!raw)
      return [];
    return raw.split(";").map(function (s) { return s.trim(); }).filter(Boolean).map(function (part) {
      var m = EDU_LOGO_RE.exec(part);
      return m ? { logo: m[1], text: m[2].trim() } : { logo: null, text: part };
    });
  }
  function currentEduTiers(row) {
    var lang = (window.i18n && window.i18n.lang) ? window.i18n.lang() : "en";
    var order = lang === "id" ? ["Id", "En", "Ms"] : lang === "ms" ? ["Ms", "En", "Id"] : ["En", "Id", "Ms"];
    for (var i = 0; i < order.length; i++) {
      var raw = row["edu" + order[i]];
      if (raw)
        return parseEduCell(raw);
    }
    return [];
  }
  function secondaryLine(row) {
    var parts = [];
    if (row.nickname)
      parts.push(row.nickname);
    var role = currentRole(row);
    if (role)
      parts.push(role);
    var loc = currentLocation(row);
    if (!parts.length && loc)
      parts.push(loc);
    return parts.join(" · ");
  }
  function photoNode(row) {
    return row.__photoDataUrl
      ? el("img", { class: "contributor-photo", src: row.__photoDataUrl, alt: "", loading: "lazy" })
      : el("div", { class: "contributor-photo contributor-photo--initials", "aria-hidden": "true", text: initials(row.fullName) });
  }
  /** Name, flag, and "New" for who just joined. */
  function nameLine(row) {
    var line = [el("span", { class: "contributor-name", text: row.fullName })];
    if (row.flag)
      line.push(el("span", { class: "contributor-flag", text: row.flag }));
    if (isNewBadge(row))
      line.push(el("span", { class: "contributor-new", text: t("index.contrib.badge.new", "New") }));
    return el("div", { class: "contributor-line" }, line);
  }
  function contributorRow(row) {
    var body = [nameLine(row)];
    var second = secondaryLine(row);
    if (second)
      body.push(el("div", { class: "contributor-row__more", text: second }));
    return el("div", { class: "contributor-row" }, [photoNode(row), el("div", { class: "contributor-row__body" }, body)]);
  }
  function moreRow(count) {
    return el("div", { class: "contributor-row contributor-row--more" }, [
      el("span", { text: "+" + count + " " + t("index.contrib.more", "more") })
    ]);
  }
  function detailedRoleTiers(row) {
    return currentDetailedRole(row).split(";").map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function skillList(row) {
    return (row.skills || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function safeHttpUrl(raw) {
    if (!raw)
      return "";
    var v = String(raw).trim();
    try {
      var u = new URL(v, "https://invalid.example/");
      if ((u.protocol === "http:" || u.protocol === "https:") && /^https?:\/\//i.test(v))
        return u.href;
    } catch (e) { }
    return "";
  }
  function aboutLinkList(row) {
    return [
      { key: "web", label: t("about.contrib.link.web", "Website") },
      { key: "github", label: "GitHub" },
      { key: "twitter", label: "Twitter/X" },
      { key: "instagram", label: "Instagram" }
    ].filter(function (link) { return safeHttpUrl(row[link.key]); }).map(function (link) {
      return el("a", { class: "btn btn--sm", href: safeHttpUrl(row[link.key]), target: "_blank", rel: "noopener noreferrer", text: link.label });
    });
  }
  /** A line of the card with an icon in front, or the logo of a school. */
  function fact(iconName, text, logo) {
    var icon = window.mskIcon(iconName);
    if (logo) {
      var image = el("img", { src: logo, alt: "", loading: "lazy" });
      image.addEventListener("error", function () { image.replaceWith(window.mskIcon(iconName)); });
      icon = image;
    }
    return el("li", null, [icon, el("span", { text: text })]);
  }
  function aboutContributorCard(row, showQuote) {
    var role = [row.nickname, currentRole(row)].filter(Boolean).join(" · ");
    var identity = [nameLine(row)];
    if (role)
      identity.push(el("p", { class: "contributor-card__role", text: role }));
    var card = [el("div", { class: "contributor-card__head" }, [photoNode(row), el("div", null, identity)])];
    if (currentBio(row))
      card.push(el("p", { class: "contributor-card__bio", text: currentBio(row) }));
    var facts = detailedRoleTiers(row).map(function (tier) { return fact("briefcase", tier); })
      .concat(currentEduTiers(row).map(function (school) { return fact("learn", school.text, school.logo); }));
    if (currentLocation(row))
      facts.push(fact("pin", currentLocation(row)));
    if (facts.length)
      card.push(el("ul", { class: "contributor-card__facts" }, facts));
    var skills = skillList(row);
    if (skills.length)
      card.push(el("div", { class: "contributor-card__row" }, skills.map(function (skill) { return el("span", { class: "topic-tag", text: skill }); })));
    if (showQuote && currentQuote(row))
      card.push(el("blockquote", { class: "contributor-card__quote", text: "\u201C" + currentQuote(row) + "\u201D" }));
    var links = aboutLinkList(row);
    if (links.length)
      card.push(el("div", { class: "contributor-card__row" }, links));
    return el("article", { class: "contributor-card" }, card);
  }
  /** Shows the section with a card per person, or hides it when there is nobody to show. */
  function renderAboutSection(sectionId, listId, rows, showQuote) {
    var section = document.getElementById(sectionId);
    if (!section)
      return;
    section.hidden = !rows.length;
    var list = document.getElementById(listId);
    list.textContent = "";
    rows.forEach(function (row) { list.appendChild(aboutContributorCard(row, showQuote)); });
  }
  function renderAbout(rows) {
    var section = document.getElementById("contributorsAboutSection");
    if (!section)
      return;
    renderAboutSection("contributorsCurrentSection", "contributorsCurrentList", buildIndexList(rows));
    var buckets = buildAboutBuckets(rows);
    renderAboutSection("emeritusSection", "emeritusList", buckets.emeritus, true);
    renderAboutSection("hiatusSection", "hiatusList", buckets.onHiatus);
    renderAboutSection("alumniSection", "alumniList", buckets.alumni);
    section.hidden = !(buckets.emeritus.length || buckets.onHiatus.length || buckets.alumni.length);
  }
  function buildTestimonialList(rows) {
    return rows.filter(function (r) {
      return normStatus(r.status) !== "inactive" && !!currentQuote(r);
    });
  }
  function testimonialCard(row) {
    var quoteText = currentQuote(row);
    var captionParts = [];
    var role = currentRole(row);
    if (role)
      captionParts.push(role);
    var loc = currentLocation(row);
    if (loc)
      captionParts.push(loc);
    var captionText = captionParts.join(" · ") || row.nickname || "";
    var content = [
      el("p", { class: "testimonial-card__name", text: row.fullName || "" }),
      el("p", { class: "testimonial-card__quote", text: quoteText })
    ];
    if (captionText)
      content.push(el("p", { class: "testimonial-card__caption", text: captionText }));
    return el("div", { class: "testimonial-card" }, [
      el("div", { class: "testimonial-card__content" }, content)
    ]);
  }
  function stopTestimonialRotation() {
    if (testimonialTimer) {
      clearInterval(testimonialTimer);
      testimonialTimer = null;
    }
  }
  function showTestimonial(wrap, index) {
    var cards = wrap.children;
    for (var i = 0; i < cards.length; i++)
      cards[i].classList.toggle("testimonial-card--active", i === index);
    testimonialIndex = index;
  }
  function startTestimonialRotation(wrap, count) {
    stopTestimonialRotation();
    if (count < 2)
      return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    testimonialTimer = setInterval(function () {
      if (testimonialPaused || document.hidden)
        return;
      showTestimonial(wrap, (testimonialIndex + 1) % count);
    }, TESTIMONIAL_INTERVAL_MS);
  }
  function bindTestimonialPause(wrap) {
    if (wrap.getAttribute("data-pause-bound"))
      return;
    wrap.setAttribute("data-pause-bound", "1");
    function pause() { testimonialPaused = true; }
    function resume() { testimonialPaused = false; }
    wrap.addEventListener("mouseenter", pause);
    wrap.addEventListener("mouseleave", resume);
    wrap.addEventListener("focusin", pause);
    wrap.addEventListener("focusout", resume);
    wrap.addEventListener("touchstart", pause, { passive: true });
    wrap.addEventListener("touchend", resume, { passive: true });
    wrap.addEventListener("touchcancel", resume, { passive: true });
  }
  function renderTestimonials(rows) {
    var section = document.getElementById("testimonialSection");
    var wrap = document.getElementById("testimonialCarousel");
    if (!section || !wrap)
      return;
    var list = buildTestimonialList(rows);
    window.MSKTestimonials = list;
    stopTestimonialRotation();
    if (!list.length) {
      section.hidden = true;
      wrap.innerHTML = "";
      testimonialIndex = 0;
      return;
    }
    section.hidden = false;
    if (testimonialIndex >= list.length)
      testimonialIndex = 0;
    wrap.innerHTML = "";
    list.forEach(function (row) { wrap.appendChild(testimonialCard(row)); });
    showTestimonial(wrap, testimonialIndex);
    bindTestimonialPause(wrap);
    startTestimonialRotation(wrap, list.length);
  }
  function render(rows) {
    var section = document.getElementById("contributorsSection");
    var wrap = document.getElementById("contributorGrid");
    if (!wrap || !section)
      return;
    var list = buildIndexList(rows);
    if (!list.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    wrap.className = "contributor-list";
    wrap.innerHTML = "";
    var shown = list.slice(0, INDEX_LIMIT);
    shown.forEach(function (row) { wrap.appendChild(contributorRow(row)); });
    if (list.length > INDEX_LIMIT)
      wrap.appendChild(moreRow(list.length - INDEX_LIMIT));
  }
  function loadData() {
    window.mskFetchData()
      .then(function (data) { return loadContributorSheet(data[SHEET_NAME]); })
      .then(function (result) {
      if (!result.ok)
        return;
      window.MSKContributors = { rows: result.rows };
      render(result.rows);
      renderAbout(result.rows);
      renderTestimonials(result.rows);
      document.dispatchEvent(new CustomEvent("contributors:ready", { detail: { rows: result.rows } }));
    })
      .catch(function () { });
  }
  document.addEventListener("DOMContentLoaded", loadData);
  document.addEventListener("i18n:ready", function () {
    if (window.MSKContributors && window.MSKContributors.rows) {
      render(window.MSKContributors.rows);
      renderAbout(window.MSKContributors.rows);
      renderTestimonials(window.MSKContributors.rows);
    }
  });
})();
