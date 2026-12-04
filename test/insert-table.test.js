"use strict";

/*
 * Tests the Insert table override (setting insertTableTemplate, AI root plan
 * skills/ByteSafeEdit/plans/table-insert-template.md, IT1, IT7): insertTableText puts the template
 * note's table on lines of its own without front matter; overrideCommand replaces an Obsidian
 * command's editor callback, hands the original to the replacement and restores it.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const { insertTableText, overrideCommand } = loadPlugin();
const TABLE = "| A\t| B\t|\n| ---\t| ---\t|\n| x\t| y\t|";

test("insertTableText: empty line gets the table and one line end", () => {
	assert.strictEqual(insertTableText(TABLE + "\n", "", ""), TABLE + "\n");
});

test("insertTableText: text before the cursor gets a blank line before the table", () => {
	assert.strictEqual(insertTableText(TABLE, "Some text ", ""), "\n\n" + TABLE + "\n");
});

test("insertTableText: text after the cursor gets a blank line after the table", () => {
	assert.strictEqual(insertTableText(TABLE, "", "rest"), TABLE + "\n\n");
});

test("insertTableText: front matter, leading blank lines and CRLF are dropped", () => {
	const note = "---\r\ntags: [template]\r\n---\r\n\r\n" + TABLE.replace(/\n/g, "\r\n") + "\r\n\r\n";
	assert.strictEqual(insertTableText(note, "", ""), TABLE + "\n");
});

test("insertTableText: a title line above the table stays (metadata table template)", () => {
	const note = "Columns of Table:\n\n" + TABLE + "\n";
	assert.strictEqual(insertTableText(note, "", ""), note);
});

test("overrideCommand: editorCallback is replaced, the original stays callable, restore puts it back", () => {
	const calls = [];
	const orig = function (editor) { calls.push("orig:" + editor); };
	const cmd = { id: "editor:insert-table", editorCallback: orig };
	const restore = overrideCommand(cmd, (editor, view, original) => { calls.push("run:" + editor); original(editor, view); });
	assert.notStrictEqual(cmd.editorCallback, orig);
	cmd.editorCallback("E", "V");
	assert.deepStrictEqual(calls, ["run:E", "orig:E"]);
	restore();
	assert.strictEqual(cmd.editorCallback, orig);
	assert.ok(!("editorCheckCallback" in cmd));
});

test("overrideCommand: editorCheckCallback keeps the check and runs the replacement", () => {
	const calls = [];
	const check = (checking, editor) => { calls.push((checking ? "check:" : "orig:") + editor); return true; };
	const cmd = { editorCheckCallback: check };
	const restore = overrideCommand(cmd, (editor, view, original) => { calls.push("run:" + editor); original(editor, view); });
	assert.strictEqual(cmd.editorCheckCallback(true, "E", "V"), true);
	assert.strictEqual(cmd.editorCheckCallback(false, "E", "V"), true);
	assert.deepStrictEqual(calls, ["check:E", "run:E", "orig:E"]);
	restore();
	assert.strictEqual(cmd.editorCheckCallback, check);
	assert.ok(!("editorCallback" in cmd));
});

test("overrideCommand: a missing command or one without editor callback is left alone", () => {
	assert.doesNotThrow(() => overrideCommand(undefined, () => {})());
	const cmd = { callback: () => {} };
	overrideCommand(cmd, () => {})();
	assert.deepStrictEqual(Object.keys(cmd), ["callback"]);
});
