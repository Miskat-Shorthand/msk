/**
 * Dictionary topics: the tiles on the home page, and what dict.html, search.html
 * and the topic editor need to know about them.
 *
 * The list is assets/data/topics.json. A tile leads to the words that have its
 * English title in the "en-Topic" column of the dictionary sheet.
 */
window.MskTopics = (function () {
  var FILE = "assets/data/topics.json";
  var loading = null;
  var page = 1;
  var pageSize = 0;
  var watcher = null;

  function load() {
    if (!loading) {
      loading = fetch(FILE, { cache: "no-cache" }).then(function (res) {
        if (!res.ok)
          throw new Error("HTTP " + res.status);
        return res.json();
      });
    }
    return loading;
  }

  /** Form for comparing names: a capital letter or a double space must not break a link. */
  function fold(name) {
    return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
  }

  /**
   * The topics of one word in the sheet. The three columns list them in the
   * same order with ";" in between: "Formal; Basics" and "Formal; Kata Dasar".
   */
  function split(en, id, ms) {
    var lists = [en, id, ms].map(function (cell) {
      return String(cell || "").split(";").map(function (name) { return name.trim(); }).filter(Boolean);
    });
    var longest = lists.reduce(function (a, b) { return b.length > a.length ? b : a; });
    return longest.map(function (_, i) {
      return { en: lists[0][i] || "", id: lists[1][i] || "", ms: lists[2][i] || "" };
    });
  }

  /** A title or description in the current language, or else in another one. */
  function text(values) {
    var lang = window.i18n.lang();
    return values[lang] || values.en || values.id || values.ms || "";
  }

  /** The colour of a topic, for use in CSS. */
  function color(topic) {
    return topic.color.charAt(0) === "#" ? topic.color : "var(--" + topic.color + ")";
  }

  function add(parent, tag, className, content) {
    var node = document.createElement(tag);
    if (className)
      node.className = className;
    node.append(content || "");
    parent.append(node);
    return node;
  }

  /** Fills node (a link or a button) with the icon, the title and the description of a topic. */
  function fill(node, topic) {
    node.className = "topic-tile";
    node.style.setProperty("--topic-color", color(topic));
    node.textContent = "";
    add(node, "span", "tint-icon", window.mskIcon(topic.icon));
    var words = add(node, "span", "topic-tile__text");
    add(words, "span", "topic-tile__title", text(topic.title));
    if (text(topic.desc))
      add(words, "span", "topic-tile__desc", text(topic.desc));
    return node;
  }

  // ------------------------------------------------------------- home page

  /** 16 tiles where they stand in rows of four, 8 where there are fewer next to each other. */
  function fittingPageSize(grid) {
    return getComputedStyle(grid).gridTemplateColumns.split(" ").length >= 4 ? 16 : 8;
  }

  function render(section, topics) {
    var grid = section.querySelector(".topic-grid");
    var size = fittingPageSize(grid);
    // After turning the phone, stay with the topics that were on screen.
    if (pageSize && size !== pageSize)
      page = Math.floor((page - 1) * pageSize / size) + 1;
    pageSize = size;
    grid.textContent = "";
    topics.slice((page - 1) * size, page * size).forEach(function (topic) {
      var tile = document.createElement("a");
      tile.href = "dict.html?topic=" + encodeURIComponent(topic.title.en);
      grid.append(fill(tile, topic));
    });
    window.mskPagination(section.querySelector(".pagination"), page, Math.ceil(topics.length / size), function (next) {
      page = next;
      render(section, topics);
      // On phones the buttons are one screen below the first tile.
      if (section.getBoundingClientRect().top < 0)
        section.scrollIntoView({ behavior: "smooth" });
    });
  }

  document.addEventListener("i18n:ready", function () {
    var section = document.getElementById("topicDirectory");
    if (!section)
      return;
    document.getElementById("topicEdit").hidden = !window.mskEditorSession();
    load().then(function (topics) {
      section.hidden = !topics.length;
      render(section, topics);
      if (watcher || !window.ResizeObserver)
        return;
      watcher = new ResizeObserver(function () {
        if (fittingPageSize(section.querySelector(".topic-grid")) !== pageSize)
          render(section, topics);
      });
      watcher.observe(section);
    }).catch(function (err) {
      console.error("Failed to load the topics:", err);
      section.hidden = true;
    });
  });

  return { load: load, fold: fold, split: split, text: text, color: color, fill: fill };
})();
