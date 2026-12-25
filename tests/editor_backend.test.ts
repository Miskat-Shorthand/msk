import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

import { FakeBackend } from "./fake-apps-script.ts";
import { plain, readJson, readText } from "./helpers.ts";

const WEBP = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 test").toString("base64");
const FOLDER = "2026-01-02-hello";
const ID = `a-${FOLDER}`;
const EN = '<!--meta\n{"title": "Hello", "excerpt": "Hi"}\n-->\n<p>One</p>\n<table><tr><td>hand-written</td></tr></table>\n';
const MS = '<!--meta\n{"title": "Helo"}\n-->\n<p>Satu</p>\n<img src="img-usedbyms1.webp" alt="">\n';

let backend: FakeBackend;
let token: string;
let counter = 0;

beforeEach(() => {
    backend = new FakeBackend(
        {
            [`articles/${FOLDER}/en.html`]: EN,
            [`articles/${FOLDER}/ms.html`]: MS,
            [`articles/${FOLDER}/meta.json`]: '{\n  "tags": ["a"],\n  "author": "K000",\n  "custom": 1\n}\n',
            [`articles/${FOLDER}/thumb.svg`]: "<svg/>",
            [`articles/${FOLDER}/img-usedbyms1.webp`]: "x",
            [`articles/${FOLDER}/img-orphaned1.webp`]: "x",
            "assets/articles-index.json": JSON.stringify([{ folder: FOLDER, langs: { en: { title: "Hello" } } }]),
        },
        [
            ["Writer.One@gmail.com", "K001", "ya", ""],
            ["former@example.com", "K002", "tidak", ""],
            ["blank@example.com", "K003", "", ""],
        ],
    );
    token = backend.signIn("writerone@gmail.com");
});

const unique = (): string => `req${String(++counter).padStart(9, "0")}`;

function newDoc(over: Record<string, unknown> = {}): Record<string, unknown> {
    return { slug: "new-one", date: "2026-02-03", tags: ["x"], cover: "", langs: { id: { title: "Baru", html: "<p>Isi</p>", changed: true } }, ...over };
}

function publish(id: string, doc: unknown, extra: Record<string, unknown> = {}) {
    return backend.post({ action: "publish", token, id, requestId: unique(), doc, images: {}, ...extra });
}

/** What the browser would send back after opening the published article. */
function openArticle(): any {
    const { article } = backend.post({ action: "open", token, id: ID }).data;
    return { ...article, baseRev: article.rev };
}

describe("sign-in and whitelist", () => {
    test("only active rows get in; Gmail dots and letter case do not matter", () => {
        const code = (email: string) => backend.post({ action: "login", idToken: backend.addAccount(email) }).code;
        assert.equal(code("w.riterone@gmail.com"), undefined);
        assert.equal(code("former@example.com"), "not_listed");
        assert.equal(code("blank@example.com"), "not_listed");
        assert.equal(code("stranger@gmail.com"), "not_listed");
    });

    test("rejects tokens for another app, expired, unverified or not from Google", () => {
        const code = (claims: Record<string, string>) =>
            backend.post({ action: "login", idToken: backend.addAccount("writerone@gmail.com", claims) }).code;
        assert.equal(code({ aud: "someone-else" }), "login_failed");
        assert.equal(code({ exp: "1" }), "login_failed");
        assert.equal(code({ iss: "https://evil.test" }), "login_failed");
        assert.equal(code({ email_verified: "false" }), "login_failed");
        assert.equal(backend.post({ action: "login", idToken: "a.b.c" }).code, "login_failed");
    });

    test("every action needs a session, and a forged or expired one is refused", () => {
        const [body = "", signature = ""] = token.split(".");
        const forged = `${Buffer.from(JSON.stringify({ email: "writerone@gmail.com", exp: 9e15 })).toString("base64url")}.${signature}`;
        const expired = backend.sandbox["makeSession_"]("writerone@gmail.com", Date.now() - 1);
        for (const action of ["list", "open", "saveDraft", "deleteDraft", "publish", "topics", "saveTopics"]) {
            for (const bad of [undefined, "", "x.y", `${body}.`, forged, expired]) {
                assert.equal(backend.post({ action, token: bad }).code, "auth", `${action} with ${bad}`);
            }
        }
        assert.equal(backend.post({ action: "constructor", token }).code, "bad_request");
        assert.equal(backend.post("not json").code, "bad_request");
    });

    test("switching aktif to tidak ends an existing session at once", () => {
        assert.equal(backend.post({ action: "list", token }).ok, true);
        backend.editors[1]![2] = "tidak";
        assert.equal(backend.post({ action: "list", token }).code, "not_listed");
    });
});

describe("publishing a new article", () => {
    test("writes the files the site expects, in one commit without an email address", () => {
        const doc = newDoc({
            cover: "img-cover00001.webp",
            langs: { id: { title: 'Judul --> "aneh"', excerpt: "", html: '<p>Isi</p><figure><img src="img-foto000001.webp"></figure>', changed: true } },
        });
        const reply = publish("n-abcdefgh", doc, { images: { "img-cover00001.webp": WEBP, "img-foto000001.webp": WEBP } });
        assert.equal(reply.ok, true, JSON.stringify(reply));
        assert.equal(reply.data.folder, "2026-02-03-new-one");
        const read = (name: string) => backend.github.read(`articles/2026-02-03-new-one/${name}`);
        assert.equal(read("id.html"), '<!--meta\n{"title": "Judul --\\u003e \\"aneh\\""}\n-->\n<p>Isi</p>\n<figure><img src="img-foto000001.webp" alt=""></figure>\n');
        assert.deepEqual(JSON.parse(read("meta.json") ?? ""), { tags: ["x"], author: "K001", thumbnail: "img-cover00001.webp" });
        assert.ok(read("img-foto000001.webp") && read("img-cover00001.webp"));
        const commit = backend.github.commits.get(backend.github.head);
        assert.equal(commit?.message, "article: publish 2026-02-03-new-one (K001)");
        assert.deepEqual(plain(backend.log).map(row => row.slice(1)), [["writerone@gmail.com", "publish", "2026-02-03-new-one"]]);
    });

    test("refuses incomplete or invalid input without committing", () => {
        const before = backend.github.head;
        const code = (over: Record<string, unknown>) => publish("n-abcdefgh", newDoc(over)).code;
        assert.equal(code({ langs: {} }), "empty");
        assert.equal(code({ langs: { id: { title: "", html: "<p>x</p>", changed: true } } }), "no_title");
        assert.equal(code({ slug: "../evil" }), "bad_slug");
        assert.equal(code({ date: "2026-02-31" }), "bad_date");
        assert.equal(code({ slug: "hello" }), "slug_taken");
        assert.equal(code({ langs: { id: { title: "x", html: '<img src="img-missing001.webp">', changed: true } } }), "missing_image");
        assert.equal(publish("../../x", newDoc()).code, "bad_request");
        assert.equal(backend.github.head, before);
    });

    test("refuses files that are not the image they claim to be", () => {
        const code = (images: Record<string, string>) => publish("n-abcdefgh", newDoc(), { images }).code;
        assert.equal(code({ "img-aaaaaa1.webp": Buffer.from("<script>").toString("base64") }), "bad_image");
        assert.equal(code({ "en.html": WEBP }), "bad_image");
        assert.equal(code({ "../img-aaaaaa1.webp": WEBP }), "bad_image");
        assert.equal(code({ "img-aaaaaa1.webp": `UklGR${"A".repeat(7_500_000)}` }), "too_big");
    });
});

describe("updating an article", () => {
    test("untouched languages stay byte for byte, unknown meta.json keys survive, unused uploads go", () => {
        const doc = openArticle();
        doc.langs.id = { title: "Halo", excerpt: "", html: "<p>Satu</p>", changed: true };
        const reply = publish(ID, doc);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        const read = (name: string) => backend.github.read(`articles/${FOLDER}/${name}`);
        assert.equal(read("en.html"), EN);
        assert.equal(read("ms.html"), MS);
        assert.deepEqual(JSON.parse(read("meta.json") ?? ""), { tags: ["a"], author: "K000", custom: 1 });
        assert.equal(read("img-orphaned1.webp"), null);
        assert.ok(read("img-usedbyms1.webp") && read("thumb.svg"));
        assert.equal(reply.data.rev, openArticle().rev, "the returned rev must allow a next publish");
    });

    test("a language is only deleted when asked for, not when it is merely absent", () => {
        const doc = openArticle();
        delete doc.langs.ms;
        assert.equal(publish(ID, doc).ok, true);
        assert.equal(backend.github.read(`articles/${FOLDER}/ms.html`), MS);
        const next = openArticle();
        delete next.langs.ms;
        assert.equal(publish(ID, { ...next, removed: ["ms"] }).ok, true);
        assert.equal(backend.github.read(`articles/${FOLDER}/ms.html`), null);
    });

    test("somebody else's newer version is a conflict unless forced", () => {
        const doc = openArticle();
        doc.langs.en = { title: "Mine", html: "<p>Mine</p>", changed: true };
        backend.github.push("other", { [`articles/${FOLDER}/en.html`]: "<!--meta\n{}\n-->\n<p>Theirs</p>\n" });
        assert.equal(publish(ID, doc).code, "conflict");
        assert.equal(publish(ID, doc, { force: true }).ok, true);
        assert.match(backend.github.read(`articles/${FOLDER}/en.html`) ?? "", /Mine/);
    });

    test("an unrelated push during the commit is kept", () => {
        const doc = openArticle();
        doc.tags = ["b"];
        backend.github.beforeRefUpdate = () => backend.github.push("sync units", { "assets/units-index.json": "[]" });
        assert.equal(publish(ID, doc).ok, true);
        assert.equal(backend.github.read("assets/units-index.json"), "[]");
        assert.match(backend.github.read(`articles/${FOLDER}/meta.json`) ?? "", /"b"/);
    });

    test("repeating a request whose answer got lost succeeds without a second commit", () => {
        for (const [id, doc] of [["n-abcdefgh", newDoc()], [ID, { ...openArticle(), tags: ["again"] }]] as const) {
            const request = { action: "publish", token, id, requestId: unique(), doc, images: {} };
            const first = backend.post(request);
            const head = backend.github.head;
            const second = backend.post(request);
            assert.equal(second.ok, true, JSON.stringify(second));
            assert.equal(second.data.folder, first.data.folder);
            assert.equal(backend.github.head, head);
        }
    });
});

describe("drafts", () => {
    const save = (over: Record<string, unknown> = {}) =>
        backend.post({ action: "saveDraft", token, id: "n-abcdefgh", rev: "", newRev: unique(), doc: newDoc(), images: {}, ...over });

    test("round trip with images, then publishing removes the draft", () => {
        const doc = newDoc({ langs: { id: { title: "Draf", html: '<img src="img-foto000001.webp">', changed: true } } });
        assert.deepEqual(plain(save({ doc, images: { "img-foto000001.webp": WEBP } }).data.images), ["img-foto000001.webp"]);
        assert.equal(backend.github.files().size, 7, "drafts must never reach the public repository");
        assert.deepEqual(backend.post({ action: "list", token }).data.drafts.map((d: any) => [d.id, d.title, d.by]), [["n-abcdefgh", "Draf", "K001"]]);
        const { draft, article } = backend.post({ action: "open", token, id: "n-abcdefgh" }).data;
        assert.equal(article, null);
        assert.equal(draft.images["img-foto000001.webp"], WEBP);
        assert.equal(publish("n-abcdefgh", draft.doc, { images: draft.images }).ok, true);
        assert.deepEqual(backend.post({ action: "list", token }).data.drafts, []);
    });

    test("overwriting a version you have not seen is a conflict; a repeated save is not", () => {
        const first = save();
        assert.equal(save({ rev: first.data.rev }).ok, true);
        assert.equal(save({ rev: first.data.rev }).code, "conflict");
        assert.equal(save({ rev: first.data.rev, force: true }).ok, true);
        const newRev = unique();
        const again = { id: "n-otherone1", newRev };
        assert.equal(save(again).ok, true);
        assert.equal(save(again).ok, true);
    });

    test("the article keeps the author who started the draft", () => {
        backend.editors.push(["two@example.com", "K009", "ya", ""]);
        save();
        token = backend.signIn("two@example.com");
        assert.equal(publish("n-abcdefgh", newDoc()).ok, true);
        assert.match(backend.github.read("articles/2026-02-03-new-one/meta.json") ?? "", /"author": "K001"/);
    });
});

describe("dictionary topics on the home page", () => {
    const FILE = "assets/data/topics.json";
    const topic = (name: string, over: Record<string, unknown> = {}) =>
        ({ icon: "star", color: "accent-3", title: { en: name, id: "", ms: "" }, desc: { en: "", id: "", ms: "" }, ...over });
    const read = () => backend.post({ action: "topics", token }).data;
    const save = (topics: unknown, over: Record<string, unknown> = {}) => backend.post({ action: "saveTopics", token, topics, rev: read().rev, ...over });
    const published = () => JSON.parse(backend.github.read(FILE) ?? "null");

    test("reads and saves the list as one commit without an email address", () => {
        assert.deepEqual(plain(read()), { topics: [], rev: "" });
        const list = [topic("Basics"), topic("Food & Drink", { color: "#e0447c" })];
        const reply = save(list);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        assert.deepEqual(published(), list);
        assert.deepEqual(plain(read()), plain(reply.data));
        assert.equal(backend.github.commits.get(backend.github.head)?.message, "topics: update (K001)");
        assert.deepEqual(plain(backend.log).map(row => row.slice(1)), [["writerone@gmail.com", "topik", "2 topik"]]);
        assert.equal(save([list[1]]).ok, true);
        assert.deepEqual(published(), [list[1]]);
    });

    test("the file in the repository survives a round trip unchanged", () => {
        const text = readText(FILE);
        backend.github.push("real list", { [FILE]: text });
        assert.equal(save(read().topics.concat(topic("Zzz"))).ok, true);
        assert.equal(save(read().topics.slice(0, -1)).ok, true);
        assert.equal(backend.github.read(FILE), text);
    });

    test("somebody else's newer list is a conflict unless forced; a repeated request is not", () => {
        const { rev } = save([topic("One")]).data;
        backend.github.push("other", { [FILE]: JSON.stringify([topic("Theirs")]) });
        assert.equal(save([topic("Mine")], { rev }).code, "conflict");
        assert.equal(save([topic("Mine")], { rev, force: true }).ok, true);
        const head = backend.github.head;
        assert.equal(save([topic("Mine")], { rev }).ok, true);
        assert.equal(backend.github.head, head);
    });

    test("an unrelated push during the commit is kept", () => {
        backend.github.beforeRefUpdate = () => backend.github.push("sync units", { "assets/units-index.json": "[]" });
        assert.equal(save([topic("One")]).ok, true);
        assert.equal(backend.github.read("assets/units-index.json"), "[]");
        assert.equal(published().length, 1);
    });

    test("needs one name per topic and never stores anything unexpected", () => {
        const code = (topics: unknown) => save(topics).code;
        assert.equal(code([topic("")]), "bad_request");
        assert.equal(code([topic("Food"), topic(" food ")]), "bad_request");
        assert.equal(code("nope"), "bad_request");
        assert.equal(code(Array.from({ length: 101 }, (_, i) => topic(`T${i}`))), "too_big");
        assert.equal(published(), null);
        assert.equal(save([{ title: { en: " A\n B ", id: 5 }, icon: "../x", color: "red;}", evil: "<script>" }]).ok, true);
        assert.deepEqual(published(), [{ icon: "dictionary", color: "accent", title: { en: "A B", id: "5", ms: "" }, desc: { en: "", id: "", ms: "" } }]);
    });
});

describe("sanitizeHtml_", () => {
    const clean = (html: string): string => backend.sandbox["sanitizeHtml_"](html);

    test("keeps every element of the showcase article", () => {
        for (const lang of ["en", "id"]) {
            const body = readText(`articles/2026-09-02-style-showcase/${lang}.html`).replace(/^<!--meta[\s\S]*?-->\s*/, "");
            const squash = (html: string) => html.replace(/\s+/g, " ").replace(/> </g, "><").trim();
            assert.equal(squash(clean(body)), squash(body));
        }
    });

    test("removes everything that could run or load code", () => {
        const cases: [string, string][] = [
            ["<p onclick=alert(1) style='x'>a</p>", "<p>a</p>"],
            ["a<script>alert('</p>')</script>b", "ab"],
            ["a<SCRIPT>x", "a"],
            ["<svg><img src=x onerror=alert(1)></svg>b", "b"],
            ["<iframe src=//evil></iframe>x", "x"],
            ['<img src="javascript:alert(1)">', ""],
            ['<img src="data:text/html,x">', ""],
            ['<img src="../../secret.png">', ""],
            ['<img src=x.webp onerror="alert(1)" alt=\'"><script>\'>', '<img src="x.webp" alt="&quot;&gt;&lt;script&gt;">'],
            ['<a href="java\tscript:alert(1)">x</a>', "<a>x</a>"],
            ['<a href="&#106;avascript:alert(1)">x</a>', "<a>x</a>"],
            ['<a href="javascript&colon;alert(1)">x</a>', '<a href="javascript&amp;colon;alert(1)">x</a>'],
            ["<scr<script>ipt>alert(1)</script>", "&lt;scr"],
            ["<!-- <p>x</p> --><b>y</b>", "<strong>y</strong>"],
            ["1 < 2 &amp; 3 & 4 &lt;b&gt;", "1 &lt; 2 &amp; 3 &amp; 4 &lt;b&gt;"],
            ['<a href="https://x.test/?a=1&amp;b=2" target=_blank>x</a>', '<a href="https://x.test/?a=1&amp;b=2">x</a>'],
        ];
        for (const [input, expected] of cases) assert.equal(clean(input), expected, input);
    });

    test("is stable: cleaning twice changes nothing", () => {
        const once = clean('<p>a &amp; b</p><pre><code>if (a &lt; b) {\n\n  x();\n}</code></pre><ul><li>x<ul><li>y</li></ul></li></ul>');
        assert.equal(clean(once), once);
    });
});

test("every error code of the backend has a message in the editor", () => {
    const codes = new Set([...readText("apps-script/Code.gs").matchAll(/appError_\((?:[^"()]*\? )?"(\w+)"(?: : "(\w+)")?/g)].flatMap(m => [m[1], m[2]]).filter(Boolean));
    assert.ok(codes.has("github_token") && codes.has("github") && codes.has("conflict"));
    const dictionary = readJson("assets/lang/en.json") as Record<string, string>;
    assert.deepEqual([...codes, "server", "network"].filter(code => !dictionary[`editor.err.${code}`]), []);
});
