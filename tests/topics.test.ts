import assert from "node:assert/strict";
import { describe, test } from "node:test";
import vm from "node:vm";

import { plain, readJson, readText } from "./helpers.ts";

type Texts = Record<"en" | "id" | "ms", string>;
type Topic = { icon: string; color: string; title: Texts; desc: Texts };

const topics = readJson("assets/data/topics.json") as Topic[];
const icons = new Set([...readText("assets/icons.svg").matchAll(/<symbol id="([\w-]+)"/g)].map(m => m[1] ?? ""));
const colors = new Set([...readText("assets/style.css").matchAll(/--(accent(?:-\d+)?):/g)].map(m => m[1] ?? ""));

/** assets/js/topics.js without a page. */
function loadTopics(): { fold(name: unknown): string; split(en: string, id: string, ms: string): Texts[] } {
    const window: Record<string, unknown> = {};
    vm.runInNewContext(readText("assets/js/topics.js"), { window, document: { addEventListener() {} } });
    return window.MskTopics as never;
}

// The editor publishes to this file, so these rules must not be stricter than the ones in Code.gs.
describe("assets/data/topics.json", () => {
    test("every topic has a name of its own, an existing icon and an existing colour", () => {
        const problems: string[] = [];
        const seen = new Set<string>();
        for (const { icon, color, title, desc } of topics) {
            const name = title.en.trim().toLowerCase();
            if (!name || seen.has(name)) problems.push(`"${title.en}": empty or used twice`);
            seen.add(name);
            if (!icons.has(icon)) problems.push(`${title.en}: no icon "${icon}" in assets/icons.svg`);
            if (!colors.has(color) && !/^#[0-9a-f]{6}$/.test(color)) problems.push(`${title.en}: unknown colour "${color}"`);
            for (const texts of [title, desc]) assert.deepEqual(Object.keys(texts).sort(), ["en", "id", "ms"], title.en);
        }
        assert.deepEqual(problems, []);
    });
});

describe("topic editor", () => {
    test("offers only icons and colours that exist", () => {
        const source = readText("assets/js/editor-topics.js");
        const offered = [...(/const ICONS = \[([^\]]+)\]/.exec(source)?.[1] ?? "").matchAll(/"([\w-]+)"/g)].map(m => m[1] ?? "");
        assert.ok(offered.length > 30);
        assert.deepEqual(offered.filter(icon => !icons.has(icon)), []);
        assert.equal(new Set(offered).size, offered.length);
        const count = Number(/length: (\d+)/.exec(source)?.[1]);
        assert.equal(count + 1, colors.size);
        for (let n = 2; n < count + 2; n++) assert.ok(colors.has(`accent-${n}`), `accent-${n}`);
    });
});

describe("topics of a word in the dictionary sheet", () => {
    const { fold, split } = loadTopics();

    test("names are compared without regard to capitals and extra spaces", () => {
        assert.equal(fold("  Food  &  Drink "), fold("food & drink"));
        assert.equal(fold(undefined), "");
    });

    test("the three columns are matched by position, also when one is shorter", () => {
        assert.deepEqual(plain(split("Formal; Basics", "Formal; Kata Dasar", "Formal")), [
            { en: "Formal", id: "Formal", ms: "Formal" },
            { en: "Basics", id: "Kata Dasar", ms: "" },
        ]);
        assert.deepEqual(plain(split("", " ; ", "")), []);
    });
});
