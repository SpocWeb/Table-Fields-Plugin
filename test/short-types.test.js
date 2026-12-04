"use strict";

/*
 * Tests the short type names (x = box, % = percentage, time = timespan; AI root plan
 * table-insert-template): they are read in type rows and metadata tables, the plugin writes them,
 * and a percentage cell holding a bare number is shown with % while the file keeps the number.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();

test("fieldType reads the short names and keeps the long ones", () => {
	const read = (names) => Array.from(names, (n) => p.fieldType(n));
	assert.deepStrictEqual(read(["x", "%", "time", "X", "Time"]), ["checkbox", "percentage", "timespan", "checkbox", "timespan"]);
	assert.deepStrictEqual(read(["box", "checkbox", "percentage", "timespan", "duration", "date"]), ["checkbox", "checkbox", "percentage", "timespan", "timespan", "date"]);
});

test("typeCellText writes the short names, other types unchanged", () => {
	const written = Array.from(["box", "checkbox", "percentage", "timespan", "duration", "date", "int", "text"], (t) => p.typeCellText(t));
	assert.deepStrictEqual(written, ["__x", "__x", "__%", "__time", "__time", "__date", "__int", "__text"]);
});

test("a type row with short names resolves to the full types", () => {
	const lines = ["| Done | Share | Took | Due |", "| --- | ---: | ---: | --- |", "| __x | __% | __time | __date |", "| [ ] | 60 | 1:30:00 | 2026-12-04 |"];
	const r = p.resolveTable(lines, 0, 3);
	assert.deepStrictEqual(Array.from(r.config.cols, (c) => c.type), ["checkbox", "percentage", "timespan", "date"]);
});

test("a metadata table with short names in its Type column resolves to the full types", () => {
	const lines = ["| Column | Type |", "| --- | --- |", "| Done | x |", "| Share | % |", "| Took | time |", "", "| Done | Share | Took |", "| --- | ---: | ---: |", "| [ ] | 60 | 1:30:00 |"];
	const r = p.resolveTable(lines, 6, 8);
	assert.deepStrictEqual(Array.from(r.config.cols, (c) => c.type), ["checkbox", "percentage", "timespan"]);
});

test("formatPercentCell appends % to a bare number only", () => {
	const shown = Array.from(["60", "5", "99.5", "-3", "0,5", "60%", "-", "", "n/a"], (v) => p.formatPercentCell(v));
	assert.deepStrictEqual(shown, ["60%", "5%", "99.5%", "-3%", "0,5%", "60%", "-", "", "n/a"]);
});

test("percentage cells with bare numbers sort by value", () => {
	const lines = ["| P |", "| - |", "| __% |", "| 100 |", "| 9 |", "| 60% |"];
	const table = { headerLine: 0, lastRowLine: 5, ...p.resolveTable(lines, 0, 5) };
	assert.deepStrictEqual(Array.from(p.sortTableRows(lines, table, 0, false)), ["| __% |", "| 9 |", "| 60% |", "| 100 |"]);
});
