"use strict";

/*
 * Tests the object and list column types (intent v8, JS5-JS9): the type names `object`, `list`,
 * `list<sep>`, `list<sep><item type>`, checkObjectCell (braces optional), splitListItems,
 * checkListCell per item type (select as a multi-select) and renderListCell.
 * A tiny fake parser stands in for parseYaml: strict JSON plus bare words and numbers.
 * Run: npm test
 */

const { test } = require("node:test");
const assert = require("node:assert");
const { loadPlugin } = require("./load-plugin");

const p = loadPlugin();

// A fake of parseYaml for these tests: JSON, `{k: v, ...}` with bare words, numbers, true/false/null.
function fakeYaml(text) {
	try {
		return JSON.parse(text);
	} catch (_) {
		// fall through to the relaxed reading
	}
	const scalar = (s) => {
		s = s.trim();
		if (/^[-+]?\d+(\.\d+)?$/.test(s)) return Number(s);
		if (s === "true" || s === "false") return s === "true";
		if (s === "null") return null;
		if (/^[\w ]+$/.test(s)) return s;
		const e = new Error("bad scalar " + s);
		e.reason = "bad scalar";
		e.mark = { column: 0 };
		throw e;
	};
	if (/^\{.*\}$/.test(text)) {
		const out = {};
		for (const pair of text.slice(1, -1).split(",")) {
			const m = /^\s*(\w+)\s*:\s*(.*)$/.exec(pair);
			if (!m) {
				const e = new Error("missed colon");
				e.reason = "missed colon";
				e.mark = { column: 3 };
				throw e;
			}
			out[m[1]] = scalar(m[2]);
		}
		return out;
	}
	return scalar(text);
}

const spec = (name) => {
	const s = p.listSpecOf(name);
	return s ? { sep: s.sep, item: s.item } : null;
};

test("listSpecOf: list, a separator, an item type", () => {
	assert.deepStrictEqual(spec("list"), { sep: ",", item: null });
	assert.deepStrictEqual(spec("list;"), { sep: ";", item: null });
	assert.deepStrictEqual(spec("list;float"), { sep: ";", item: "float" });
	assert.deepStrictEqual(spec("LIST,Int"), { sep: ",", item: "int" });
	assert.deepStrictEqual(spec("list\\|text"), { sep: "|", item: "text" });
	assert.deepStrictEqual(spec("list/x"), { sep: "/", item: "checkbox" });
	assert.deepStrictEqual(spec("list,%"), { sep: ",", item: "percentage" });
	assert.deepStrictEqual(spec("list,select"), { sep: ",", item: "select" });
});

test("listSpecOf: no space, letter, digit, quote or bracket as separator; no json item types", () => {
	for (const bad of ["list int", "listx", "list1int", "list\"int", "list[int", "list;json", "list;list", "list;object", "list;nope", "lists"]) {
		assert.strictEqual(p.listSpecOf(bad), null, bad);
	}
});

test("type rows: object and list columns, the list spec kept on the column", () => {
	const lines = ["| A | B | C | D |", "| - | - | - | - |", "| __object | __list | __list;float | __list\\|int |", "| a: 1 | x | 1 | 2 |"];
	const cols = p.resolveTable(lines, 0, 3).config.cols;
	assert.deepStrictEqual(Array.from(cols, (c) => c.type), ["object", "list", "list", "list"]);
	assert.strictEqual(cols[0].list, undefined);
	assert.deepStrictEqual(Array.from(cols.slice(1), (c) => c.list.sep + (c.list.item || "")), [",", ";float", "|int"]);
});

test("metadata table: Type list;int gives the list spec", () => {
	const lines = ["|Column|Type|", "|-|-|", "|Ids|list;int|", "", "|Ids|", "|-|", "|1; 2|"];
	const r = p.resolveTable(lines, 4, 6);
	assert.strictEqual(r.config.cols[0].type, "list");
	assert.deepStrictEqual({ ...r.config.cols[0].list }, { sep: ";", item: "int" });
});

test("checkObjectCell: braces optional, the value must be a mapping", () => {
	assert.strictEqual(p.checkObjectCell("name: Anna, n: 2", fakeYaml).json, '{"name":"Anna","n":2}');
	assert.strictEqual(p.checkObjectCell("{name: Anna}", fakeYaml).json, '{"name":"Anna"}');
	assert.strictEqual(p.checkObjectCell("", fakeYaml).json, "");
	assert.deepStrictEqual({ ...p.checkObjectCell("[1, 2]", fakeYaml) }, { ok: false, error: "not an object (key: value pairs)" });
	assert.strictEqual(p.checkObjectCell("hello", fakeYaml).ok, false);
});

test("checkObjectCell: the error column counts in the cell, not in the added brace", () => {
	assert.strictEqual(p.checkObjectCell("abc, d: 1", fakeYaml).error, "missed colon at column 3");
	assert.strictEqual(p.checkObjectCell("hello", () => assert.fail("parsed")).error, "not an object (key: value pairs)");
});

const items = (text, sep) => Array.from(p.splitListItems(text, sep), (r) => text.slice(r.from, r.to));

test("splitListItems: outside quotes and brackets, trimmed, outer brackets left off", () => {
	assert.deepStrictEqual(items("a, b ,c", ","), ["a", "b", "c"]);
	assert.deepStrictEqual(items("[1, 2, 3]", ","), ["1", "2", "3"]);
	assert.deepStrictEqual(items('"a, b", [1, 2], {k: v, w: x}', ","), ['"a, b"', "[1, 2]", "{k: v, w: x}"]);
	assert.deepStrictEqual(items("[1,2]; [3]", ";"), ["[1,2]", "[3]"]);
	assert.deepStrictEqual(items("[1,2]", ";"), ["1,2"]);
	assert.deepStrictEqual(items("a,,b", ","), ["a", "", "b"]);
	assert.deepStrictEqual(items("   ", ","), []);
});

const check = (text, name, options = []) => {
	const r = p.checkListCell(text, p.listSpecOf(name), options, fakeYaml);
	return { ok: r.ok, json: r.json, error: r.error };
};

test("checkListCell: typed items give a strict JSON array", () => {
	assert.deepStrictEqual(check("1.5; 2; 3.25", "list;float"), { ok: true, json: "[1.5,2,3.25]", error: null });
	assert.deepStrictEqual(check("[1, 2, 3]", "list,int"), { ok: true, json: "[1,2,3]", error: null });
	assert.deepStrictEqual(check("2026-12-06, 2026-12-24", "list,date"), { ok: true, json: '["2026-12-06","2026-12-24"]', error: null });
	assert.deepStrictEqual(check("[x] / [ ]", "list/x"), { ok: true, json: "[true,false]", error: null });
	assert.deepStrictEqual(check("1:30:00, PT2H", "list,time"), { ok: true, json: '["1:30:00","PT2H"]', error: null });
	assert.deepStrictEqual(check("60, 12.5%", "list,%"), { ok: true, json: "[60,12.5]", error: null });
	assert.deepStrictEqual(check('a b \\| "c, d"', "list\\|text").ok, true);
	assert.strictEqual(check('a | "c, d"', "list\\|text").json, '["a","c, d"]');
});

test("checkListCell: untyped items are json values", () => {
	assert.deepStrictEqual(check('a, 2, true, {k: v}', "list"), { ok: true, json: '["a",2,true,{"k":"v"}]', error: null });
});

test("checkListCell: invalid items are named with their position", () => {
	assert.deepStrictEqual(check("1.5; x; 3", "list;float"), { ok: false, json: null, error: 'item 2: "x" is not a float' });
	assert.deepStrictEqual(check("1, , 3", "list,int"), { ok: false, json: null, error: "item 2: empty" });
});

test("checkListCell: select items must be options (a multi-select)", () => {
	const options = ["bug", "urgent", "docs"];
	assert.deepStrictEqual(check("bug, urgent", "list,select", options), { ok: true, json: '["bug","urgent"]', error: null });
	assert.deepStrictEqual(check("bug, typo", "list,select", options), { ok: false, json: null, error: 'item 2: "typo" is not an option' });
});

// A minimal DOM, as in json-cell.test.js.
function fakeDocument() {
	const doc = { createElement: (tag) => element(tag), createTextNode: (text) => ({ nodeType: 3, textContent: text }) };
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

test("renderListCell: one span per item, only the invalid one underlined, separators as punctuation", () => {
	const td = fakeDocument().createElement("td");
	p.renderListCell(td, "1.5; x; 3", p.listSpecOf("list;float"), [], fakeYaml);
	const span = td.childNodes[0];
	assert.strictEqual(td.textContent, "1.5; x; 3");
	const parts = span.childNodes.map((c) => (c.nodeType === 3 ? "#" : c.className) + ":" + c.textContent);
	assert.deepStrictEqual(parts, ["tf-json-item:1.5", "tf-json-punct:;", "#: ", "tf-json-item tf-json-invalid:x", "tf-json-punct:;", "#: ", "tf-json-item:3"]);
	assert.strictEqual(td.attrs.title, 'Invalid list: item 2: "x" is not a float');
});

test("renderJsonTypeCell: an object cell without braces is valid", () => {
	const td = fakeDocument().createElement("td");
	p.renderJsonTypeCell(td, "name: Anna", { type: "object" }, fakeYaml);
	assert.strictEqual(td.attrs.title, '{"name":"Anna"}');
	assert.ok(!td.childNodes[0].classList.contains("tf-json-invalid"));
});
