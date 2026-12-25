(function () {
  var SHEETS = ["Indonesian & Malay"];
  var COL_WORD_ID = "Indonesian";
  var COL_WORD_MS = "Malay";
  var COL_LANG = "lang";
  var COL_STROKE = "Stroke";
  var COL_BRIEF = "msk-brief";
  var COL_KEY_ID = "key-id";
  var COL_KEY_MS = "key-ms";
  var COL_FOREIGN = "Foreign";
  var IMG_COLS = [COL_STROKE, COL_BRIEF, COL_KEY_ID, COL_KEY_MS];
  var RTL_OR_NONITALIC_LANGS = ["ar", "he", "fa", "ur"];
  var CANONICAL_COLUMNS = [
    { key: COL_WORD_ID, test: /^indonesian$/i },
    { key: COL_WORD_MS, test: /^malay$/i },
    { key: COL_LANG, test: /^lang$/i },
    { key: COL_STROKE, test: /^stroke$/i },
    { key: COL_BRIEF, test: /^msk-?brief$/i },
    { key: COL_KEY_ID, test: /^key-?id$/i },
    { key: COL_KEY_MS, test: /^key-?ms$/i },
    { key: COL_FOREIGN, test: /^foreign$/i },
    { key: "en-Topic", test: /^en-?topic$/i },
    { key: "id-Topic", test: /^id-?topic$/i },
    { key: "my-Topic", test: /^my-?topic$/i },
    { key: "Info-en", test: /^info-?en$/i },
    { key: "Info-id", test: /^info-?id$/i },
    { key: "Info-ms", test: /^info-?ms$/i }
  ];
  function normalizeHeader(h) {
    return (h || "")
      .replace(/^\uFEFF/, "")
      .replace(/\u00A0/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  }
  function canonicalHeader(h) {
    var n = normalizeHeader(h);
    if (!n)
      return null;
    if (/^dup/i.test(n))
      return null;
    for (var i = 0; i < CANONICAL_COLUMNS.length; i++) {
      if (CANONICAL_COLUMNS[i].test.test(n))
        return CANONICAL_COLUMNS[i].key;
    }
    return n;
  }
  function pickForFilter(r, filter, idCol, msCol) {
    var idVal = (r[idCol] || "").trim();
    var msVal = (r[msCol] || "").trim();
    if (filter === "id")
      return { text: idVal || msVal, imgCol: idVal ? idCol : msCol };
    if (filter === "ms")
      return { text: msVal || idVal, imgCol: msVal ? msCol : idCol };
    if (idVal && msVal && idVal !== msVal)
      return { text: idVal + "/" + msVal, imgCol: idCol };
    return { text: idVal || msVal, imgCol: idVal ? idCol : msCol };
  }
  function foreignLangCode(r) {
    var tag = (r[COL_LANG] || "").trim();
    if (!tag)
      return null;
    var codes = tag.toLowerCase().split(/[;,]/).map(function (s) { return s.trim(); });
    for (var i = 0; i < codes.length; i++) {
      if (codes[i] && codes[i] !== "id" && codes[i] !== "ms")
        return codes[i];
    }
    return null;
  }
  function foreignInfo(r) {
    var val = (r[COL_FOREIGN] || "").trim();
    if (!val)
      return null;
    var code = foreignLangCode(r) || "en";
    return { code: code, val: val };
  }
  function isForeignOnlyRow(r) {
    return !(r[COL_WORD_ID] || "").trim() && !(r[COL_WORD_MS] || "").trim() && !!foreignInfo(r);
  }
  function foreignLine(code, val) {
    var isItalic = RTL_OR_NONITALIC_LANGS.indexOf(code) === -1;
    var textNode = isItalic ? el("i", { text: val }) : el("span", { text: val, dir: "rtl" });
    return el("div", { class: "word-line" }, [
      el("span", { class: "lang-badge lang-badge-foreign", text: code.toUpperCase() }),
      textNode
    ]);
  }
  function matchesLangFilter(r, filter) {
    if (filter === "all")
      return true;
    if (filter === "foreign")
      return !!foreignInfo(r);
    var tag = (r[COL_LANG] || "").trim();
    if (!tag)
      return true;
    var codes = tag.toLowerCase().split(/[;,]/).map(function (s) { return s.trim(); });
    return codes.indexOf(filter) !== -1;
  }
  var INFO_COLS = { en: "Info-en", id: "Info-id", ms: "Info-ms" };
  // Divides by 2, 3, 4 and 5, so a full page has no half-empty row at the end.
  var PAGE_SIZE = 60;
  /** The parts of a card that practice mode can cover, with the sheet columns behind them. */
  var PARTS = {
    word: [COL_WORD_ID, COL_WORD_MS, COL_FOREIGN],
    stroke: [COL_STROKE],
    brief: [COL_BRIEF],
    keyboard: [COL_KEY_ID, COL_KEY_MS]
  };
  /** The fields in the filter panel. */
  var FIELDS = [
    { name: "word", input: "dictSearchWord", label: "dict.search.word.label", fallback: "Word" },
    { name: "topic", input: "dictSearchTopic", label: "dict.search.topic.label", fallback: "Topic" },
    { name: "brief", input: "dictSearchBrief", label: "dict.th.briefform", fallback: "Brief-form" },
    { name: "keyboard", input: "dictSearchKeyboard", label: "dict.th.keyboard", fallback: "Keyboard" },
    { name: "notes", input: "dictSearchNotes", label: "dict.th.information", fallback: "Notes" }
  ];
  var state = {
    loading: true, failed: "", rows: [], topic: "", homeTopics: [], page: 1, langFilter: "all",
    showForeign: false,
    // Practice mode starts with the choices ("on"); the words follow once it has "started".
    quiz: { on: false, started: false, display: "blur", cols: {} },
    shuffle: { active: false, seed: 1 }
  };
  function byId(id) { return document.getElementById(id); }
  function mulberry32(seed) {
    return function () {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function seededShuffle(arr, seed) {
    var a = arr.slice();
    var rand = mulberry32(seed);
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
    return a;
  }
  function isPhraseVal(v) {
    return /\s/.test((v || "").trim());
  }
  function wordFieldNode(r, filter) {
    var pick = pickForFilter(r, filter, COL_WORD_ID, COL_WORD_MS);
    var foreign = state.showForeign ? foreignInfo(r) : null;
    var lines = null;
    if (filter === "all") {
      var idVal = (r[COL_WORD_ID] || "").trim();
      var msVal = (r[COL_WORD_MS] || "").trim();
      if (idVal && msVal && idVal !== msVal && (isPhraseVal(idVal) || isPhraseVal(msVal))) {
        lines = [langLine("ID", el("span", { text: idVal })), langLine("MS", el("span", { text: msVal }))];
      }
    }
    if (!foreign && !lines)
      return el("span", { text: pick.text });
    if (!lines)
      lines = pick.text ? [el("div", { text: pick.text })] : [];
    if (foreign)
      lines.push(foreignLine(foreign.code, foreign.val));
    return el("div", null, lines);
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
  function isImageUrl(val) {
    return /^https?:\/\//i.test(val) && /\.(png|jpe?g|svg|gif|webp)(\?.*)?$/i.test(val);
  }
  function imgKey(colName) { return "__img__" + colName; }
  function filled(r, col) {
    return !!((r[col] || "").trim() || r[imgKey(col)]);
  }
  /** What a cell of the sheet holds: a picture, a link to one, or text. */
  function glyphNode(r, col, altText) {
    var val = (r[col] || "").trim();
    var src = r[imgKey(col)] || (isImageUrl(val) ? val : "");
    return src ? el("img", { src: src, alt: altText, loading: "lazy" }) : el("span", { text: val });
  }
  function langLine(langTag, node) {
    return el("div", { class: "word-line" }, [
      el("span", { class: "lang-badge lang-badge-" + langTag.toLowerCase(), text: langTag }),
      node
    ]);
  }
  /** The keys for the chosen language, or for both languages when they differ. */
  function keyboardNodes(r, filter, altText) {
    var cols = (filter === "ms" ? [COL_KEY_MS, COL_KEY_ID] : [COL_KEY_ID, COL_KEY_MS]).filter(function (col) { return filled(r, col); });
    if (filter === "all" && cols.length === 2 && r[COL_KEY_ID] !== r[COL_KEY_MS])
      return [langLine("ID", glyphNode(r, COL_KEY_ID, altText)), langLine("MS", glyphNode(r, COL_KEY_MS, altText))];
    return cols.slice(0, 1).map(function (col) { return glyphNode(r, col, altText); });
  }
  function topicTags(r) {
    return el("div", { class: "word-card-topics", "data-col": "topic" }, rowTopicTriples(r).map(function (triple) {
      var tag = el("button", { type: "button", class: "topic-tag", text: window.MskTopics.text(triple) });
      tag.addEventListener("click", function () {
        setTopic(topicKeyFor(triple));
        // The clicked tag is gone; go to where the topic can be changed again.
        byId("dictTools").scrollIntoView({ behavior: "smooth", block: "start" });
        byId("topicChips").querySelector(".active").focus({ preventScroll: true });
      });
      return tag;
    }));
  }
  /** Word, topics, and the ways to write it that the sheet has. */
  function wordCard(r, infoCol, filter) {
    var altText = pickForFilter(r, filter, COL_WORD_ID, COL_WORD_MS).text || (r[COL_FOREIGN] || "").trim();
    var children = [el("div", { class: "word-card-head" }, [
      quizCell("word", el("div", { class: "word-card-word" }, [wordFieldNode(r, filter)])),
      topicTags(r)
    ])];
    var forms = [
      { part: "stroke", label: t("dict.th.stroke", "Stroke"), nodes: filled(r, COL_STROKE) ? [glyphNode(r, COL_STROKE, altText)] : [] },
      { part: "brief", label: t("dict.th.briefform", "Brief-form"), nodes: filled(r, COL_BRIEF) ? [glyphNode(r, COL_BRIEF, altText)] : [] },
      { part: "keyboard", label: t("dict.th.keyboard", "Keyboard"), nodes: keyboardNodes(r, filter, altText) }
    ].filter(function (form) { return form.nodes.length; });
    if (forms.length) {
      children.push(el("dl", { class: "word-card-forms" }, forms.map(function (form) {
        return el("div", { "data-col": form.part }, [
          el("dt", { text: form.label }),
          quizCell(form.part, el("dd", null, form.nodes))
        ]);
      })));
    }
    var notes = (r[infoCol] || "").trim();
    if (notes)
      children.push(el("p", { class: "word-card-notes", "data-col": "notes", text: notes }));
    return el("article", { class: "word-card" }, children);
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
      if (!obj[COL_WORD_ID] && !obj[COL_WORD_MS] && !obj[COL_FOREIGN])
        return;
      obj.__srcRow = i + 1;
      rows.push(obj);
    });
    return { headers: headers, rows: rows };
  }
  function loadOneSheet(sd, sheetName) {
    if (!sd)
      return Promise.resolve({ ok: false, sheetName: sheetName, rows: [] });
    var parsed = rowsFromSheetJson(sd.values);
    return Promise.resolve(sd.images || {}).then(function (imgMap) {
      parsed.rows.forEach(function (rowObj) {
        var absRow = rowObj.__srcRow;
        IMG_COLS.forEach(function (colName) {
          var colIdx = parsed.headers.indexOf(colName);
          if (colIdx === -1)
            return;
          var found = imgMap[absRow + "_" + colIdx];
          if (found)
            rowObj[imgKey(colName)] = found;
        });
        delete rowObj.__srcRow;
      });
      return { ok: true, sheetName: sheetName, rows: parsed.rows };
    });
  }
  /** Fills wrap with a button per choice. The keyboard focus stays on the chosen one. */
  function renderChoices(wrap, choices, current, choose) {
    var hadFocus = wrap.contains(document.activeElement);
    wrap.textContent = "";
    choices.forEach(function (choice) {
      var active = choice.value === current;
      var chip = el("button", { type: "button", class: "topic-chip" + (active ? " active" : ""), "aria-pressed": String(active), text: choice.label });
      if (choice.icon) {
        chip.prepend(window.mskIcon(choice.icon));
        chip.style.setProperty("--chip-color", choice.color);
      }
      chip.addEventListener("click", function () { choose(choice.value); });
      wrap.appendChild(chip);
      if (active && hadFocus)
        chip.focus({ preventScroll: true });
    });
  }
  function renderTopicChips() {
    var wrap = byId("topicChips");
    var topics = uniqueTopics();
    // A link can ask for a topic that no word has yet.
    if (state.topic && !topics.some(function (topic) { return topic.key === state.topic; }))
      topics.push({ key: state.topic, label: topicLabel(state.topic) });
    wrap.hidden = !topics.length;
    renderChoices(wrap, [{ value: "", label: t("dict.chip.all", "All") }].concat(topics.map(function (topic) {
      // The icon and colour of its tile on the home page, if it has one there.
      var home = homeTopic(topic.key);
      return { value: topic.key, label: topic.label, icon: home ? home.icon : "dictionary", color: home ? window.MskTopics.color(home) : "var(--accent)" };
    })), state.topic, setTopic);
    // On phones the chips are one row that scrolls sideways.
    var active = wrap.querySelector(".active");
    wrap.scrollLeft = active.offsetLeft - (wrap.clientWidth - active.offsetWidth) / 2;
  }
  function setParam(name, value) {
    var url = new URL(location.href);
    if (value)
      url.searchParams.set(name, value);
    else
      url.searchParams.delete(name);
    history.replaceState(null, "", url);
  }
  function setTopic(topic) {
    state.topic = topic;
    state.page = 1;
    setParam("topic", topic);
    renderTopicChips();
    render();
  }
  var LANG_FILTERS = [
    { value: "all", label: "dict.filter.all", fallback: "All" },
    { value: "id", label: "dict.filter.id", fallback: "Indonesian" },
    { value: "ms", label: "dict.filter.ms", fallback: "Malay" },
    { value: "foreign", label: "dict.filter.foreign", fallback: "Foreign" }
  ];
  function renderLangFilterChips() {
    renderChoices(byId("langFilterChips"), LANG_FILTERS.filter(function (f) {
      return f.value !== "foreign" || state.showForeign;
    }).map(function (f) {
      return { value: f.value, label: t(f.label, f.fallback) };
    }), state.langFilter, setLangFilter);
  }
  function showForeign(show) {
    state.showForeign = show;
    byId("dictShowForeignToggle").checked = show;
  }
  function setLangFilter(filter) {
    state.langFilter = filter;
    if (filter === "foreign")
      showForeign(true);
    state.page = 1;
    setParam("words", filter === "all" ? "" : filter);
    renderLangFilterChips();
    render();
  }
  function clearFilters() {
    FIELDS.forEach(function (field) { byId(field.input).value = ""; });
    showForeign(false);
    setLangFilter("all");
  }
  function showAllWords() {
    byId("dictSearchSimple").value = "";
    clearFilters();
    setTopic("");
  }
  function setPage(page) {
    state.page = page;
    render();
    byId("dictSummary").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  var TOPIC_LANG_COLS = ["en-Topic", "id-Topic", "my-Topic"];
  function rowTopicTriples(r) {
    return window.MskTopics.split(r["en-Topic"], r["id-Topic"], r["my-Topic"]);
  }
  function topicKeyFor(triple) {
    return (triple.en || triple.id || triple.ms || "").trim();
  }
  function rowTopicKeys(r) {
    return rowTopicTriples(r).map(topicKeyFor).filter(Boolean);
  }
  function topicRegistry() {
    var map = {};
    state.rows.forEach(function (r) {
      rowTopicTriples(r).forEach(function (triple) {
        var key = topicKeyFor(triple);
        if (!key)
          return;
        if (!map[key])
          map[key] = { en: "", id: "", ms: "" };
        if (triple.en)
          map[key].en = triple.en;
        if (triple.id)
          map[key].id = triple.id;
        if (triple.ms)
          map[key].ms = triple.ms;
      });
    });
    return map;
  }
  /** The topic as the sheet spells it. A link may use any of its three names, in any letter case. */
  function findTopic(name) {
    var wanted = window.MskTopics.fold(name);
    var registry = topicRegistry();
    return Object.keys(registry).filter(function (key) {
      return [key, registry[key].id, registry[key].ms].some(function (other) { return window.MskTopics.fold(other) === wanted; });
    })[0] || name.trim();
  }
  function hasTopic(r, topic) {
    var wanted = window.MskTopics.fold(topic);
    return rowTopicKeys(r).some(function (key) { return window.MskTopics.fold(key) === wanted; });
  }
  /** The tile on the home page for a topic of the sheet, if it has one. */
  function homeTopic(key) {
    return state.homeTopics.filter(function (topic) { return window.MskTopics.fold(topic.title.en) === window.MskTopics.fold(key); })[0];
  }
  function topicLabel(key) {
    // Nothing in the sheet may have this topic yet, but the home page can know its name.
    var home = homeTopic(key);
    var names = topicRegistry()[key] || (home && home.title);
    return names ? window.MskTopics.text(names) : key;
  }
  function uniqueTopics() {
    var registry = topicRegistry();
    var list = Object.keys(registry).map(function (key) {
      return { key: key, label: window.MskTopics.text(registry[key]) };
    });
    list.sort(function (a, b) { return a.label.localeCompare(b.label); });
    return list;
  }
  function readSearch() {
    var search = { simple: byId("dictSearchSimple").value.trim() };
    FIELDS.forEach(function (field) { search[field.name] = byId(field.input).value.trim(); });
    return search;
  }
  function contains(text, part) {
    return (text || "").toLowerCase().indexOf(part.toLowerCase()) !== -1;
  }
  function rowMatchesSearch(r, infoCol, search, filter) {
    var word = pickForFilter(r, filter, COL_WORD_ID, COL_WORD_MS).text;
    var keys = pickForFilter(r, filter, COL_KEY_ID, COL_KEY_MS).text;
    var foreign = state.showForeign ? r[COL_FOREIGN] : "";
    var topics = TOPIC_LANG_COLS.map(function (col) { return r[col]; }).join(" \u2022 ");
    return (contains(word, search.simple) || contains(foreign, search.simple) || contains(r[infoCol], search.simple)) &&
      (contains(word, search.word) || contains(foreign, search.word)) &&
      contains(topics, search.topic) &&
      contains(r[COL_BRIEF], search.brief) &&
      contains(keys, search.keyboard) &&
      contains(r[infoCol], search.notes);
  }
  /** Practising a word takes something to guess and something to guess it from. */
  function canPractise(r) {
    var parts = Object.keys(PARTS).filter(function (part) { return PARTS[part].some(function (col) { return filled(r, col); }); });
    var toGuess = parts.filter(function (part) { return state.quiz.cols[part]; });
    return toGuess.length > 0 && toGuess.length < parts.length;
  }
  /** In practice mode, puts a cover over a part of the card that is to be guessed. */
  function quizCell(part, cell) {
    cell.setAttribute("data-col", part);
    if (state.quiz.on && state.quiz.display === "blur" && state.quiz.cols[part]) {
      var cover = el("div", { class: "quiz-cover", role: "button", tabindex: "0" }, [el("div", { class: "quiz-answer" }, Array.from(cell.childNodes))]);
      reveal(cover, false);
      cell.appendChild(cover);
    }
    return cell;
  }
  function reveal(cover, shown) {
    cover.classList.toggle("revealed", shown);
    if (shown)
      cover.removeAttribute("aria-label");
    else
      cover.setAttribute("aria-label", t("dict.quiz.reveal.hint", "Tap to reveal"));
  }
  /** The filters of the panel that are in use, in words. */
  function filterNames(search) {
    var names = LANG_FILTERS.filter(function (f) { return f.value !== "all" && f.value === state.langFilter; })
      .map(function (f) { return t(f.label, f.fallback); });
    return names.concat(FIELDS.filter(function (field) { return search[field.name]; }).map(function (field) {
      return t(field.label, field.fallback) + " “" + search[field.name] + "”";
    }));
  }
  function emptyNode() {
    var unknown = state.topic && !state.rows.some(function (r) { return hasTopic(r, state.topic); });
    var text = unknown ? t("dict.topic.empty", "No words on “{topic}” yet.").replace("{topic}", topicLabel(state.topic))
      : t("dict.empty", "No matching words.");
    var showAll = el("button", { type: "button", class: "btn", text: t("dict.topic.clear", "Show all words") });
    showAll.addEventListener("click", showAllWords);
    return el("div", { class: "article-empty" }, [el("p", { text: text }), showAll]);
  }
  function showStatus(text, isError) {
    var status = byId("dictStatus");
    status.classList.toggle("error", isError);
    status.textContent = text;
  }
  /** Brings the words, the status line and the buttons in line with the state and the fields. */
  function render() {
    if (state.loading)
      return showStatus(t("dict.status.loading", "Loading data..."), false);
    if (state.failed)
      return showStatus(t("dict.status.fetcherror", "Failed to load data.") + " (" + state.failed + ")", true);
    var infoCol = INFO_COLS[window.i18n.lang()];
    var filter = state.langFilter;
    var search = readSearch();
    var quiz = state.quiz;
    var found = state.rows.filter(function (r) {
      return (!state.topic || hasTopic(r, state.topic)) &&
        matchesLangFilter(r, filter) &&
        (state.showForeign || !isForeignOnlyRow(r)) &&
        (!quiz.on || canPractise(r)) &&
        rowMatchesSearch(r, infoCol, search, filter);
    });
    var totalPages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
    state.page = Math.min(state.page, totalPages);
    var start = (state.page - 1) * PAGE_SIZE;
    var pageRows = found.slice(start, start + PAGE_SIZE);
    if (state.shuffle.active)
      pageRows = seededShuffle(pageRows, state.shuffle.seed * 1000003 + state.page);
    var body = byId("dictBody");
    body.textContent = "";
    pageRows.forEach(function (r) { body.appendChild(wordCard(r, infoCol, filter)); });
    if (!found.length)
      body.appendChild(emptyNode());
    window.mskPagination(byId("dictPagination"), state.page, totalPages, setPage);

    var choosing = quiz.on && !quiz.started;
    var names = filterNames(search);
    var range = found.length > PAGE_SIZE && !choosing ? (start + 1) + "–" + (start + pageRows.length) + " " + t("dict.status.from", "of") + " " : "";
    showStatus([range + found.length + " " + t("dict.status.entries", "entries")].concat(names).join(" · "), false);
    byId("dictFilterCount").textContent = names.length;
    byId("dictFilterCount").hidden = !names.length;
    byId("dictFilterReset").hidden = !names.length && !state.showForeign;

    byId("dictQuizPanel").hidden = !choosing;
    byId("dictQuizStart").disabled = !found.length;
    byId("dictQuizTools").hidden = !quiz.started;
    byId("dictQuizRevealAll").hidden = quiz.display !== "blur";
    byId("dictShuffleReroll").hidden = !state.shuffle.active || choosing;
    var cards = byId("dictCards");
    cards.hidden = choosing;
    cards.classList.toggle("quiz-active", quiz.on);
    Object.keys(PARTS).forEach(function (part) {
      cards.classList.toggle("quiz-hide-" + part, quiz.on && quiz.display === "hide" && quiz.cols[part]);
    });
  }
  function loadData() {
    window.mskFetchData().then(function (data) {
      return Promise.all(SHEETS.map(function (name) { return loadOneSheet(data[name], name); }));
    }).then(function (results) {
      var missing = results.filter(function (r) { return !r.ok; }).map(function (r) { return r.sheetName; });
      state.failed = missing.join(", ");
      state.rows = [].concat.apply([], results.map(function (r) { return r.rows; }));
      var params = new URLSearchParams(location.search);
      state.topic = findTopic(params.get("topic") || "");
      if (["id", "ms", "foreign"].indexOf(params.get("words")) !== -1)
        state.langFilter = params.get("words");
      if (state.langFilter === "foreign")
        showForeign(true);
    }).catch(function (err) {
      state.failed = err.message;
    }).then(function () {
      state.loading = false;
      renderAll();
    });
  }
  function renderAll() {
    if (!state.loading && !state.failed) {
      renderTopicChips();
      renderLangFilterChips();
    }
    render();
  }
  document.addEventListener("DOMContentLoaded", function () {
    // search.html links here with ?q= so the word does not have to be typed again.
    var query = new URLSearchParams(location.search).get("q");
    if (query)
      byId("dictSearchSimple").value = query;
    window.MskTopics.load().then(function (topics) {
      state.homeTopics = topics;
      renderAll();
    }).catch(function () { });

    ["dictSearchSimple"].concat(FIELDS.map(function (field) { return field.input; })).forEach(function (id) {
      byId(id).addEventListener("input", function () {
        state.page = 1;
        render();
      });
    });
    function openFilters(open) {
      byId("dictFilterPanel").hidden = !open;
      byId("dictFilterToggle").setAttribute("aria-expanded", String(open));
    }
    byId("dictFilterToggle").addEventListener("click", function () {
      openFilters(byId("dictFilterPanel").hidden);
    });
    byId("dictFilterReset").addEventListener("click", clearFilters);
    byId("dictShowForeignToggle").addEventListener("change", function () {
      state.showForeign = this.checked;
      if (!state.showForeign && state.langFilter === "foreign")
        setLangFilter("all");
      else
        renderAll();
    });

    byId("dictQuizToggle").addEventListener("change", function () {
      state.quiz.on = this.checked;
      state.quiz.started = false;
      state.page = 1;
      if (state.quiz.on)
        openFilters(false);
      render();
    });
    document.querySelectorAll("input[name='dictQuizDisplay']").forEach(function (radio) {
      radio.addEventListener("change", function () {
        state.quiz.display = radio.value;
        render();
      });
    });
    Object.keys(PARTS).forEach(function (part) {
      var box = byId("dictQuizCol_" + part);
      state.quiz.cols[part] = box.checked;
      box.addEventListener("change", function () {
        state.quiz.cols[part] = box.checked;
        render();
      });
    });
    byId("dictQuizStart").addEventListener("click", function () {
      state.quiz.started = true;
      render();
    });
    byId("dictQuizEdit").addEventListener("click", function () {
      state.quiz.started = false;
      render();
    });
    byId("dictQuizRevealAll").addEventListener("click", function () {
      document.querySelectorAll("#dictBody .quiz-cover").forEach(function (cover) { reveal(cover, true); });
    });
    function toggleAnswer(ev) {
      var cover = ev.target.closest(".quiz-cover");
      if (!cover || (ev.type === "keydown" && ev.key !== "Enter" && ev.key !== " "))
        return;
      ev.preventDefault();
      reveal(cover, !cover.classList.contains("revealed"));
    }
    byId("dictBody").addEventListener("click", toggleAnswer);
    byId("dictBody").addEventListener("keydown", toggleAnswer);

    function shuffle() {
      state.shuffle.seed = Date.now() % 1000000;
      render();
    }
    byId("dictShuffleToggle").addEventListener("change", function () {
      state.shuffle.active = this.checked;
      shuffle();
    });
    byId("dictShuffleReroll").addEventListener("click", shuffle);

    render();
    loadData();
  });
  document.addEventListener("i18n:ready", renderAll);
})();
