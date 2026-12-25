/** Article editor (editor.html). Backend: apps-script/Code.gs */
(function () {
  const api = window.MskEditorApi;
  const config = window.MSK_EDITOR_CONFIG;
  const LANGS = ["id", "en", "ms"];
  const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const ID_RE = /^(?:n-[a-z0-9]{8,24}|a-\d{4}-\d{2}-\d{2}-[A-Za-z0-9._-]+)$/;
  const LOCAL_IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  const IMAGE_MAX_SIDE = 1600;
  const GIF_MAX_BYTES = 5 * 1024 * 1024;
  const LOCAL_SAVE_DELAY_MS = 600;

  const $ = id => document.getElementById(id);

  /** The open document, or null while the list is shown. See blankDoc(). */
  let cur = null;
  /** The view of editor-topics.js. */
  let topics = null;
  let started = false;

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function t(key, vars) {
    const text = window.i18n.t(key);
    return vars ? text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? vars[name] : all)) : text;
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (key.startsWith("on")) value && node.addEventListener(key.slice(2), value);
      else if (value === true) node.setAttribute(key, "");
      else if (value !== false && value != null) node.setAttribute(key, value);
    });
    node.append(...children.filter(child => child != null));
    return node;
  }

  function icon(paths) {
    const holder = document.createElement("template");
    holder.innerHTML = '<svg class="ed-icon" viewBox="0 0 24 24" aria-hidden="true">' + paths + "</svg>";
    return holder.content.firstChild;
  }

  function randomId(length) {
    const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
    return Array.from(crypto.getRandomValues(new Uint8Array(length)), n => letters[n % 36]).join("");
  }

  function slugify(text) {
    return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  }

  function today() {
    const now = new Date();
    return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  function clock(time) {
    return new Date(time).toLocaleTimeString(window.i18n.lang(), { hour: "2-digit", minute: "2-digit" });
  }

  function errorText(err) {
    if (!err.code) {
      console.error(err);
      return t("editor.err.server");
    }
    const key = "editor.err." + err.code;
    const text = window.i18n.t(key);
    return (text === key ? t("editor.err.server") : text).replace("{detail}", err.detail).replace(" ()", "");
  }

  function show(view, message) {
    $("edMessage").hidden = view !== "message";
    $("edList").hidden = view !== "list";
    $("edView").hidden = view !== "edit";
    $("edTopics").hidden = view !== "topics";
    if (view === "message") $("edMessage").textContent = message;
  }

  /** Modal question. Resolves to { action, value }; action is "" when dismissed. */
  function ask({ title, body = [], input, actions }) {
    const dialog = $("edAsk");
    $("edAskTitle").textContent = title;
    const field = input && el("input", { type: "text", class: "ed-input", inputmode: "url", autocapitalize: "none", autocomplete: "off", "aria-label": title });
    if (field) field.value = input.value;
    $("edAskBody").replaceChildren(...body.map(line => el("p", {}, line)), ...(field ? [field] : []));
    // Only the main action submits, so Enter in the text field never means "cancel".
    $("edAskActions").replaceChildren(...actions.map(action => el("button", {
      type: action.kind ? "submit" : "button", value: action.value,
      class: "btn" + (action.kind ? " btn--" + action.kind : ""),
      onclick: action.kind ? null : () => dialog.close(action.value)
    }, action.label)));
    dialog.returnValue = "";
    dialog.showModal();
    if (field) field.select();
    return new Promise(resolve => {
      dialog.addEventListener("close", () => resolve({ action: dialog.returnValue, value: field ? field.value.trim() : "" }), { once: true });
    });
  }

  function showError(err) {
    return ask({ title: t("editor.err.title"), body: [errorText(err)], actions: [{ value: "", label: t("editor.ok"), kind: "primary" }] });
  }

  // -------------------------------------------------------------------------
  // Sign-in
  // -------------------------------------------------------------------------

  let loginPromise = null;

  function loadGoogle() {
    if (window.google && window.google.accounts) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = el("script", { src: "https://accounts.google.com/gsi/client", async: true });
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(Object.assign(new Error("network"), { code: "network", detail: "" }));
      };
      document.head.append(script);
    });
  }

  /** Shows the sign-in dialog over whatever is open and resolves once signed in. */
  function login(lead, error) {
    if (loginPromise) return loginPromise;
    const dialog = $("edLogin");
    const errorBox = $("edLoginError");
    const setError = err => {
      errorBox.hidden = !err;
      $("edLoginErrorText").textContent = err ? errorText(err) : "";
    };
    const setBusy = busy => {
      dialog.classList.toggle("is-busy", busy);
      $("edLoginLead").textContent = busy ? t("editor.login.checking") : lead;
    };
    setBusy(false);
    setError(error);
    $("edMessage").textContent = "";
    if (!dialog.open) dialog.showModal();
    loginPromise = new Promise(resolve => {
      const start = () => loadGoogle().then(() => {
        window.google.accounts.id.initialize({
          client_id: config.googleClientId,
          callback: async response => {
            setError(null);
            setBusy(true);
            try {
              api.setSession(await api.call("login", { idToken: response.credential }));
              loginPromise = null;
              dialog.close();
              $("edMessage").textContent = t("editor.loading");
              resolve();
            } catch (err) {
              setBusy(false);
              setError(err);
            }
          }
        });
        $("edGoogle").replaceChildren();
        window.google.accounts.id.renderButton($("edGoogle"), {
          theme: "outline", size: "large", text: "signin_with", shape: "rectangular", logo_alignment: "center",
          width: Math.min(400, $("edGoogle").clientWidth), locale: window.i18n.lang()
        });
      }).catch(err => {
        setError(err);
        $("edGoogle").replaceChildren(el("button", { type: "button", class: "btn", onclick: () => { setError(null); start(); } }, t("editor.retry")));
      });
      start();
    });
    return loginPromise;
  }

  /** Backend call that signs in again when needed, without losing what is on screen. */
  async function request(action, payload) {
    if (!api.getSession()) await login(t("editor.login.lead"));
    for (;;) {
      try {
        return await api.call(action, payload);
      } catch (err) {
        if (err.code !== "auth" && err.code !== "not_listed") throw err;
        api.setSession(null);
        await login(t("editor.login.again"), err.code === "not_listed" ? err : null);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Article list
  // -------------------------------------------------------------------------

  function pickTitle(titles) {
    const ui = window.i18n.lang();
    return titles && ([ui, "id", "en", "ms"].map(lang => titles[lang]).find(Boolean) || "");
  }

  function listRow({ id, title, notes, onDelete }) {
    return el("li", { class: "ed-item" },
      el("a", { class: "ed-item__link", href: "#" + id },
        el("span", { class: "ed-item__title" }, title || t("editor.untitled")),
        el("span", { class: "ed-item__meta" }, notes.filter(Boolean).join(" · "))),
      onDelete && el("button", { type: "button", class: "icon-btn", title: t("editor.discard.draft"), "aria-label": t("editor.discard.draft") + ": " + (title || t("editor.untitled")), onclick: onDelete }, icon(ICONS.trash)));
  }

  function listSection(title, rows, emptyText) {
    return el("section", { class: "ed-list-section" },
      el("h2", {}, title),
      rows.length ? el("ul", { class: "ed-items" }, ...rows) : el("p", { class: "ed-empty" }, emptyText));
  }

  async function openList() {
    closeEditors();
    show("message", t("editor.loading"));
    const locals = await api.local.all();
    let data;
    try {
      data = await request("list", {});
    } catch (err) {
      if (cur || location.hash) return;
      data = { articles: [], drafts: [], error: err };
    }
    if (location.hash) return; // something was opened in the meantime
    const session = api.getSession();
    $("edAccount").textContent = session ? session.email + (session.contributorId ? " · " + session.contributorId : "") : "";
    const unsent = new Set(locals.map(doc => doc.id));
    const onServer = new Set(data.drafts.map(draft => draft.id));

    const discard = (id, title) => async () => {
      const answer = await ask({
        title: t("editor.discard.draft"),
        body: [t("editor.discard.confirm", { title: title || t("editor.untitled") })],
        actions: [{ value: "", label: t("editor.cancel") }, { value: "yes", label: t("editor.discard.draft"), kind: "danger" }]
      });
      if (answer.action !== "yes") return;
      try {
        if (onServer.has(id)) await request("deleteDraft", { id });
        await api.local.remove(id);
      } catch (err) {
        await showError(err);
      }
      openList();
    };

    const drafts = locals.filter(doc => !onServer.has(doc.id)).sort((a, b) => b.updatedAt - a.updatedAt).map(doc =>
      listRow({ id: doc.id, title: localTitle(doc), notes: [t("editor.list.local")], onDelete: discard(doc.id, localTitle(doc)) }))
      .concat(data.drafts.map(draft => listRow({
        id: draft.id,
        title: draft.title,
        notes: [new Date(draft.updatedAt).toLocaleString(window.i18n.lang(), { dateStyle: "medium", timeStyle: "short" }), draft.by, unsent.has(draft.id) && t("editor.list.unsent")],
        onDelete: discard(draft.id, draft.title)
      })));
    const articles = data.articles.map(article => listRow({
      id: "a-" + article.folder,
      title: pickTitle(article.titles) || article.slug,
      notes: [article.date, article.titles ? Object.keys(article.titles).join(", ").toUpperCase() : t("editor.list.processing")]
    }));
    $("edListBody").replaceChildren(
      ...(data.error ? [noticeBox(errorText(data.error), { label: t("editor.retry"), run: openList }, true)] : []),
      listSection(t("editor.list.drafts"), drafts, t("editor.list.empty-drafts")),
      ...(data.error ? [] : [listSection(t("editor.list.published"), articles, t("articles.empty"))]));
    show("list");
  }

  function localTitle(doc) {
    return LANGS.map(lang => doc.langs[lang].title).find(Boolean) || "";
  }

  // -------------------------------------------------------------------------
  // Opening a document
  // -------------------------------------------------------------------------

  function blankDoc(id) {
    const langs = {};
    // exists: published in this language. changed: differs from the published file.
    LANGS.forEach(lang => { langs[lang] = { title: "", excerpt: "", html: "", exists: false, changed: false }; });
    return {
      id,
      folder: "",      // articles/<folder>, empty until first published
      baseRev: "",     // version of the published article these edits started from
      rev: "",         // version of the draft on the server
      slug: "",
      slugLang: "",    // the address follows the title in this language; "-" once typed by hand
      date: today(),
      tags: [],
      cover: "",
      langs,
      images: {},      // file name -> Blob, for images that are not published yet
      onServer: [],    // names in images that the server draft already has
      files: [],       // file names already in the published folder
      assetBase: "",
      updatedAt: 0
    };
  }

  function fromServer(id, { draft, article }) {
    const doc = blankDoc(id);
    if (article) {
      Object.assign(doc, {
        folder: article.folder, baseRev: article.rev, slug: article.slug, date: article.date, tags: article.tags,
        cover: article.cover, files: article.files, assetBase: article.assetBase
      });
      Object.entries(article.langs).forEach(([lang, version]) => {
        doc.langs[lang] = { ...version, exists: true, changed: false };
      });
    }
    if (draft) {
      doc.rev = draft.rev;
      doc.baseRev = draft.doc.baseRev || doc.baseRev;
      if (!doc.folder) {
        doc.slug = draft.doc.slug;
        doc.slugLang = draft.doc.slug ? "-" : "";
        doc.date = draft.doc.date || doc.date;
      }
      doc.tags = draft.doc.tags;
      doc.cover = draft.doc.cover;
      LANGS.forEach(lang => {
        const version = draft.doc.langs[lang];
        if (draft.doc.removed.includes(lang)) Object.assign(doc.langs[lang], { title: "", excerpt: "", html: "", changed: true });
        // An untouched language keeps showing the published file, not the copy in the draft.
        else if (version && (version.changed || !doc.langs[lang].exists)) Object.assign(doc.langs[lang], version, { changed: true });
      });
      Object.entries(draft.images).forEach(([name, base64]) => { doc.images[name] = base64ToBlob(base64, name); });
      doc.onServer = Object.keys(draft.images);
    }
    return doc;
  }

  async function openDoc(id) {
    closeEditors();
    show("message", t("editor.loading"));
    const local = await api.local.get(id);
    if (local) return startEditing(local, "local");
    try {
      const data = await request("open", { id });
      if (location.hash.slice(1) !== id) return;
      startEditing(fromServer(id, data), data.draft && data.article ? "draft" : "");
    } catch (err) {
      await showError(err);
      location.hash = "";
    }
  }

  async function newDoc() {
    if (!api.getSession()) await login(t("editor.login.lead"));
    const doc = blankDoc("n-" + randomId(12));
    history.pushState(null, "", "#" + doc.id);
    startEditing(doc, "");
    $("edTitle").focus();
  }

  function startEditing(doc, origin) {
    cur = doc;
    cur.urls = {};
    cur.editors = {};
    cur.dirty = origin === "local";
    cur.changes = 0;
    cur.requestId = cur.requestId || randomId(16);
    setBusy(false);
    const ui = window.i18n.lang();
    cur.lang = [ui, ...LANGS].find(lang => cur.langs[lang].title || cur.langs[lang].html) || (LANGS.includes(ui) ? ui : "id");
    $("edNotices").replaceChildren();
    if (origin === "local") addNotice("resumed", t("editor.notice.resumed"), { label: t("editor.discard"), run: discardLocal });
    if (origin === "draft") addNotice("draft", t("editor.notice.draft"), { label: t("editor.discard.draft"), run: discardDraft });
    $("edTags").value = cur.tags.join(", ");
    $("edDate").value = cur.date;
    [$("edSlug"), $("edDate")].forEach(field => { field.disabled = !!cur.folder; });
    show("edit");
    renderLang();
    renderCover();
    setStatus(cur.dirty ? t("editor.status.local") : "");
    window.scrollTo(0, 0);
  }

  function noticeBox(text, action, warn) {
    return el("p", { class: "ed-notice" + (warn ? " ed-notice--warn" : "") }, text, " ",
      action && (action.href
        ? el("a", { href: action.href }, action.label)
        : el("button", { type: "button", class: "ed-linkbtn", onclick: action.run }, action.label)));
  }

  function addNotice(id, text, action, warn) {
    const old = $("edNotices").querySelector('[data-id="' + id + '"]');
    if (old) old.remove();
    if (!text) return;
    const box = noticeBox(text, action, warn);
    box.dataset.id = id;
    $("edNotices").append(box);
  }

  async function confirmDiscard(label) {
    const answer = await ask({
      title: label,
      body: [t("editor.discard.confirm", { title: localTitle(cur) || t("editor.untitled") })],
      actions: [{ value: "", label: t("editor.cancel") }, { value: "yes", label, kind: "danger" }]
    });
    return answer.action === "yes";
  }

  async function discardLocal() {
    if (!(await confirmDiscard(t("editor.discard")))) return;
    const { id, folder, rev } = cur;
    dropLocalSave();
    await api.local.remove(id);
    if (folder || rev) openDoc(id);
    else location.hash = "";
  }

  async function discardDraft() {
    if (!(await confirmDiscard(t("editor.discard.draft")))) return;
    const { id } = cur;
    try {
      dropLocalSave();
      await request("deleteDraft", { id });
      await api.local.remove(id);
      openDoc(id);
    } catch (err) {
      showError(err);
    }
  }

  // -------------------------------------------------------------------------
  // Text editors (one per language, so each keeps its own undo history)
  // -------------------------------------------------------------------------

  /** Elements that survive a round trip through the editor, with their attributes. */
  const SUPPORTED = {
    P: [], H2: [], H3: [], STRONG: [], B: [], EM: [], I: [], CODE: [], PRE: [], BLOCKQUOTE: [], UL: [], OL: [], LI: [],
    BR: [], FIGURE: [], FIGCAPTION: [], A: ["href"], IMG: ["src", "alt"]
  };

  function findUnsupported(html) {
    const found = new Set();
    const body = new DOMParser().parseFromString(html, "text/html").body;
    body.querySelectorAll("*").forEach(node => {
      const allowed = SUPPORTED[node.tagName];
      if (!allowed) found.add("<" + node.tagName.toLowerCase() + ">");
      else Array.from(node.attributes).forEach(attr => { if (!allowed.includes(attr.name)) found.add(attr.name + '="…"'); });
      if (node.tagName === "FIGURE" && !(node.firstElementChild && node.firstElementChild.tagName === "IMG" && node.querySelectorAll("img").length === 1)) found.add("<figure>");
    });
    return Array.from(found);
  }

  /** The editor's HTML in the shape used by hand-written articles. */
  function toArticleHtml(editor) {
    const body = new DOMParser().parseFromString(editor.getHTML(), "text/html").body;
    body.querySelectorAll("p").forEach(p => { if (!p.textContent.trim() && !p.querySelector("img")) p.remove(); });
    body.querySelectorAll("figcaption").forEach(caption => { if (!caption.textContent.trim()) caption.remove(); });
    body.querySelectorAll("li, blockquote").forEach(box => {
      const paragraphs = Array.from(box.children).filter(child => child.tagName === "P");
      const only = paragraphs.length === 1 && box.firstElementChild === paragraphs[0] && (box.tagName === "LI" || box.children.length === 1);
      if (only) paragraphs[0].replaceWith(...paragraphs[0].childNodes);
    });
    body.querySelectorAll("li, blockquote").forEach(box => { if (!box.textContent.trim() && !box.children.length) box.remove(); });
    body.querySelectorAll("ul, ol").forEach(list => { if (!list.children.length) list.remove(); });
    return body.innerHTML;
  }

  function resolveSrc(src) {
    if (!LOCAL_IMAGE_RE.test(src)) return src;
    if (cur.images[src]) return cur.urls[src] || (cur.urls[src] = URL.createObjectURL(cur.images[src]));
    return cur.assetBase + src;
  }

  /** Shared view of both image nodes: the picture plus a row of controls while it is selected. */
  function imageView(hasCaption) {
    return ({ node, editor, getPos }) => {
      const img = el("img", { src: resolveSrc(node.attrs.src), alt: node.attrs.alt });
      const alt = el("input", { type: "text", class: "ed-input", maxlength: 300, placeholder: t("editor.image.alt"), "aria-label": t("editor.image.alt") });
      alt.value = node.attrs.alt;
      const tools = el("div", { class: "ed-image__tools", contenteditable: "false" }, alt,
        LOCAL_IMAGE_RE.test(node.attrs.src) && el("button", { type: "button", class: "btn", onclick: () => setCover(node.attrs.src) }, t("editor.image.cover")) || null,
        el("button", {
          type: "button", class: "btn", onclick: () => {
            const pos = getPos();
            editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
            editor.commands.focus();
          }
        }, t("editor.image.remove")));
      const caption = hasCaption ? el("figcaption", { "data-placeholder": t("editor.image.caption") }) : null;
      const dom = el(hasCaption ? "figure" : "div", { class: "ed-image" }, img, tools, caption);
      const refresh = () => dom.classList.toggle("is-empty", !node.content.size);
      img.addEventListener("click", () => editor.commands.setNodeSelection(getPos()));
      alt.addEventListener("input", () => {
        editor.view.dispatch(editor.state.tr.setNodeMarkup(getPos(), undefined, { ...node.attrs, alt: alt.value }));
      });
      refresh();
      return {
        dom,
        contentDOM: caption,
        update(next) {
          if (next.type !== node.type || next.attrs.src !== node.attrs.src) return false;
          node = next;
          img.alt = node.attrs.alt;
          if (document.activeElement !== alt) alt.value = node.attrs.alt;
          refresh();
          return true;
        },
        stopEvent: event => tools.contains(event.target),
        // Everything else must reach ProseMirror: on Android, Enter arrives as the
        // browser splitting the caption, which is a change to dom itself.
        ignoreMutation: mutation => mutation.type !== "selection" &&
          (tools.contains(mutation.target) || mutation.target === img || (mutation.type === "attributes" && mutation.target === dom))
      };
    };
  }

  function imageExtensions() {
    const { Node } = window.MskTiptap;
    const attributes = () => ({ src: { default: "" }, alt: { default: "" } });
    const read = img => ({ src: img.getAttribute("src"), alt: img.getAttribute("alt") || "" });
    const figure = Node.create({
      name: "figure",
      group: "block",
      content: "inline*",
      isolating: true,
      addAttributes: attributes,
      parseHTML: () => [{
        tag: "figure",
        getAttrs: node => { const img = node.querySelector("img[src]"); return img ? read(img) : false; },
        contentElement: node => node.querySelector("figcaption") || document.createElement("figcaption")
      }],
      renderHTML: ({ node }) => ["figure", {}, ["img", { src: node.attrs.src, alt: node.attrs.alt }], ["figcaption", {}, 0]],
      addNodeView: () => imageView(true),
      addKeyboardShortcuts: () => ({
        // Enter leaves the caption instead of splitting the figure in two.
        Enter: ({ editor }) => {
          const { $from } = editor.state.selection;
          if ($from.parent.type.name !== "figure") return false;
          const after = $from.after();
          return editor.chain().insertContentAt(after, { type: "paragraph" }).setTextSelection(after + 1).scrollIntoView().run();
        },
        Backspace: ({ editor }) => {
          const { $from, empty } = editor.state.selection;
          if (!empty || $from.parent.type.name !== "figure" || $from.parentOffset) return false;
          return editor.commands.setNodeSelection($from.before());
        }
      })
    });
    const image = Node.create({
      name: "image",
      group: "block",
      atom: true,
      addAttributes: attributes,
      parseHTML: () => [{ tag: "img[src]", getAttrs: read }],
      renderHTML: ({ node }) => ["img", { src: node.attrs.src, alt: node.attrs.alt }],
      addNodeView: () => imageView(false)
    });
    return [figure, image];
  }

  /** Images copied from other sites would break as soon as those sites change. */
  function dropForeignImages(html) {
    const body = new DOMParser().parseFromString(html, "text/html").body;
    let dropped = false;
    body.querySelectorAll("img").forEach(img => {
      const src = img.getAttribute("src") || "";
      if (cur.images[src] || cur.files.includes(src)) return;
      dropped = true;
      img.remove();
    });
    if (dropped) addNotice("paste", t("editor.paste.images"), null, true);
    return body.innerHTML;
  }

  function imageFiles(data) {
    const files = Array.from((data && data.files) || []).filter(file => file.type.startsWith("image/"));
    // Office apps add a picture of the copied text; the text is what was meant.
    const html = data ? data.getData("text/html") : "";
    return files.length && html && new DOMParser().parseFromString(html, "text/html").body.textContent.trim() ? [] : files;
  }

  function createEditor(lang) {
    const { Editor, Placeholder, StarterKit } = window.MskTiptap;
    const doc = cur;
    const version = doc.langs[lang];
    const holder = el("div", { class: "ed-body", lang });
    $("edBodies").append(holder);
    const editor = new Editor({
      element: holder,
      extensions: [
        StarterKit.configure({
          heading: { levels: [2, 3] },
          horizontalRule: false,
          strike: false,
          underline: false,
          link: { openOnClick: false, HTMLAttributes: { target: null, rel: null, class: null } }
        }),
        Placeholder.configure({ placeholder: () => t("editor.body.placeholder") }),
        ...imageExtensions()
      ],
      content: version.html,
      editorProps: {
        attributes: { class: "article-body", "aria-label": t("editor.body.placeholder"), role: "textbox", "aria-multiline": "true" },
        // Keep the cursor clear of the sticky bars.
        scrollMargin: { top: 130, bottom: 90, left: 0, right: 0 },
        scrollThreshold: { top: 130, bottom: 90, left: 0, right: 0 },
        transformPastedHTML: dropForeignImages,
        handlePaste: (view, event) => {
          const files = imageFiles(event.clipboardData);
          if (!files.length) return false;
          addImages(files);
          return true;
        },
        handleDrop: (view, event, slice, moved) => {
          const files = moved ? [] : imageFiles(event.dataTransfer);
          if (!files.length) return false;
          event.preventDefault();
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          addImages(files, at && at.pos);
          return true;
        }
      },
      onUpdate: () => {
        const html = toArticleHtml(editor);
        if (html === baseline) return;
        baseline = html;
        version.html = html;
        version.changed = true;
        markDirty();
        renderTabs();
      },
      onTransaction: () => { if (doc === cur && lang === cur.lang) renderToolbar(); }
    });
    // Normalising on load is not an edit.
    let baseline = toArticleHtml(editor);
    return { editor, holder, unsupported: findUnsupported(version.html) };
  }

  function closeEditors() {
    if (!cur) return;
    dropLocalSave();
    Object.values(cur.editors).forEach(({ editor, holder }) => { editor.destroy(); holder.remove(); });
    Object.values(cur.urls).forEach(url => URL.revokeObjectURL(url));
    cur = null;
  }

  function activeEditor() {
    return cur.editors[cur.lang].editor;
  }

  function renderLang() {
    const lang = cur.lang;
    if (!cur.editors[lang]) cur.editors[lang] = createEditor(lang);
    Object.entries(cur.editors).forEach(([key, { holder }]) => { holder.hidden = key !== lang; });
    $("edTitle").value = cur.langs[lang].title;
    $("edTitle").lang = lang;
    fitTitle();
    $("edExcerpt").value = cur.langs[lang].excerpt;
    $("edExcerptLabel").textContent = t("editor.excerpt", { lang: lang.toUpperCase() });
    $("edSlug").value = cur.slug;
    const { unsupported } = cur.editors[lang];
    addNotice("unsupported", unsupported.length ? t("editor.notice.unsupported", { list: unsupported.join(", ") }) : "", null, true);
    renderTabs();
    renderToolbar();
  }

  function isEmpty(version) {
    return !version.title && !version.html;
  }

  function renderTabs() {
    $("edTabs").replaceChildren(...LANGS.map(lang => el("button", {
      type: "button", role: "tab", class: "ed-tab" + (isEmpty(cur.langs[lang]) ? "" : " has-text"), "aria-selected": String(lang === cur.lang),
      onclick: () => {
        cur.lang = lang;
        renderLang();
        $("edTabs").querySelector('[aria-selected="true"]').focus();
      }
    }, lang.toUpperCase())));
  }

  function fitTitle() {
    const field = $("edTitle");
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
  }

  // -------------------------------------------------------------------------
  // Toolbar
  // -------------------------------------------------------------------------

  const ICONS = {
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    h2: '<path d="M4 6v12M12 6v12M4 12h8"/><path d="M16 11a2.5 2.5 0 115 0c0 2.5-5 4-5 7h5"/>',
    h3: '<path d="M4 6v12M12 6v12M4 12h8"/><path d="M16.5 9.5a2.2 2.2 0 114 1.5c-.4.8-1.3 1-2 1 1 0 2.7.5 2.7 2.7a2.6 2.6 0 01-5 .8"/>',
    bold: '<path d="M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z"/>',
    italic: '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
    link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5L5 20"/>',
    bullets: '<path d="M9 6h12M9 12h12M9 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
    numbers: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M3 4.5L4.5 4v5M3 15a1.3 1.3 0 012.5.5c0 1.3-2.5 2-2.5 3.5h2.7"/>',
    quote: '<path d="M5 5v14"/><path d="M10 8h10M10 12h10M10 16h6"/>',
    code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>',
    codeblock: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 9l-3 3 3 3M14 9l3 3-3 3"/>',
    undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
    redo: '<path d="M16 5l4 4-4 4"/><path d="M20 9H10a6 6 0 000 12h3"/>'
  };

  const TOOLS = [
    { name: "h2", label: () => t("editor.tool.h2"), run: c => c.toggleHeading({ level: 2 }), active: e => e.isActive("heading", { level: 2 }) },
    { name: "h3", label: () => t("editor.tool.h3"), run: c => c.toggleHeading({ level: 3 }), active: e => e.isActive("heading", { level: 3 }) },
    { name: "bold", label: () => t("editor.tool.bold"), run: c => c.toggleBold(), active: e => e.isActive("bold") },
    { name: "italic", label: () => t("editor.tool.italic"), run: c => c.toggleItalic(), active: e => e.isActive("italic") },
    { name: "link", label: () => t("editor.tool.link"), click: editLink, active: e => e.isActive("link") },
    { name: "image", label: () => t("editor.tool.image"), click: () => $("edFile").click() },
    { name: "bullets", label: () => t("editor.tool.bullets"), run: c => c.toggleBulletList(), active: e => e.isActive("bulletList") },
    { name: "numbers", label: () => t("editor.tool.numbers"), run: c => c.toggleOrderedList(), active: e => e.isActive("orderedList") },
    { name: "quote", label: () => t("editor.tool.quote"), run: c => c.toggleBlockquote(), active: e => e.isActive("blockquote") },
    { name: "code", label: () => t("editor.tool.code"), run: c => c.toggleCode(), active: e => e.isActive("code") },
    { name: "codeblock", label: () => t("editor.tool.codeblock"), run: c => c.toggleCodeBlock(), active: e => e.isActive("codeBlock") },
    { name: "undo", label: () => t("editor.tool.undo"), run: c => c.undo(), enabled: e => e.can().undo() },
    { name: "redo", label: () => t("editor.tool.redo"), run: c => c.redo(), enabled: e => e.can().redo() }
  ];

  function buildToolbar() {
    $("edToolbar").replaceChildren(...TOOLS.map(tool => {
      tool.button = el("button", {
        type: "button", class: "ed-tool", title: tool.label(), "aria-label": tool.label(),
        // Without this the tap moves focus here and closes the phone's keyboard.
        onmousedown: event => event.preventDefault(),
        onclick: () => (tool.click ? tool.click() : tool.run(activeEditor().chain().focus()).run())
      }, icon(ICONS[tool.name]));
      return tool.button;
    }));
  }

  function renderToolbar() {
    if (!cur.editors[cur.lang]) return;
    const editor = activeEditor();
    TOOLS.forEach(tool => {
      if (tool.active) tool.button.setAttribute("aria-pressed", String(tool.active(editor)));
      if (tool.enabled) tool.button.disabled = !tool.enabled(editor);
    });
    // Image controls are shown for the image that is selected or whose caption has the cursor.
    const { selection } = editor.state;
    const isImage = node => !!node && (node.type.name === "figure" || node.type.name === "image");
    const pos = isImage(selection.node) ? selection.from : isImage(selection.$from.parent) ? selection.$from.before() : -1;
    const active = pos === -1 ? null : editor.view.nodeDOM(pos);
    editor.view.dom.querySelectorAll(".ed-image").forEach(node => node.classList.toggle("is-active", node === active));
  }

  async function editLink() {
    const editor = activeEditor();
    const old = editor.getAttributes("link").href || "";
    const answer = await ask({
      title: t("editor.link.title"),
      input: { value: old || "https://" },
      actions: [
        { value: "", label: t("editor.cancel") },
        ...(old ? [{ value: "remove", label: t("editor.link.remove") }] : []),
        { value: "apply", label: t("editor.link.apply"), kind: "primary" }
      ]
    });
    const chain = editor.chain().focus().extendMarkRange("link");
    if (answer.action === "remove") return chain.unsetLink().run();
    let href = answer.value;
    if (answer.action !== "apply" || !href || href === "https://") return editor.commands.focus();
    if (/^[^\s@/]+@[^\s@/]+$/.test(href)) href = "mailto:" + href;
    else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]|$)/i.test(href) && !/^[\w&-]+\.html\b/i.test(href)) href = "https://" + href;
    if (editor.state.selection.empty && !old) {
      return editor.chain().focus().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    }
    chain.setLink({ href }).run();
  }

  // -------------------------------------------------------------------------
  // Images
  // -------------------------------------------------------------------------

  /**
   * Shrinks a photo to what the article needs. Re-encoding also strips hidden
   * data such as the GPS position phones store in every picture.
   */
  async function processImage(file) {
    if (file.type === "image/gif") {
      if (file.size > GIF_MAX_BYTES) throw new Error(t("editor.image.big-gif", { name: file.name }));
      return { name: "img-" + randomId(10) + ".gif", blob: file };
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const width = img.naturalWidth || IMAGE_MAX_SIDE;
      const height = img.naturalHeight || IMAGE_MAX_SIDE;
      const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(width, height));
      const canvas = el("canvas", { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const encode = (type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
      let blob = await encode("image/webp", 0.85);
      if (!blob || blob.type !== "image/webp") {
        // Safari can't write WebP. JPEG has no transparency, so only use it for opaque pictures.
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let opaque = true;
        for (let i = 3; i < pixels.length && opaque; i += 4) opaque = pixels[i] === 255;
        blob = opaque ? await encode("image/jpeg", 0.85) : await encode("image/png");
      }
      if (!blob) throw new Error("encode");
      return { name: "img-" + randomId(10) + "." + { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png" }[blob.type], blob };
    } catch (err) {
      throw new Error(t("editor.image.failed", { name: file.name }));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function processAll(files) {
    const doc = cur;
    const added = [];
    const problems = [];
    setStatus(t("editor.image.processing"));
    for (const file of files) {
      try {
        const { name, blob } = await processImage(file);
        doc.images[name] = blob;
        added.push(name);
      } catch (err) {
        problems.push(err.message);
      }
    }
    if (doc !== cur) return [];
    setStatus(cur.dirty ? t("editor.status.local") : "");
    addNotice("image", problems.join(" "), null, true);
    return added;
  }

  async function addImages(files, dropPos) {
    const editor = activeEditor();
    const added = await processAll(files);
    if (!added.length || editor.isDestroyed) return;
    const { state } = editor;
    const { schema } = state;
    const $at = dropPos == null ? state.selection.$to : state.doc.resolve(Math.min(dropPos, state.doc.content.size));
    let from = $at.pos;
    let to = $at.pos;
    if ($at.depth) {
      // Images go after the block that holds the cursor, or take the place of an empty line.
      const block = $at.node(1);
      to = $at.after(1);
      from = block.type.name === "paragraph" && !block.content.size ? $at.before(1) : to;
    }
    const nodes = added.map(name => schema.nodes.figure.create({ src: name, alt: "" }));
    const next = state.doc.nodeAt(to);
    if (!next || !next.isTextblock || next.type.name === "figure") nodes.push(schema.nodes.paragraph.create());
    const tr = state.tr.replaceWith(from, to, nodes);
    editor.view.dispatch(tr);
    const cursor = from + added.length * 2 + 1; // an empty figure is 2 wide; +1 enters the next block
    editor.chain().setTextSelection(cursor).focus().scrollIntoView().run();
  }

  function setCover(name) {
    cur.cover = name;
    renderCover();
    markDirty();
  }

  function renderCover() {
    $("edCover").hidden = $("edCoverRemove").hidden = !cur.cover;
    if (cur.cover) $("edCover").src = resolveSrc(cur.cover);
    else $("edCover").removeAttribute("src");
  }

  function base64ToBlob(base64, name) {
    const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
    return new Blob([bytes], { type: name.endsWith(".jpg") ? "image/jpeg" : "image/" + name.split(".").pop() });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  // -------------------------------------------------------------------------
  // Saving
  // -------------------------------------------------------------------------

  let localTimer = 0;

  function setStatus(text) {
    $("edStatus").textContent = text;
  }

  function markDirty() {
    cur.dirty = true;
    cur.changes++;
    if (!cur.busy && $("edStatus").textContent !== t("editor.status.local")) setStatus("");
    clearTimeout(localTimer);
    localTimer = setTimeout(saveLocal, LOCAL_SAVE_DELAY_MS);
  }

  function dropLocalSave() {
    clearTimeout(localTimer);
    localTimer = 0;
  }

  async function saveLocal() {
    dropLocalSave();
    if (!cur || !cur.dirty) return;
    const doc = cur;
    const { urls, editors, dirty, changes, busy, lang, ...data } = doc;
    data.updatedAt = Date.now();
    try {
      await api.local.put(data);
      if (doc === cur && !cur.busy && cur.dirty) setStatus(t("editor.status.local"));
    } catch (err) {
      if (doc === cur) setStatus(t("editor.status.nolocal"));
    }
  }

  function usedImageNames(langs) {
    const used = new Set(cur.cover ? [cur.cover] : []);
    Object.values(langs).forEach(({ html }) => {
      new DOMParser().parseFromString(html, "text/html").querySelectorAll("img").forEach(img => used.add(img.getAttribute("src")));
    });
    return used;
  }

  /** Request body for saveDraft and publish. skip: images the server already has. */
  async function buildPayload(skip) {
    const langs = {};
    const removed = [];
    LANGS.forEach(lang => {
      const version = cur.langs[lang];
      if (!isEmpty(version)) langs[lang] = { title: version.title.trim(), excerpt: version.excerpt.trim(), html: version.html, changed: version.changed || !version.exists };
      else if (version.exists) removed.push(lang);
    });
    const doc = { folder: cur.folder, baseRev: cur.baseRev, slug: cur.slug, date: cur.date, tags: cur.tags, cover: cur.cover, langs, removed };
    const images = {};
    for (const name of usedImageNames(langs)) {
      if (cur.images[name] && !skip.includes(name)) images[name] = await blobToBase64(cur.images[name]);
    }
    return { id: cur.id, doc, images };
  }

  function setBusy(busy) {
    cur.busy = busy;
    $("edSave").disabled = $("edPublish").disabled = busy;
  }

  async function overwriteAnyway() {
    const answer = await ask({
      title: t("editor.conflict.title"),
      body: [t("editor.conflict.body")],
      actions: [{ value: "", label: t("editor.cancel") }, { value: "yes", label: t("editor.conflict.overwrite"), kind: "danger" }]
    });
    return answer.action === "yes";
  }

  /** Runs one upload; the document stays editable, and later changes stay unsent. */
  async function send(action, payload, statusText) {
    const doc = cur;
    const changes = doc.changes;
    setBusy(true);
    setStatus(statusText);
    await saveLocal();
    setStatus(statusText);
    try {
      let result;
      try {
        result = await request(action, payload);
      } catch (err) {
        if (err.code !== "conflict" || !(await overwriteAnyway())) throw err;
        setStatus(statusText);
        result = await request(action, { ...payload, force: true });
      }
      if (doc !== cur) return null;
      cur.dirty = cur.changes !== changes;
      return result;
    } catch (err) {
      if (doc === cur) {
        setStatus(cur.dirty ? t("editor.status.local") : "");
        if (err.code !== "conflict") await showError(err);
      }
      return null;
    } finally {
      if (doc === cur) setBusy(false);
    }
  }

  async function saveDraft() {
    // Kept until the server confirms, so repeating a save whose answer got lost is not a conflict.
    cur.newRev = cur.newRev || randomId(16);
    const payload = await buildPayload(cur.onServer);
    const result = await send("saveDraft", { ...payload, rev: cur.rev, newRev: cur.newRev }, t("editor.status.saving"));
    if (!result) return;
    cur.newRev = "";
    cur.rev = result.rev;
    cur.onServer = result.images;
    if (cur.dirty) saveLocal();
    else await api.local.remove(cur.id);
    addNotice("resumed", "");
    setStatus(t("editor.status.saved", { time: clock(result.updatedAt) }));
  }

  /** First thing that still blocks publishing, as an error, or null. */
  function findProblem() {
    const filled = LANGS.filter(lang => !isEmpty(cur.langs[lang]));
    const fail = (code, detail) => ({ code, detail: detail || "" });
    if (!filled.length) return fail("empty");
    for (const lang of filled) {
      if (!cur.langs[lang].title.trim()) return fail("no_title", lang.toUpperCase());
      if (!cur.langs[lang].html) return fail("empty", lang.toUpperCase());
    }
    if (!cur.folder && !SLUG_RE.test(cur.slug)) return fail("bad_slug");
    if (!cur.folder && !cur.date) return fail("bad_date");
    return null;
  }

  async function publish() {
    const problem = findProblem();
    if (problem) return showError(problem);
    const payload = await buildPayload(cur.files);
    const upper = list => list.map(lang => lang.toUpperCase()).join(", ");
    const lost = LANGS.filter(lang => cur.langs[lang].changed && cur.editors[lang]).flatMap(lang => cur.editors[lang].unsupported);
    const answer = await ask({
      title: t("editor.confirm.title"),
      body: [
        t("editor.confirm.langs", { list: upper(Object.keys(payload.doc.langs)) }),
        ...(payload.doc.removed.length ? [t("editor.confirm.removed", { list: upper(payload.doc.removed) })] : []),
        t("editor.confirm.address", { url: "article.html?slug=" + cur.slug }),
        ...(lost.length ? [t("editor.notice.unsupported", { list: Array.from(new Set(lost)).join(", ") })] : [])
      ],
      actions: [{ value: "", label: t("editor.cancel") }, { value: "yes", label: t("editor.publish"), kind: "primary" }]
    });
    if (answer.action !== "yes") return;
    const sent = {};
    LANGS.forEach(lang => { sent[lang] = JSON.stringify([cur.langs[lang].title, cur.langs[lang].excerpt, cur.langs[lang].html]); });
    const oldId = cur.id;
    const result = await send("publish", { ...payload, requestId: cur.requestId }, t("editor.status.publishing"));
    if (!result) return;

    Object.assign(cur, {
      id: "a-" + result.folder, folder: result.folder, slug: result.slug, baseRev: result.rev, rev: "", newRev: "",
      files: result.files, assetBase: result.assetBase, onServer: [], requestId: randomId(16)
    });
    LANGS.forEach(lang => {
      const version = cur.langs[lang];
      version.changed = sent[lang] !== JSON.stringify([version.title, version.excerpt, version.html]);
      version.exists = lang in payload.doc.langs;
      if (cur.editors[lang] && !version.changed) cur.editors[lang].unsupported = [];
    });
    history.replaceState(null, "", "#" + cur.id);
    await api.local.remove(oldId);
    if (cur.dirty) saveLocal();
    [$("edSlug"), $("edDate")].forEach(field => { field.disabled = true; });
    $("edNotices").replaceChildren();
    addNotice("published", t("editor.notice.published"), { label: t("editor.notice.view"), href: "article.html?slug=" + encodeURIComponent(result.slug) });
    renderLang();
    setStatus(t("editor.status.published"));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // -------------------------------------------------------------------------
  // Wiring
  // -------------------------------------------------------------------------

  function bindFields() {
    const setText = (key, value) => {
      const version = cur.langs[cur.lang];
      version[key] = value;
      version.changed = true;
      markDirty();
    };
    $("edTitle").addEventListener("input", event => {
      const title = event.target.value.replace(/\s*\n\s*/g, " ");
      if (title !== event.target.value) event.target.value = title;
      fitTitle();
      setText("title", title);
      cur.slugLang = cur.slugLang || cur.lang;
      if (!cur.folder && cur.slugLang === cur.lang) $("edSlug").value = cur.slug = slugify(title);
      renderTabs();
    });
    $("edTitle").addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const editor = activeEditor();
      editor.commands.setTextSelection(1);
      editor.view.focus(); // commands.focus() waits a frame, which would lose the next key
    });
    $("edExcerpt").addEventListener("input", event => setText("excerpt", event.target.value));
    $("edTags").addEventListener("input", event => {
      cur.tags = Array.from(new Set(event.target.value.split(",").map(tag => tag.trim()).filter(Boolean)));
      markDirty();
    });
    $("edSlug").addEventListener("input", event => {
      cur.slug = event.target.value.trim();
      cur.slugLang = cur.slug ? "-" : "";
      markDirty();
    });
    $("edDate").addEventListener("input", event => {
      cur.date = event.target.value;
      markDirty();
    });
    $("edCoverChoose").addEventListener("click", () => $("edCoverFile").click());
    $("edCoverRemove").addEventListener("click", () => setCover(""));
    $("edCoverFile").addEventListener("change", async event => {
      const files = Array.from(event.target.files);
      event.target.value = "";
      const [name] = await processAll(files);
      if (name) setCover(name);
    });
    $("edFile").addEventListener("change", event => {
      const files = Array.from(event.target.files);
      event.target.value = "";
      addImages(files);
    });
    $("edSave").addEventListener("click", saveDraft);
    $("edPublish").addEventListener("click", publish);
    $("edNew").addEventListener("click", newDoc);
    $("edBack").addEventListener("click", event => {
      event.preventDefault();
      location.hash = "";
    });
    $("edLogout").addEventListener("click", () => {
      api.setSession(null);
      if (window.google && window.google.accounts) window.google.accounts.id.disableAutoSelect();
      openList();
    });
    // There is nothing to do here without signing in, so Esc doesn't close this one.
    $("edLogin").addEventListener("cancel", event => event.preventDefault());
    $("edLogin").addEventListener("close", () => { if (loginPromise) $("edLogin").showModal(); });
  }

  /** On phones the toolbar sits right above the on-screen keyboard. */
  function followKeyboard() {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const place = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty("--ed-keyboard", covered + "px");
    };
    viewport.addEventListener("resize", place);
    viewport.addEventListener("scroll", place);
    place();
  }

  async function route() {
    await saveLocal();
    const id = location.hash.slice(1);
    if (ID_RE.test(id)) return openDoc(id);
    if (id !== "topics") return openList();
    closeEditors();
    topics.open();
  }

  function start() {
    if (!config.apiUrl || !config.googleClientId) return show("message", t("editor.setup"));
    buildToolbar();
    bindFields();
    topics = window.MskEditorTopics({ $, t, el, ask, showError, errorText, noticeBox, request, show });
    followKeyboard();
    window.addEventListener("hashchange", route);
    document.addEventListener("visibilitychange", () => { if (document.hidden) saveLocal(); });
    window.addEventListener("beforeunload", event => { if (cur && localTimer) { saveLocal(); event.preventDefault(); } });
    route();
  }

  document.addEventListener("i18n:ready", () => {
    document.title = t("editor.title") + " — Miskat Shorthand";
    if (!started) {
      started = true;
      return start();
    }
    if (!TOOLS[0].button) return;
    TOOLS.forEach(tool => {
      tool.button.title = tool.label();
      tool.button.setAttribute("aria-label", tool.label());
    });
    if (cur) $("edExcerptLabel").textContent = t("editor.excerpt", { lang: cur.lang.toUpperCase() });
    else if (!$("edList").hidden) openList();
    else if (!$("edTopics").hidden) topics.render();
  });
})();
