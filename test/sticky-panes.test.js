"use strict";

/*
 * Spec of plan table-sticky-rows-columns (AI root skills/ByteSafeEdit/plans), part P1: frozen
 * panes of a table. The header of a smart table is sticky; a keyed cell `__f:<rows>` freezes the
 * columns through its own column and <rows> data rows below the header (SP5, SP8). The freeze is
 * table state, not the columns' definition: it never changes the render key. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const ctx = loadPlugin();
const { findSmartTables, freezeOffsets, frozenBodyCount, withFreezeCell, linesWithFreeze, withFilterRows, renderKeyText, stickyRules } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));
const P1 = { skip: "pending: plan table-sticky-rows-columns P1" };
const P2 = { skip: "pending: plan table-sticky-rows-columns P2" };

const TABLE = [
	"| Task | Status | Hours |",
	"| --- | --- | --- |",
	"| __text | __select | __float |",
	"| - | __Todo | - |",
	"| - | __Done | - |",
	"| a | Todo | 3 |",
	"| b | Done | 2 |",
	"| c | Todo | 1 |",
	"",
	"after",
];

const tableOf = (lines) => findSmartTables(lines.join("\n"))[0];
const withRow = (row, at = 5) => TABLE.slice(0, at).concat([row], TABLE.slice(at));

test("SP5: a table without __f has no freeze", P1, () => {
	assert.strictEqual(tableOf(TABLE).config.freeze, null);
});

test("SP5, SP8: __f:<rows> freezes the columns through its own column and <rows> data rows", P1, () => {
	const t = tableOf(withRow("| - | __f:2 | - |"));
	assert.deepStrictEqual(plain(t.config.freeze), { cols: 2, rows: 2 });
	assert.ok(t.configLines.includes(5), "the freeze row is a config row, not data");
	assert.strictEqual(t.typeLine, 2, "the type row is still found");
});

test("SP5: a space after the colon is read; empty or invalid rows read as 0", P1, () => {
	assert.deepStrictEqual(plain(tableOf(withRow("| __f: 3 | - | - |")).config.freeze), { cols: 1, rows: 3 });
	assert.deepStrictEqual(plain(tableOf(withRow("| __f: | - | - |")).config.freeze), { cols: 1, rows: 0 });
	assert.deepStrictEqual(plain(tableOf(withRow("| __f:x | - | - |")).config.freeze), { cols: 1, rows: 0 });
	assert.deepStrictEqual(plain(tableOf(withRow("| __f:-2 | - | - |")).config.freeze), { cols: 1, rows: 0 });
});

test("SP5: the last __f wins (rows top to bottom, cells left to right)", P1, () => {
	const lines = withRow("| __f:1 | - | __f:4 |");
	assert.deepStrictEqual(plain(tableOf(lines).config.freeze), { cols: 3, rows: 4 });
	const two = lines.slice(0, 6).concat(["| - | __f:0 | - |"], lines.slice(6));
	assert.deepStrictEqual(plain(tableOf(two).config.freeze), { cols: 2, rows: 0 });
});

test("SP5: __f may share a row with filter cells and does not hide anything", P1, () => {
	const t = tableOf(withRow("| __f:1 | __h:Done | - |"));
	assert.deepStrictEqual(plain(t.config.freeze), { cols: 1, rows: 1 });
	assert.deepStrictEqual(plain(t.config.cols[1].hide), ["Done"]);
	assert.deepStrictEqual(plain(t.config.cols[0].hide), []);
});

test("SP5: the freeze is not part of the config's JSON or the render key (a freeze change re-styles, it does not rebuild)", P1, () => {
	const a = tableOf(TABLE);
	const b = tableOf(withRow("| - | __f:2 | - |"));
	assert.strictEqual(JSON.stringify(b.config).includes("freeze"), false);
	assert.strictEqual(renderKeyText({ config: a.config }), renderKeyText({ config: b.config }));
});

test("SP5: __f in the older comment format is read too", P1, () => {
	const lines = [
		'<!-- table-fields id="t" v="1"',
		"cols:",
		'  - {name: "Task", type: "text"}',
		'  - {name: "Hours", type: "float"}',
		"-->",
		"",
		"| Task | Hours |",
		"| --- | --- |",
		"| __f:1 | - |",
		"| a | 3 |",
	];
	const t = tableOf(lines);
	assert.ok(t, "smart table found");
	assert.deepStrictEqual(plain(t.config.freeze), { cols: 1, rows: 1 });
});

test("P1: freezeOffsets gives the left of each frozen column and the top of the header and each frozen row", P1, () => {
	const r = freezeOffsets([100, 50, 70, 80], [30, 20, 0, 25], { cols: 2, rows: 3 });
	assert.deepStrictEqual(plain(r), { left: [0, 100], top: [0, 30, 50, 50] });
	const clamp = freezeOffsets([100], [30], { cols: 3, rows: 0 });
	assert.deepStrictEqual(plain(clamp), { left: [0], top: [0] });
});

test("P1: frozenBodyCount counts body rows through the n-th data row (config rows before it included)", P1, () => {
	const isConfig = [true, true, false, true, false, false];
	assert.strictEqual(frozenBodyCount(isConfig, 0), 0);
	assert.strictEqual(frozenBodyCount(isConfig, 1), 3);
	assert.strictEqual(frozenBodyCount(isConfig, 2), 5);
	assert.strictEqual(frozenBodyCount(isConfig, 9), 6, "more rows than the table has: all body rows");
});

test("P1: withFreezeCell writes __f into the first keyed row with a blank cell in the column", P1, () => {
	const lines = withRow("| - | __h:Done | - |");
	const out = withFreezeCell(lines, tableOf(lines), 0, 2);
	assert.deepStrictEqual(out.slice(5, 6), ["| __f:2 | __h:Done | - |"]);
	assert.strictEqual(out.length, lines.length);
});

test("P1: withFreezeCell adds a keyed row after the last config row when none has room", P1, () => {
	const out = withFreezeCell(TABLE, tableOf(TABLE), 1, 0);
	assert.deepStrictEqual(out.slice(4, 7), ["| - | __Done | - |", "| - | __f:0 | - |", "| a | Todo | 3 |"]);
	assert.deepStrictEqual(out.slice(-2), ["", "after"]);
	assert.deepStrictEqual(plain(tableOf(out).config.freeze), { cols: 2, rows: 0 });
});

test("P1: withFreezeCell moves an existing __f and removes a keyed row left blank; null removes it", P1, () => {
	const lines = withRow("| __f:1 | - | - |");
	const moved = withFreezeCell(lines, tableOf(lines), 2, 3);
	assert.deepStrictEqual(moved, withRow("| - | - | __f:3 |"), "the same row has room in the new column");
	const removed = withFreezeCell(lines, tableOf(lines), null, 0);
	assert.deepStrictEqual(removed, TABLE);
	const shared = withRow("| __f:1 | __h:Done | - |");
	assert.deepStrictEqual(withFreezeCell(shared, tableOf(shared), null, 0), withRow("| - | __h:Done | - |"));
});

test("P1: linesWithFreeze gives the changed range for one replacement", P1, () => {
	const r = linesWithFreeze(TABLE, tableOf(TABLE), 0, 1, false);
	assert.strictEqual(r.from, 0);
	assert.strictEqual(r.to, 8);
	assert.strictEqual(r.lines[5], "| __f:1 | - | - |");
});

test("P1: filter writes keep a __f cell in a shared row", P1, () => {
	const lines = withRow("| __f:1 | __h:Done | - |");
	const t = tableOf(lines);
	const cleared = withFilterRows(lines, t, 1, [], []);
	assert.deepStrictEqual(cleared.slice(5, 6), ["| __f:1 | - | - |"], "clearing the filter keeps the freeze row");
	const col0 = withFilterRows(lines, t, 0, ["a"], []);
	assert.ok(col0.includes("| __f:1 | __h:Done | - |"), "the freeze cell is never overwritten");
	assert.ok(col0.some((l) => /^\| __h:a \| - \| - \|$/.test(l)), "the token goes into a new filter row");
});

test("P2: stickyRules styles frozen columns, frozen rows and the corner of one table", P2, () => {
	const css = stickyRules("7", 2, [0, 100], [0, 30, 50], false);
	assert.match(css, /\[data-tf-pane="7"\] tr > :nth-child\(2\) \{[^}]*left: 100px/);
	assert.match(css, /\[data-tf-pane="7"\] tbody tr:nth-child\(2\) > \* \{[^}]*top: 50px/);
	assert.match(css, /\[data-tf-pane="7"\] tbody tr:nth-child\(1\) > :nth-child\(-n\+2\) \{[^}]*z-index: 3/);
	assert.doesNotMatch(css, /translateY/);
	assert.match(stickyRules("7", 1, [0], [0, 30], true), /tbody tr:nth-child\(-n\+1\) > \* \{[^}]*translateY\(var\(--tf-pin/);
	assert.strictEqual(stickyRules("8", 0, [], [0], false), "", "no frozen column or row: the static header rule is enough");
});
