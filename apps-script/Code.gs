/**
 * Backend for editor.html (Google Apps Script web app).
 *
 * What it does: checks who may write (a private Google Sheet), keeps drafts in
 * a private Drive folder, and publishes articles and the list of dictionary
 * topics on the home page, each as one commit to GitHub.
 * How to install it: see README.md in this folder.
 *
 * This file is public. Every secret lives in Script Properties, never here:
 *   GITHUB_TOKEN       fine-grained token, only this repository, Contents: read and write
 *   GOOGLE_CLIENT_ID   OAuth client ID used by the sign-in button (not secret, but must match)
 * Optional: GITHUB_REPO, GITHUB_BRANCH. Created by setup(): SESSION_SECRET,
 * EDITORS_SHEET_ID, DRAFTS_FOLDER_ID.
 */

var DEFAULT_REPO = "Miskat-Shorthand/msk";
var DEFAULT_BRANCH = "main";
var LANGS = ["en", "id", "ms"];
var SESSION_DAYS = 7;
var MAX_IMAGE_BYTES = 5 * 1024 * 1024;
var MAX_IMAGES = 60;
var MAX_HTML_LENGTH = 400000;

var SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var FOLDER_RE = /^(\d{4}-\d{2}-\d{2})-([A-Za-z0-9._-]+)$/;
var NEW_ID_RE = /^n-[a-z0-9]{8,24}$/;
var TOKEN_RE = /^[a-z0-9]{8,40}$/;
// Only images named like this were created by the editor, so only these are
// ever cleaned up when an article stops using them.
var IMAGE_RE = /^img-[a-z0-9]{6,20}\.(webp|jpg|png|gif)$/;
var AUTO_THUMBS = ["thumb.jpg", "thumb.jpeg", "thumb.png", "thumb.webp", "thumb.gif", "thumb.svg"];
var META_RE = /^\s*<!--\s*meta\s*(\{[\s\S]*?\})\s*-->\s*/;
var TOPICS_FOLDER = "assets/data";
var TOPICS_FILE = "topics.json";
var MAX_TOPICS = 100;

// ---------------------------------------------------------------------------
// Run these two by hand from the Apps Script editor
// ---------------------------------------------------------------------------

/** Creates the access sheet, the drafts folder and the session secret. Safe to run again. */
function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty("SESSION_SECRET")) {
    props.setProperty("SESSION_SECRET", Utilities.getUuid() + Utilities.getUuid());
  }
  if (!props.getProperty("DRAFTS_FOLDER_ID")) {
    props.setProperty("DRAFTS_FOLDER_ID", DriveApp.createFolder("MSK Editor - Draf").getId());
  }
  if (!props.getProperty("EDITORS_SHEET_ID")) {
    var book = SpreadsheetApp.create("MSK Editor - Akses");
    var sheet = book.getSheets()[0];
    sheet.setName("Akses");
    sheet.getRange(1, 1, 1, 4).setValues([["email", "contributor_id", "aktif", "catatan"]]).setFontWeight("bold");
    sheet.appendRow([Session.getEffectiveUser().getEmail(), "", "ya", "pemilik"]);
    sheet.setFrozenRows(1);
    sheet.getRange("C2:C500").setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(["ya", "tidak"], true).build()
    );
    book.insertSheet("Log").appendRow(["waktu", "email", "aksi", "artikel"]);
    props.setProperty("EDITORS_SHEET_ID", book.getId());
  }
  Logger.log("Sheet akses: https://docs.google.com/spreadsheets/d/" + props.getProperty("EDITORS_SHEET_ID"));
  Logger.log("Folder draf: https://drive.google.com/drive/folders/" + props.getProperty("DRAFTS_FOLDER_ID"));
}

/** Logs what is still missing. Never logs the values of secrets. */
function checkSetup() {
  ["GITHUB_TOKEN", "GOOGLE_CLIENT_ID", "SESSION_SECRET", "EDITORS_SHEET_ID", "DRAFTS_FOLDER_ID"].forEach(function (name) {
    Logger.log((PropertiesService.getScriptProperties().getProperty(name) ? "OK      " : "KOSONG  ") + name);
  });
  try {
    var repo = gh_("get", "");
    Logger.log("OK      GitHub: " + repo.full_name);
    Logger.log(repo.permissions && repo.permissions.push
      ? "OK      token boleh menulis"
      : "GAGAL   token tidak punya izin Contents: Read and write");
  } catch (err) {
    Logger.log("GAGAL   GitHub: " + (err.code || "") + " " + (err.detail || err.message || err));
  }
  try {
    Logger.log("OK      editor aktif: " + readEditors_().length);
  } catch (err2) {
    Logger.log("GAGAL   Sheet akses: " + (err2.message || err2));
  }
}

// ---------------------------------------------------------------------------
// Web app entry points
// ---------------------------------------------------------------------------

var ACTIONS = {
  list: list_,
  open: open_,
  saveDraft: saveDraft_,
  deleteDraft: deleteDraft_,
  publish: publish_,
  topics: topics_,
  saveTopics: saveTopics_
};

function doGet() {
  return json_({ ok: true, service: "msk-editor" });
}

function doPost(e) {
  try {
    var req;
    try {
      req = JSON.parse(e.postData.contents);
    } catch (parseError) {
      throw appError_("bad_request", "invalid JSON");
    }
    if (req.action === "login") return json_({ ok: true, data: login_(req) });
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, req.action)) throw appError_("bad_request", "unknown action");
    var user = requireUser_(req.token);
    return json_({ ok: true, data: ACTIONS[req.action](req, user) });
  } catch (err) {
    if (!err.code) console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, code: err.code || "server", detail: err.code ? String(err.detail || "") : "" });
  }
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function appError_(code, detail) {
  var err = new Error(code);
  err.code = code;
  err.detail = detail || "";
  return err;
}

function prop_(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) throw appError_("not_configured", name);
  return value;
}

function optionalProp_(name, fallback) {
  return PropertiesService.getScriptProperties().getProperty(name) || fallback;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw appError_("busy");
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Sign-in, whitelist, sessions
// ---------------------------------------------------------------------------

function login_(req) {
  var claims = verifyIdToken_(String(req.idToken || ""));
  var user = findEditor_(claims.email);
  if (!user) throw appError_("not_listed", claims.email);
  var expires = Date.now() + SESSION_DAYS * 86400000;
  return {
    token: makeSession_(claims.email, expires),
    expires: expires,
    email: claims.email,
    contributorId: user.contributorId
  };
}

/** Google checks the signature; everything else about the token is checked here. */
function verifyIdToken_(idToken) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(idToken)) throw appError_("login_failed", "malformed token");
  var res = UrlFetchApp.fetch(
    "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken),
    { muteHttpExceptions: true }
  );
  if (res.getResponseCode() !== 200) throw appError_("login_failed", "rejected by Google");
  var claims = JSON.parse(res.getContentText());
  var issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
  if (claims.aud !== prop_("GOOGLE_CLIENT_ID")) throw appError_("login_failed", "wrong client ID");
  if (!issuerOk || !(Number(claims.exp) * 1000 > Date.now())) throw appError_("login_failed", "expired token");
  if (String(claims.email_verified) !== "true" || !claims.email) throw appError_("login_failed", "email not verified");
  return claims;
}

/** Gmail ignores dots, so "a.b@gmail.com" in the sheet must match "ab@gmail.com". */
function normalizeEmail_(email) {
  var parts = String(email || "").trim().toLowerCase().split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return "";
  if (parts[1] === "googlemail.com") parts[1] = "gmail.com";
  if (parts[1] === "gmail.com") parts[0] = parts[0].replace(/\./g, "");
  return parts.join("@");
}

/** Active rows only. Anything other than a clear "yes" in the aktif column means no access. */
function readEditors_() {
  var rows = SpreadsheetApp.openById(prop_("EDITORS_SHEET_ID")).getSheets()[0].getDataRange().getValues();
  var head = (rows[0] || []).map(function (h) { return String(h).trim().toLowerCase(); });
  var emailCol = head.indexOf("email");
  var idCol = head.indexOf("contributor_id");
  var activeCol = head.indexOf("aktif");
  if (emailCol === -1 || activeCol === -1) throw appError_("not_configured", "kolom email / aktif");
  return rows.slice(1).filter(function (row) {
    return normalizeEmail_(row[emailCol]) && /^(ya|yes|true)$/i.test(String(row[activeCol]).trim());
  }).map(function (row) {
    var id = idCol === -1 ? "" : String(row[idCol]).trim();
    return { email: normalizeEmail_(row[emailCol]), contributorId: /^[A-Za-z0-9_-]{1,20}$/.test(id) ? id : "" };
  });
}

function findEditor_(email) {
  var wanted = normalizeEmail_(email);
  if (!wanted) return null;
  return readEditors_().filter(function (editor) { return editor.email === wanted; })[0] || null;
}

function sign_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, prop_("SESSION_SECRET"))).replace(/=+$/, "");
}

function makeSession_(email, expires) {
  var body = Utilities.base64EncodeWebSafe(JSON.stringify({ email: email, exp: expires })).replace(/=+$/, "");
  return body + "." + sign_(body);
}

/** The sheet is read on every request, so removing someone takes effect at once. */
function requireUser_(token) {
  var parts = String(token || "").split(".");
  if (parts.length !== 2 || !sameText_(parts[1], sign_(parts[0]))) throw appError_("auth");
  var body = parts[0];
  while (body.length % 4) body += "=";
  var session = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString());
  if (!(session.exp > Date.now())) throw appError_("auth");
  var user = findEditor_(session.email);
  if (!user) throw appError_("not_listed", session.email);
  return { email: session.email, contributorId: user.contributorId };
}

function sameText_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

function ghRequest_(method, path, body, accept) {
  var request = {
    url: "https://api.github.com/repos/" + optionalProp_("GITHUB_REPO", DEFAULT_REPO) + path,
    method: method,
    muteHttpExceptions: true,
    headers: {
      Authorization: "Bearer " + prop_("GITHUB_TOKEN"),
      Accept: accept || "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  };
  if (body) {
    request.contentType = "application/json";
    request.payload = JSON.stringify(body);
  }
  return request;
}

function ghCheck_(res) {
  var status = res.getResponseCode();
  if (status >= 200 && status < 300) return res;
  if (status === 401) throw appError_("github_token", "HTTP 401");
  var message = "";
  try { message = JSON.parse(res.getContentText()).message || ""; } catch (ignored) { }
  var err = appError_(status === 403 ? "github_token" : "github", "HTTP " + status + " " + message);
  err.status = status;
  throw err;
}

function gh_(method, path, body) {
  var request = ghRequest_(method, path, body);
  return JSON.parse(ghCheck_(UrlFetchApp.fetch(request.url, request)).getContentText());
}

function ghAll_(requests) {
  if (!requests.length) return [];
  return UrlFetchApp.fetchAll(requests).map(function (res) { return JSON.parse(ghCheck_(res).getContentText()); });
}

function branch_() {
  return optionalProp_("GITHUB_BRANCH", DEFAULT_BRANCH);
}

function headSha_() {
  return gh_("get", "/git/ref/heads/" + branch_()).object.sha;
}

/** Entries of a folder at a commit, or null when it does not exist. */
function listDir_(path, commit) {
  try {
    return gh_("get", "/contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + commit);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** Text of several blobs, in the same order as the given shas. */
function readBlobs_(shas) {
  return ghAll_(shas.map(function (sha) { return ghRequest_("get", "/git/blobs/" + sha); })).map(function (blob) {
    return Utilities.newBlob(Utilities.base64Decode(blob.content.replace(/\s/g, ""))).getDataAsString("UTF-8");
  });
}

/** Changes whenever any file of the article changes; used to detect concurrent edits. */
function fingerprint_(entries) {
  var text = entries.map(function (e) { return e.name + ":" + e.sha; }).sort().join("\n");
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text)).slice(0, 24);
}

function assetBase_(commit, folder) {
  return "https://raw.githubusercontent.com/" + optionalProp_("GITHUB_REPO", DEFAULT_REPO) + "/" + commit + "/articles/" + folder + "/";
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function list_(req, user) {
  var head = headSha_();
  var titles = {};
  try {
    var index = ghRequest_("get", "/contents/assets/articles-index.json?ref=" + head, null, "application/vnd.github.raw+json");
    JSON.parse(ghCheck_(UrlFetchApp.fetch(index.url, index)).getContentText()).forEach(function (entry) {
      titles[entry.folder] = {};
      Object.keys(entry.langs).forEach(function (lang) { titles[entry.folder][lang] = entry.langs[lang].title; });
    });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  var articles = (listDir_("articles", head) || []).filter(function (e) {
    return e.type === "dir" && FOLDER_RE.test(e.name);
  }).map(function (e) {
    var m = FOLDER_RE.exec(e.name);
    // titles is null until the deploy workflow has rebuilt the index (about a minute).
    return { folder: e.name, date: m[1], slug: m[2], titles: titles[e.name] || null };
  }).sort(function (a, b) { return a.folder < b.folder ? 1 : -1; });

  var drafts = [];
  var folders = DriveApp.getFolderById(prop_("DRAFTS_FOLDER_ID")).getFolders();
  while (folders.hasNext()) {
    var folder = folders.next();
    var info = draftInfo_(folder);
    if (validId_(folder.getName()) && info.rev) {
      drafts.push({ id: folder.getName(), title: info.title, updatedAt: info.updatedAt, by: info.by });
    }
  }
  drafts.sort(function (a, b) { return b.updatedAt - a.updatedAt; });
  return { articles: articles, drafts: drafts, contributorId: user.contributorId };
}

function open_(req) {
  var id = requireId_(req.id);
  var draft = readDraft_(id);
  var article = id.indexOf("a-") === 0 ? readArticle_(id.slice(2)) : null;
  if (!draft && !article) throw appError_("not_found");
  return { draft: draft, article: article };
}

function readArticle_(folder) {
  var head = headSha_();
  var entries = listDir_("articles/" + folder, head);
  if (!entries) return null;
  var byName = {};
  entries.forEach(function (e) { byName[e.name] = e.sha; });
  var langs = LANGS.filter(function (lang) { return byName[lang + ".html"]; });
  var names = langs.map(function (lang) { return lang + ".html"; });
  if (byName["meta.json"]) names.push("meta.json");
  var texts = readBlobs_(names.map(function (name) { return byName[name]; }));
  var meta = byName["meta.json"] ? parseJson_(texts[texts.length - 1]) : {};
  var match = FOLDER_RE.exec(folder);
  var article = {
    folder: folder,
    date: match[1],
    slug: match[2],
    tags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
    author: meta.author ? String(meta.author) : "",
    cover: currentCover_(meta, byName),
    langs: {},
    files: Object.keys(byName),
    rev: fingerprint_(entries),
    assetBase: assetBase_(head, folder)
  };
  langs.forEach(function (lang, i) { article.langs[lang] = parseLangFile_(texts[i]); });
  return article;
}

function currentCover_(meta, byName) {
  if (meta.thumbnail && byName[meta.thumbnail]) return String(meta.thumbnail);
  return AUTO_THUMBS.filter(function (name) { return byName[name]; })[0] || "";
}

function parseJson_(text) {
  try {
    var data = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch (err) {
    return {};
  }
}

function parseLangFile_(raw) {
  var m = META_RE.exec(raw);
  var meta = m ? parseJson_(m[1]) : {};
  return {
    title: String(meta.title || ""),
    excerpt: String(meta.excerpt || ""),
    html: (m ? raw.slice(m[0].length) : raw).trim()
  };
}

// ---------------------------------------------------------------------------
// Drafts: one Drive folder per draft, holding doc.json and its images
// ---------------------------------------------------------------------------

function validId_(id) {
  return NEW_ID_RE.test(id) || (id.indexOf("a-") === 0 && FOLDER_RE.test(id.slice(2)));
}

function requireId_(id) {
  if (typeof id !== "string" || !validId_(id)) throw appError_("bad_request", "id");
  return id;
}

function findDraft_(id) {
  var it = DriveApp.getFolderById(prop_("DRAFTS_FOLDER_ID")).getFoldersByName(id);
  return it.hasNext() ? it.next() : null;
}

function draftInfo_(folder) {
  return parseJson_(folder.getDescription() || "{}");
}

function draftFiles_(folder) {
  var files = {};
  var it = folder.getFiles();
  while (it.hasNext()) {
    var file = it.next();
    files[file.getName()] = file;
  }
  return files;
}

function readDraft_(id) {
  var folder = findDraft_(id);
  if (!folder) return null;
  var info = draftInfo_(folder);
  var files = draftFiles_(folder);
  if (!files["doc.json"]) return null;
  var images = {};
  Object.keys(files).filter(function (name) { return IMAGE_RE.test(name); }).forEach(function (name) {
    images[name] = Utilities.base64Encode(files[name].getBlob().getBytes());
  });
  return {
    doc: parseJson_(files["doc.json"].getBlob().getDataAsString("UTF-8")),
    images: images,
    rev: info.rev,
    updatedAt: info.updatedAt,
    by: info.by
  };
}

function saveDraft_(req, user) {
  var id = requireId_(req.id);
  if (!TOKEN_RE.test(String(req.newRev))) throw appError_("bad_request", "newRev");
  var doc = cleanDoc_(req.doc);
  var images = cleanImages_(req.images);
  return withLock_(function () {
    var folder = findDraft_(id);
    var info = folder ? draftInfo_(folder) : {};
    // info.rev === newRev means the previous try did arrive but its answer got lost.
    if ((info.rev || "") !== String(req.rev || "") && info.rev !== req.newRev && req.force !== true) {
      throw appError_("conflict", info.by || "");
    }
    if (!folder) folder = DriveApp.getFolderById(prop_("DRAFTS_FOLDER_ID")).createFolder(id);
    var files = draftFiles_(folder);
    var previous = files["doc.json"] ? parseJson_(files["doc.json"].getBlob().getDataAsString("UTF-8")) : {};
    doc.author = previous.author || user.contributorId;
    Object.keys(images).forEach(function (name) {
      if (!files[name]) files[name] = folder.createFile(Utilities.newBlob(images[name].bytes, images[name].mime, name));
    });
    var used = usedImages_(doc);
    Object.keys(files).forEach(function (name) {
      if (IMAGE_RE.test(name) && !used[name]) {
        files[name].setTrashed(true);
        delete files[name];
      }
    });
    var text = JSON.stringify(doc);
    if (files["doc.json"]) files["doc.json"].setContent(text);
    else folder.createFile(Utilities.newBlob(text, "application/json", "doc.json"));
    var now = Date.now();
    folder.setDescription(JSON.stringify({ rev: req.newRev, title: docTitle_(doc), updatedAt: now, by: user.contributorId }));
    return { rev: req.newRev, updatedAt: now, images: Object.keys(files).filter(function (name) { return IMAGE_RE.test(name); }) };
  });
}

function deleteDraft_(req) {
  var id = requireId_(req.id);
  return withLock_(function () {
    var folder = findDraft_(id);
    if (folder) folder.setTrashed(true);
    return {};
  });
}

function docTitle_(doc) {
  for (var i = 0; i < LANGS.length; i++) {
    var lang = ["id", "en", "ms"][i];
    if (doc.langs[lang] && doc.langs[lang].title) return doc.langs[lang].title.slice(0, 120);
  }
  return "";
}

// ---------------------------------------------------------------------------
// Validation: nothing from the browser is trusted
// ---------------------------------------------------------------------------

function oneLine_(value, max) {
  return String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanDoc_(raw) {
  if (!raw || typeof raw !== "object") throw appError_("bad_request", "doc");
  var doc = {
    folder: raw.folder ? String(raw.folder) : "",
    baseRev: oneLine_(raw.baseRev, 40),
    slug: oneLine_(raw.slug, 80),
    date: oneLine_(raw.date, 10),
    tags: [],
    cover: oneLine_(raw.cover, 100),
    // Languages to delete. Must be explicit: a language that is merely absent
    // may have been added by someone else in the meantime.
    removed: LANGS.filter(function (lang) { return Array.isArray(raw.removed) && raw.removed.indexOf(lang) !== -1; }),
    langs: {}
  };
  if (doc.folder && !FOLDER_RE.test(doc.folder)) throw appError_("bad_request", "folder");
  (Array.isArray(raw.tags) ? raw.tags : []).forEach(function (tag) {
    var clean = oneLine_(tag, 40);
    if (clean && doc.tags.indexOf(clean) === -1 && doc.tags.length < 12) doc.tags.push(clean);
  });
  LANGS.forEach(function (lang) {
    var version = raw.langs && raw.langs[lang];
    if (!version) return;
    if (String(version.html || "").length > MAX_HTML_LENGTH) throw appError_("too_big", lang);
    doc.langs[lang] = {
      title: oneLine_(version.title, 200),
      excerpt: oneLine_(version.excerpt, 400),
      html: sanitizeHtml_(String(version.html || "")),
      changed: version.changed === true
    };
  });
  return doc;
}

function cleanImages_(raw) {
  var images = {};
  var names = Object.keys(raw || {});
  if (names.length > MAX_IMAGES) throw appError_("too_big", names.length + " images");
  names.forEach(function (name) {
    var m = IMAGE_RE.exec(name);
    var base64 = String(raw[name]);
    // First bytes of each format, as they look in base64.
    var magic = { webp: "UklGR", jpg: "/9j/", png: "iVBORw0KGgo", gif: "R0lGOD" };
    if (!m || base64.indexOf(magic[m[1]]) !== 0) throw appError_("bad_image", name);
    if (base64.length * 0.75 > MAX_IMAGE_BYTES) throw appError_("too_big", name);
    images[name] = {
      base64: base64,
      bytes: Utilities.base64Decode(base64),
      mime: m[1] === "jpg" ? "image/jpeg" : "image/" + m[1]
    };
  });
  return images;
}

/** Same elements the editor offers (assets/js/editor.js) and .article-body styles. */
var ALLOWED_TAGS = {
  p: [], h2: [], h3: [], strong: [], em: [], code: [], pre: [], blockquote: [], ul: [], ol: [], li: [],
  br: [], figure: [], figcaption: [], a: ["href"], img: ["src", "alt"]
};
var DROPPED_WITH_CONTENT = ["script", "style", "template", "iframe", "object", "svg", "math", "noscript", "textarea", "title", "select"];

/**
 * Rebuilds the HTML from scratch: only allowed tags and attributes are written
 * out, and everything else ends up as escaped text or disappears.
 */
function sanitizeHtml_(html) {
  var token = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>|[^<]+|</g;
  var out = "";
  var m;
  while ((m = token.exec(html))) {
    if (m[0].slice(0, 4) === "<!--") continue;
    if (!m[2]) {
      out += escapeText_(m[0]);
      continue;
    }
    var tag = m[2].toLowerCase();
    if (DROPPED_WITH_CONTENT.indexOf(tag) !== -1) {
      if (!m[1]) {
        var closing = new RegExp("</" + tag, "gi");
        closing.lastIndex = token.lastIndex;
        var end = closing.exec(html);
        if (!end) break;
        token.lastIndex = end.index;
      }
      continue;
    }
    if (tag === "b") tag = "strong";
    if (tag === "i") tag = "em";
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_TAGS, tag)) continue;
    if (m[1]) {
      if (tag !== "br" && tag !== "img") out += "</" + tag + ">";
      continue;
    }
    var attrs = readAttributes_(m[3]);
    if (tag === "img" && !safeImageSrc_(attrs.src)) continue;
    out += "<" + tag;
    ALLOWED_TAGS[tag].forEach(function (name) {
      var value = attrs[name];
      if (value === undefined && !(tag === "img" && name === "alt")) return;
      if (name === "href" && !safeHref_(value)) return;
      out += " " + name + '="' + escapeAttribute_(value || "") + '"';
    });
    out += ">";
  }
  // One block per line keeps the diffs in the repository readable.
  return out.replace(/(<\/(?:p|h2|h3|ul|ol|li|blockquote|figure|pre)>|<[uo]l>)\s*(?=<)/g, "$1\n").trim();
}

function readAttributes_(text) {
  var attrs = {};
  var re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=]+)))?/g;
  var m;
  while ((m = re.exec(text))) {
    var name = m[1].toLowerCase();
    var value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] || "";
    if (!Object.prototype.hasOwnProperty.call(attrs, name)) attrs[name] = decodeEntities_(value);
  }
  return attrs;
}

function decodeEntities_(text) {
  return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));?/gi, function (all, dec, hex, name) {
    if (name) return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" }[name.toLowerCase()];
    var code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function safeHref_(value) {
  var compact = String(value).replace(/[\u0000-\u0020\u007f-\u00a0]/g, "").toLowerCase();
  var scheme = /^([a-z][a-z0-9+.-]*):/.exec(compact);
  return scheme ? ["http", "https", "mailto"].indexOf(scheme[1]) !== -1 : compact.indexOf(":") === -1 || /^[/#?.]/.test(compact);
}

function safeImageSrc_(value) {
  return typeof value === "string" && (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) || /^https:\/\/[^\s"'<>]+$/i.test(value));
}

function escapeText_(text) {
  return text
    .replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttribute_(text) {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** File names of local images used by the article, as a set-like object. */
function usedImages_(doc) {
  var used = {};
  if (doc.cover) used[doc.cover] = true;
  Object.keys(doc.langs).forEach(function (lang) { addImages_(doc.langs[lang].html, used); });
  return used;
}

function addImages_(html, used) {
  var re = /<img\b[^>]*?\ssrc\s*=\s*["']?([A-Za-z0-9][A-Za-z0-9._-]*)["'\s>]/gi;
  var m;
  while ((m = re.exec(html))) used[m[1]] = true;
}

// ---------------------------------------------------------------------------
// Publishing: one commit per article
// ---------------------------------------------------------------------------

function publish_(req, user) {
  var id = requireId_(req.id);
  if (!TOKEN_RE.test(String(req.requestId))) throw appError_("bad_request", "requestId");
  var doc = cleanDoc_(req.doc);
  doc.folder = id.indexOf("a-") === 0 ? id.slice(2) : "";
  var langs = Object.keys(doc.langs);
  if (!langs.length) throw appError_("empty");
  langs.forEach(function (lang) {
    if (!doc.langs[lang].title) throw appError_("no_title", lang);
    if (!doc.langs[lang].html) throw appError_("empty", lang);
  });
  if (!doc.folder) {
    if (!SLUG_RE.test(doc.slug)) throw appError_("bad_slug");
    if (!validDate_(doc.date)) throw appError_("bad_date");
  }
  var images = cleanImages_(req.images);

  // A phone that loses its connection right after the commit will send the same
  // request again. Continue from that commit instead of reporting a conflict.
  var cache = CacheService.getScriptCache();
  var done = parseJson_(cache.get("pub:" + req.requestId) || "{}");
  if (done.folder) {
    doc.folder = done.folder;
    doc.baseRev = done.rev;
  }

  return withLock_(function () {
    var names = Object.keys(images);
    var shas = {};
    ghAll_(names.map(function (name) {
      return ghRequest_("post", "/git/blobs", { content: images[name].base64, encoding: "base64" });
    })).forEach(function (blob, i) { shas[names[i]] = blob.sha; });

    var draft = findDraft_(id);
    var result = null;
    for (var attempt = 0; attempt < 4 && !result; attempt++) {
      result = commitArticle_(doc, shas, req.force === true, draft, user);
    }
    if (!result) throw appError_("busy");
    cache.put("pub:" + req.requestId, JSON.stringify({ folder: result.folder, rev: result.rev }), 21600);
    if (draft) draft.setTrashed(true);
    log_(user.email, result.isNew ? "publish" : "update", result.folder);
    return result;
  });
}

function validDate_(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  var date = new Date(text + "T00:00:00Z");
  return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** Returns null when someone else moved the branch in the meantime (try again). */
function commitArticle_(doc, shas, force, draft, user) {
  var head = headSha_();
  var folder = doc.folder;
  var entries = [];
  if (folder) {
    entries = listDir_("articles/" + folder, head);
    if (!entries) throw appError_("not_found");
    if (!force && fingerprint_(entries) !== doc.baseRev) throw appError_("conflict");
  } else {
    folder = doc.date + "-" + doc.slug;
    (listDir_("articles", head) || []).forEach(function (e) {
      var m = FOLDER_RE.exec(e.name);
      if (m && m[2] === doc.slug) throw appError_("slug_taken", e.name);
    });
  }
  var existing = {};
  entries.forEach(function (e) { existing[e.name] = e.sha; });

  var tree = [];
  function put(name, content) {
    tree.push({ path: "articles/" + folder + "/" + name, mode: "100644", type: "blob", content: content });
  }
  function remove(name) {
    tree.push({ path: "articles/" + folder + "/" + name, mode: "100644", type: "blob", sha: null });
  }

  // A language that was not edited keeps its file byte for byte.
  var required = {};
  if (doc.cover) required[doc.cover] = true;
  var kept = [];
  LANGS.forEach(function (lang) {
    var name = lang + ".html";
    var version = doc.langs[lang];
    if (existing[name] && (version ? !version.changed : doc.removed.indexOf(lang) === -1)) {
      kept.push(existing[name]);
    } else if (version) {
      put(name, langFile_(version));
      addImages_(version.html, required);
    } else if (existing[name]) {
      remove(name);
    }
  });
  var extraReads = existing["meta.json"] ? kept.concat(existing["meta.json"]) : kept;
  var texts = readBlobs_(extraReads);
  var oldMeta = existing["meta.json"] ? parseJson_(texts.pop()) : {};
  var used = {};
  texts.forEach(function (text) { addImages_(text, used); });

  Object.keys(required).forEach(function (name) {
    used[name] = true;
    if (!existing[name] && !shas[name]) throw appError_("missing_image", name);
    if (shas[name] && shas[name] !== existing[name]) {
      tree.push({ path: "articles/" + folder + "/" + name, mode: "100644", type: "blob", sha: shas[name] });
    }
  });
  Object.keys(existing).forEach(function (name) {
    if (!used[name] && (IMAGE_RE.test(name) || AUTO_THUMBS.indexOf(name) !== -1)) remove(name);
  });

  var author = oldMeta.author;
  if (!entries.length) {
    var draftDoc = draft && draftFiles_(draft)["doc.json"];
    author = (draftDoc && parseJson_(draftDoc.getBlob().getDataAsString("UTF-8")).author) || user.contributorId;
  }
  put("meta.json", metaFile_(oldMeta, doc, author));

  var commit = commitTree_(head, tree, "article: " + (entries.length ? "update " : "publish ") + folder, user);
  if (!commit) return null;
  var after = listDir_("articles/" + folder, commit);
  return {
    folder: folder,
    slug: FOLDER_RE.exec(folder)[2],
    isNew: !entries.length,
    rev: fingerprint_(after),
    files: after.map(function (e) { return e.name; }),
    assetBase: assetBase_(commit, folder)
  };
}

/**
 * One commit with these files on top of head. Returns the newest commit, or
 * null when someone else moved the branch in the meantime (try again).
 */
function commitTree_(head, tree, message, user) {
  var base = gh_("get", "/git/commits/" + head).tree.sha;
  var newTree = gh_("post", "/git/trees", { base_tree: base, tree: tree }).sha;
  if (newTree === base) return head;
  var commit = gh_("post", "/git/commits", {
    message: message + (user.contributorId ? " (" + user.contributorId + ")" : ""),
    tree: newTree,
    parents: [head]
  }).sha;
  try {
    gh_("patch", "/git/refs/heads/" + branch_(), { sha: commit, force: false });
  } catch (err) {
    if (err.status === 422 || err.status === 409) return null;
    throw err;
  }
  return commit;
}

/** Same layout as the hand-written files. \u003e keeps "-->" in a title from ending the comment. */
function langFile_(version) {
  var meta = '{"title": ' + JSON.stringify(version.title);
  if (version.excerpt) meta += ', "excerpt": ' + JSON.stringify(version.excerpt);
  return "<!--meta\n" + (meta + "}").replace(/</g, "\\u003c").replace(/>/g, "\\u003e") + "\n-->\n" + version.html + "\n";
}

function metaFile_(oldMeta, doc, author) {
  var meta = {};
  Object.keys(oldMeta).forEach(function (key) { meta[key] = oldMeta[key]; });
  meta.tags = doc.tags;
  if (author) meta.author = author;
  if (doc.cover && AUTO_THUMBS.indexOf(doc.cover) === -1) meta.thumbnail = doc.cover;
  else delete meta.thumbnail;
  return JSON.stringify(meta, null, 2) + "\n";
}

// ---------------------------------------------------------------------------
// Dictionary topics on the home page (assets/data/topics.json)
// ---------------------------------------------------------------------------

function topics_() {
  var file = readTopics_(headSha_());
  return { topics: cleanTopics_(JSON.parse(file.text)), rev: file.rev };
}

/** rev is the version of the file, used to detect that somebody else changed it. */
function readTopics_(commit) {
  var entry = (listDir_(TOPICS_FOLDER, commit) || []).filter(function (e) { return e.name === TOPICS_FILE; })[0];
  return entry ? { text: readBlobs_([entry.sha])[0], rev: entry.sha } : { text: "[]", rev: "" };
}

function saveTopics_(req, user) {
  var topics = cleanTopics_(req.topics);
  var names = topics.map(function (topic) { return topic.title.en.toLowerCase(); });
  names.forEach(function (name, i) {
    if (!name || names.indexOf(name) !== i) throw appError_("bad_request", "topic " + (i + 1));
  });
  var text = JSON.stringify(topics, null, 2) + "\n";
  return withLock_(function () {
    for (var attempt = 0; attempt < 4; attempt++) {
      var head = headSha_();
      var file = readTopics_(head);
      // Also the case when an earlier try did arrive but its answer got lost.
      if (file.text === text) return { topics: topics, rev: file.rev };
      if (file.rev !== req.rev && req.force !== true) throw appError_("conflict");
      var tree = [{ path: TOPICS_FOLDER + "/" + TOPICS_FILE, mode: "100644", type: "blob", content: text }];
      var commit = commitTree_(head, tree, "topics: update", user);
      if (commit) {
        log_(user.email, "topik", topics.length + " topik");
        return { topics: topics, rev: readTopics_(commit).rev };
      }
    }
    throw appError_("busy");
  });
}

/** Every field in its expected shape, whatever the browser or a hand-edited file contains. */
function cleanTopics_(raw) {
  if (!Array.isArray(raw)) throw appError_("bad_request", "topics");
  if (raw.length > MAX_TOPICS) throw appError_("too_big", raw.length + " topics");
  return raw.map(function (topic) {
    topic = topic || {};
    return {
      icon: /^[a-z]{1,20}$/.test(topic.icon) ? topic.icon : "dictionary",
      color: /^(accent(-\d{1,2})?|#[0-9a-f]{6})$/.test(topic.color) ? topic.color : "accent",
      title: cleanTexts_(topic.title, 60),
      desc: cleanTexts_(topic.desc, 120)
    };
  });
}

function cleanTexts_(raw, max) {
  var texts = {};
  LANGS.forEach(function (lang) { texts[lang] = oneLine_(raw && raw[lang], max); });
  return texts;
}

/** Private record of who published what. The commit itself is public, so it never holds an email. */
function log_(email, action, folder) {
  try {
    SpreadsheetApp.openById(prop_("EDITORS_SHEET_ID")).getSheetByName("Log").appendRow([new Date(), email, action, folder]);
  } catch (err) {
    console.error("log failed: " + err);
  }
}
