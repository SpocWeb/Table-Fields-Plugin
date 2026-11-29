"use strict";

/*
 * Spec of plan table-column-filters part P2: the lines of a column's filter popup. Up to maxValues
 * distinct values give one line each; a number, date or timespan column with more gives ranges:
 * one per mode of a multi-modal distribution, crowded ranges split into equal-count parts, 3-25
 * ranges, cuts rounded to readable values. Decision rows CF5, CF6, CF9. Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const P2 = { skip: "pending: plan table-column-filters P2" };

const ctx = loadPlugin();
const { findRangeCuts, filterLines } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));

// Values per range for ascending cuts (ranges [cut_i, cut_i+1), open at both ends).
function rangeCounts(values, cuts) {
	const counts = new Array(cuts.length + 1).fill(0);
	for (const v of values) {
		let k = 0;
		while (k < cuts.length && v >= cuts[k]) k++;
		counts[k]++;
	}
	return counts;
}

function assertValidCuts(values, cuts) {
	const c = plain(cuts);
	for (let i = 1; i < c.length; i++) assert.ok(c[i] > c[i - 1], "cuts ascend: " + c);
	assert.ok(c.length + 1 >= 3 && c.length + 1 <= 25, "3..25 ranges, got " + (c.length + 1));
	const counts = rangeCounts(values, c);
	assert.ok(counts.every((n) => n > 0), "no empty range: " + counts);
	return { cuts: c, counts };
}

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const LOW = range(200, (i) => 1 + (i % 100) / 50); // 1 .. 2.98
const HIGH = range(200, (i) => 15 + (i % 100) / 10); // 15 .. 24.9

test("CF5: a bimodal column gets a cut in the valley between its modes", P2, () => {
	const values = LOW.concat(HIGH);
	const { cuts } = assertValidCuts(values, findRangeCuts(values, "number"));
	assert.ok(cuts.some((c) => c > Math.max(...LOW) && c <= Math.min(...HIGH)), "a cut between 2.98 and 15: " + cuts);
});

test("CF5: a trimodal column gets a cut in each valley", P2, () => {
	const MID = range(150, (i) => 50 + (i % 50) / 5); // 50 .. 59.8
	const values = LOW.concat(HIGH, MID);
	const { cuts } = assertValidCuts(values, findRangeCuts(values, "number"));
	assert.ok(cuts.some((c) => c > 2.98 && c <= 15), "cut in the first valley: " + cuts);
	assert.ok(cuts.some((c) => c > 24.9 && c <= 50), "cut in the second valley: " + cuts);
});

test("CF5: a unimodal column gets ranges of similar count", P2, () => {
	const values = range(1000, (i) => i + 1);
	const { counts } = assertValidCuts(values, findRangeCuts(values, "number"));
	const mean = values.length / counts.length;
	assert.ok(counts.every((n) => n >= mean / 2 && n <= mean * 2), "counts within half and double the mean: " + counts);
});

test("CF5: many equal values give distinct cuts and no empty range", P2, () => {
	const values = range(300, () => 5).concat(range(40, (i) => i + 1));
	assertValidCuts(values, findRangeCuts(values, "number"));
});

test("CF6: number cuts have at most two significant digits", P2, () => {
	const values = range(500, (i) => 13.7 + i * 3.17);
	const { cuts } = assertValidCuts(values, findRangeCuts(values, "number"));
	for (const c of cuts) assert.strictEqual(Number(c.toPrecision(2)), c, "readable cut " + c);
});

test("CF6: date cuts over a year fall on the first of a month, over days on midnight (UTC ms)", P2, () => {
	const day = 86400000;
	const year = range(365, (i) => Date.UTC(2026, 0, 1) + i * day + (i % 7) * 3600000);
	for (const c of assertValidCuts(year, findRangeCuts(year, "date")).cuts) {
		const d = new Date(c);
		assert.strictEqual(d.getUTCDate() + " " + d.getUTCHours() + ":" + d.getUTCMinutes(), "1 0:0", new Date(c).toISOString());
	}
	const days = range(240, (i) => Date.UTC(2026, 2, 1) + i * 3600000);
	for (const c of assertValidCuts(days, findRangeCuts(days, "date")).cuts) {
		assert.strictEqual(c % day, 0, new Date(c).toISOString());
	}
});

test("CF6: timespan cuts are whole minutes over hours, whole hours over days (seconds)", P2, () => {
	const hours = range(300, (i) => i * 120 + (i % 13));
	for (const c of assertValidCuts(hours, findRangeCuts(hours, "timespan")).cuts) assert.strictEqual(c % 60, 0, String(c));
	const days = range(300, (i) => i * 3000 + (i % 59));
	for (const c of assertValidCuts(days, findRangeCuts(days, "timespan")).cuts) assert.strictEqual(c % 3600, 0, String(c));
});

test("CF9: up to maxValues distinct values give one line each, sorted as the column sorts, blanks last", P2, () => {
	const lines = plain(filterLines(["10", "9", "-", "10", "", "100"], { type: "int", options: [] }, 25));
	assert.deepStrictEqual(lines, [
		{ label: "9", token: "9", count: 1 },
		{ label: "10", token: "10", count: 2 },
		{ label: "100", token: "100", count: 1 },
		{ label: "(blank)", token: "-", count: 2 },
	]);
	const select = plain(filterLines(["Done", "Todo", "Doing"], { type: "select", options: ["Todo", "Doing", "Done"] }, 25));
	assert.deepStrictEqual(select.map((l) => l.token), ["Todo", "Doing", "Done"]);
});

test("CF9: a text column lists every value even above maxValues", P2, () => {
	const values = range(40, (i) => "city " + i);
	assert.strictEqual(filterLines(values, { type: "text", options: [] }, 25).length, 40);
});

test("CF5: a number column above maxValues gets range lines with open ends", P2, () => {
	const values = LOW.concat(HIGH).map(String).concat(["-"]);
	const lines = plain(filterLines(values, { type: "float", options: [] }, 25));
	const ranges = lines.slice(0, -1);
	assert.ok(ranges.length >= 3 && ranges.length <= 25);
	// CF19: upper>lower, larger bound first; the lowest range is `c1>`, the highest `>cN`.
	assert.match(ranges[0].token, /^[\d.]+>$/);
	assert.match(ranges[ranges.length - 1].token, /^>[\d.]+$/);
	for (const l of ranges.slice(1, -1)) {
		assert.match(l.token, /^[\d.]+>[\d.]+$/);
		const [upper, lower] = l.token.split(">").map(Number);
		assert.ok(upper > lower, "larger bound first: " + l.token);
	}
	assert.strictEqual(ranges[0].token.slice(0, -1), ranges[1].token.split(">")[1], "ranges tile: " + ranges[0].token + " " + ranges[1].token);
	assert.match(ranges[0].label, /^< /);
	assert.match(ranges[ranges.length - 1].label, /^≥ /);
	assert.strictEqual(ranges.reduce((s, l) => s + l.count, 0), 400);
	assert.deepStrictEqual(lines[lines.length - 1], { label: "(blank)", token: "-", count: 1 });
});

test("CF5: date range tokens are ISO dates, timespan range tokens are h:mm:ss", P2, () => {
	const dates = range(60, (i) => new Date(Date.UTC(2026, 0, 1) + i * 6 * 86400000).toISOString().slice(0, 10));
	const dateLines = plain(filterLines(dates, { type: "date", options: [] }, 25));
	assert.ok(dateLines.length >= 3, "range lines for 60 dates");
	for (const l of dateLines) assert.match(l.token, /^(\d{4}-\d{2}-\d{2}(_\d{2}:\d{2})?)?>(\d{4}-\d{2}-\d{2}(_\d{2}:\d{2})?)?$/, l.token);
	for (const l of dateLines.filter((x) => /^\d.*>\d/.test(x.token))) {
		const [upper, lower] = l.token.split(">");
		assert.ok(upper > lower, "later date first: " + l.token);
	}
	const spans = range(60, (i) => Math.floor(i / 6) + ":" + String((i * 7) % 60).padStart(2, "0") + ":00");
	const spanLines = plain(filterLines(spans, { type: "timespan", options: [] }, 25));
	assert.ok(spanLines.length >= 3, "range lines for 60 timespans");
	for (const l of spanLines) assert.match(l.token, /^(\d+:\d{2}:\d{2})?>(\d+:\d{2}:\d{2})?$/, l.token);
});
