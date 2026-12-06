"use strict";

/*
 * Tests the template notes in templates/ (the master copies Deploy-TableFields.ps1 copies into the
 * vaults): both are read as smart tables with 1 column per type, the combo column included.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();
const TYPES = ["checkbox", "date", "int", "float", "currency", "percentage", "timespan", "select", "combo", "json", "object", "list", "text"];

function lastTable(name) {
	const text = fs.readFileSync(path.join(__dirname, "..", "templates", name), "utf8");
	const tables = p.findSmartTables(text);
	return tables[tables.length - 1];
}

for (const name of ["Table-Rows.md", "Table-Meta.md"]) {
	test(name + " has 1 column per type, combo included", () => {
		const t = lastTable(name);
		assert.ok(t, "no smart table in " + name);
		assert.deepStrictEqual(Array.from(t.config.cols, (c) => c.type), TYPES);
		const select = t.config.cols[TYPES.indexOf("select")];
		assert.deepStrictEqual(Array.from(select.options), ["Todo", "Doing", "Done"]);
		assert.deepStrictEqual(Array.from(t.config.cols[TYPES.indexOf("combo")].options), []);
	});
}
