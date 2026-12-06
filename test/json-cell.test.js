"use strict";

/*
 * Tests the json column type (intent v7): checkJsonCell (parse and strict JSON or error), the
 * token colouring of jsonCellTokens and renderJsonCell. In Obsidian the parser is parseYaml; here
 * a fake stands in, so the YAML behaviour itself is checked in Obsidian (run one).
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();

// A js-yaml style error: reason and mark.column.
function yamlError(reason, column) {
	const e = new Error(reason + " (1:" + (column + 1) + ")\n\n 1 | ...");
	e.reason = reason;
	e.mark = { column };
	return e;
}

test("checkJsonCell: an empty cell is valid", () => {
	assert.deepStrictEqual({ ...p.checkJsonCell("  ", () => assert.fail("parsed")) }, { ok: true, json: "" });
});

test("checkJsonCell: a parsed value comes back as strict JSON", () => {
	const r = p.checkJsonCell("{name: Anna, tags: [a, b]}", () => ({ name: "Anna", tags: ["a", "b"] }));
	assert.deepStrictEqual({ ...r }, { ok: true, json: '{"name":"Anna","tags":["a","b"]}' });
	assert.strictEqual(p.checkJsonCell("~", () => null).json, "null");
	assert.strictEqual(p.checkJsonCell("x", () => undefined).json, "null");
});

test("checkJsonCell: a parser error gives its reason and column", () => {
	const r = p.checkJsonCell("{a: 1", () => { throw yamlError("unexpected end of the stream within a flow collection", 5); });
	assert.deepStrictEqual({ ...r }, { ok: false, error: "unexpected end of the stream within a flow collection at column 6" });
	const plain = p.checkJsonCell("{a", () => { throw new Error("Unexpected end\nmore lines"); });
	assert.strictEqual(plain.error, "Unexpected end");
});

// The error shape of the `yaml` library Obsidian 1.15 bundles (seen in run one): message with
// "at line 1, column N:" and linePos (1-based).
function yamlLibError(reason, col) {
	const e = new Error(reason + " at line 1, column " + col + ":\n\n{a: 1\n     ^\n");
	e.linePos = [{ line: 1, col }];
	return e;
}

test("checkJsonCell: a yaml library error loses its line and colon, keeps the column", () => {
	const r = p.checkJsonCell("{a: 1", () => { throw yamlLibError("Flow map must end with a }", 6); });
	assert.strictEqual(r.error, "Flow map must end with a } at column 6");
});

test("checkObjectCell: the column of a yaml library error counts in the cell, not the added brace", () => {
	const r = p.checkObjectCell("a: [1, 2", () => { throw yamlLibError("Flow sequence must end with a ]", 10); });
	assert.strictEqual(r.error, "Flow sequence must end with a ] at column 9");
});

const kinds = (text) => Array.from(p.jsonCellTokens(text), (t) => t.kind + ":" + t.text);

test("jsonCellTokens: keys, plain and quoted strings, numbers, bools, null", () => {
	assert.deepStrictEqual(kinds("{name: Anna Maria, n: -3.5, ok: true, z: null}"), [
		"punct:{", "key:name", "punct::", "space: ", "string:Anna Maria", "punct:,", "space: ",
		"key:n", "punct::", "space: ", "number:-3.5", "punct:,", "space: ",
		"key:ok", "punct::", "space: ", "bool:true", "punct:,", "space: ",
		"key:z", "punct::", "space: ", "null:null", "punct:}",
	]);
	assert.deepStrictEqual(kinds('{"q": \'it\'\'s\', "e": "a\\"b"}'), [
		'punct:{', 'key:"q"', "punct::", "space: ", "string:'it''s'", "punct:,", "space: ",
		'key:"e"', "punct::", "space: ", 'string:"a\\"b"', "punct:}",
	]);
});

test("jsonCellTokens: a colon without a space stays in the scalar; a # after a space is a comment", () => {
	assert.deepStrictEqual(kinds("[http://x.org, a#b] # note"), [
		"punct:[", "string:http://x.org", "punct:,", "space: ", "string:a#b", "punct:]", "space: ", "comment:# note",
	]);
});

test("jsonCellTokens: the tokens give the text back, also for text that does not parse", () => {
	for (const text of ["{a: [1, 2", '{"x": "unclosed', "  [ a ,b ]  ", "a: b: c", "}{"]) {
		assert.strictEqual(Array.from(p.jsonCellTokens(text), (t) => t.text).join(""), text);
	}
});

// A minimal DOM: elements with className, classList, attributes, children and textContent.
function fakeDocument() {
	const doc = {
		createElement: (tag) => element(tag),
		createTextNode: (text) => ({ nodeType: 3, textContent: text }),
	};
	function element(tag) {
		const el = {
			tagName: tag.toUpperCase(), nodeType: 1, ownerDocument: doc, childNodes: [], attrs: {}, className: "",
			classList: {
				add: (c) => { if (!el.className.split(" ").includes(c)) el.className = (el.className + " " + c).trim(); },
				contains: (c) => el.className.split(" ").includes(c),
			},
			setAttribute: (k, v) => { el.attrs[k] = String(v); },
			appendChild: (child) => { el.childNodes.push(child); return child; },
			get textContent() { return el.childNodes.length ? el.childNodes.map((c) => c.textContent).join("") : el._text || ""; },
			set textContent(v) { el.childNodes = []; el._text = v; },
		};
		return el;
	}
	return doc;
}

test("renderJsonCell: a valid cell is coloured, its tooltip is the strict JSON", () => {
	const td = fakeDocument().createElement("td");
	td.textContent = "old";
	p.renderJsonCell(td, " {n: 1} ", () => ({ n: 1 }));
	assert.ok(td.classList.contains("tf-cell-json"));
	assert.strictEqual(td.textContent, "{n: 1}");
	const span = td.childNodes[0];
	assert.strictEqual(span.className, "tf-json");
	assert.deepStrictEqual(span.childNodes.map((c) => c.className || "#text"), ["tf-json-punct", "tf-json-key", "tf-json-punct", "#text", "tf-json-number", "tf-json-punct"]);
	assert.strictEqual(td.attrs.title, '{"n":1}');
});

test("renderJsonCell: an invalid cell gets the wavy class and the error as tooltip", () => {
	const td = fakeDocument().createElement("td");
	p.renderJsonCell(td, "{a: 1", () => { throw yamlError("missed comma between flow collection entries", 3); });
	const span = td.childNodes[0];
	assert.ok(span.classList.contains("tf-json-invalid"));
	assert.strictEqual(span.attrs["aria-invalid"], "true");
	assert.strictEqual(td.attrs.title, "Invalid JSON: missed comma between flow collection entries at column 4");
});

test("renderJsonCell: an empty cell stays empty, without a tooltip", () => {
	const td = fakeDocument().createElement("td");
	p.renderJsonCell(td, "", () => assert.fail("parsed"));
	assert.strictEqual(td.childNodes.length, 0);
	assert.strictEqual(td.attrs.title, undefined);
});

test("json is a field type of the type row", () => {
	const lines = ["| A | B |", "| - | - |", "| __json | __text |", "| {a: 1} | x |"];
	const r = p.resolveTable(lines, 0, 3);
	assert.deepStrictEqual(Array.from(r.config.cols, (c) => c.type), ["json", "text"]);
});
