"use strict";

/*
 * Spec of the table lookup (plan table-lookup, decisions LK1-LK19 in the AI root
 * skills/ByteSafeEdit/plans/DECISIONS.md#table-lookup): TableFields.lookup / rows and the Dataview
 * functions tableFields / tableRows find a table by its title-line anchor or block ID (LK3), a row by the
 * primary key or else the first column (LK9), and return typed values (LK11); a missing key is an error
 * unless a default is given (LK5); every error is self-explaining (LK13).
 * The tests marked pending are removed part by part by the executor, never edited.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const ctx = loadPlugin();
const { findSmartTables, parseTableAddress, lookupTablesOf, typedCellValue, lookupIn, rowsIn, dataviewFunctions } = ctx;
const plain = (x) => JSON.parse(JSON.stringify(x));
const P2 = {};

const RATES = [
	"# Rates",
	"",
	"Rates <a id=\"rates\"></a>:",
	"",
	"| Code   | Rate | Since      | Active |",
	"| ------ | ---: | ---------- | ------ |",
	"| __text | __%  | __date     | __x    |",
	"| __k:1  | -    | -          | -      |",
	"| -      | -    | -          | __h:[ ] |",
	"| EUR    | 3.5  | 2026-01-01 | [x]    |",
	"| USD    | 4.25 | 2026-03-15 | [ ]    |",
	"| GBP    |      | -          | [x]    |",
	"",
	"^rates",
	"",
	"Hours <a id=\"log\"></a>:",
	"",
	"| Code  | Date       | Hours   |",
	"| ----- | ---------- | ------: |",
	"| __text | __date    | __float |",
	"| __k:1 | __k:2      | -       |",
	"| C001  | 2026-03-01 | 5       |",
	"| C002  | 2026-03-02 | 3       |",
	"| C002  | 2026-03-03 | 1.5     |",
	"",
	"Plain <a id=\"plain\"></a>:",
	"",
	"| Name | Count | Note \\| pipe |",
	"| ---- | ----- | ----------- |",
	"| a    | 5     | x \\| y      |",
	"| b    | 7.0   |             |",
	"| a    | 9     |             |",
	"",
	"```markdown",
	"Fenced <a id=\"fenced\"></a>:",
	"",
	"| K | V |",
	"| - | - |",
	"| k | v |",
	"```",
	"",
].join("\n");

const COMMENTED = [
	"Tasks <a id=\"tasks\"></a>:",
	"",
	"<!-- table-fields id=\"tasks\" v=\"1\"",
	"cols:",
	"  - {name: \"Task\", type: \"text\"}",
	"  - {name: \"Done\", type: \"box\"}",
	"-->",
	"",
	"| Task  | Done |",
	"| ----- | ---- |",
	"| Draft | [x]  |",
	"",
].join("\n");

const WITH_META = [
	"Columns of [Runs](#runs) <a id=\"runs-meta\"></a>:",
	"",
	"| Column | Type | Description |",
	"| ------ | ---- | ----------- |",
	"| Min    | int  | fastest run |",
	"",
	"Runs <a id=\"runs\"></a>:",
	"",
	"| Job | Min |",
	"| --- | --: |",
	"| a   | 340 |",
	"",
].join("\n");

const NO_TITLE_META = [
	"Columns of [Runs](#runs) <a id=\"runs-meta\"></a>:",
	"",
	"| Column | Type | Description |",
	"| ------ | ---- | ----------- |",
	"| Min    | int  | fastest run |",
	"",
	"| Job | Min |",
	"| --- | --: |",
	"| a   | 340 |",
	"",
].join("\n");

const at = (address, path = "Rates.md") => ({ address, path });
const tables = () => lookupTablesOf(RATES);
const names = (text) => plain(lookupTablesOf(text).map((t) => [t.anchor, t.block]));

// Characterization of what the lookup builds on (passes before P2).

test("fixture: findSmartTables reads the typed tables, their types and keys", () => {
	const found = findSmartTables(RATES);
	assert.deepStrictEqual(plain(found.map((t) => t.headerLine)), [4, 17]);
	assert.deepStrictEqual(plain(found[0].config.cols.map((c) => c.type)), ["text", "percentage", "date", "checkbox"]);
	assert.deepStrictEqual(plain(found[0].configLines), [6, 7, 8]); // type, key and filter row
	assert.deepStrictEqual(plain(found[0].config.key), [0]);
	assert.deepStrictEqual(plain(found[1].config.key), [0, 1]);
	assert.strictEqual(findSmartTables(COMMENTED).length, 1);
	assert.strictEqual(findSmartTables(WITH_META).length, 1);
});

// LK3: addresses and table names.

test("LK3: an address is Note#name, Note#^name or #name", P2, () => {
	assert.deepStrictEqual(plain(parseTableAddress("Rates#rates")), { note: "Rates", name: "rates", block: false });
	assert.deepStrictEqual(plain(parseTableAddress("Rates#^rates")), { note: "Rates", name: "rates", block: true });
	assert.deepStrictEqual(plain(parseTableAddress("#rates")), { note: "", name: "rates", block: false });
	assert.deepStrictEqual(plain(parseTableAddress("Finance/Rates#rates")), { note: "Finance/Rates", name: "rates", block: false });
});

test("LK3/LK13: any other address is an error naming the expected form", P2, () => {
	for (const bad of ["Rates", "", "Rates#", "Rates#^", "#"]) {
		assert.throws(() => parseTableAddress(bad), /^Error: Table Fields lookup: address must be Note#name or Note#\^name, got /, bad);
	}
});

test("LK3: tables are named by their title-line anchor and the block ID after them; fenced tables are skipped", P2, () => {
	assert.deepStrictEqual(names(RATES), [["rates", "rates"], ["log", null], ["plain", null]]);
});

test("LK3: the anchor is found above a table-fields comment", P2, () => {
	assert.deepStrictEqual(names(COMMENTED), [["tasks", null]]);
});

test("LK3: a metadata table's -meta anchor never names the data table", P2, () => {
	assert.deepStrictEqual(names(WITH_META), [["runs", null]]);
	assert.deepStrictEqual(names(NO_TITLE_META), [[null, null]]);
});

// LK9, LK11: lookups.

test("LK9/LK11: a key and a column give the typed cell", P2, () => {
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "EUR", "Rate"), 3.5);
	assert.strictEqual(lookupIn(tables(), at("Rates#^rates"), "USD", "Rate"), 4.25);
	assert.strictEqual(lookupIn(tables(), at("#rates"), "USD", "Since"), "2026-03-15");
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "EUR", "Active"), true);
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "USD", "Active"), false);
});

test("LK11: an empty cell and - are null", P2, () => {
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "GBP", "Rate"), null);
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "GBP", "Since"), null);
});

test("LK11: no column gives the whole row, keyed by header name", P2, () => {
	assert.deepStrictEqual(plain(lookupIn(tables(), at("Rates#rates"), "EUR")), { Code: "EUR", Rate: 3.5, Since: "2026-01-01", Active: true });
});

test("LK9: a key of 2 columns is an array in key order; numbers compare by value", P2, () => {
	assert.strictEqual(lookupIn(tables(), at("Rates#log"), ["C002", "2026-03-03"], "Hours"), 1.5);
	assert.strictEqual(lookupIn(tables(), at("Rates#log"), ["C001", "2026-03-01"], "Hours"), 5);
});

test("LK9: without a primary key the first column is the key; an untyped column of numbers gives numbers", P2, () => {
	const t = lookupTablesOf(RATES);
	assert.throws(() => lookupIn(t, at("Rates#plain"), "a", "Count"), /key a is in rows 1 and 3 of Rates#plain; keys must be unique/);
	assert.strictEqual(lookupIn(t, at("Rates#plain"), "b", "Count"), 7);
	assert.strictEqual(lookupIn(t, at("Rates#plain"), "b", "Note | pipe"), null);
});

test("LK9: key cells compare as the primary key check does (trimmed, numbers by value, text case-sensitive)", P2, () => {
	const text = ["N <a id=\"n\"></a>:", "", "| Id | V |", "| --- | --- |", "| __int | __text |", "| __k:1 | - |", "| 5.0 | five |", "| x | ex |", ""].join("\n");
	const t = lookupTablesOf(text);
	assert.strictEqual(lookupIn(t, at("N#n", "N.md"), 5, "V"), "five");
	assert.strictEqual(lookupIn(t, at("N#n", "N.md"), "5", "V"), "five");
	assert.throws(() => lookupIn(t, at("N#n", "N.md"), "X", "V"), /no row with Id = X in N#n \(2 rows\)/);
});

test("PK9: a key cell with an <a id> anchor is found by its bare key", () => {
	const text = ["C <a id=\"c\"></a>:", "", "| Code | Rate |", "| --- | ---: |", "| <a id=\"eur\"></a>EUR | 3.5 |", "| <a id=\"usd\">USD</a> | 4.25 |", ""].join("\n");
	const t = lookupTablesOf(text);
	assert.strictEqual(lookupIn(t, at("C#c", "C.md"), "EUR", "Rate"), 3.5);
	assert.strictEqual(lookupIn(t, at("C#c", "C.md"), "USD", "Rate"), 4.25);
});

test("LK3: a note not found from the calling note (e.g. a file outside the vault) is looked up vault-wide", () => {
	const p = Object.create(ctx.module.exports.prototype);
	const froms = [];
	p.app = {
		workspace: { getActiveFile: () => ({ path: "file:D:/outside/Plan.md" }) },
		metadataCache: { getFirstLinkpathDest: (name, from) => { froms.push(from); return from === "" && name === "Rates" ? { path: "Rates.md" } : null; } },
	};
	assert.strictEqual(p.lookupPath("Rates#rates"), "Rates.md");
	assert.deepStrictEqual(froms, ["file:D:/outside/Plan.md", ""]);
	assert.throws(() => p.lookupPath("Rats#rates"), /no note Rats for Rats#rates \(from file:D:\/outside\/Plan\.md\)/);
});

test("LK11: a row a filter hides is still found", P2, () => {
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "USD", "Code"), "USD"); // Active [ ] is hidden by __h:[ ]
});

test("LK11: a pipe inside a cell is unescaped", P2, () => {
	assert.strictEqual(lookupIn(tables(), at("Rates#plain"), "b", "Name"), "b");
	assert.deepStrictEqual(plain(rowsIn(tables(), at("Rates#plain"))[0]), { Name: "a", Count: 5, "Note | pipe": "x | y" });
});

test("LK11: rows gives every data row in table order, filtered rows included, config rows never", P2, () => {
	assert.deepStrictEqual(plain(rowsIn(tables(), at("Rates#rates")).map((r) => r.Code)), ["EUR", "USD", "GBP"]);
	assert.deepStrictEqual(plain(rowsIn(tables(), at("Rates#log")).map((r) => r.Hours)), [5, 3, 1.5]);
});

// LK5, LK13: defaults and errors.

test("LK5: a missing key is an error unless a default is given", P2, () => {
	assert.throws(() => lookupIn(tables(), at("Rates#rates"), "CHF", "Rate"),
		/^Error: Table Fields lookup: no row with Code = CHF in Rates#rates \(3 rows\); .*default/);
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "CHF", "Rate", { default: "-" }), "-");
	assert.strictEqual(lookupIn(tables(), at("Rates#rates"), "CHF", "Rate", { default: null }), null);
});

test("LK13: a missing table names the note and how to name a table", P2, () => {
	assert.throws(() => lookupIn(tables(), at("Rates#ratez"), "EUR", "Rate"),
		/^Error: Table Fields lookup: no table #ratez in Rates\.md; a table needs <a id="ratez"><\/a> at the end of its title line or \^ratez after it/);
	assert.throws(() => lookupIn(tables(), at("Rates#^log"), "C001", "Hours"), /no table #\^log in Rates\.md/);
});

test("LK13: a missing column lists the columns", P2, () => {
	assert.throws(() => lookupIn(tables(), at("Rates#rates"), "EUR", "Rat"),
		/^Error: Table Fields lookup: column Rat not in Rates#rates; columns: Code, Rate, Since, Active$/);
});

test("LK13: a key of the wrong shape names the key columns", P2, () => {
	assert.throws(() => lookupIn(tables(), at("Rates#log"), "C002", "Hours"),
		/^Error: Table Fields lookup: Rates#log has a key of 2 columns \(Code, Date\); pass an array of 2 values$/);
});

test("LK13: a duplicate key names its data rows", P2, () => {
	const text = RATES.replace("| USD    | 4.25 |", "| EUR    | 4.25 |");
	assert.throws(() => lookupIn(lookupTablesOf(text), at("Rates#rates"), "EUR", "Rate"),
		/^Error: Table Fields lookup: key EUR is in rows 1 and 2 of Rates#rates; keys must be unique$/);
});

// LK11: cell values.

test("LK11: typedCellValue by column type", P2, () => {
	const col = (type) => ({ name: "c", type });
	assert.strictEqual(typedCellValue(" 3.5 ", col("percentage"), false), 3.5);
	assert.strictEqual(typedCellValue("3.5%", col("percentage"), false), 3.5);
	assert.strictEqual(typedCellValue("1,200.50", col("currency"), false), 1200.5);
	assert.strictEqual(typedCellValue("7", col("int"), false), 7);
	assert.strictEqual(typedCellValue("[x]", col("checkbox"), false), true);
	assert.strictEqual(typedCellValue("_", col("checkbox"), false), false);
	assert.strictEqual(typedCellValue("1:30", col("timespan"), false), "1:30");
	assert.strictEqual(typedCellValue("2026-01-01", col("date"), false), "2026-01-01");
	assert.strictEqual(typedCellValue("12", col("text"), true), 12);
	assert.strictEqual(typedCellValue("12", col("text"), false), "12");
	assert.strictEqual(typedCellValue("", col("int"), false), null);
	assert.strictEqual(typedCellValue("-", col("text"), false), null);
});

// LK15: Dataview functions.

test("LK15/LK19: tableFields and tableRows (also lowercase) pass the calling note and a 4th argument as default", P2, () => {
	const calls = [];
	const api = { lookup: (...a) => { calls.push(plain(a)); return 1; }, rows: (...a) => { calls.push(plain(a)); return []; } };
	const fns = dataviewFunctions(api);
	assert.deepStrictEqual(plain(Object.keys(fns).sort()), ["tableFields", "tableRows", "tablefields", "tablerows"]);
	assert.strictEqual(fns.tablefields, fns.tableFields);
	assert.strictEqual(fns.tablerows, fns.tableRows);
	const dvCtx = { globals: { this: { file: { path: "Budget.md" } } } };
	assert.strictEqual(fns.tableFields(dvCtx, "Rates#rates", "EUR", "Rate"), 1);
	fns.tableFields(dvCtx, "Rates#rates", "CHF", "Rate", "-");
	fns.tableRows(dvCtx, "Rates#rates");
	assert.deepStrictEqual(calls, [
		["Rates#rates", "EUR", "Rate", { from: "Budget.md" }],
		["Rates#rates", "CHF", "Rate", { from: "Budget.md", default: "-" }],
		["Rates#rates", { from: "Budget.md" }],
	]);
});
