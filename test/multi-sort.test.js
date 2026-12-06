"use strict";

/*
 * Spec of decision CF30 of plan table-column-filters: multi-column sort like Excel's "Sort by" and
 * "Then by" levels. A plain click on Ascending or Descending sorts by that column alone; a Shift- or
 * Ctrl-click adds the column as the next level (or only flips its direction when it is a level
 * already). The levels are stored in the table as keyed cells `__o:<level>` / `__o:<level>d`.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const ctx = loadPlugin();
const { nextSortKeys, extendsSort, sortMarkText, sortTableRows, linesSortedBy, findSmartTables } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));

const TABLE = [
	"| Task | Owner | Hours |",
	"| --- | --- | --- |",
	"| __text | __select | __float |",
	"| - | __Ben | - |",
	"| - | __Anna | - |",
	"| a | Ben | 3 |",
	"| b | Anna | 2 |",
	"| c | Ben | 1 |",
	"| d | Anna | 3 |",
	"| e | Emil | 2 |",
	"| f |  | 1 |",
	"",
	"after",
];

const tableOf = (lines) => findSmartTables(lines.join("\n"))[0];
const click = (lines, colIndex, descending, extend) => plain(linesSortedBy(lines, tableOf(lines), colIndex, descending, extend, false)).lines;
const dataTasks = (lines) => {
	const t = tableOf(lines);
	const config = new Set(t.configLines);
	const out = [];
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		if (!config.has(ln)) out.push(lines[ln].split("|")[1].trim());
	}
	return out;
};

test("CF30: a plain click starts a new key list, Shift/Ctrl adds a level or flips an existing one", () => {
	const owner = nextSortKeys(undefined, 1, false, false);
	assert.deepStrictEqual(plain(owner), [{ col: 1, descending: false }]);
	const ownerHours = nextSortKeys(owner, 2, true, true);
	assert.deepStrictEqual(plain(ownerHours), [{ col: 1, descending: false }, { col: 2, descending: true }]);
	assert.deepStrictEqual(plain(nextSortKeys(ownerHours, 2, false, true)), [{ col: 1, descending: false }, { col: 2, descending: false }]);
	assert.deepStrictEqual(plain(nextSortKeys(ownerHours, 0, false, false)), [{ col: 0, descending: false }]);
	assert.deepStrictEqual(plain(owner), [{ col: 1, descending: false }], "the input is not changed");
});

test("CF30: Shift, Ctrl and Cmd extend the sort, a plain click does not", () => {
	assert.strictEqual(extendsSort({ shiftKey: true }), true);
	assert.strictEqual(extendsSort({ ctrlKey: true }), true);
	assert.strictEqual(extendsSort({ metaKey: true }), true);
	assert.strictEqual(extendsSort({}), false);
	assert.strictEqual(extendsSort(undefined), false);
});

test("CF30: sortTableRows sorts by several keys at once, each with its own direction, empty cells last", () => {
	const t = tableOf(TABLE);
	const rows = Array.from(sortTableRows(TABLE, t, [{ col: 1, descending: false }, { col: 2, descending: true }]));
	// Owner in option order (Ben, Anna, then other values, empty last), Hours descending within each owner.
	assert.deepStrictEqual(rows.slice(3).map((l) => l.split("|")[1].trim()), ["a", "c", "d", "b", "e", "f"]);
	// A column index still sorts by that column alone.
	assert.deepStrictEqual(Array.from(sortTableRows(TABLE, t, 2, false)).slice(3).map((l) => l.split("|")[1].trim()), ["c", "f", "b", "e", "a", "d"]);
});

test("CF30: a plain click writes __o:1 into a new keyed row after the config rows and sorts", () => {
	const out = click(TABLE, 2, false, false);
	assert.deepStrictEqual(out.slice(2, 6), ["| __text | __select | __float |", "| - | __Ben | - |", "| - | __Anna | - |", "| - | - | __o:1 |"]);
	assert.deepStrictEqual(dataTasks(out), ["c", "f", "b", "e", "a", "d"]);
	assert.deepStrictEqual(out.slice(-2), ["", "after"]);
	assert.deepStrictEqual(plain(tableOf(out).config.sort), [{ col: 2, descending: false }]);
});

test("CF30: Shift-click adds the next level into the same row; the table sorts by both levels", () => {
	const byOwner = click(TABLE, 1, false, false);
	const thenHours = click(byOwner, 2, true, true);
	assert.deepStrictEqual(thenHours[5], "| - | __o:1 | __o:2d |");
	assert.deepStrictEqual(dataTasks(thenHours), ["a", "c", "d", "b", "e", "f"]);
	assert.deepStrictEqual(plain(tableOf(thenHours).config.sort), [{ col: 1, descending: false }, { col: 2, descending: true }]);
	// Shift-click on a level flips only its direction.
	const hoursUp = click(thenHours, 2, false, true);
	assert.deepStrictEqual(hoursUp[5], "| - | __o:1 | __o:2 |");
	assert.deepStrictEqual(dataTasks(hoursUp), ["c", "a", "b", "d", "e", "f"]);
	// A plain click starts over: the old levels go, the row holds only the new one.
	const taskOnly = click(hoursUp, 0, true, false);
	assert.deepStrictEqual(taskOnly[5], "| __o:1d | - | - |");
	assert.deepStrictEqual(dataTasks(taskOnly), ["f", "e", "d", "c", "b", "a"]);
	assert.strictEqual(taskOnly.length, TABLE.length + 1);
});

test("CF30: __o: cells are read with levels in any order, the long name order:, and share a keyed row", () => {
	const lines = [
		"| Task | Owner | Hours |",
		"| --- | --- | --- |",
		"| __text | __select | __float |",
		"| __order:2 | __h:Emil | __o:1d |",
		"| a | Ben | 3 |",
		"| e | Emil | 2 |",
	];
	const t = tableOf(lines);
	assert.deepStrictEqual(plain(t.config.sort), [{ col: 2, descending: true }, { col: 0, descending: false }]);
	assert.deepStrictEqual(plain(t.config.cols[1].hide), ["Emil"], "the filter in the same row still works");
	assert.strictEqual(JSON.stringify(t.config).includes("sort"), false, "the sort keys are table state, not enumerable");
	// A new sort keeps the filter cell and replaces only the __o: cells.
	const out = plain(linesSortedBy(lines, t, 1, false, false, false)).lines;
	assert.deepStrictEqual(out[3], "| - | __h:Emil | - |");
	assert.deepStrictEqual(out[4], "| - | __o:1 | - |");
});

test("CF31: re-apply sort moves rows added or edited by hand to their place and keeps the __o: cells", () => {
	const sorted = click(click(TABLE, 1, false, false), 2, true, true);
	// By hand: a new Anna row with 9 hours at the end, and c's hours changed from 1 to 7.
	const edited = sorted.map((l) => (l === "| c | Ben | 1 |" ? "| c | Ben | 7 |" : l));
	edited.splice(12, 0, "| g | Anna | 9 |");
	const t = tableOf(edited);
	const out = plain(ctx.linesResorted(edited, t, false)).lines;
	assert.deepStrictEqual(dataTasks(out), ["c", "a", "g", "d", "b", "e", "f"]);
	assert.deepStrictEqual(out.slice(0, 6), edited.slice(0, 6), "header, config rows and the __o: row stay");
	assert.strictEqual(out.length, edited.length);
});

test("CF31: resortTables re-sorts only tables with __o: levels and counts them", () => {
	const lines = [
		...click(TABLE, 2, false, false).slice(0, 12),
		"| z | Ben | 0 |",
		"",
		"| Plain | X |",
		"| --- | --- |",
		"| __text | __text |",
		"| b | 1 |",
		"| a | 2 |",
	];
	const r = ctx.resortTables(lines, findSmartTables(lines.join("\n")), false);
	assert.strictEqual(r.sorted, 1);
	assert.strictEqual(r.resorted, 1);
	assert.deepStrictEqual(r.lines.slice(-2), ["| b | 1 |", "| a | 2 |"], "a table without __o: cells stays");
	assert.strictEqual(r.lines[6], "| z | Ben | 0 |", "the new row with 0 hours goes first");
	const again = ctx.resortTables(r.lines, findSmartTables(r.lines.join("\n")), false);
	assert.strictEqual(again.resorted, 0);
	assert.deepStrictEqual(plain(again.changed), []);
});

test("CF31: the menu text names the levels", () => {
	const cols = [{ name: "Task" }, { name: "Owner" }, { name: "Hours" }];
	assert.strictEqual(ctx.sortLevelsText(cols, [{ col: 1, descending: false }, { col: 2, descending: true }]), "Owner ↑, Hours ↓");
});

test("CF30: the header mark shows the arrow, and the level from two keys on", () => {
	assert.strictEqual(sortMarkText([{ col: 2, descending: false }], 2), "↑");
	assert.strictEqual(sortMarkText([{ col: 2, descending: false }], 1), "");
	const two = [{ col: 1, descending: false }, { col: 2, descending: true }];
	assert.strictEqual(sortMarkText(two, 1), "↑1");
	assert.strictEqual(sortMarkText(two, 2), "↓2");
	assert.strictEqual(sortMarkText(undefined, 0), "");
});
