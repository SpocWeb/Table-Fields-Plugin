"use strict";

/*
 * Tests the tabPadding leave handler (tabPadOnLeavePlugin): an edit in the metadata table above
 * a Table Fields table counts as an edit of that table, so the spaces Obsidian's table editor
 * writes there do not stay once the cursor and the focus have left both.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const vm = require("node:vm");
const { loadPlugin } = require("./load-plugin");

// ViewPlugin.fromClass returns the class itself, so the test can construct the handler.
const plugin = loadPlugin({ ViewPlugin: { fromClass: (c) => c, define: () => ({}) } });
plugin.setTimeout = () => 0;
plugin.clearTimeout = () => {};
vm.runInContext("activeSettings.tabPadding = true", plugin);
const LeavePlugin = vm.runInContext("tabPadOnLeavePlugin", plugin);

// The metadata table as Obsidian's table editor leaves it (spaces), the data table still tabbed.
const LINES = [
	"Columns of Table:", // 0
	"", // 1
	"| Column | Type |", // 2
	"| ------ | ---- |", // 3
	"| A      | date |", // 4
	"", // 5
	"|A\t|B\t|", // 6
	"|-\t|-\t|", // 7
	"|x\t|y\t|", // 8
	"", // 9
	"text", // 10
];
const TEXT = LINES.join("\n");
const STARTS = [];
LINES.reduce((pos, l) => (STARTS.push(pos), pos + l.length + 1), 0);
const line = (n) => ({ number: n, from: STARTS[n - 1], to: STARTS[n - 1] + LINES[n - 1].length, text: LINES[n - 1] });
const META_CELL = STARTS[4] + 2;
const DATA_CELL = STARTS[8] + 1;
const OUTSIDE = STARTS[10];

// Edits the metadata table, moves the cursor to `head` and runs the leave check. `nativeAt`: a
// document position whose Obsidian table editor holds the focus.
function leave(head, nativeAt = null) {
	const active = {};
	const native = { querySelector: () => ({}), contains: (x) => x === active };
	const dispatched = [];
	const view = {
		state: { doc: { toString: () => TEXT, line }, selection: { main: { head } } },
		dom: {
			ownerDocument: { activeElement: nativeAt === null ? null : active, addEventListener() {}, removeEventListener() {} },
			querySelectorAll: () => (nativeAt === null ? [] : [native]),
		},
		posAtDOM: () => nativeAt,
		dispatch: (tr) => dispatched.push(tr),
	};
	const handler = new LeavePlugin(view);
	handler.update({
		docChanged: true,
		state: view.state,
		transactions: [],
		changes: { mapPos: (p) => p, iterChangedRanges: (f) => f(META_CELL, META_CELL + 1, META_CELL, META_CELL + 1) },
	});
	handler.check();
	return { dispatched, waiting: handler.dirty.length };
}

test("an edit in the metadata table re-tabs it once the cursor is outside both tables", () => {
	const { dispatched, waiting } = leave(OUTSIDE);
	assert.strictEqual(dispatched.length, 1);
	assert.deepStrictEqual(
		Array.from(dispatched[0].changes, (c) => c.insert),
		["|Column\t|Type\t|", "|-\t|-\t|", "|A\t|date\t|"]
	);
	assert.strictEqual(waiting, 0);
});

test("the padding waits while the cursor is in the metadata table or in its table", () => {
	for (const head of [META_CELL, DATA_CELL]) {
		assert.deepStrictEqual(leave(head), { dispatched: [], waiting: 1 });
	}
});

test("the padding waits while the focus is in Obsidian's editor of the metadata table", () => {
	assert.deepStrictEqual(leave(OUTSIDE, STARTS[2]), { dispatched: [], waiting: 1 });
});
