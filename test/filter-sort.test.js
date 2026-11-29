"use strict";

/*
 * Spec of intent v4 of plan table-column-filters (decisions CF26-CF29): the filter popup gets
 * Invert Selection instead of Clear, and sort buttons that sort the table at once. Sorting is
 * stable, so sorting by the lowest-priority column first and the highest last sorts by several
 * columns. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const ctx = loadPlugin();
const { invertStates, linesSorted, findSmartTables } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));

test("CF27: Invert flips on and off of the lines matching the search; mixed lines and other lines stay", () => {
	const states = ["on", "off", "mixed", "on", "off"];
	const match = [true, true, true, false, false];
	assert.deepStrictEqual(plain(invertStates(states, match)), ["off", "on", "mixed", "on", "off"]);
	assert.deepStrictEqual(states, ["on", "off", "mixed", "on", "off"], "the input is not changed");
});

const TABLE = [
	"| Task | Owner | Hours |",
	"| --- | --- | --- |",
	"| __text | __select | __float |",
	"| - | __Ben | - |",
	"| - | __Anna | - |",
	"| - | __h:Emil | - |",
	"| a | Ben | 3 |",
	"| b | Anna | 2 |",
	"| c | Ben | 1 |",
	"| d | Anna | 3 |",
	"| e | Emil | 2 |",
	"| f |  | 1 |",
	"",
	"after",
];

const sortBy = (lines, colIndex, descending) => {
	const t = findSmartTables(lines.join("\n"))[0];
	return plain(linesSorted(lines, t, colIndex, descending, false)).lines;
};
const tasks = (lines) => lines.slice(6, 12).map((l) => l.split("|")[1].trim());

test("CF28: sorting by the lower-priority column first and the higher last sorts by both (stable sort)", () => {
	// Hours ascending, then Owner in option order (Ben before Anna): ties of Owner keep the Hours order.
	const byOwnerThenHours = sortBy(sortBy(TABLE, 2, false), 1, false);
	assert.deepStrictEqual(tasks(byOwnerThenHours), ["c", "a", "b", "d", "e", "f"]);
	// Descending keeps ties in their order too.
	const byOwnerDescThenHours = sortBy(sortBy(TABLE, 2, false), 1, true);
	assert.deepStrictEqual(tasks(byOwnerDescThenHours), ["e", "b", "d", "c", "a", "f"]);
});

test("CF28: a sort keeps the type, option and filter rows on top and everything outside the table", () => {
	const out = sortBy(TABLE, 0, true);
	assert.deepStrictEqual(out.slice(0, 6), TABLE.slice(0, 6));
	assert.deepStrictEqual(out.slice(12), TABLE.slice(12));
	assert.strictEqual(out.length, TABLE.length);
	assert.deepStrictEqual(tasks(out), ["f", "e", "d", "c", "b", "a"]);
});
