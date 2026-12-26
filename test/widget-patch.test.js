"use strict";

/*
 * Tests that a Live Preview widget keeps its DOM when only cell texts change (a tick, a dropdown
 * choice, a sort, an edit above the table): the new widget patches the changed cells in place, so
 * a large table does not shrink to its first rows and the editor does not jump. A change of the
 * columns or of the number of data rows still builds the table anew. Run: npm test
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
const ctx = loadPlugin({ RangeSetBuilder, Decoration });
const { changedCells, renderKeyOf, buildSmartTableDecorations } = ctx;
// Arrays made inside the vm context have other prototypes: compare them as plain JSON.
const plain = (x) => JSON.parse(JSON.stringify(x));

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

const widgetOf = (lines) => buildSmartTableDecorations(stateOf(lines))[0].deco.widget;

const TABLE = ["| Task | Note |", "| ---- | ---- |", "| __text | __text |", "| a | one |", "| b | two |", "| c | three |", "", "after"];

const rowsOf = (texts) => texts.map((cells) => ({ cells: cells.map((text) => ({ text: " " + text + " " })) }));

test("only cells whose text changed are drawn again", () => {
	const before = rowsOf([["a", "one"], ["b", "two"], ["c", "three"]]);
	const after = rowsOf([["a", "one"], ["b", "TWO"], ["c", "three"]]);
	assert.deepStrictEqual(plain(changedCells(before, after).map((c) => [c.row, c.col])), [[1, 1]]);
});

test("padding changes alone draw nothing again", () => {
	const before = rowsOf([["a", "one"]]);
	const after = [{ cells: [{ text: "a\t" }, { text: "   one\t" }] }];
	assert.deepStrictEqual(plain(changedCells(before, after)), []);
});

test("a row with another cell count is drawn again as a whole", () => {
	const before = rowsOf([["a", "one"]]);
	const after = rowsOf([["a", "one", "extra"]]);
	assert.deepStrictEqual(plain(changedCells(before, after).map((c) => [c.row, c.col])), [[0, -1]]);
});

test("rows not built yet are not patched (the slices draw them from the new rows)", () => {
	const before = rowsOf([["a", "one"], ["b", "two"]]);
	const after = rowsOf([["A", "one"], ["B", "two"]]);
	assert.deepStrictEqual(plain(changedCells(before, after, 1).map((c) => [c.row, c.col])), [[0, 0]]);
});

test("the render key ignores cell texts but sees a type change", () => {
	const a = widgetOf(TABLE).data;
	const b = widgetOf(TABLE.map((l) => l.replace("| b | two |", "| b | TWO |"))).data;
	const c = widgetOf(TABLE.map((l) => l.replace("| __text | __text |", "| __text | __date |"))).data;
	assert.strictEqual(renderKeyOf(a), renderKeyOf(b));
	assert.notStrictEqual(renderKeyOf(a), renderKeyOf(c));
});

test("the widget's cells carry the alignment of the --- row, as in Reading view", () => {
	const aligned = TABLE.map((l) => (l.startsWith("| ----") ? "| ---: | :--: |" : l));
	const widget = widgetOf(aligned);
	assert.deepStrictEqual(plain(widget.data.aligns), ["right", "center"]);
	assert.deepStrictEqual(plain(ctx.columnAligns("| --- | :-- | :-: | --: |")), ["", "left", "center", "right"]);
	assert.deepStrictEqual(plain(ctx.columnAligns("| -\t| :-\t| :-:\t|   -:|")), ["", "left", "center", "right"]);
	const attributes = {};
	const cell = { setAttribute: (name, value) => { attributes[name] = value; } };
	ctx.alignWidgetCell(cell, "");
	assert.deepStrictEqual(attributes, {});
	ctx.alignWidgetCell(cell, "right");
	assert.deepStrictEqual(attributes, { align: "right" });
});

test("a changed alignment builds the table anew, the width of the --- cells does not", () => {
	const oldWidget = widgetOf(TABLE);
	const aligned = widgetOf(TABLE.map((l) => (l.startsWith("| ----") ? "| ---- | ---: |" : l)));
	const longer = widgetOf(TABLE.map((l) => (l.startsWith("| ----") ? "| ------ | - |" : l)));
	assert.strictEqual(aligned.updateDOM(fakeDom(oldWidget), {}), false);
	assert.strictEqual(longer.updateDOM(fakeDom(oldWidget), {}), true);
});

// A fake widget DOM: tbody rows of fake cells, as toDOM would have built them.
function fakeDom(widget) {
	const rows = widget.data.rows.map((r) => ({
		cells: r.cells.map((c) => ({
			textContent: c.text.trim(),
			className: "",
			removeAttribute() {},
		})),
		replaced: null,
		replaceWith(el) { this.replaced = el; },
	}));
	const tbody = { rows };
	return { tfWidget: widget, tfBuilt: rows.length, tbody, querySelector: (sel) => (sel === "tbody" ? tbody : null) };
}

test("a new widget with changed cell text patches the old DOM and takes it over", () => {
	const oldWidget = widgetOf(TABLE);
	const dom = fakeDom(oldWidget);
	const newWidget = widgetOf(TABLE.map((l) => l.replace("| b | two |", "| b | TWO |")));
	assert.strictEqual(newWidget.eq(oldWidget), false);
	assert.strictEqual(newWidget.updateDOM(dom, {}), true);
	assert.strictEqual(dom.tfWidget, newWidget);
	assert.strictEqual(dom.tbody.rows[1].cells[1].textContent, "TWO");
	assert.strictEqual(dom.tbody.rows[0].cells[1].textContent, "one");
});

test("a moved table (edit above it) keeps its DOM untouched", () => {
	const oldWidget = widgetOf(TABLE);
	const dom = fakeDom(oldWidget);
	const newWidget = widgetOf(["new first line", ""].concat(TABLE));
	assert.strictEqual(newWidget.updateDOM(dom, {}), true);
	assert.deepStrictEqual(plain(dom.tbody.rows.map((r) => r.cells.map((c) => c.textContent))), [["a", "one"], ["b", "two"], ["c", "three"]]);
});

test("another number of data rows or another column type builds the table anew", () => {
	const oldWidget = widgetOf(TABLE);
	const added = widgetOf(TABLE.slice(0, 6).concat(["| d | four |"], TABLE.slice(6)));
	assert.strictEqual(added.updateDOM(fakeDom(oldWidget), {}), false);
	const retyped = widgetOf(TABLE.map((l) => l.replace("| __text | __text |", "| __text | __date |")));
	assert.strictEqual(retyped.updateDOM(fakeDom(oldWidget), {}), false);
});

// A fake view whose decorations draw the given widgets.
function viewDrawing(widgets) {
	return {
		state: {
			doc: { length: 1e6 },
			field: () => ({ between: (from, to, f) => widgets.forEach((w) => f(0, 1, { widget: w })) }),
		},
	};
}

test("a rebuilt table takes over the DOM of its old widget when that widget is no longer drawn", () => {
	const oldWidget = widgetOf(TABLE);
	const newWidget = widgetOf(TABLE.map((l) => l.replace("| b | two |", "| b | TWO |")));
	const view = viewDrawing([newWidget]);
	const wrap = { tfWidget: oldWidget, tfView: view };
	assert.strictEqual(ctx.adoptableWrap(view, newWidget, new Set([wrap])), wrap);
});

test("a DOM is not taken over from a table still drawn, another editor, or another shape", () => {
	const oldWidget = widgetOf(TABLE);
	const newWidget = widgetOf(TABLE.map((l) => l.replace("| b | two |", "| b | TWO |")));
	const stillDrawn = viewDrawing([newWidget, widgetOf(TABLE)]);
	assert.strictEqual(ctx.adoptableWrap(stillDrawn, newWidget, new Set([{ tfWidget: oldWidget, tfView: stillDrawn }])), null);
	const view = viewDrawing([newWidget]);
	assert.strictEqual(ctx.adoptableWrap(view, newWidget, new Set([{ tfWidget: oldWidget, tfView: viewDrawing([]) }])), null);
	const longer = widgetOf(TABLE.slice(0, 6).concat(["| d | four |"], TABLE.slice(6)));
	assert.strictEqual(ctx.adoptableWrap(view, longer, new Set([{ tfWidget: oldWidget, tfView: view }])), null);
});

test("of two free DOMs the one of the closest header line is taken over", () => {
	const near = widgetOf(TABLE);
	const far = widgetOf(["", "", "", "", "", "", "", "", ""].concat(TABLE));
	const newWidget = widgetOf(TABLE.map((l) => l.replace("| b | two |", "| b | TWO |")));
	const view = viewDrawing([newWidget]);
	const a = { tfWidget: far, tfView: view };
	const b = { tfWidget: near, tfView: view };
	assert.strictEqual(ctx.adoptableWrap(view, newWidget, new Set([a, b])), b);
});

test("a DOM that no widget owns is built anew", () => {
	assert.strictEqual(widgetOf(TABLE).updateDOM({ querySelector: () => null }, {}), false);
});
