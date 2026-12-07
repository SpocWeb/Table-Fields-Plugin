"use strict";

/*
 * Spec of decision ST115 (NET plans/stx-tables/DECISIONS.md, plan textdb-type-rows step 20b):
 * a checkbox cell also reads the TextDb spellings of ST27, `x`/`X` ticked and `_` unticked, beside `[x]`/`[X]`/`[ ]`;
 * a toggle keeps the cell's family (`_` <-> `x`, `[ ]` <-> `[x]`), so no cell is rewritten in a foreign spelling.
 * An empty cell stays no box. The render sites (Live Preview and Reading view) use these helpers;
 * the planner checks them in TestVault over CDP.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();

test("ST115: isCheckboxCell knows the bracket and the TextDb spellings, nothing else", () => {
	for (const box of ["[ ]", "[x]", "[X]", "x", "X", "_", " _ ", " x "]) {
		assert.strictEqual(p.isCheckboxCell(box), true, JSON.stringify(box));
	}
	for (const other of ["", "-", "__", "xx", "[]", "[_]", "yes", "1", "0", "true"]) {
		assert.strictEqual(p.isCheckboxCell(other), false, JSON.stringify(other));
	}
});

test("ST115: isChecked is true for [x], [X], x and X only", () => {
	const ticked = Array.from(["[x]", "[X]", "x", "X", "[ ]", "_", " x "], (v) => p.isChecked(v));
	assert.deepStrictEqual(ticked, [true, true, true, true, false, false, true]);
});

test("ST115: a toggle keeps the cell's family", () => {
	const cases = [["[ ]", true, "[x]"], ["[x]", false, "[ ]"], ["[X]", false, "[ ]"], ["_", true, "x"], ["x", false, "_"], ["X", false, "_"], [" _ ", true, "x"]];
	for (const [raw, checked, expected] of cases) {
		assert.strictEqual(p.checkboxCellText(raw, checked), expected, `${JSON.stringify(raw)} -> ${checked}`);
	}
});

test("ST115: a checkbox column sorts _ and x like [ ] and [x]", () => {
	const lines = ["| Done | N |", "| - | - |", "| __x | __int |", "| x | 1 |", "| [ ] | 2 |", "| _ | 3 |", "| [x] | 4 |"];
	const table = { headerLine: 0, lastRowLine: 6, ...p.resolveTable(lines, 0, 6) };
	assert.deepStrictEqual(Array.from(p.sortTableRows(lines, table, 0, false)), ["| __x | __int |", "| [ ] | 2 |", "| _ | 3 |", "| x | 1 |", "| [x] | 4 |"]);
});
