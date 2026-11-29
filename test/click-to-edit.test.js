"use strict";

/*
 * Tests that a left click on a Live Preview widget cell moves the cursor into that cell's
 * source (handing the table to Obsidian's table editor), while clicks on controls and
 * links, and other mouse buttons, are left to those elements. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

class RangeSetBuilder {
	constructor() { this.added = []; }
	add(from, to, deco) { this.added.push({ from, to, deco }); }
	finish() { return this.added; }
}
const Decoration = { none: "none", replace: (spec) => spec };
const { clickedCellOf, cellSourcePos, buildSmartTableDecorations, liveTableCell } = loadPlugin({ RangeSetBuilder, Decoration });

// Fake element: `closest` finds itself or the given ancestors by a tiny selector check.
function element(tag, attrs = {}, parent = null) {
	const el = {
		tag,
		attrs,
		getAttribute: (name) => (name in attrs ? attrs[name] : null),
		closest(selector) {
			for (let e = el; e; e = e.parent) {
				for (const part of selector.split(",").map((s) => s.trim())) {
					const attr = part.match(/^\[(.+)\]$/);
					if (attr ? attr[1] in e.attrs : part === e.tag) return e;
				}
			}
			return null;
		},
		parent,
	};
	return el;
}

const cellAttrs = { "data-tf-k": "3", "data-tf-col": "1" };

test("a left click on cell text finds the cell's data row and column", () => {
	const td = element("td", cellAttrs);
	const span = element("span", {}, td);
	assert.deepStrictEqual(JSON.parse(JSON.stringify(clickedCellOf({ button: 0, target: span }))), { row: 3, col: 1 });
});

test("clicks on a checkbox, dropdown or link are left to them", () => {
	const td = element("td", cellAttrs);
	for (const tag of ["input", "select", "a", "button"]) {
		assert.strictEqual(clickedCellOf({ button: 0, target: element(tag, {}, td) }), null, tag);
	}
});

test("right and middle clicks do not enter editing", () => {
	const td = element("td", cellAttrs);
	assert.strictEqual(clickedCellOf({ button: 2, target: td }), null);
	assert.strictEqual(clickedCellOf({ button: 1, target: td }), null);
});

test("a click outside any cell does nothing", () => {
	assert.strictEqual(clickedCellOf({ button: 0, target: element("div") }), null);
});

// A fake editor state over the given lines, cursor at the end.
function stateOf(lines) {
	const doc = lines.join("\n");
	const starts = [];
	let pos = 0;
	for (const l of lines) { starts.push(pos); pos += l.length + 1; }
	return {
		field: () => true,
		doc: { toString: () => doc, line: (n) => ({ from: starts[n - 1], to: starts[n - 1] + lines[n - 1].length, text: lines[n - 1] }) },
		selection: { main: { from: doc.length, to: doc.length } },
	};
}

test("a cell is found in the current text: data rows skip config rows, the native row counts them", () => {
	const lines = ["intro", "", "| Task | Done |", "| ---- | ---- |", "| __text | __ |", "| a | [x] |", "| b | [ ] |", "", "after"];
	const state = stateOf(lines);
	const doc = state.doc.toString();
	const inTable = doc.indexOf("| Task");
	const live = liveTableCell(state, inTable, 1, 1);
	assert.strictEqual(live.cell.text.trim(), "[ ]");
	assert.strictEqual(live.nativeRow, 2); // type row, a, b
	assert.strictEqual(liveTableCell(state, inTable, -1, 0).cell.text.trim(), "Task");
	assert.strictEqual(liveTableCell(state, inTable, 2, 0), null); // no third data row
	assert.strictEqual(liveTableCell(state, 0, 0, 0), null); // not in a table
});

test("after an edit above the table the same data row resolves to its new offsets", () => {
	const before = stateOf(["x", "", "| Task | Done |", "| ---- | ---- |", "| __text | __ |", "| a | [x] |"]);
	const after = stateOf(["longer intro", "", "| Task | Done |", "| ---- | ---- |", "| __text | __ |", "| a | [x] |"]);
	const a = liveTableCell(before, before.doc.toString().indexOf("| Task"), 0, 1).cell;
	const b = liveTableCell(after, after.doc.toString().indexOf("| Task"), 0, 1).cell;
	assert.strictEqual(b.from - a.from, "longer intro".length - 1);
	assert.strictEqual(after.doc.toString().slice(b.from, b.to).trim(), "[x]");
});

test("the cursor goes after the cell's padding space", () => {
	assert.strictEqual(cellSourcePos({ text: "  abc ", from: 10, to: 16 }), 12);
	assert.strictEqual(cellSourcePos({ text: "   ", from: 10, to: 13 }), 13);
});

test("the widget knows the header cells, so a header click lands in the header row", () => {
	const lines = ["| Task | Done |", "| ---- | ---- |", "| __text | __ |", "| a | [x] |", "", "after"];
	const doc = lines.join("\n");
	const starts = [];
	let pos = 0;
	for (const l of lines) { starts.push(pos); pos += l.length + 1; }
	const state = {
		field: () => true,
		doc: { toString: () => doc, line: (n) => ({ from: starts[n - 1], to: starts[n - 1] + lines[n - 1].length, text: lines[n - 1] }) },
		selection: { main: { from: doc.length, to: doc.length } },
	};
	const { headerCells } = buildSmartTableDecorations(state)[0].deco.widget.data;
	assert.strictEqual(doc.slice(cellSourcePos(headerCells[1]), cellSourcePos(headerCells[1]) + 4), "Done");
});
