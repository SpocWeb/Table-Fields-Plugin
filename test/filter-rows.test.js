"use strict";

/*
 * Spec of plan table-column-filters part P1: the filter rows (`__h:` / `__s:` cells, one token each),
 * matching a cell value against a token, and which data rows a table shows.
 * Decision rows CF1-CF7 and CF16-CF18 in the plan's DECISIONS.md. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const P1 = { skip: "pending: plan table-column-filters P1" };

const ctx = loadPlugin();
const { columnKind, tokenMatches, cellVisible, visibleDataRows, fixedFilterRows, resolveTable, findSmartTables } = ctx;
// Values made inside the vm context have other prototypes: compare them as plain JSON.
const plain = (x) => JSON.parse(JSON.stringify(x));

// Filter rows share rows across columns like option rows (CF17): row k holds the k-th token of each column.
const TYPED = [
	"| Task | Status | Cost |",
	"| --- | --- | --- |",
	"| __text | __select | __float |",
	"| - | __Todo | - |",
	"| - | __Done | - |",
	"| - | __h:Done | __h:10> |",
	"| - | __h:- | __s:6>5 |",
	"| a | Todo | 3 |",
	"| b | Done | 5.5 |",
	"| c |  | 12 |",
	"| d | Todo | 20 |",
];

test("CF16: __h: and __s: cells are config rows that fill col.hide and col.show, one token per cell, not options", P1, () => {
	const r = resolveTable(TYPED, 0, TYPED.length - 1);
	const cols = r.config.cols;
	assert.deepStrictEqual(plain(cols[1].options), ["Todo", "Done"]);
	assert.deepStrictEqual(plain(cols[1].hide), ["Done", "-"]);
	assert.deepStrictEqual(plain(cols[2].hide), ["10>"]);
	assert.deepStrictEqual(plain(cols[2].show), ["6>5"]);
	assert.deepStrictEqual(plain(cols[0].hide), []);
	assert.deepStrictEqual(plain(cols[0].show), []);
	assert.ok(r.configLines.includes(5) && r.configLines.includes(6));
});

test("CF16, CF18: a space after the colon, the long names __hide: / __show: and \\| are read; ; is no separator", P1, () => {
	const lines = TYPED.slice(0, 5).concat(["| __hide:a\\|b | __h: Done | __show: 6>5 |", "| __h:x;y | - | - |"], TYPED.slice(7));
	const cols = resolveTable(lines, 0, lines.length - 1).config.cols;
	assert.deepStrictEqual(plain(cols[0].hide), ["a|b", "x;y"]);
	assert.deepStrictEqual(plain(cols[1].hide), ["Done"]);
	assert.deepStrictEqual(plain(cols[2].show), ["6>5"]);
});

test("CF1: a table typed by a metadata table reads __h: without a type row", P1, () => {
	const lines = ["| Column | Type |", "| --- | --- |", "| Cost | float |", "", "| Name | Cost |", "| --- | --- |", "| - | __h:10> |", "| a | 5 |"];
	const r = resolveTable(lines, 4, 7);
	assert.strictEqual(r.config.cols[1].type, "float");
	assert.deepStrictEqual(plain(r.config.cols[1].hide), ["10>"]);
	assert.deepStrictEqual(plain(r.configLines), [6]);
});

test("CF7: a table typed by the older comment reads __h: rows too, types from the comment", P1, () => {
	const lines = [
		'<!-- table-fields id="t" v="1"',
		"cols:",
		'  - {name: "Task", type: "text"}',
		'  - {name: "Status", type: "select", options: ["Todo","Done"]}',
		"-->",
		"",
		"| Task | Status |",
		"| --- | --- |",
		"| - | __h:Done |",
		"| a | Todo |",
	];
	const r = resolveTable(lines, 6, 9);
	assert.ok(r.comment);
	assert.strictEqual(r.config.cols[1].type, "select");
	assert.deepStrictEqual(plain(r.config.cols[1].options), ["Todo", "Done"]);
	assert.deepStrictEqual(plain(r.config.cols[1].hide), ["Done"]);
	assert.deepStrictEqual(plain(r.configLines), [8]);
});

test("CF19, CF20: upper>lower includes the lower bound only; an open end is a missing bound; equal numbers match in any spelling", P1, () => {
	assert.strictEqual(tokenMatches("10>", "9.99", "number"), true);
	assert.strictEqual(tokenMatches("10>", "10", "number"), false);
	assert.strictEqual(tokenMatches("20>10", "10", "number"), true);
	assert.strictEqual(tokenMatches("20>10", "19.9", "number"), true);
	assert.strictEqual(tokenMatches("20>10", "20", "number"), false);
	assert.strictEqual(tokenMatches(">20", "20", "number"), true);
	assert.strictEqual(tokenMatches(">20", "19.9", "number"), false);
	assert.strictEqual(tokenMatches("1.50", "1.5", "number"), true);
	assert.strictEqual(tokenMatches("50>", "40%", "number"), true);
	assert.strictEqual(tokenMatches("10>", "abc", "number"), false);
});

test("CF19: negative bounds: >-2, -5> and 5>-2", P1, () => {
	assert.strictEqual(tokenMatches(">-2", "-2", "number"), true);
	assert.strictEqual(tokenMatches(">-2", "0", "number"), true);
	assert.strictEqual(tokenMatches(">-2", "-2.5", "number"), false);
	assert.strictEqual(tokenMatches("-5>", "-7", "number"), true);
	assert.strictEqual(tokenMatches("-5>", "-5", "number"), false);
	assert.strictEqual(tokenMatches("5>-2", "-2", "number"), true);
	assert.strictEqual(tokenMatches("5>-2", "4.9", "number"), true);
	assert.strictEqual(tokenMatches("5>-2", "5", "number"), false);
});

test("CF21: a range with the smaller bound first is read as the same range", P1, () => {
	assert.strictEqual(tokenMatches("2>5", "3", "number"), true);
	assert.strictEqual(tokenMatches("2>5", "5", "number"), false);
	assert.strictEqual(tokenMatches("-2>5", "-2", "number"), true);
	assert.strictEqual(tokenMatches("2026-03-01>2026-04-01", "2026-03-15", "date"), true);
});

test("CF2: date ranges compare date and time, a bound without time is midnight", P1, () => {
	assert.strictEqual(tokenMatches("2026-04-01>2026-03-01", "2026-03-31_23:59", "date"), true);
	assert.strictEqual(tokenMatches("2026-04-01>2026-03-01", "2026-04-01", "date"), false);
	assert.strictEqual(tokenMatches("2026-04-01>2026-03-01", "2026-03-01", "date"), true);
	assert.strictEqual(tokenMatches("2026-03-01>", "2026-02-28T12:00", "date"), true);
	assert.strictEqual(tokenMatches(">2026-03-01_12:00", "2026-03-01_11:59", "date"), false);
});

test("CF2: timespan ranges compare the length, bounds as clock or ISO", P1, () => {
	assert.strictEqual(tokenMatches("2:00:00>1:00:00", "PT1H30M", "timespan"), true);
	assert.strictEqual(tokenMatches("2:00:00>1:00:00", "2:00:00", "timespan"), false);
	assert.strictEqual(tokenMatches("PT1H>", "0:59:59", "timespan"), true);
});

test("CF2: - matches blank cells, other tokens match the exact text, > is literal outside range columns", P1, () => {
	assert.strictEqual(tokenMatches("-", "", "number"), true);
	assert.strictEqual(tokenMatches("-", "-", null), true);
	assert.strictEqual(tokenMatches("-", "x", null), false);
	assert.strictEqual(tokenMatches("Done", "Done", null), true);
	assert.strictEqual(tokenMatches("Done", "done", null), false);
	assert.strictEqual(tokenMatches("a>b", "a>b", null), true);
	assert.strictEqual(tokenMatches("5>2", "3", null), false);
	assert.strictEqual(tokenMatches("[x]", "[x]", null), true);
});

test("CF21: reversed ranges of range columns are rewritten larger first, the rest of the table kept", P1, () => {
	const lines = [
		"| Task | Cost | Due | Note |",
		"| --- | --- | --- | --- |",
		"| __text | __float | __date | __text |",
		"| __h:2>5 | __h:2>5 | __s:2026-03-01>2026-04-01 | __h:2>5 |",
		"| - | __hide:-2>5 | __h:2026-04-01> | - |",
		"| a | 3 | 2026-03-15 | x |",
	];
	const t = findSmartTables(lines.join("\n"))[0];
	const out = plain(fixedFilterRows(lines, t));
	assert.deepStrictEqual(out.changed, [3, 4]);
	assert.strictEqual(out.lines[3], "| __h:2>5 | __h:5>2 | __s:2026-04-01>2026-03-01 | __h:2>5 |");
	assert.strictEqual(out.lines[4], "| - | __hide:5>-2 | __h:2026-04-01> | - |");
	assert.deepStrictEqual(out.lines.slice(0, 3).concat(out.lines.slice(5)), lines.slice(0, 3).concat(lines.slice(5)));
	assert.deepStrictEqual(plain(fixedFilterRows(out.lines, findSmartTables(out.lines.join("\n"))[0])).changed, []);
});

test("CF2: the range kind comes from the type, an untyped column of numbers is a number column", P1, () => {
	for (const type of ["int", "float", "currency", "percentage"]) {
		assert.strictEqual(columnKind({ type }, ["1"]), "number", type);
	}
	assert.strictEqual(columnKind({ type: "date" }, ["2026-01-01"]), "date");
	assert.strictEqual(columnKind({ type: "timespan" }, ["1:00:00"]), "timespan");
	assert.strictEqual(columnKind({ type: "text" }, ["1", "2,5", "-", ""]), "number");
	assert.strictEqual(columnKind({ type: "text" }, ["1", "x"]), null);
	assert.strictEqual(columnKind({ type: "select" }, ["1"]), null);
	assert.strictEqual(columnKind({ type: "checkbox" }, ["[x]"]), null);
});

test("CF3: __s alone shows only its values, __h alone hides its values, together __s is the exception", P1, () => {
	const none = { hide: [], show: [] };
	const hideOnly = { hide: ["100>"], show: [] };
	const showOnly = { hide: [], show: ["50>42"] };
	const both = { hide: ["100>"], show: ["50>42"] };
	assert.strictEqual(cellVisible("5", none, "number"), true);
	assert.strictEqual(cellVisible("5", hideOnly, "number"), false);
	assert.strictEqual(cellVisible("120", hideOnly, "number"), true);
	assert.strictEqual(cellVisible("45", showOnly, "number"), true);
	assert.strictEqual(cellVisible("120", showOnly, "number"), false);
	assert.strictEqual(cellVisible("5", both, "number"), false);
	assert.strictEqual(cellVisible("45", both, "number"), true);
	assert.strictEqual(cellVisible("99", both, "number"), false);
	assert.strictEqual(cellVisible("120", both, "number"), true);
});

test("CF3: a data row is shown when every column shows its value", P1, () => {
	const t = findSmartTables(TYPED.join("\n"))[0];
	// a: Todo, 3 -> Cost 3 hidden by 10>; b: Done hidden; c: blank Status hidden; d: Todo, 20 shown.
	assert.deepStrictEqual(plain(visibleDataRows(TYPED, t)), [false, false, false, true]);
	const exception = TYPED.map((l) => l.replace("| a | Todo | 3 |", "| a | Todo | 5.2 |"));
	assert.deepStrictEqual(plain(visibleDataRows(exception, findSmartTables(exception.join("\n"))[0])), [true, false, false, true]);
});
