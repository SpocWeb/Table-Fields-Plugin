"use strict";

/*
 * Spec of the primary key (decisions PK1-PK5, AI root skills/ByteSafeEdit/plans/DECISIONS.md#primary-key):
 * keyed cells `__k:<n>` (long name `__key:<n>`) in a config row mark the key columns and their order;
 * the data rows must differ in the key. Empty cells are an ordinary value (PK2); int, float, currency,
 * percentage and timespan cells compare by number, everything else as case-sensitive text (PK3).
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const ctx = loadPlugin();
const { findSmartTables, duplicateKeys, duplicateKeysNotice, linesWithKey, withFilterRows, addKeyItems, keyValueOf } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));
const tableOf = (lines) => findSmartTables(lines.join("\n"))[0];
const dupRows = (lines) => plain(duplicateKeys(lines, tableOf(lines)).groups.map((g) => g.rows));

const TABLE = [
	"| Code | Date | Hours |",
	"| --- | --- | --- |",
	"| __text | __date | __float |",
	"| __k:1 | __key:2 | - |",
	"| C001 | 2026-03-01 | 5 |",
	"| C002 | 2026-03-02 | 3 |",
	"| C002 | 2026-03-02 | 1 |",
	"| C002 | 2026-03-03 | 1 |",
	"",
	"after",
];

test("PK1: __k: and __key: cells give the key columns in key order; no cell, no key", () => {
	assert.deepStrictEqual(plain(tableOf(TABLE).config.key), [0, 1]);
	const swapped = TABLE.slice();
	swapped[3] = "| __k:2 | __k:1 | - |";
	assert.deepStrictEqual(plain(tableOf(swapped).config.key), [1, 0]);
	const none = TABLE.filter((_, i) => i !== 3);
	assert.deepStrictEqual(plain(tableOf(none).config.key), []);
	assert.strictEqual(duplicateKeys(none, tableOf(none)), null);
});

test("PK1: the key is no enumerable config field (the render key stays the same)", () => {
	assert.ok(!Object.keys(tableOf(TABLE).config).includes("key"));
});

test("PK1/PK4: a composite key is duplicate only when every key column repeats", () => {
	const d = duplicateKeys(TABLE, tableOf(TABLE));
	assert.deepStrictEqual(plain(d.groups), [{ values: ["C002", "2026-03-02"], rows: [1, 2] }]);
	assert.deepStrictEqual([...d.rows.keys()], [1, 2]);
});

test("PK2: an empty key cell is an ordinary value", () => {
	const lines = ["| Code | Name |", "| --- | --- |", "| __text | __text |", "| __k:1 | - |", "|  | a |", "|  | b |", "| X | c |"];
	assert.deepStrictEqual(dupRows(lines), [[0, 1]]);
	assert.match(duplicateKeysNotice(tableOf(lines).config.cols, [0], duplicateKeys(lines, tableOf(lines)).groups), /\(empty\): rows 1, 2/);
});

test("PK3: numbers compare by value, text is case-sensitive", () => {
	const lines = ["| Id | Name |", "| --- | --- |", "| __float | __text |", "| __k:1 | - |", "| 5 | a |", "| 5.0 | b |", "| 6 | c |"];
	assert.deepStrictEqual(dupRows(lines), [[0, 1]]);
	const text = ["| Name | X |", "| --- | --- |", "| __text | - |", "| __k:1 | - |", "| Abc | 1 |", "| abc | 2 |", "| Abc  | 3 |"];
	assert.deepStrictEqual(dupRows(text), [[0, 2]], "trimmed, Abc and abc differ");
	assert.notStrictEqual(keyValueOf("5", { type: "text" }, false), keyValueOf("5", { type: "float" }, false));
	assert.strictEqual(keyValueOf("[x]", { type: "checkbox" }, false), keyValueOf("[X]", { type: "checkbox" }, false));
});

test("PK3: an untyped column of numbers compares by value", () => {
	// The empty type cell makes Id a text column; its cells are all numbers.
	const lines = ["| Id | Name |", "| --- | --- |", "| - | __text |", "| __k:1 | - |", "| 7 | a |", "| 7.0 | b |"];
	assert.deepStrictEqual(dupRows(lines), [[0, 1]]);
});

test("PK9: <a id> anchors in key cells are ignored", () => {
	const lines = ["| Code | X |", "| --- | --- |", "| __text | - |", "| __k:1 | - |",
		"| <a id=\"eur\"></a>EUR | 1 |", "| EUR | 2 |", "| <a id='usd'></a> USD | 3 |", "| USD<A ID=\"u\"></A> | 4 |", "| GBP | 5 |"];
	assert.deepStrictEqual(dupRows(lines), [[0, 1], [2, 3]]);
	assert.strictEqual(keyValueOf("<a id=\"n\"></a>5", { type: "float" }, false), keyValueOf("5", { type: "float" }, false));
	assert.strictEqual(keyValueOf("<a id=\"n\"></a>", { type: "text" }, false), "", "an anchor alone is an empty key");
	assert.strictEqual(keyValueOf("<a id=\"zh\">Zürich,Canton</a>", { type: "text" }, false), keyValueOf("Zürich,Canton", { type: "text" }, false), "a wrapping anchor keeps its text");
	assert.strictEqual(keyValueOf("<a id=\"zh\">[[A/Zürich|Zürich]]</a> ", { type: "text" }, false), keyValueOf("[[A/Zürich|Zürich]]", { type: "text" }, false));
	assert.notStrictEqual(keyValueOf("<a href=\"x\">EUR</a>", { type: "text" }, false), keyValueOf("EUR", { type: "text" }, false), "other tags stay");
});

test("PK4: rows a filter hides still count", () => {
	const lines = ["| Code | State |", "| --- | --- |", "| __text | __text |", "| __k:1 | __h:old |", "| A | new |", "| A | old |"];
	assert.deepStrictEqual(dupRows(lines), [[0, 1]]);
});

test("PK4: the notice names the key columns and the rows of each duplicate, at most 5 keys", () => {
	const t = tableOf(TABLE);
	const text = duplicateKeysNotice(t.config.cols, t.config.key, duplicateKeys(TABLE, t).groups);
	assert.strictEqual(text, "Table Fields: 1 duplicate key (Code, Date)\nC002 · 2026-03-02: rows 2, 3");
	const many = Array.from({ length: 7 }, (_, i) => ({ values: ["K" + i], rows: [0, 1] }));
	assert.match(duplicateKeysNotice([{ name: "Code" }], [0], many), /7 duplicate keys \(Code\)[\s\S]*\.\.\. and 2 more$/);
});

test("PK5: linesWithKey writes __k:<n> in key order into a config row and removes the old cells", () => {
	const t = tableOf(TABLE);
	const r = plain(linesWithKey(TABLE, t, [2, 0], false));
	assert.deepStrictEqual(r.lines.slice(0, 5), ["| Code | Date | Hours |", "| --- | --- | --- |", "| __text | __date | __float |", "| __k:2 | - | __k:1 |", "| C001 | 2026-03-01 | 5 |"]);
	assert.strictEqual(r.to, t.lastRowLine);
	const removed = plain(linesWithKey(TABLE, t, [], false));
	assert.deepStrictEqual(removed.lines.slice(2, 4), ["| __text | __date | __float |", "| C001 | 2026-03-01 | 5 |"], "the emptied key row goes");
	assert.strictEqual(removed.to, t.lastRowLine - 1);
});

test("PK5: a new key goes into a new config row after the type row when no row has room", () => {
	const lines = ["| Code | Name |", "| --- | --- |", "| __text | __text |", "| A | x |"];
	const r = plain(linesWithKey(lines, tableOf(lines), [0], false));
	assert.deepStrictEqual(r.lines, ["| Code | Name |", "| --- | --- |", "| __text | __text |", "| __k:1 | - |", "| A | x |"]);
	assert.deepStrictEqual(plain(tableOf(r.lines).config.key), [0]);
});

test("PK1: a filter cell that shares a row with key or sort cells is still replaced by the filter popup", () => {
	const lines = ["| Code | State |", "| --- | --- |", "| __text | __text |", "| __k:1 | __h:old |", "| A | new |"];
	const out = plain(withFilterRows(lines, tableOf(lines), 1, [], []));
	assert.deepStrictEqual(out.slice(2, 5), ["| __text | __text |", "| __k:1 | - |", "| A | new |"]);
	const sorted = ["| Code | State |", "| --- | --- |", "| __text | __text |", "| __o:1 | __h:old |", "| A | new |"];
	assert.deepStrictEqual(plain(withFilterRows(sorted, tableOf(sorted), 1, ["new"], [])).slice(3, 4), ["| __o:1 | __h:new |"]);
});

test("PK5: the header menu adds the next key column, removes one, or removes the key", () => {
	const menuOf = (colIndex, keys) => {
		const items = [];
		const menu = {
			addItem(fn) {
				const item = { title: "", setTitle(t) { this.title = t; return this; }, setIcon() { return this; }, onClick(f) { this.click = f; return this; } };
				fn(item);
				items.push(item);
			},
		};
		const written = [];
		addKeyItems(menu, colIndex, keys, (cols) => written.push(plain(cols)));
		return { items, written };
	};
	let m = menuOf(1, []);
	assert.deepStrictEqual(m.items.map((i) => i.title), ["Primary key: this column"]);
	m.items[0].click();
	assert.deepStrictEqual(m.written, [[1]]);
	m = menuOf(2, [0, 1]);
	assert.deepStrictEqual(m.items.map((i) => i.title), ["Primary key: add as column 3", "Remove primary key"]);
	m.items[0].click();
	m.items[1].click();
	assert.deepStrictEqual(m.written, [[0, 1, 2], []]);
	m = menuOf(0, [0, 1]);
	assert.deepStrictEqual(m.items.map((i) => i.title), ["Primary key: remove this column", "Remove primary key"]);
	m.items[0].click();
	assert.deepStrictEqual(m.written, [[1]]);
});
