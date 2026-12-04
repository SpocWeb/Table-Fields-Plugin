"use strict";

/*
 * Tests the combo column type (__combo): a cell offers the column's options and its other distinct
 * values, typed words narrow the list (every word, any order, ignoring case), and the filter popup's
 * search matches the same way.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();

test("searchWords splits at whitespace, lower case, no empty words", () => {
	assert.deepStrictEqual(Array.from(p.searchWords("  Bl   WA ")), ["bl", "wa"]);
	assert.deepStrictEqual(Array.from(p.searchWords("")), []);
	assert.deepStrictEqual(Array.from(p.searchWords(undefined)), []);
});

test("matchesWords needs every word, in any order, ignoring case", () => {
	const words = p.searchWords("ber ma");
	assert.strictEqual(p.matchesWords("Max Berger", words), true);
	assert.strictEqual(p.matchesWords("Berta Mahler", words), true);
	assert.strictEqual(p.matchesWords("Max Müller", words), false);
	assert.strictEqual(p.matchesWords("anything", []), true);
});

test("comboChoices lists the options first, then the other distinct values sorted, blanks left out", () => {
	const choices = p.comboChoices(["Todo", "Done"], ["Waiting", "Done", "", "-", "Blocked", "Waiting", " Todo ", "item 10", "item 9"]);
	assert.deepStrictEqual(Array.from(choices), ["Todo", "Done", "Blocked", "item 9", "item 10", "Waiting"]);
});

test("comboChoices works without options", () => {
	assert.deepStrictEqual(Array.from(p.comboChoices([], ["b", "a", "b"])), ["a", "b"]);
	assert.deepStrictEqual(Array.from(p.comboChoices(undefined, [])), []);
});

test("a __combo type row resolves to the combo type, option rows optional", () => {
	const lines = ["| Name | Status |", "| --- | --- |", "| __text | __combo |", "| Ann | Waiting |", "| Bob | Blocked |"];
	const r = p.resolveTable(lines, 0, 4);
	assert.deepStrictEqual(Array.from(r.config.cols, (c) => c.type), ["text", "combo"]);
	const t = { headerLine: 0, lastRowLine: 4, ...r };
	assert.deepStrictEqual(Array.from(p.comboChoices(r.config.cols[1].options, p.columnValues(lines, t, 1))), ["Blocked", "Waiting"]);
});

test("combo cells sort by option order first, like select", () => {
	const lines = ["| S |", "| - |", "| __combo |", "| __Todo |", "| __Done |", "| Done |", "| Other |", "| Todo |"];
	const table = { headerLine: 0, lastRowLine: 7, ...p.resolveTable(lines, 0, 7) };
	assert.deepStrictEqual(Array.from(p.sortTableRows(lines, table, 0, false)), ["| __combo |", "| __Todo |", "| __Done |", "| Todo |", "| Done |", "| Other |"]);
});
