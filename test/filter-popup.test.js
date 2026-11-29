"use strict";

/*
 * Spec of plan table-column-filters part P3: the ticks of the filter popup, the tokens written on
 * OK (unticked lines go to __hide:, a hand-written __show: is kept where it does not contradict),
 * and the rewrite of the table's __hide: / __show: rows. Decision rows CF3, CF4, CF8. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const P3 = { skip: "pending: plan table-column-filters P3" };

const ctx = loadPlugin();
const { lineState, filterAfterOk, withFilterRows, findSmartTables, cellVisible } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));

const STATUS = { type: "select", options: ["Todo", "Doing", "Done"], hide: [], show: [] };
const VALUES = ["Todo", "Doing", "Done", "Done", ""];
const LINES = [
	{ label: "Todo", token: "Todo", count: 1 },
	{ label: "Doing", token: "Doing", count: 1 },
	{ label: "Done", token: "Done", count: 2 },
	{ label: "(blank)", token: "-", count: 1 },
];

test("CF8: a line is on, off or mixed by the visibility of its values", P3, () => {
	const col = Object.assign({}, STATUS, { hide: ["Done"] });
	assert.deepStrictEqual(LINES.map((l) => lineState(l, VALUES, col)), ["on", "on", "off", "on"]);
	const cost = { type: "float", options: [], hide: ["5"], show: [] };
	assert.strictEqual(lineState({ label: "< 10", token: "..10", count: 2 }, ["3", "5", "12"], cost), "mixed");
});

test("CF4: unticked lines are written as __hide: tokens", P3, () => {
	const r = plain(filterAfterOk(LINES, ["on", "on", "off", "off"], VALUES, STATUS));
	assert.deepStrictEqual(r, { hide: ["Done", "-"], show: [] });
});

test("CF4: ticking everything clears __hide:", P3, () => {
	const col = Object.assign({}, STATUS, { hide: ["Done"] });
	assert.deepStrictEqual(plain(filterAfterOk(LINES, ["on", "on", "on", "on"], VALUES, col)), { hide: [], show: [] });
});

test("CF4: a hand-written __show: stays unless it shows a value that must be hidden", P3, () => {
	const keep = Object.assign({}, STATUS, { show: ["Todo"] });
	assert.deepStrictEqual(plain(filterAfterOk(LINES, ["on", "on", "off", "on"], VALUES, keep)).show, ["Todo"]);
	assert.deepStrictEqual(plain(filterAfterOk(LINES, ["off", "on", "on", "on"], VALUES, keep)).show, []);
});

test("CF8: after OK on lines are shown, off lines hidden, mixed lines unchanged", P3, () => {
	const cost = { type: "float", options: [], hide: ["..100"], show: ["42..50"] };
	const values = ["5", "45", "99", "120", "130", "300"];
	const lines = [
		{ label: "< 50", token: "..50", count: 2 },
		{ label: "50 – 150", token: "50..150", count: 3 },
		{ label: "≥ 150", token: "150..", count: 1 },
	];
	const before = values.map((v) => cellVisible(v, cost, "number"));
	for (const states of [["mixed", "on", "off"], ["off", "mixed", "on"], ["on", "off", "mixed"], ["mixed", "mixed", "mixed"]]) {
		const r = filterAfterOk(lines, states, values, cost);
		const after = Object.assign({}, cost, { hide: plain(r.hide), show: plain(r.show) });
		values.forEach((v, i) => {
			const line = Number(v) < 50 ? 0 : Number(v) < 150 ? 1 : 2;
			const expected = states[line] === "on" ? true : states[line] === "off" ? false : before[i];
			assert.strictEqual(cellVisible(v, after, "number"), expected, states.join(",") + " value " + v);
		});
	}
});

const TABLE = [
	"| Task | Status | Cost |",
	"| --- | --- | --- |",
	"| __text | __select | __float |",
	"| - | __Todo | - |",
	"| - | __Done | - |",
	"| a | Todo | 3 |",
	"",
	"after",
];
const tableOf = (lines) => findSmartTables(lines.join("\n"))[0];

test("CF1: the first filter adds a __hide: row after the last config row", P3, () => {
	const out = plain(withFilterRows(TABLE, tableOf(TABLE), 1, ["Done", "a;b"], []));
	assert.deepStrictEqual(out.slice(5, 7), ["| - | __hide:Done;a\\;b | - |", "| a | Todo | 3 |"]);
	assert.strictEqual(out.length, TABLE.length + 1);
});

test("CF1: a second column's filter fills its cell of the existing __hide: row", P3, () => {
	const once = plain(withFilterRows(TABLE, tableOf(TABLE), 1, ["Done"], []));
	const twice = plain(withFilterRows(once, tableOf(once), 2, ["..10"], []));
	assert.strictEqual(twice.length, once.length);
	assert.match(twice[5], /^\|\s*-\s*\|\s*__hide:Done\s*\|\s*__hide:\.\.10\s*\|$/);
});

test("CF1: clearing the last filter of a __hide: row removes the row; __show: rows are kept", P3, () => {
	const withRows = TABLE.slice(0, 5).concat(["| - | __hide:Done | - |", "| - | - | __show:5..6 |"], TABLE.slice(5));
	const out = plain(withFilterRows(withRows, tableOf(withRows), 1, [], []));
	assert.deepStrictEqual(out.slice(0, 7), TABLE.slice(0, 5).concat(["| - | - | __show:5..6 |", "| a | Todo | 3 |"]));
	const kept = plain(withFilterRows(withRows, tableOf(withRows), 2, [], ["5..6"]));
	assert.ok(kept.includes("| - | - | __show:5..6 |"));
});

test("CF1: a table without config rows gets its __hide: row right after the --- row", P3, () => {
	const meta = ["| Column | Type |", "| --- | --- |", "| Cost | float |", "", "| Name | Cost |", "| --- | --- |", "| a | 5 |"];
	const out = plain(withFilterRows(meta, tableOf(meta), 1, ["..10"], []));
	assert.deepStrictEqual(out.slice(4), ["| Name | Cost |", "| --- | --- |", "| - | __hide:..10 |", "| a | 5 |"]);
});

test("CF8: a filter change keeps the widget's DOM (the render key ignores __hide: and __show:)", P3, () => {
	const stateOf = (lines) => {
		const doc = lines.join("\n");
		const starts = [];
		let pos = 0;
		for (const l of lines) { starts.push(pos); pos += l.length + 1; }
		return {
			field: () => true,
			doc: { toString: () => doc, line: (n) => ({ from: starts[n - 1], to: starts[n - 1] + lines[n - 1].length, text: lines[n - 1] }) },
			selection: { main: { from: doc.length, to: doc.length } },
		};
	};
	const ctxDeco = loadPlugin({
		RangeSetBuilder: class { constructor() { this.a = []; } add(f, t, d) { this.a.push(d); } finish() { return this.a; } },
		Decoration: { none: "none", replace: (spec) => spec },
	});
	const widget = (lines) => ctxDeco.buildSmartTableDecorations(stateOf(lines))[0].widget;
	const filtered = TABLE.slice(0, 5).concat(["| - | __hide:Done | - |"], TABLE.slice(5));
	assert.strictEqual(ctxDeco.renderKeyOf(widget(TABLE).data), ctxDeco.renderKeyOf(widget(filtered).data));
	assert.strictEqual(widget(TABLE).data.rows.length, widget(filtered).data.rows.length);
});
