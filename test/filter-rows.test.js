"use strict";

/*
 * Spec of plan table-column-filters part P1: the `__hide:` / `__show:` keyed config rows, the token
 * syntax of their cells, matching a cell value against a token, and which data rows a table shows.
 * Decision rows CF1-CF4 in the plan's DECISIONS.md. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const P1 = { skip: "pending: plan table-column-filters P1" };

const ctx = loadPlugin();
const { parseFilterCell, filterCellText, columnKind, tokenMatches, cellVisible, visibleDataRows, resolveTable, findSmartTables } = ctx;
// Values made inside the vm context have other prototypes: compare them as plain JSON.
const plain = (x) => JSON.parse(JSON.stringify(x));

test("a filter cell is split at ; with \\; and \\| kept inside a token", P1, () => {
	assert.deepStrictEqual(plain(parseFilterCell("Done;Todo")), ["Done", "Todo"]);
	assert.deepStrictEqual(plain(parseFilterCell(" a\\;b ;  c ")), ["a;b", "c"]);
	assert.deepStrictEqual(plain(parseFilterCell("x\\|y;-")), ["x|y", "-"]);
	assert.deepStrictEqual(plain(parseFilterCell("")), []);
});

test("tokens are written back escaped and read back unchanged", P1, () => {
	const tokens = ["a;b", "c", "x|y", "..10", "-"];
	assert.strictEqual(filterCellText(tokens), "a\\;b;c;x\\|y;..10;-");
	assert.deepStrictEqual(plain(parseFilterCell(filterCellText(tokens))), tokens);
});

const TYPED = [
	"| Task | Status | Cost |",
	"| --- | --- | --- |",
	"| __text | __select | __float |",
	"| - | __Todo | - |",
	"| - | __Done | - |",
	"| - | __hide:Done;- | __hide:..10 |",
	"| - | - | __show:5..6 |",
	"| a | Todo | 3 |",
	"| b | Done | 5.5 |",
	"| c |  | 12 |",
	"| d | Todo | 20 |",
];

test("CF1: __hide: and __show: rows are config rows that fill col.hide and col.show, not options", P1, () => {
	const r = resolveTable(TYPED, 0, TYPED.length - 1);
	const cols = r.config.cols;
	assert.deepStrictEqual(plain(cols[1].options), ["Todo", "Done"]);
	assert.deepStrictEqual(plain(cols[1].hide), ["Done", "-"]);
	assert.deepStrictEqual(plain(cols[2].hide), ["..10"]);
	assert.deepStrictEqual(plain(cols[2].show), ["5..6"]);
	assert.deepStrictEqual(plain(cols[0].hide), []);
	assert.deepStrictEqual(plain(cols[0].show), []);
	assert.ok(r.configLines.includes(5) && r.configLines.includes(6));
});

test("CF1: a table typed by a metadata table reads __hide: without a type row", P1, () => {
	const lines = ["| Column | Type |", "| --- | --- |", "| Cost | float |", "", "| Name | Cost |", "| --- | --- |", "| - | __hide:..10 |", "| a | 5 |"];
	const r = resolveTable(lines, 4, 7);
	assert.strictEqual(r.config.cols[1].type, "float");
	assert.deepStrictEqual(plain(r.config.cols[1].hide), ["..10"]);
	assert.deepStrictEqual(plain(r.configLines), [6]);
});

test("CF7: a table typed by the older comment reads __hide: rows too, types from the comment", P1, () => {
	const lines = [
		'<!-- table-fields id="t" v="1"',
		"cols:",
		'  - {name: "Task", type: "text"}',
		'  - {name: "Status", type: "select", options: ["Todo","Done"]}',
		"-->",
		"",
		"| Task | Status |",
		"| --- | --- |",
		"| - | __hide:Done |",
		"| a | Todo |",
	];
	const r = resolveTable(lines, 6, 9);
	assert.ok(r.comment);
	assert.strictEqual(r.config.cols[1].type, "select");
	assert.deepStrictEqual(plain(r.config.cols[1].options), ["Todo", "Done"]);
	assert.deepStrictEqual(plain(r.config.cols[1].hide), ["Done"]);
	assert.deepStrictEqual(plain(r.configLines), [8]);
});

test("CF2: number ranges are half open, open at a missing end; equal numbers match in any spelling", P1, () => {
	assert.strictEqual(tokenMatches("..10", "9.99", "number"), true);
	assert.strictEqual(tokenMatches("..10", "10", "number"), false);
	assert.strictEqual(tokenMatches("10..20", "10", "number"), true);
	assert.strictEqual(tokenMatches("10..20", "19.9", "number"), true);
	assert.strictEqual(tokenMatches("10..20", "20", "number"), false);
	assert.strictEqual(tokenMatches("20..", "20", "number"), true);
	assert.strictEqual(tokenMatches("1.50", "1.5", "number"), true);
	assert.strictEqual(tokenMatches("..50", "40%", "number"), true);
	assert.strictEqual(tokenMatches("..10", "abc", "number"), false);
});

test("CF2: date ranges compare date and time, a bound without time is midnight", P1, () => {
	assert.strictEqual(tokenMatches("2026-03-01..2026-04-01", "2026-03-31_23:59", "date"), true);
	assert.strictEqual(tokenMatches("2026-03-01..2026-04-01", "2026-04-01", "date"), false);
	assert.strictEqual(tokenMatches("2026-03-01..2026-04-01", "2026-03-01", "date"), true);
	assert.strictEqual(tokenMatches("..2026-03-01", "2026-02-28T12:00", "date"), true);
	assert.strictEqual(tokenMatches("2026-03-01_12:00..", "2026-03-01_11:59", "date"), false);
});

test("CF2: timespan ranges compare the length, bounds as clock or ISO", P1, () => {
	assert.strictEqual(tokenMatches("1:00:00..2:00:00", "PT1H30M", "timespan"), true);
	assert.strictEqual(tokenMatches("1:00:00..2:00:00", "2:00:00", "timespan"), false);
	assert.strictEqual(tokenMatches("..PT1H", "0:59:59", "timespan"), true);
});

test("CF2: - matches blank cells, other tokens match the exact text, .. is literal outside range columns", P1, () => {
	assert.strictEqual(tokenMatches("-", "", "number"), true);
	assert.strictEqual(tokenMatches("-", "-", null), true);
	assert.strictEqual(tokenMatches("-", "x", null), false);
	assert.strictEqual(tokenMatches("Done", "Done", null), true);
	assert.strictEqual(tokenMatches("Done", "done", null), false);
	assert.strictEqual(tokenMatches("a..b", "a..b", null), true);
	assert.strictEqual(tokenMatches("[x]", "[x]", null), true);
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

test("CF3: __show alone shows only its values, __hide alone hides its values, together __show is the exception", P1, () => {
	const none = { hide: [], show: [] };
	const hideOnly = { hide: ["..100"], show: [] };
	const showOnly = { hide: [], show: ["42..50"] };
	const both = { hide: ["..100"], show: ["42..50"] };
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
	// a: Todo, 3 -> Cost 3 hidden by ..10; b: Done hidden; c: blank Status hidden; d: Todo, 20 shown.
	assert.deepStrictEqual(plain(visibleDataRows(TYPED, t)), [false, false, false, true]);
	const exception = TYPED.map((l) => l.replace("| a | Todo | 3 |", "| a | Todo | 5.2 |"));
	assert.deepStrictEqual(plain(visibleDataRows(exception, findSmartTables(exception.join("\n"))[0])), [true, false, false, true]);
});
