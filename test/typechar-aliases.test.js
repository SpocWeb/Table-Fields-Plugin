"use strict";

/*
 * Spec of step 20 of the NET plan textdb-type-rows (decisions ST73, ST75, ST77 in
 * NET plans/stx-tables/DECISIONS.md): a bare `_` cell in a type row is a checkbox, `___` is no type,
 * and the TextDb TypeChars that have a plugin type are case-sensitive aliases in type rows:
 * `$` text, `0` checkbox, `B 3 4 5 6` int, `7` currency, `8 9` float, `D` date, `T` timespan,
 * `J` json, `{` object, `[` (with a list spec) list. The plugin keeps writing its own names.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();

const typesOf = (typeRow) => {
	const header = "|" + " C |".repeat(p.splitRowCells(typeRow).length);
	const delimiter = "|" + " - |".repeat(p.splitRowCells(typeRow).length);
	const lines = [header, delimiter, typeRow, "|" + " 1 |".repeat(p.splitRowCells(typeRow).length)];
	return Array.from(p.parseTypeRows(lines, 0, 3).config.cols, (c) => c.type);
};

test("ST77: the row __text __5 __float _ __date is a type row", () => {
	assert.deepStrictEqual(typesOf("| __text | __5 | __float | _ | __date |"), ["text", "int", "float", "checkbox", "date"]);
});

test("ST77: every TextDb TypeChar with a plugin type is an alias in a type row", () => {
	assert.deepStrictEqual(
		typesOf("| __$ | __0 | __B | __3 | __4 | __5 | __6 | __7 | __8 | __9 | __D | __T | __J | __{ | __[ |"),
		["text", "checkbox", "int", "int", "int", "int", "int", "currency", "float", "float", "date", "timespan", "json", "object", "list"]);
});

test("ST77: [ takes a list spec like list", () => {
	assert.deepStrictEqual(JSON.parse(JSON.stringify(p.listSpecOf("["))), { sep: ",", item: null });
	assert.deepStrictEqual(JSON.parse(JSON.stringify(p.listSpecOf("[;float"))), { sep: ";", item: "float" });
	assert.deepStrictEqual(JSON.parse(JSON.stringify(p.listSpecOf("[;_"))), null, "the item type _ is TextDb T-row syntax only (ST85), not a plugin item name");
	const lines = ["| A | B |", "| - | - |", "| __[;float | __[ |", "| 1;2 | a, b |"];
	const cols = p.parseTypeRows(lines, 0, 3).config.cols;
	assert.deepStrictEqual(Array.from(cols, (c) => c.type), ["list", "list"]);
	assert.deepStrictEqual(JSON.parse(JSON.stringify(cols[0].list)), { sep: ";", item: "float" });
});

test("ST77: the aliases are case-sensitive and other TypeChars stay unknown", () => {
	for (const unknown of ["d", "b", "t", "j", "U", "L", "V", "H", "Y", "C", "1", "2"]) {
		assert.strictEqual(p.isFieldTypeName(unknown), false, unknown);
	}
	for (const alias of ["$", "0", "B", "3", "4", "5", "6", "7", "8", "9", "D", "T", "J", "{", "["]) {
		assert.strictEqual(p.isFieldTypeName(alias), true, alias);
	}
});

test("ST77: the plugin writes its own names for an alias", () => {
	const written = Array.from(["$", "0", "5", "7", "9", "D", "T", "J", "{"], (t) => p.typeCellText(t));
	assert.deepStrictEqual(written, ["__text", "__x", "__int", "__currency", "__float", "__date", "__time", "__json", "__object"]);
});

test("ST75: a bare _ cell in a type row is a checkbox, ___ is no type", () => {
	assert.deepStrictEqual(typesOf("| __text | _ | __x |"), ["text", "checkbox", "checkbox"]);
	assert.strictEqual(p.isFieldTypeName("_"), false, "___ (mark plus _) names no type");
	assert.strictEqual(p.isTypeCells(Array.from(p.typeCellsOf("| __text | ___ |"))), false);
});

test("ST75 guard: a row of only _, - and empty cells stays data (unticked boxes)", () => {
	assert.strictEqual(p.isMarkedRow("| _ | - |  |"), false);
	assert.strictEqual(p.isMarkedRow("| _ | _ |"), false);
	assert.strictEqual(p.isMarkedRow("| __text | _ |"), true);
	const lines = ["| A | B |", "| - | - |", "| __x | _ |", "| _ | _ |", "| [x] | _ |"];
	const parsed = p.parseTypeRows(lines, 0, 4);
	assert.deepStrictEqual(Array.from(parsed.configLines), [2]);
	assert.deepStrictEqual(Array.from(parsed.config.cols, (c) => c.type), ["checkbox", "checkbox"]);
});
