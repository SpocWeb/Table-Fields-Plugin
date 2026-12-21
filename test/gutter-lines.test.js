"use strict";

/*
 * Spec of the row line numbers in Live Preview's line-number gutter (user's wish 2026-12-21:
 * "change the rendering of a table to also show the line number in the left gutter"; real gutter,
 * Live Preview only). The header and every shown data row get their 1-based source line number;
 * config rows and filtered rows get none, rows scrolled out of a pane or under the sticky header or
 * a frozen row get none. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const ctx = loadPlugin();
const { findSmartTables, tableRows, gutterLineNumbers, gutterLineLabels, tableLineNumbers, nativeLineNumbers, startsTable } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));

const LINES = [
	"before",
	"",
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

// The part of a CodeMirror Text that tableRows reads.
function fakeDoc(lines) {
	const starts = [];
	let at = 0;
	for (const l of lines) {
		starts.push(at);
		at += l.length + 1;
	}
	return { line: (n) => ({ text: lines[n - 1], from: starts[n - 1] }) };
}

const row = (line, top, height = 20, frozen = false) => ({ line, top, height, frozen });

test("the header and the data rows get their 1-based source lines; config rows are skipped", () => {
	const t = findSmartTables(LINES.join("\n"))[0];
	const data = { headerLine: t.headerLine, rows: tableRows(fakeDoc(LINES), t) };
	assert.deepStrictEqual(plain(gutterLineNumbers(data)), [3, 8, 9, 10]);
});

test("every shown row gets a label at its top", () => {
	const rows = [row(3, 0, 20, true), row(8, 20), row(9, 40), row(10, 60)];
	assert.deepStrictEqual(plain(gutterLineLabels(rows, { top: 0, bottom: 80 }, 20)), [
		{ text: "3", top: 0 },
		{ text: "8", top: 20 },
		{ text: "9", top: 40 },
		{ text: "10", top: 60 },
	]);
});

test("a filtered row (height 0) has no label, so the numbers skip its line", () => {
	const rows = [row(3, 0, 20, true), row(8, 20), row(9, 40, 0), row(10, 40)];
	assert.deepStrictEqual(plain(gutterLineLabels(rows, { top: 0, bottom: 80 }, 20)).map((l) => l.text), ["3", "8", "10"]);
});

test("a pane: rows scrolled out above or below its box have no label", () => {
	// Scrolled by 30px: the sticky header stays at 0, row 8 is at -10, row 10 starts below the box.
	const rows = [row(3, 0, 20, true), row(8, -10), row(9, 10), row(10, 30), row(11, 50)];
	assert.deepStrictEqual(plain(gutterLineLabels(rows, { top: 0, bottom: 50 }, 20)).map((l) => l.text), ["3", "10"]);
});

test("a row under the sticky header or a frozen row has no label; the frozen rows keep theirs", () => {
	// Header 0-20 and frozen row 8 at 20-40 pinned; row 9 scrolled under them to 25, row 10 at 45.
	const rows = [row(3, 0, 20, true), row(8, 20, 20, true), row(9, 25), row(10, 45)];
	assert.deepStrictEqual(plain(gutterLineLabels(rows, { top: 0, bottom: 200 }, 40)).map((l) => l.text), ["3", "8", "10"]);
});

test("Obsidian's table editor: header, then every body line after the --- line", () => {
	assert.deepStrictEqual(plain(nativeLineNumbers(3, 8)), [3, 5, 6, 7, 8, 9, 10, 11, 12]);
	assert.deepStrictEqual(plain(nativeLineNumbers(7, 0)), [7]);
});

test("a table starts at a line with a pipe followed by a delimiter row", () => {
	const doc = (lines) => {
		const starts = [];
		let at = 0;
		for (const l of lines) {
			starts.push(at);
			at += l.length + 1;
		}
		const lineAt = (pos) => {
			let n = 0;
			while (n + 1 < starts.length && starts[n + 1] <= pos) n++;
			return { number: n + 1, text: lines[n], from: starts[n] };
		};
		return { lines: lines.length, lineAt, line: (n) => ({ text: lines[n - 1], from: starts[n - 1] }) };
	};
	const d = doc(["| a | b |", "|---|:--:|", "| 1 | 2 |", "a | b", "--- | ---", "> | q |", "> |---|", "text", "| x |"]);
	const at = (n) => d.line(n).from;
	assert.strictEqual(startsTable(d, at(1)), true);
	assert.strictEqual(startsTable(d, at(2)), false); // the delimiter row itself
	assert.strictEqual(startsTable(d, at(4)), true); // no outer pipes
	assert.strictEqual(startsTable(d, at(6)), false); // in a quote or callout
	assert.strictEqual(startsTable(d, at(9)), false); // the last line
});

test("without lineNumberWidgetMarker (older Obsidian) the extension is empty", () => {
	assert.deepStrictEqual(plain(tableLineNumbers()), []);
});
