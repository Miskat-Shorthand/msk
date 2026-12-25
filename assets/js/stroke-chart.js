(function () {
  var DATA_URL = "assets/data/strokes.json";
  var POS_ORDER = ["normal", "initial", "medial", "final"];
  var groups = [];
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs).forEach(function (k) {
      if (k === "text")
        e.textContent = attrs[k];
      else
        e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c)
      e.appendChild(c); });
    return e;
  }
  function t(key) { return window.i18n.t(key); }
  /** A label or note in the current language, or else in another one. */
  function text(values) {
    return (values && (values[window.i18n.lang()] || values.en || values.id) || "").trim();
  }
  /** Place in the row of forms. Forms without a named position come last. */
  function position(form) {
    var place = POS_ORDER.indexOf(form.pos);
    return place === -1 ? POS_ORDER.length : place;
  }
  /** The forms in reading order, each with a name such as "Initial", or "Initial 2" when there are more of them. */
  function namedForms(forms) {
    var sorted = forms.slice().sort(function (a, b) { return position(a) - position(b); });
    return sorted.map(function (form, i) {
      var same = sorted.filter(function (other) { return other.pos === form.pos; });
      var number = sorted.slice(0, i + 1).filter(function (other) { return other.pos === form.pos; }).length;
      var name = form.pos ? t("stroke.pos." + form.pos) + (same.length > 1 ? " " + number : "")
        : t("stroke.form.n").replace("{n}", String(number));
      return { form: form, name: name };
    });
  }
  /** The picture for the chart itself: the normal form, or else the first one that has a picture. */
  function preview(item) {
    var drawn = item.forms.filter(function (form) { return form.img; });
    return drawn.filter(function (form) { return form.pos === "normal"; })[0] || drawn[0];
  }
  function tile(item) {
    var form = preview(item);
    var picture = form && el("span", { class: "stroke-image" }, [el("img", { src: form.img, alt: "", loading: "lazy" })]);
    if (picture)
      picture.firstChild.addEventListener("error", function () { picture.remove(); });
    var button = el("button", { type: "button", class: "stroke-tile", "aria-haspopup": "dialog" }, [
      el("span", { class: "stroke-tile__label", text: item.label }),
      picture,
      item.forms.length > 1 && el("span", { class: "stroke-tile__caption", text: t("stroke.card.forms").replace("{n}", String(item.forms.length)) })
    ]);
    button.addEventListener("click", function () { openDetail(item); });
    return button;
  }
  /** A dialog with a close button. Escape and a click next to it close it too. */
  function openDialog(className, title, children) {
    var close = el("button", { type: "button", class: "icon-btn", "aria-label": t("stroke.modal.close") }, [window.mskIcon("close")]);
    var dialog = el("dialog", { class: className, "aria-label": title }, [
      el("div", { class: "stroke-dialog__head" }, [el("h2", { text: title }), close])
    ].concat(children));
    close.addEventListener("click", function () { dialog.close(); });
    dialog.addEventListener("click", function (e) { if (e.target === dialog)
      dialog.close(); });
    dialog.addEventListener("close", function () { dialog.remove(); });
    document.body.appendChild(dialog);
    dialog.showModal();
  }
  function formPicture(entry) {
    function missing() { return el("span", { class: "stroke-image stroke-image--none", text: t("stroke.noimage") }); }
    if (!entry.form.img)
      return missing();
    var button = el("button", { type: "button", class: "stroke-image", title: t("stroke.modal.zoom") }, [el("img", { src: entry.form.img, alt: entry.name })]);
    button.addEventListener("click", function () {
      openDialog("stroke-dialog stroke-dialog--zoom", entry.name, [el("img", { src: entry.form.img, alt: "" })]);
    });
    button.firstChild.addEventListener("error", function () { button.replaceWith(missing()); });
    return button;
  }
  function openDetail(item) {
    var notes = text(item.notes);
    openDialog("stroke-dialog", item.label, [
      el("ul", { class: "stroke-forms" }, namedForms(item.forms).map(function (entry) {
        return el("li", { class: "stroke-form" + (entry.form.pos === "normal" ? " stroke-form--normal" : "") }, [
          formPicture(entry), el("span", { text: entry.name })
        ]);
      })),
      notes && el("p", { class: "stroke-dialog__notes", text: notes })
    ]);
  }
  function render() {
    var root = document.getElementById("strokeChartRoot");
    root.textContent = "";
    groups.forEach(function (group) {
      root.appendChild(el("section", { class: "stroke-section" }, [
        el("h2", { class: "page-title section-header__title", text: text(group.label) || group.id }),
        el("div", { class: "stroke-grid" }, group.items.map(tile))
      ]));
    });
    var drawn = groups.some(function (group) { return group.items.some(preview); });
    root.classList.toggle("stroke-chart--drawn", drawn);
    var status = document.getElementById("strokeStatus");
    status.textContent = drawn ? "" : t("stroke.status.nopictures");
  }
  // Every text comes from the language file, so the chart waits for it.
  document.addEventListener("i18n:ready", function () {
    if (groups.length)
      return render();
    var status = document.getElementById("strokeStatus");
    status.textContent = t("stroke.status.loading");
    fetch(DATA_URL).then(function (res) {
      if (!res.ok)
        throw new Error("HTTP " + res.status);
      return res.json();
    }).then(function (data) {
      groups = data.groups;
      render();
    }).catch(function (err) {
      console.error("Failed to load the stroke chart:", err);
      status.classList.add("error");
      status.textContent = t("stroke.status.error");
    });
  });
})();
