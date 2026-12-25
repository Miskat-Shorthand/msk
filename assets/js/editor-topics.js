/**
 * The dictionary topics on the home page (editor.html#topics): add, change,
 * order, remove, publish. Backend: topics and saveTopics in apps-script/Code.gs
 *
 * Which words a topic has is decided in the dictionary sheet, not here. This
 * only reads the sheet to show the number of words and the topics that are
 * still missing on the home page.
 *
 * The argument holds helpers of editor.js.
 */
window.MskEditorTopics = function ({ $, t, el, ask, showError, errorText, noticeBox, request, show }) {
  const { fold, text, fill, split } = window.MskTopics;
  const HASH = "#topics";
  const DRAFT_KEY = "miskat-topics-draft";
  const LANGS = ["en", "id", "ms"];
  /** Symbols of assets/icons.svg that suit a topic. */
  const ICONS = [
    "layers", "trending", "star", "mail", "file", "letters", "hash", "clock", "calendar", "users", "user", "home",
    "coffee", "pin", "globe", "flag", "truck", "monitor", "tool", "briefcase", "money", "cart", "box", "activity",
    "scale", "award", "learn", "dictionary", "feather", "chat", "mic", "question", "smile", "heart", "eye", "music",
    "camera", "cloud", "sun", "moon", "droplet", "zap"
  ];
  /** Colours of style.css. Each has a lighter version for the dark theme. */
  const COLORS = ["accent"].concat(Array.from({ length: 23 }, (_, i) => "accent-" + (i + 2)));

  let topics = [];
  let published = [];      // the list as it is on the site
  let rev = "";            // version of the list these changes started from
  let dictionary = null;   // topics in the sheet: [{ title, words }], null while unknown
  let notice = null;

  // -------------------------------------------------------------------------
  // Unpublished changes survive a closed tab
  // -------------------------------------------------------------------------

  function readDraft() {
    try {
      return JSON.parse(localStorage.getItem(DRAFT_KEY));
    } catch (e) {
      return null;
    }
  }

  function isPublished(list) {
    return JSON.stringify(list) === JSON.stringify(published);
  }

  function setTopics(next) {
    topics = next;
    if (!isPublished(topics)) localStorage.setItem(DRAFT_KEY, JSON.stringify({ rev, topics }));
    else localStorage.removeItem(DRAFT_KEY);
    render();
  }

  // -------------------------------------------------------------------------
  // Dictionary sheet
  // -------------------------------------------------------------------------

  function countWords(data) {
    const [head, ...rows] = data["Indonesian & Malay"].values;
    const column = pattern => head.findIndex(name => pattern.test(String(name).trim()));
    const names = [/^en-?topic$/i, /^id-?topic$/i, /^my-?topic$/i].map(column);
    const wordColumns = [/^indonesian$/i, /^malay$/i, /^foreign$/i].map(column);
    const found = new Map();
    rows.filter(row => wordColumns.some(i => row[i])).forEach(row => {
      split(...names.map(i => row[i])).forEach(title => {
        const key = fold(title.en || title.id || title.ms);
        const topic = found.get(key) || { title, words: 0 };
        topic.words++;
        found.set(key, topic);
      });
    });
    return Array.from(found.values()).sort((a, b) => b.words - a.words);
  }

  /** The topic in the sheet that a tile with this title leads to. */
  function inDictionary(title) {
    const wanted = fold(title.en);
    return dictionary && dictionary.find(topic => LANGS.some(lang => fold(topic.title[lang]) === wanted));
  }

  function wordsText(title) {
    if (!dictionary || !fold(title.en)) return "";
    const topic = inDictionary(title);
    return topic ? t("editor.topics.words", { count: topic.words }) : t("editor.topics.nowords");
  }

  // -------------------------------------------------------------------------
  // List
  // -------------------------------------------------------------------------

  async function open() {
    show("message", t("editor.loading"));
    let failed = null;
    try {
      const data = await request("topics", {});
      published = data.topics;
      rev = data.rev;
    } catch (err) {
      failed = err;
    }
    if (location.hash !== HASH) return; // the reader went somewhere else in the meantime
    const draft = readDraft();
    topics = published;
    notice = null;
    if (failed) {
      published = topics = [];
      const outdated = failed.code === "bad_request" && failed.detail === "unknown action";
      notice = noticeBox(outdated ? t("editor.topics.outdated") : errorText(failed), { label: t("editor.retry"), run: open }, true);
    } else if (draft && isPublished(draft.topics)) {
      localStorage.removeItem(DRAFT_KEY); // it did arrive, only the answer got lost
    } else if (draft) {
      topics = draft.topics;
      rev = draft.rev;
      notice = noticeBox(t("editor.notice.resumed"), { label: t("editor.discard"), run: discard });
    }
    $("edTopicsBody").hidden = !!failed;
    $("edTopicsAdd").disabled = !!failed;
    render();
    show("topics");
    if (failed || dictionary) return;
    try {
      dictionary = countWords(await window.mskFetchData());
      render();
    } catch (err) {
      console.error("Couldn't read the topics of the dictionary:", err);
    }
  }

  function row(topic, index) {
    const name = text(topic.title);
    const words = wordsText(topic.title);
    const edit = fill(el("button", { type: "button", onclick: () => openForm(index, topic) }), topic);
    if (words) edit.querySelector(".topic-tile__text").append(el("span", { class: "ed-topic-words" + (inDictionary(topic.title) ? "" : " is-missing") }, words));
    edit.append(window.mskIcon("pencil"));
    return el("li", { class: "ed-item" }, edit,
      el("button", { type: "button", class: "icon-btn", title: t("editor.topic.remove"), "aria-label": t("editor.topic.remove") + ": " + name, onclick: () => remove(index) }, window.mskIcon("trash")));
  }

  function render() {
    const changed = !isPublished(topics);
    $("edTopicsNotices").replaceChildren(...(notice ? [notice] : []));
    $("edTopicsStatus").textContent = changed ? t("editor.topics.changed") : "";
    $("edTopicsPublish").disabled = !changed;
    $("edTopicsList").replaceChildren(...topics.map(row));
    const used = topics.map(topic => inDictionary(topic.title));
    const missing = (dictionary || []).filter(topic => !used.includes(topic));
    $("edTopicsMore").hidden = !missing.length;
    $("edTopicsMissing").replaceChildren(...missing.map(topic => el("button", {
      type: "button", class: "topic-chip", onclick: () => openForm(-1, newTopic(topic.title))
    }, window.mskIcon("plus"), text(topic.title) + " · " + topic.words)));
  }

  function newTopic(title) {
    const used = topics.map(topic => topic.color);
    return {
      icon: "layers",
      color: COLORS.find(color => !used.includes(color)) || "accent",
      title: { en: "", id: "", ms: "", ...title },
      desc: { en: "", id: "", ms: "" }
    };
  }

  async function remove(index) {
    const answer = await ask({
      title: t("editor.topic.remove"),
      body: [t("editor.topic.remove.confirm", { title: text(topics[index].title) })],
      actions: [{ value: "", label: t("editor.cancel") }, { value: "yes", label: t("editor.topic.remove"), kind: "danger" }]
    });
    if (answer.action === "yes") setTopics(topics.filter((_, i) => i !== index));
  }

  async function discard() {
    localStorage.removeItem(DRAFT_KEY);
    open();
  }

  async function publish(force) {
    $("edTopics").inert = true;
    $("edTopicsStatus").textContent = t("editor.status.publishing");
    try {
      const data = await request("saveTopics", { topics, rev, force: force === true });
      published = data.topics;
      rev = data.rev;
      notice = noticeBox(t("editor.notice.published"), { label: t("editor.topics.view"), href: "index.html#topicDirectory" });
      setTopics(published);
      $("edTopicsStatus").textContent = t("editor.status.published");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      render();
      if (err.code !== "conflict") return showError(err);
      const answer = await ask({
        title: t("editor.conflict.title"),
        body: [t("editor.conflict.body")],
        actions: [{ value: "", label: t("editor.cancel") }, { value: "yes", label: t("editor.conflict.overwrite"), kind: "danger" }]
      });
      if (answer.action === "yes") return publish(true);
    } finally {
      $("edTopics").inert = false;
    }
  }

  // -------------------------------------------------------------------------
  // Form for one topic
  // -------------------------------------------------------------------------

  /** index is the place in the list, or -1 for a new topic. */
  function openForm(index, start) {
    const topic = structuredClone(start);
    const others = topics.filter((_, i) => i !== index);
    const preview = el("div");
    const words = el("small", { role: "status" });
    const icons = el("div", { class: "ed-picks" });
    let name; // the English title, which links the tile to the dictionary

    const refresh = () => {
      fill(preview, topic);
      preview.classList.add("ed-topic-preview");
      icons.style.setProperty("--topic-color", preview.style.getPropertyValue("--topic-color"));
      ownColor.classList.toggle("is-chosen", topic.color.startsWith("#"));
      words.textContent = wordsText(topic.title);
      const wanted = fold(name.value);
      if (!wanted) name.setCustomValidity(t("editor.topic.name.hint"));
      else name.setCustomValidity(others.some(other => fold(other.title.en) === wanted) ? t("editor.topic.twice") : "");
    };
    const inputs = (key, label, maxlength) => LANGS.map(lang => {
      const input = el("input", { type: "text", maxlength, autocomplete: "off", "aria-label": label + " " + lang.toUpperCase() });
      input.value = topic[key][lang];
      input.addEventListener("input", () => { topic[key][lang] = input.value; refresh(); });
      if (key === "title" && lang === "en") name = input;
      return el("label", { class: "ed-lang" }, el("span", {}, lang.toUpperCase()), input);
    });
    const radios = (key, values, content) => values.map(value => {
      const radio = el("input", { type: "radio", name: "edTopic-" + key, "aria-label": value });
      radio.checked = topic[key] === value;
      radio.addEventListener("change", () => { topic[key] = value; refresh(); });
      return el("label", { class: "ed-pick" }, radio, content(value));
    });
    const group = (label, ...children) => el("fieldset", { class: "ed-field" }, el("legend", {}, label), ...children.flat());

    const ownColor = el("input", { type: "color", title: t("editor.topic.color.own"), "aria-label": t("editor.topic.color.own") });
    ownColor.value = topic.color.startsWith("#") ? topic.color : "#e0447c";
    // A click already chooses the colour in the field; "input" only comes when it changes.
    ["click", "input"].forEach(type => ownColor.addEventListener(type, () => {
      topic.color = ownColor.value;
      colors.forEach(label => { label.firstChild.checked = false; });
      refresh();
    }));
    const colors = radios("color", COLORS, color => el("span", { class: "ed-swatch", style: "background: var(--" + color + ")" }));
    icons.append(...radios("icon", ICONS, window.mskIcon));
    const place = el("select", {},
      el("option", { value: 0 }, t("editor.topic.first")),
      ...others.map((other, i) => el("option", { value: i + 1 }, t("editor.topic.after", { title: text(other.title) }))));
    place.value = index < 0 ? others.length : index;

    const dialog = $("edTopic");
    const form = el("form", { method: "dialog" },
      el("h2", { id: "edTopicHeading", tabindex: "-1" }, t(index < 0 ? "editor.topic.new" : "editor.topic.edit")),
      preview,
      group(t("editor.topic.name"), inputs("title", t("editor.topic.name"), 60), words, el("small", {}, t("editor.topic.name.hint"))),
      group(t("editor.topic.desc"), inputs("desc", t("editor.topic.desc"), 120)),
      group(t("editor.topic.icon"), icons),
      group(t("editor.topic.color"), el("div", { class: "ed-picks" }, ...colors, ownColor)),
      el("label", { class: "ed-field" }, t("editor.topic.place"), place),
      el("div", { class: "ed-row ed-row--end" },
        el("button", { type: "button", class: "btn", onclick: () => dialog.close() }, t("editor.cancel")),
        el("button", { type: "submit", class: "btn btn--primary" }, t("editor.topic.save"))));
    form.addEventListener("submit", () => {
      LANGS.forEach(lang => ["title", "desc"].forEach(key => { topic[key][lang] = topic[key][lang].trim().replace(/\s+/g, " "); }));
      others.splice(Number(place.value), 0, topic);
      setTopics(others);
    });
    refresh();
    dialog.replaceChildren(form);
    dialog.showModal(); // focuses the heading, so phones don't open the keyboard yet
    dialog.scrollTop = 0;
    if (!topic.title.en) name.focus();
  }

  $("edTopicsAdd").addEventListener("click", () => openForm(-1, newTopic()));
  $("edTopicsPublish").addEventListener("click", publish);

  return { open, render };
};
