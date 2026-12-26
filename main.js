"use strict";

/*
 * Table Fields — v0.1
 * Goal of this spike (PRD §14): prove the #1 risk (Q2) — interactive typed cells that
 * write back to the EXACT Markdown source range, while the table stays a plain pipe table.
 *
 * Approach (grounded in research, matches decisions C5/C6):
 *   - registerMarkdownPostProcessor runs for BOTH Reading view and Live Preview's
 *     *inactive* (rendered) tables. This is the stable path (Q3).
 *   - ctx.getSectionInfo(el) hands back the full doc text + the table's source line range,
 *     so we can locate and replace the exact cell on write-back.
 *   - When the user clicks into the table in Live Preview, Obsidian natively reverts it to
 *     source (known limitation) — controls simply aren't shown then. That is the honest,
 *     non-surprising fallback the PRD §9 describes, not a bug.
 *
 * Config lives inside the table, in rows whose cells are all "__"-prefixed, "-" or empty (see
 * parseMarkedRows): a type row and option rows (one option per row and column, "-" for none).
 * They are found by their cells wherever a sort by column moves them; an ascending sort keeps
 * them in this order, because "__" sorts before "-" and "-" before the data:
 *   | Task   | Status   | Due    | Amount     | Done  |
 *   | ----   | ------   | ----   | --------   | ----  |
 *   | __text | __select | __date | __currency | __    |
 *   | -      | __Todo   | -      | __USD      | -     |
 *   | -      | __Doing  | -      | -          | -     |
 *   | PRD    | Doing    | 2026-07-22 | 1200   | [x]   |
 *
 * The older format, an HTML comment above the table followed by one empty line, is still read:
 *   <!-- table-fields id="tasks" v="1"
 *   cols:
 *     - {name: "Task",   type: "text"}
 *     - {name: "Status", type: "select", options: ["Todo","Doing","Done"]}
 *   -->
 */

const { Plugin, Notice, MarkdownView, Menu, PluginSettingTab, Setting, MarkdownRenderer, Component, Keymap, editorInfoField, editorLivePreviewField, setIcon, parseYaml } = require("obsidian");
const { EditorState, StateField, StateEffect, RangeSetBuilder, Prec } = require("@codemirror/state");

/* ------------------------------ settings ------------------------------ */

// tabPadding ("Save space using Tabs"): when the plugin writes a table, it is maximally compressed
// (tabPadRow): a left-aligned cell is its text and one tab, a centered one (:-:, which checkbox
// columns get) gets half its spare width as spaces before, a right-aligned one (--:, which number
// columns get) is padded on the left and closed by the pipe directly; the --- row holds the minimal cells.
// filterMaxValues: above this many distinct values a number, date or timespan column's filter
// popup shows ranges instead of single values.
// stickyHeader: every smart table's header is sticky (else only tables with `__f`); stickyMode
// "pane" (a tall table scrolls in its own pane) or "pinned" (the header moves along the note);
// paneMaxHeight: a pane's height in % of the window (plan table-sticky-rows-columns, SP7).
// insertTableTemplate: vault path of a note whose text Obsidian's "Insert table" command inserts
// instead of its empty table; "" leaves the command as it is.
// autoResort: a table with `__o:` sort levels edited by hand is sorted again once the cursor and
// the focus have left it (CF31).
const DEFAULT_SETTINGS = { tabPadding: false, filterMaxValues: 25, stickyHeader: true, stickyMode: "pane", paneMaxHeight: 80, insertTableTemplate: "_Templates/Table-Rows.md", autoResort: true };

// The settings the editor extensions read; the plugin copies its loaded settings in here.
const activeSettings = Object.assign({}, DEFAULT_SETTINGS);

// userEvent of every table change the plugin dispatches in Live Preview; the tab padding
// filter only reacts to these, never to the user's typing.
const TF_WRITE = "tf.write";
const { EditorView, Decoration, WidgetType, ViewPlugin, GutterMarker, lineNumberWidgetMarker, lineNumberMarkers } = require("@codemirror/view");

/* ------------------------------ config parsing ------------------------------ */

// Parse the body of a `<!-- table-fields ... -->` comment into { id, version, cols }.
function parseConfigBlock(raw) {
	const idMatch = raw.match(/id\s*=\s*"([^"]*)"/);
	const vMatch = raw.match(/\bv\s*=\s*"([^"]*)"/);
	const cols = [];
	const colRe = /-\s*\{([^}]*)\}/g;
	let m;
	while ((m = colRe.exec(raw)) !== null) {
		const body = m[1];
		const name = (body.match(/name\s*:\s*"([^"]*)"/) || [])[1] || "";
		const typeName = (body.match(/type\s*:\s*"([^"]*)"/) || [])[1];
		const type = fieldType(typeName) || "text";
		let options = [];
		const optM = body.match(/options\s*:\s*\[([^\]]*)\]/);
		if (optM) {
			options = optM[1]
				.split(",")
				.map((s) => s.trim().replace(/^"|"$/g, ""))
				.filter((s) => s.length > 0);
		}
		cols.push(withListSpec(withFilterFields({ name, type, options, unit: null, scale: null, description: null }), typeName));
	}
	return { id: idMatch ? idMatch[1] : null, version: vMatch ? vMatch[1] : "1", cols };
}

// The table-fields config comment above a table's header line (blank lines allowed
// between): { start, end, config } with 0-based line indices, or null.
function findCommentAbove(lines, headerLine) {
	let i = headerLine - 1;
	// skip blank lines between the comment and the table
	while (i >= 0 && lines[i].trim() === "") i--;
	if (i < 0) return null;
	// the line at i must be the closing `-->` of a comment
	if (!/-->\s*$/.test(lines[i])) return null;
	// walk up to the opening `<!-- table-fields`
	let start = i;
	while (start >= 0 && !/<!--\s*table-fields\b/.test(lines[start])) start--;
	if (start < 0) return null;
	const block = lines.slice(start, i + 1).join("\n");
	const inner = block.replace(/^[\s\S]*?table-fields\b/, "").replace(/-->\s*$/, "");
	return { start, end: i, config: parseConfigBlock(inner) };
}

// Type names as written; `box` and `x` are short names of `checkbox`, `%` of `percentage`,
// `time` and `duration` of `timespan`; all are accepted (AI root plan table-insert-template).
const FIELD_TYPES = ["text", "box", "checkbox", "x", "select", "combo", "date", "currency", "percentage", "%", "timespan", "duration", "time", "int", "float", "json", "object", "list"];

// The item types a list may name after its separator (intent v8, JS5): every scalar type; with
// select the column's option rows are the allowed items (a multi-select).
// ST77 (NET plan textdb-type-rows step 20): the TextDb TypeChars that have a plugin type, read as
// case-sensitive aliases in a type row before the case-insensitive names above; never written
// (the plugin writes its own names, `5` becomes `__int`). `[` also starts a list spec (`[;float`).
const TYPECHAR_ALIASES = { "$": "text", "0": "checkbox", B: "int", 3: "int", 4: "int", 5: "int", 6: "int", 7: "currency", 8: "float", 9: "float", D: "date", T: "timespan", J: "json", "{": "object", "[": "list" };

// ST75: a bare `_` cell in a type row is a checkbox (`___`, mark plus `_`, is no type).
const CHECKBOX_CELL = "_";

const LIST_ITEM_TYPES = ["text", "box", "checkbox", "x", "select", "combo", "date", "currency", "percentage", "%", "timespan", "duration", "time", "int", "float"];

// The list spec of a type name: { sep, item } for `list` (sep ",", item null), `list;` (a separator:
// any single character but a letter, digit, space, quote or bracket; `\|` a pipe) and `list;float`
// (item a LIST_ITEM_TYPES name, read by fieldType); null for any other name.
function listSpecOf(name) {
	const t = unescapePipes((name || "").trim());
	const m = /^(?:list|\[)(?:([^\p{L}\p{N}\s"'\[\]{}])\s*([\p{L}%]*))?$/iu.exec(t);
	if (!m) {
		return null;
	}
	const item = (m[2] || "").toLowerCase();
	if (item !== "" && !LIST_ITEM_TYPES.includes(item)) {
		return null;
	}
	return { sep: m[1] || ",", item: item === "" ? null : fieldType(item) };
}

// Whether a type cell without its mark names a type: a FIELD_TYPES name or a list spec.
function isFieldTypeName(text) {
	return Object.hasOwn(TYPECHAR_ALIASES, text || "") || FIELD_TYPES.includes((text || "").toLowerCase()) || listSpecOf(text) !== null;
}

// Gives a list column its spec `col.list` from the written type name (only list columns get one,
// so other columns compare as before); returns the column.
function withListSpec(col, typeName) {
	if (col.type === "list") {
		col.list = listSpecOf(typeName) || { sep: ",", item: null };
	}
	return col;
}

// The internal type of a written type name: lower case, short names read as their type.
function fieldType(name) {
	const raw = (name || "").trim();
	if (Object.hasOwn(TYPECHAR_ALIASES, raw)) {
		return TYPECHAR_ALIASES[raw];
	}
	const t = raw.toLowerCase();
	if ((t.startsWith("list") || t.startsWith("[")) && listSpecOf(t) !== null) {
		return "list";
	}
	return t === "box" || t === "x" ? "checkbox" : t === "duration" || t === "time" ? "timespan" : t === "%" ? "percentage" : t;
}

// The name the plugin writes for a type (type row cell without its mark, metadata Type cell):
// the short names x, % and time, the others as they are.
function shortTypeName(type) {
	const t = fieldType(type);
	return t === "checkbox" ? "x" : t === "percentage" ? "%" : t === "timespan" ? "time" : t;
}

// A GFM delimiter row: every cell is dashes with optional alignment colons.
function isDelimiterRow(line) {
	if (!line || !line.includes("-")) return false;
	const cells = splitRowCells(line);
	return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}

// The row closing a type section: every cell ===. A second --- delimiter row is still
// accepted, but Obsidian's table editor deletes such a row when the cursor enters the table.
function isSectionEndRow(line) {
	if (!line) return false;
	const cells = splitRowCells(line);
	return cells.length > 0 && (cells.every((c) => /^=+$/.test(c)) || isDelimiterRow(line));
}

// Prefix of every type and option cell; a config row has only such cells and blank ones.
const CONFIG_MARK = "__";

// Content of an option row cell without an option. A sort by column puts "-" after the
// "__" cells and before the data, so the option rows stay below the type row.
const NO_OPTION = "-";

// Whether a config row cell holds nothing: empty or NO_OPTION.
function isBlankConfigCell(c) {
	return c === "" || c === NO_OPTION;
}

// Whether a table row is a config row: every cell blank or starting with CONFIG_MARK, and
// at least one starting with it.
function isMarkedRow(line) {
	const cells = splitRowCells(line || "");
	return cells.some((c) => c.startsWith(CONFIG_MARK)) && cells.every((c) => isBlankConfigCell(c) || c === CHECKBOX_CELL || c.startsWith(CONFIG_MARK));
}

// The cells of a config row without the mark (blank cells become empty).
function unmarkedCells(line) {
	return splitRowCells(line).map((c) => (c.startsWith(CONFIG_MARK) ? c.slice(CONFIG_MARK.length).trim() : isBlankConfigCell(c) || c === CHECKBOX_CELL ? "" : c));
}

// The type names of a config row read as type row: a lone CONFIG_MARK is the shortcut for box,
// a blank cell means text.
function typeCellsOf(line) {
	return splitRowCells(line).map((c) => (c === CONFIG_MARK || c === CHECKBOX_CELL ? "box" : c.startsWith(CONFIG_MARK) ? c.slice(CONFIG_MARK.length).trim() : isBlankConfigCell(c) ? "" : c));
}

// A type as written into a type row: its short name prefixed (`__x`, `__%`, `__time`, `__date`).
// A lone CONFIG_MARK is still read as box.
function typeCellText(type) {
	return CONFIG_MARK + shortTypeName(type);
}

// A percentage cell as shown: a bare number gets its % appended (`60` shows as `60%`); a cell that
// already ends in % or is no number is shown as written. The file keeps the bare number.
function formatPercentCell(raw) {
	const s = (raw || "").trim();
	return /^[-+]?\d+(?:[.,]\d+)?$/.test(s) ? s + "%" : raw;
}

// Whether cells are column types: each a known type or empty, at least one not empty.
function isTypeCells(cells) {
	return cells.some((t) => t !== "") && cells.every((t) => t === "" || isFieldTypeName(t));
}

// A keyed config row cell without its mark: `unit:ms`, `scale:1000`, or a filter cell `h:<token>`,
// `s:<token>` (`hide:` / `show:` the long names; a space after the colon is read), the freeze
// cell `f:<rows>` (plan table-sticky-rows-columns, SP5), or a sort cell `o:<level>` / `o:<level>d`
// (`order:` the long name; CF30), or a primary key cell `k:<n>` (`key:` the long name; PK1).
const KEYED_CELL_RE = /^(unit|scale|hide|show|h|s|f|order|o|key|k):(.*)$/i;

// The value of a sort cell without key: the level (1 = Sort by, 2 = first Then by, ...) and an
// optional a (ascending, the default) or d (descending).
const SORT_CELL_RE = /^(\d+)\s*([ad]?)$/i;

// The filter of a keyed cell without its mark: "hide", "show", or null for another key.
function filterKeyOf(key) {
	const k = key.toLowerCase();
	return k === "h" || k === "hide" ? "hide" : k === "s" || k === "show" ? "show" : null;
}

// Gives a column config its filter tokens col.hide and col.show, both []. They are the table's
// filter state, not the column's definition, so they are not enumerable: JSON of a config and
// object comparisons see only the definition (decision CF23), as the render key does (CF8).
function withFilterFields(col) {
	Object.defineProperty(col, "hide", { value: [], writable: true, enumerable: false, configurable: true });
	Object.defineProperty(col, "show", { value: [], writable: true, enumerable: false, configurable: true });
	return col;
}

// The column config from the header row, the type cells, the option rows' cells and the keyed
// rows' cells (`unit:<u>`, `scale:<number>`; one config row per key; `h:` / `s:` filter tokens;
// `f:<rows>` the freeze, see withFreeze; `o:<level>[d]` the sort keys, see withSort; `k:<n>` the
// primary key, see withKey).
function configOf(headerCells, typeCells, optionRows, keyedRows = []) {
	let freeze = null;
	const sortCells = [];
	const keyCells = [];
	const cols = headerCells.map((name, i) => withListSpec(withFilterFields({
		name: unescapePipes(name),
		type: fieldType(typeCells[i]) || "text",
		options: [],
		unit: null,
		scale: null,
		description: null,
	}), typeCells[i]));
	for (const cells of optionRows) {
		cells.forEach((c, i) => {
			if (c && cols[i]) cols[i].options.push(unescapePipes(c));
		});
	}
	for (const cells of keyedRows) {
		cells.forEach((c, i) => {
			const m = KEYED_CELL_RE.exec(c);
			if (!m || !cols[i]) {
				return;
			}
			const value = unescapePipes(m[2]).trim();
			const filter = filterKeyOf(m[1]);
			if (filter !== null) {
				if (value !== "") {
					cols[i][filter].push(value);
				}
			} else if (m[1].toLowerCase() === "f") {
				freeze = { cols: i + 1, rows: /^\d+$/.test(value) ? Number(value) : 0 }; // the last one wins
			} else if (m[1].toLowerCase() === "o" || m[1].toLowerCase() === "order") {
				const s = SORT_CELL_RE.exec(value);
				if (s) {
					sortCells.push({ col: i, level: Number(s[1]), descending: s[2].toLowerCase() === "d" });
				}
			} else if (m[1].toLowerCase() === "k" || m[1].toLowerCase() === "key") {
				if (/^\d+$/.test(value)) {
					keyCells.push({ col: i, level: Number(value) });
				}
			} else if (m[1].toLowerCase() === "unit") {
				cols[i].unit = value === "" ? null : value;
			} else {
				cols[i].scale = scaleOf(value);
			}
		});
	}
	return withKey(withSort(withFreeze({ id: null, version: "1", cols }, freeze), sortKeysOf(sortCells)), keyColsOf(keyCells));
}

// Gives a config its freeze: { cols, rows } from the table's `__f:<rows>` cell (the columns through
// that cell's column and <rows> data rows below the header are frozen; SP5, SP8), or null. Like a
// column's filter (CF23) it is table state, not enumerable, so it never changes the render key.
function withFreeze(config, freeze) {
	Object.defineProperty(config, "freeze", { value: freeze, writable: true, enumerable: false, configurable: true });
	return config;
}

// Gives a config its sort keys: [{ col, descending }], highest priority first, from the table's
// `__o:` cells (CF30), [] without any. Table state like freeze: not enumerable.
function withSort(config, keys) {
	Object.defineProperty(config, "sort", { value: keys || [], writable: true, enumerable: false, configurable: true });
	return config;
}

// The sort keys of the `__o:` cells found ({ col, level, descending }): ordered by level, then by
// column; a column counts once (its lowest level).
function sortKeysOf(cells) {
	const seen = new Set();
	return cells
		.slice()
		.sort((a, b) => a.level - b.level || a.col - b.col)
		.filter((c) => !seen.has(c.col) && seen.add(c.col))
		.map((c) => ({ col: c.col, descending: c.descending }));
}

// Gives a config its primary key: the column indexes of the table's `__k:` cells in key order
// (PK1), [] without any. Table state like sort: not enumerable.
function withKey(config, cols) {
	Object.defineProperty(config, "key", { value: cols || [], writable: true, enumerable: false, configurable: true });
	return config;
}

// The key columns of the `__k:` cells found ({ col, level }): ordered by level, then by column; a
// column counts once (its lowest level). Gaps in the levels (`__k:1`, `__k:3`) only order.
function keyColsOf(cells) {
	const seen = new Set();
	return cells
		.slice()
		.sort((a, b) => a.level - b.level || a.col - b.col)
		.filter((c) => !seen.has(c.col) && seen.add(c.col))
		.map((c) => c.col);
}

// A scale cell as a number, or null when empty or not a finite number.
function scaleOf(text) {
	const t = (text || "").trim();
	if (t === "" || t === NO_OPTION) {
		return null;
	}
	const n = Number(t);
	return Number.isFinite(n) ? n : null;
}

/* ------------------------------ sticky panes ------------------------------ */
// Plan table-sticky-rows-columns (AI root skills/ByteSafeEdit/plans), spec test/sticky-panes.test.js.
// The header of a smart table is sticky (setting stickyHeader); a keyed cell `__f:<rows>` freezes
// the columns through its own column and <rows> data rows below the header (SP5, SP8). Two modes
// (setting stickyMode, SP4, SP7): "pane" gives a tall table its own scrollbars and the cells are
// position: sticky inside it; "pinned" keeps the note scrolling and moves the header and frozen
// rows down with translateY while the table passes the top of the note (SP10). Frozen columns are
// position: sticky in both. The offsets of one table are rules of a generated style sheet
// (stickyRules), so rows built later, filtered rows and Obsidian's own table editor need no per-cell work.

// The left of each frozen column (freeze.cols of colWidths) and the top of the header and of each
// frozen row: top[0] = 0 for the header, top[k] = the sum of rowHeights[0..k-1] (rowHeights[0] is the
// header's height, then the frozen body rows; a hidden row has height 0). Pixels.
function freezeOffsets(colWidths, rowHeights, freeze) {
	const left = [];
	let x = 0;
	for (let i = 0; i < Math.min(freeze.cols, colWidths.length); i++) {
		left.push(x);
		x += colWidths[i];
	}
	const top = [];
	let y = 0;
	for (let k = 0; k < Math.min(freeze.rows + 1, rowHeights.length); k++) {
		top.push(y);
		y += rowHeights[k];
	}
	return { left, top };
}

// The number of body rows (isConfig: one boolean per body row in source order) through the
// rows-th data row, the config rows before it included; 0 for rows 0, all body rows when the
// table has fewer data rows.
function frozenBodyCount(isConfig, rows) {
	if (rows <= 0) {
		return 0;
	}
	let n = 0;
	for (let i = 0; i < isConfig.length; i++) {
		if (!isConfig[i] && ++n === rows) {
			return i + 1;
		}
	}
	return isConfig.length;
}

// The key of a keyed config row cell as written (with its mark), lower case, or null.
function keyedCellKey(c) {
	if (!c.startsWith(CONFIG_MARK)) {
		return null;
	}
	const m = KEYED_CELL_RE.exec(c.slice(CONFIG_MARK.length).trim());
	return m === null ? null : m[1].toLowerCase();
}

// Whether a config row cell (as written, with its mark) is the freeze cell `__f:<rows>`.
function isFreezeCell(c) {
	return keyedCellKey(c) === "f";
}

// Whether a config row cell (as written, with its mark) is a sort cell `__o:<level>[d]` (CF30).
function isSortCell(c) {
	const key = keyedCellKey(c);
	return key === "o" || key === "order";
}

// Whether a config row cell (as written, with its mark) is a primary key cell `__k:<n>` (PK1).
function isKeyCell(c) {
	const key = keyedCellKey(c);
	return key === "k" || key === "key";
}

// The document lines with the freeze of table t set: every `__f:` cell becomes `-`, then, unless col
// is null, `__f:<rows>` goes into column col of the first keyed row whose cell there is blank, or
// into a new keyed row after the last config row (after the --- row when there is none); a keyed
// row left with only blank cells is removed (as withFilterRows does).
function withFreezeCell(lines, t, col, rows) {
	const place = col !== null && col >= 0 ? [{ col, text: CONFIG_MARK + "f:" + Math.max(0, Math.floor(rows) || 0) }] : [];
	return withKeyedCells(lines, t, isFreezeCell, place);
}

// The document lines with the sort keys of table t set (CF30): every `__o:` cell becomes `-`, then
// each key goes in as `__o:<level>` (ascending) or `__o:<level>d` (descending), placed as
// withFreezeCell places its cell.
function withSortCells(lines, t, keys) {
	const place = (keys || []).map((k, i) => ({ col: k.col, text: CONFIG_MARK + "o:" + (i + 1) + (k.descending ? "d" : "") }));
	return withKeyedCells(lines, t, isSortCell, place);
}

// The document lines with the primary key of table t set (PK5): every `__k:` cell becomes `-`, then
// column cols[i] gets `__k:<i+1>`, placed as withFreezeCell places its cell; [] removes the key.
function withKeyCells(lines, t, cols) {
	const place = (cols || []).map((col, i) => ({ col, text: CONFIG_MARK + "k:" + (i + 1) }));
	return withKeyedCells(lines, t, isKeyCell, place);
}

// withKeyCells, tab padded when `pad`; same shape as linesWithFreeze.
function linesWithKey(lines, t, cols, pad) {
	let next = withKeyCells(lines, t, cols);
	const to = t.lastRowLine + next.length - lines.length;
	if (pad) {
		next = tabPadTouchedTables(next, [[t.headerLine, to]]).lines;
	}
	return { lines: next, from: t.headerLine, to };
}

// The value of a key cell as compared for uniqueness (PK3): trimmed; int, float, currency,
// percentage and timespan cells by their number, boxes by ticked or not, every other cell (dates
// included) as text, case-sensitive; an empty cell is the value "" (PK2). `numeric`: an untyped
// column whose filled cells are all numbers (as sortTableRows reads it). The prefixes keep the text
// "5" and the number 5 of different columns apart. An <a id="..."></a> anchor in the cell is ignored,
// one that wraps text counts as that text (PK9), so a row anchor for links leaves its key unchanged.
const KEY_ANCHOR_RE = /<a\s+id\s*=\s*(?:"[^"]*"|'[^']*')\s*>([\s\S]*?)<\/a>/gi;
function keyValueOf(raw, col, numeric) {
	const v = unescapePipes(raw || "").replace(KEY_ANCHOR_RE, "$1").trim();
	if (v === "") {
		return "";
	}
	const type = col ? col.type : "text";
	if ((type === "int" || type === "float") && FLOAT_CELL_RE.test(v)) {
		return "#" + cellNumber(v);
	}
	if (type === "currency" || type === "percentage") {
		const n = Number(v.replace(/[%, ]/g, ""));
		if (isFinite(n)) {
			return "#" + n;
		}
	}
	if (type === "timespan") {
		const s = parseTimespan(v);
		if (s !== null) {
			return "#" + s;
		}
	}
	if (type === "checkbox" && isCheckboxCell(v)) {
		return isChecked(v) ? "[x]" : "[ ]";
	}
	if (numeric && NUMBER_CELL_RE.test(v)) {
		return "#" + cellNumber(v);
	}
	return "=" + v;
}

// The duplicate primary keys of table t in lines (PK1-PK4): { groups, rows } with groups
// [{ values, rows }] for each key (the key columns' cells, in key order, as written in the first of
// its rows) that 2 or more data rows share, rows their data row indexes (0-based, config rows not
// counted, source order), and rows a Map from each such data row to its group. Hidden (filtered)
// rows count. null when the table has no key.
function duplicateKeys(lines, t) {
	const keyCols = (t.config && t.config.key) || [];
	if (keyCols.length === 0) {
		return null;
	}
	const configLines = new Set(t.configLines || []);
	const data = [];
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		if (!configLines.has(ln)) {
			data.push(splitRowCells(lines[ln] || ""));
		}
	}
	const numeric = keyCols.map((i) => {
		const col = t.config.cols[i];
		if (col && col.type !== "text") {
			return false;
		}
		const filled = data.map((cells) => unescapePipes(cells[i] || "").trim()).filter((v) => v !== "" && v !== NO_OPTION);
		return filled.length > 0 && filled.every((v) => NUMBER_CELL_RE.test(v));
	});
	const byKey = new Map();
	data.forEach((cells, k) => {
		const key = JSON.stringify(keyCols.map((i, j) => keyValueOf(cells[i], t.config.cols[i], numeric[j])));
		const group = byKey.get(key);
		if (group) {
			group.push(k);
		} else {
			byKey.set(key, [k]);
		}
	});
	const groups = [];
	const rows = new Map();
	for (const ks of byKey.values()) {
		if (ks.length < 2) {
			continue;
		}
		const group = { values: keyCols.map((i) => unescapePipes(data[ks[0]][i] || "").trim()), rows: ks };
		groups.push(group);
		ks.forEach((k) => rows.set(k, group));
	}
	return { groups, rows };
}

// ---- table lookup (plan table-lookup, AI root skills/ByteSafeEdit/plans/table-lookup.md, LK1-LK19) ----
// Pure helpers behind TableFields.lookup / TableFields.rows and the Dataview functions tableFields / tableRows.
// Every failure throws an Error whose message starts with "Table Fields lookup:" (LK13).

// Splits a table address (LK3): "Note#name" -> { note: "Note", name: "name", block: false },
// "Note#^name" -> block true, "#name" -> note "" (the calling note). Throws on any other form.
function parseTableAddress(address) {
	const m = /^([^#]*)#(\^?)([^#^][^#]*)$/.exec(typeof address === "string" ? address : "");
	if (!m) {
		throw new Error("Table Fields lookup: address must be Note#name or Note#^name, got " + address);
	}
	return { note: m[1], name: m[3], block: m[2] === "^" };
}

// Every table of a note's text with its names (LK3): [{ anchor, block, table }], anchor from
// `<a id="x"></a>` on the title line (the first non-blank line above the header, above a
// `<!-- table-fields -->` comment if there is one; a metadata table's own `-meta` anchor never counts),
// block from a line `^x` alone after the table, each null when missing; table as findSmartTables returns
// it, or for a plain table without config the same shape with text columns. Tables in code fences are skipped.
function lookupTablesOf(text) {
	const lines = text.split("\n");
	const out = [];
	let fence = null;
	for (let i = 0; i < lines.length; i++) {
		const fm = lines[i].match(/^\s*(`{3,}|~{3,})/);
		if (fm) {
			if (fence === null) fence = fm[1][0];
			else if (fm[1][0] === fence) fence = null;
			continue;
		}
		if (fence !== null) continue;
		if (!lines[i].includes("|") || !isDelimiterRow(lines[i + 1])) continue;
		if (i > 0 && lines[i - 1].trim() !== "" && lines[i - 1].includes("|")) continue; // not a header
		const lastRowLine = lastTableRow(lines, i);
		const headerCells = splitRowCells(lines[i]);
		const startLine = i;
		i = lastRowLine; // continue scanning after this table
		if (metaColumns(headerCells)) {
			continue; // a metadata table describes columns, it is no lookup table
		}
		const resolved = resolveTable(lines, startLine, lastRowLine);
		const table = Object.assign({ headerLine: startLine, lastRowLine }, resolved || { config: configOf(headerCells, [], []), configLines: [], typeLine: null, marked: false, comment: null, meta: null });
		// The title line: the first non-blank line above the table (above its config comment), if it is no table row.
		let above = (table.comment ? table.comment.start : startLine) - 1;
		while (above >= 0 && lines[above].trim() === "") above--;
		const anchor = above >= 0 && !lines[above].includes("|") ? /<a id="([^"]+)"><\/a>\s*:?\s*$/.exec(lines[above]) : null;
		let below = lastRowLine + 1;
		while (below < lines.length && lines[below].trim() === "") below++;
		const block = below < lines.length ? /^\^([A-Za-z0-9-]+)\s*$/.exec(lines[below]) : null;
		out.push({ anchor: anchor ? anchor[1] : null, block: block ? block[1] : null, table, lines });
	}
	return out;
}

// The value of one cell as a lookup returns it (LK11): int, float, currency, percentage and an untyped
// column of numbers (`numeric`) as numbers, checkbox as true/false, empty or "-" as null, all else trimmed
// text with \| unescaped.
function typedCellValue(raw, col, numeric) {
	const v = unescapePipes(raw || "").trim();
	if (v === "" || v === NO_OPTION) {
		return null;
	}
	const type = col ? col.type : "text";
	if ((type === "int" || type === "float") && FLOAT_CELL_RE.test(v)) {
		return cellNumber(v);
	}
	if (type === "currency" || type === "percentage") {
		const n = Number(v.replace(/[%, ]/g, ""));
		if (isFinite(n)) {
			return n;
		}
	}
	if (type === "checkbox" && isCheckboxCell(v)) {
		return isChecked(v);
	}
	if (numeric && NUMBER_CELL_RE.test(v)) {
		return cellNumber(v);
	}
	return v;
}

// The data rows of a lookup table entry: { cells, numeric } with cells the split cells of each data row
// (config rows left out, filtered rows kept) and numeric per column as duplicateKeys computes it: an
// untyped column whose filled cells are all numbers.
function lookupDataOf(entry) {
	const { table, lines } = entry;
	const configLines = new Set(table.configLines || []);
	const cells = [];
	for (let ln = table.headerLine + 2; ln <= table.lastRowLine; ln++) {
		if (!configLines.has(ln)) {
			cells.push(splitRowCells(lines[ln] || ""));
		}
	}
	const numeric = table.config.cols.map((col, i) => {
		if (col.type !== "text") {
			return false;
		}
		const filled = cells.map((row) => unescapePipes(row[i] || "").trim()).filter((v) => v !== "" && v !== NO_OPTION);
		return filled.length > 0 && filled.every((v) => NUMBER_CELL_RE.test(v));
	});
	return { cells, numeric };
}

// The entry of tables that where.address names, or an error naming the note and how to name a table (LK3, LK13).
function lookupEntryOf(tables, where) {
	const a = parseTableAddress(where.address);
	const entry = tables.find((t) => (a.block ? t.block === a.name : t.anchor === a.name));
	if (!entry) {
		throw new Error("Table Fields lookup: no table #" + (a.block ? "^" : "") + a.name + " in " + where.path + "; a table needs <a id=\"" + a.name + "\"></a> at the end of its title line or ^" + a.name + " after it");
	}
	return entry;
}

// One data row as an object keyed by header name, typed (LK11).
function lookupRowObject(entry, data, row) {
	const out = {};
	entry.table.config.cols.forEach((col, i) => {
		out[col.name] = typedCellValue(row[i], col, data.numeric[i]);
	});
	return out;
}

// Looks up one row of the named table in tables (from lookupTablesOf) by key (LK5, LK9, LK11, LK13):
// where = { address, path } names the table and its note for messages; key a value, or an array in key order;
// column a header name, or undefined for the whole row as an object; options.default returned for a missing key.
function lookupIn(tables, where, key, column, options) {
	const entry = lookupEntryOf(tables, where);
	const cols = entry.table.config.cols;
	let colIndex = -1;
	if (column !== undefined && column !== null) {
		colIndex = cols.findIndex((c) => c.name === column);
		if (colIndex < 0) {
			throw new Error("Table Fields lookup: column " + column + " not in " + where.address + "; columns: " + cols.map((c) => c.name).join(", "));
		}
	}
	const configKey = entry.table.config.key || [];
	const keyCols = configKey.length > 0 ? configKey : [0];
	const values = Array.isArray(key) ? key : [key];
	const keyNames = keyCols.map((i) => (cols[i] ? cols[i].name : "?"));
	if (values.length !== keyCols.length || (keyCols.length > 1 && !Array.isArray(key))) {
		throw new Error("Table Fields lookup: " + where.address + " has a key of " + keyCols.length + " column" + (keyCols.length === 1 ? "" : "s") + " (" + keyNames.join(", ") + "); pass " + (keyCols.length === 1 ? "a single value" : "an array of " + keyCols.length + " values"));
	}
	const data = lookupDataOf(entry);
	const wanted = JSON.stringify(keyCols.map((i, j) => keyValueOf(String(values[j] === null || values[j] === undefined ? "" : values[j]), cols[i], data.numeric[i])));
	const found = [];
	data.cells.forEach((row, k) => {
		if (JSON.stringify(keyCols.map((i) => keyValueOf(row[i], cols[i], data.numeric[i]))) === wanted) {
			found.push(k);
		}
	});
	if (found.length === 0) {
		if (options && "default" in options) {
			return options.default;
		}
		throw new Error("Table Fields lookup: no row with " + keyNames.join(", ") + " = " + values.join(", ") + " in " + where.address + " (" + data.cells.length + " row" + (data.cells.length === 1 ? "" : "s") + "); add a default to allow a missing key");
	}
	if (found.length > 1) {
		const rows = found.map((k) => k + 1);
		throw new Error("Table Fields lookup: key " + values.join(", ") + " is in rows " + rows.slice(0, -1).join(", ") + " and " + rows[rows.length - 1] + " of " + where.address + "; keys must be unique");
	}
	const row = data.cells[found[0]];
	return colIndex < 0 ? lookupRowObject(entry, data, row) : typedCellValue(row[colIndex], cols[colIndex], data.numeric[colIndex]);
}

// Every data row of the named table as an object keyed by header name, typed, in table order, rows a
// filter hides included, config rows never (LK11).
function rowsIn(tables, where) {
	const entry = lookupEntryOf(tables, where);
	const data = lookupDataOf(entry);
	return data.cells.map((row) => lookupRowObject(entry, data, row));
}

// The Dataview functions (LK15, LK19): { tableFields(ctx, address, key, column, dflt), tableRows(ctx, address) },
// the same functions also as tablefields and tablerows, calling api.lookup / api.rows with
// { from: ctx.globals.this.file.path } and, for a 4th argument, { default }.
function dataviewFunctions(api) {
	const fromOf = (ctx) => ctx && ctx.globals && ctx.globals.this && ctx.globals.this.file ? ctx.globals.this.file.path : undefined;
	const tableFields = (ctx, address, key, column, dflt) => {
		const options = { from: fromOf(ctx) };
		if (dflt !== undefined) {
			options.default = dflt;
		}
		return api.lookup(address, key, column, options);
	};
	const tableRows = (ctx, address) => api.rows(address, { from: fromOf(ctx) });
	return { tableFields, tablefields: tableFields, tableRows, tablerows: tableRows };
}

// A key as text for notices and tooltips (PK4): its values joined by " · ", an empty one "(empty)".
function keyText(values) {
	return values.map((v) => (v === "" ? "(empty)" : v)).join(" · ");
}

// The notice for the duplicate keys of one table (PK4): the key columns, then one line per
// duplicate key with its data rows (1-based); at most `max` keys, then how many more.
function duplicateKeysNotice(cols, keyCols, groups, max = 5) {
	const names = keyCols.map((i) => (cols[i] && cols[i].name) || "?").join(", ");
	const lines = groups.slice(0, max).map((g) => keyText(g.values) + ": rows " + g.rows.map((k) => k + 1).join(", "));
	if (groups.length > max) {
		lines.push("... and " + (groups.length - max) + " more");
	}
	return "Table Fields: " + groups.length + " duplicate key" + (groups.length === 1 ? "" : "s") + " (" + names + ")\n" + lines.join("\n");
}

// Marks the key cells of one rendered data row (PK4): `cells` its td elements by column, k its data
// row index. A cell of a duplicate key gets tf-key-dup and a tooltip naming the key and its rows.
function markKeyCells(cells, keyCols, dups, k) {
	const group = dups ? dups.rows.get(k) : undefined;
	for (const i of keyCols || []) {
		const td = cells[i];
		if (!td) {
			continue;
		}
		if (group) {
			td.classList.add("tf-key-dup");
			td.setAttribute("title", "Duplicate key " + keyText(group.values) + " (rows " + group.rows.map((r) => r + 1).join(", ") + ")");
		} else if (td.classList.contains("tf-key-dup")) {
			td.classList.remove("tf-key-dup");
			td.removeAttribute("title");
		}
	}
}

// Shows the key marks in the header cells `ths` (PK5): 🔑 on each key column, with its position
// from 2 key columns on (🔑1, 🔑2), before the sort mark and the funnel.
function showKeyMarks(ths, keyCols) {
	const keys = keyCols || [];
	Array.from(ths || []).forEach((th, colIndex) => {
		const at = keys.indexOf(colIndex);
		let mark = th.querySelector(".tf-key-mark");
		if (at < 0) {
			if (mark) mark.remove();
			return;
		}
		if (!mark) {
			mark = th.ownerDocument.createElement("span");
			mark.className = "tf-key-mark";
			th.insertBefore(mark, th.querySelector(".tf-sort-mark") || th.querySelector(".tf-funnel"));
		}
		mark.textContent = "🔑" + (keys.length > 1 ? String(at + 1) : "");
		mark.setAttribute("aria-label", "Primary key" + (keys.length > 1 ? " column " + (at + 1) : ""));
	});
}

// The primary key commands of a header's context menu (PK5), in Live Preview and Reading view:
// write(cols) sets the key columns in key order ([] removes the key).
function addKeyItems(menu, colIndex, keyCols, write) {
	const keys = keyCols || [];
	const at = keys.indexOf(colIndex);
	if (at < 0) {
		menu.addItem((item) =>
			item
				.setTitle(keys.length === 0 ? "Primary key: this column" : "Primary key: add as column " + (keys.length + 1))
				.setIcon("key")
				.onClick(() => write(keys.concat([colIndex])))
		);
	} else {
		menu.addItem((item) => item.setTitle("Primary key: remove this column").setIcon("x").onClick(() => write(keys.filter((c) => c !== colIndex))));
	}
	if (keys.length > 1 || (keys.length === 1 && at < 0)) {
		menu.addItem((item) => item.setTitle("Remove primary key").setIcon("x").onClick(() => write([])));
	}
}

// The document lines with the keyed cells of table t that isOld(cell) finds set to `-`, then each
// of `place` ({ col, text }) written into column col of the first keyed row whose cell there is
// blank, or into a new keyed row after the last config row (after the --- row when there is none);
// a keyed row left with only blank cells is removed (as withFilterRows does).
function withKeyedCells(lines, t, isOld, place) {
	const width = splitRowCells(lines[t.headerLine]).length;
	const configLines = new Set(t.configLines || []);
	const body = [];
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		const config = configLines.has(ln);
		body.push({ text: lines[ln], cells: splitRowCells(lines[ln]), config, keyed: config && isKeyedRow(lines[ln]), changed: false });
	}
	for (const row of body) {
		if (!row.keyed) {
			continue;
		}
		row.cells.forEach((c, i) => {
			if (isOld(c)) {
				row.cells[i] = NO_OPTION;
				row.changed = true;
			}
		});
	}
	for (const { col, text } of place) {
		let row = body.find((r) => r.keyed && isBlankConfigCell(r.cells[col] || ""));
		if (!row) {
			let lastConfig = -1;
			body.forEach((r, i) => {
				if (r.config) {
					lastConfig = i;
				}
			});
			row = { text: "", cells: new Array(width).fill(NO_OPTION), config: true, keyed: true, changed: true };
			body.splice(lastConfig + 1, 0, row);
		}
		while (row.cells.length <= col) {
			row.cells.push(NO_OPTION);
		}
		row.cells[col] = text;
		row.changed = true;
	}
	const out = body
		.filter((row) => !(row.changed && row.cells.every((c) => isBlankConfigCell(c))))
		.map((row) => (row.changed ? "| " + row.cells.join(" | ") + " |" : row.text));
	return lines.slice(0, t.headerLine + 2).concat(out, lines.slice(t.lastRowLine + 1));
}

// withFreezeCell, tab padded when that setting is on: { lines, from, to } with from..to the changed
// table's line range in the new lines, for one replacement of t.headerLine..t.lastRowLine.
function linesWithFreeze(lines, t, col, rows, pad) {
	let next = withFreezeCell(lines, t, col, rows);
	const to = t.lastRowLine + next.length - lines.length;
	if (pad) {
		next = tabPadTouchedTables(next, [[t.headerLine, to]]).lines;
	}
	return { lines: next, from: t.headerLine, to };
}

// The CSS rules of one table (attribute data-tf-pane = id): the first `cols` columns stick at
// left[i], body row k (1-based) sticks at top[k] below the header, cells in both stay on top
// (z-index 3, the corner). Pinned mode also moves the frozen rows by --tf-pin (the header's move is
// a static rule in styles.css). "" when nothing is frozen: the static header rule is enough.
function stickyRules(id, cols, left, top, pinned) {
	const rows = Math.max(0, top.length - 1);
	if (cols <= 0 && rows === 0) {
		return "";
	}
	// body table.tf-sticky outranks Obsidian's `.markdown-source-view.mod-cm6 .cm-table-widget th`
	// (position: relative) in its table editor (SP6).
	const s = 'body table.tf-sticky[data-tf-pane="' + id + '"]';
	const out = [];
	for (let i = 0; i < cols; i++) {
		out.push(s + " tr > :nth-child(" + (i + 1) + ") { position: sticky; left: " + left[i] + "px; z-index: 1; }");
	}
	if (cols > 0) {
		out.push(s + " tbody tr > :nth-child(-n+" + cols + ") { background-color: var(--background-primary); }");
		out.push(s + " thead tr > :nth-child(-n+" + cols + ") { z-index: 3; }");
	}
	for (let k = 1; k <= rows; k++) {
		out.push(s + " tbody tr:nth-child(" + k + ") > * { position: sticky; top: " + top[k] + "px; z-index: 2; background-color: var(--background-primary); }");
		if (cols > 0) {
			out.push(s + " tbody tr:nth-child(" + k + ") > :nth-child(-n+" + cols + ") { z-index: 3; }");
		}
	}
	if (pinned && rows > 0) {
		out.push(s + " tbody tr:nth-child(-n+" + rows + ") > * { transform: translateY(var(--tf-pin, 0px)); }");
	}
	return out.join("\n");
}

// The tables with sticky panes: table element -> { host, freeze, bodyCount, key, pinned, block, pin,
// restore }. host scrolls the table in pane mode (the widget's .tf-lp-wrap, Reading view's
// .el-table, Obsidian's .cm-table-widget) or is null; bodyCount() gives the body rows to freeze;
// key names the table across rebuilds (paneScrolls). Entries of tables no longer in the page are
// dropped at the next measure.
const stickyTables = new Map();
// Per document: { style, ro, onScroll, frame, pinFrame, css } (stickyStateOf).
const stickyDocs = new Map();
// The last scroll position of a pane by table key, so a table drawn again (after an edit, a tick in
// Reading view, the hand-over to Obsidian's table editor and back) shows the same rows.
const paneScrolls = new Map();
let stickyNextId = 1;

function stickyPinned() {
	return activeSettings.stickyMode === "pinned";
}

// Registers table for sticky panes (or updates its entry) and styles it as the settings say.
function stickTable(table, host, freeze, bodyCount, key) {
	const old = stickyTables.get(table);
	const e = Object.assign(old || { block: 0, pin: -1, restore: null }, { host, freeze: freeze || null, bodyCount, key });
	if (host && host.tfPaneKey !== key) {
		// A new pane for this table: scroll it to where the table's last pane was.
		host.tfPaneKey = key;
		const at = key ? paneScrolls.get(key) : null;
		e.restore = at ? { top: at.top, left: at.left, until: Date.now() + 2000 } : null;
		if (!host.tfPaneListener) {
			host.tfPaneListener = () => {
				if (host.tfPaneKey && host.classList.contains("tf-pane")) {
					paneScrolls.set(host.tfPaneKey, { top: host.scrollTop, left: host.scrollLeft });
				}
			};
			host.addEventListener("scroll", host.tfPaneListener, { passive: true });
		}
	}
	stickyTables.set(table, e);
	table.tfSticky = e; // a table that leaves the page and comes back is registered again (stickyStateOf)
	applySticky(table, e);
	const st = stickyStateOf(table.ownerDocument);
	st.ro.observe(table);
	scheduleSticky(table.ownerDocument);
}

// Sets the classes of a registered table: sticky when it has a freeze or every header is sticky.
function applySticky(table, e) {
	const on = !!e.freeze || activeSettings.stickyHeader !== false;
	e.pinned = on && stickyPinned();
	if (on && !table.dataset.tfPane) {
		table.dataset.tfPane = String(stickyNextId++);
	}
	table.classList.toggle("tf-sticky", on);
	table.classList.toggle("tf-pinned", e.pinned);
	// Frozen columns only stick when the table is wider than its pane; wrapping cells would shrink
	// it to fit, so a table with a freeze does not wrap (SP11).
	table.classList.toggle("tf-nowrap", !!e.freeze);
	if (e.host) {
		e.host.classList.toggle("tf-pane", on && !e.pinned);
	}
	if (!e.pinned && e.pin !== -1) {
		table.style.removeProperty("--tf-pin");
		e.pin = -1;
	}
}

// After a settings change: every registered table styled and measured again.
function restickAll() {
	for (const [table, e] of stickyTables) {
		applySticky(table, e);
	}
	for (const doc of stickyDocs.keys()) {
		scheduleSticky(doc);
	}
}

function stickyStateOf(doc) {
	let st = stickyDocs.get(doc);
	if (!st) {
		const style = doc.createElement("style");
		style.id = "tf-sticky-rules";
		doc.head.appendChild(style);
		const win = doc.defaultView || window;
		// A table changed size, or came (back) into the page: Reading view post-processes a section
		// before it is attached, and the first measure drops tables not in the page.
		const ro = new win.ResizeObserver((entries) => {
			for (const entry of entries) {
				const table = entry.target;
				if (table.isConnected && table.tfSticky && !stickyTables.has(table)) {
					stickyTables.set(table, table.tfSticky);
					applySticky(table, table.tfSticky);
				}
			}
			scheduleSticky(doc);
		});
		const onScroll = () => schedulePins(doc);
		doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
		st = { style, ro, onScroll, frame: 0, pinFrame: 0, css: null };
		stickyDocs.set(doc, st);
	}
	return st;
}

// Removes the style sheets and listeners (plugin unload).
function unstickAll() {
	for (const [doc, st] of stickyDocs) {
		st.style.remove();
		st.ro.disconnect();
		doc.removeEventListener("scroll", st.onScroll, { capture: true });
		const win = doc.defaultView || window;
		if (st.frame) win.cancelAnimationFrame(st.frame);
		if (st.pinFrame) win.cancelAnimationFrame(st.pinFrame);
	}
	stickyDocs.clear();
	for (const [table, e] of stickyTables) {
		table.classList.remove("tf-sticky", "tf-pinned", "tf-nowrap");
		table.style.removeProperty("--tf-pin");
		if (e.host) e.host.classList.remove("tf-pane");
	}
	stickyTables.clear();
}

function scheduleSticky(doc) {
	const st = stickyStateOf(doc);
	if (st.frame) return;
	st.frame = (doc.defaultView || window).requestAnimationFrame(() => {
		st.frame = 0;
		measureSticky(doc);
	});
}

function schedulePins(doc) {
	const st = stickyDocs.get(doc);
	if (!st || st.pinFrame) return;
	st.pinFrame = (doc.defaultView || window).requestAnimationFrame(() => {
		st.pinFrame = 0;
		updatePins(doc);
	});
}

// Measures the frozen columns and rows of every sticky table of doc, writes their rules into the
// document's style sheet (only when they changed), scrolls new panes back to their last position
// and places pinned headers.
function measureSticky(doc) {
	const st = stickyStateOf(doc);
	const parts = ["body { --tf-pane-max: " + (Number(activeSettings.paneMaxHeight) || DEFAULT_SETTINGS.paneMaxHeight) + "vh; }"];
	for (const [table, e] of stickyTables) {
		if (table.ownerDocument !== doc) continue;
		if (!table.isConnected) {
			stickyTables.delete(table); // still observed: it is registered again when it comes back
			continue;
		}
		if (!table.classList.contains("tf-sticky")) continue;
		const head = table.tHead && table.tHead.rows[0];
		const headHeight = table.tHead ? table.tHead.getBoundingClientRect().height : 0;
		e.block = headHeight;
		if (e.freeze && head) {
			const widths = Array.from(head.cells).map((c) => c.getBoundingClientRect().width);
			const body = table.tBodies[0];
			const k = Math.min(e.bodyCount ? e.bodyCount() : 0, body ? body.rows.length : 0);
			const heights = [headHeight];
			for (let i = 0; i < k; i++) {
				heights.push(body.rows[i].getBoundingClientRect().height);
			}
			const off = freezeOffsets(widths, heights, { cols: e.freeze.cols, rows: k });
			parts.push(stickyRules(table.dataset.tfPane, off.left.length, off.left, off.top, e.pinned));
			e.block = heights.reduce((a, b) => a + b, 0);
		}
		if (e.restore && e.host) {
			e.host.scrollTop = e.restore.top;
			e.host.scrollLeft = e.restore.left;
			const reached = Math.abs(e.host.scrollTop - e.restore.top) < 1 && Math.abs(e.host.scrollLeft - e.restore.left) < 1;
			if (reached || Date.now() > e.restore.until) {
				e.restore = null;
			}
		}
	}
	const css = parts.filter((p) => p !== "").join("\n");
	if (css !== st.css) {
		st.css = css;
		st.style.textContent = css;
	}
	updatePins(doc);
}

// Pinned mode: moves the header (and frozen rows) of each pinned table of doc down by how far the
// table's top has passed the top of its note, at most until the table's end (SP10).
function updatePins(doc) {
	for (const [table, e] of stickyTables) {
		if (!e.pinned || table.ownerDocument !== doc || !table.isConnected) continue;
		const scroller = table.closest(".cm-scroller, .markdown-preview-view");
		if (!scroller) continue;
		const box = table.getBoundingClientRect();
		const pin = Math.round(Math.max(0, Math.min(scroller.getBoundingClientRect().top - box.top, box.height - e.block)));
		if (pin !== e.pin) {
			e.pin = pin;
			table.style.setProperty("--tf-pin", pin + "px");
		}
	}
}

// The key of a table in an editor across rebuilds: the note and the header line.
function liveTableKey(view, headerLine) {
	const info = view.state.field(editorInfoField, false);
	return "lp:" + (info && info.file ? info.file.path : "") + ":" + headerLine;
}

// Styles Obsidian's own table editor of each smart table in the editor (SP6): its .cm-table-widget
// is the pane, its body rows are every source row (config rows included).
function stickNativeTables(view) {
	const entry = smartTablesOf(view.state);
	for (const el of view.dom.querySelectorAll(".cm-table-widget")) {
		const table = el.querySelector("table");
		if (!table) continue;
		let pos;
		try {
			pos = view.posAtDOM(el);
		} catch (e) {
			continue;
		}
		const item = entry.tables.find((x) => pos >= x.from && pos <= x.to);
		if (!item) continue;
		const t = item.t;
		const configLines = new Set(t.configLines || []);
		const isConfig = [];
		for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
			isConfig.push(configLines.has(ln));
		}
		const freeze = t.config.freeze;
		stickTable(table, el, freeze, () => frozenBodyCount(isConfig, freeze ? freeze.rows : 0), liveTableKey(view, t.headerLine));
	}
}

/* ------------------------------ column filters ------------------------------ */
// Plan table-column-filters (AI root skills/ByteSafeEdit/plans). The tests are the spec:
// test/filter-rows.test.js (P1), test/filter-ranges.test.js (P2), test/filter-popup.test.js (P3).
// Filter rows are config rows of keyed filter cells, one token per cell: `__h:<token>` hides,
// `__s:<token>` shows (`__hide:` / `__show:` read as the same; a space after the colon is allowed;
// `\|` is a pipe). Like option rows, row k holds the k-th token of each column, `-` elsewhere.
// They give each column col.hide and col.show (token arrays, [] when absent). `-` stands for blank
// cells; in a range column (columnKind not null) `upper>lower` is the range lower <= x < upper,
// `upper>` (x < upper) and `>lower` (x >= lower) are open, a range with the smaller bound first is
// read as the same range (and rewritten by fixedFilterRows). A value is visible when it matches __s,
// or when the column has __h tokens and it matches none, or when the column has neither.

// The range kind of a column: "number" (int, float, currency, percentage, or an untyped column
// whose non-blank data values are all numbers), "date", "timespan", or null (no ranges).
function columnKind(col, values) {
	const type = col && col.type ? col.type : "text";
	if (["int", "float", "currency", "percentage"].includes(type)) {
		return "number";
	}
	if (type === "date" || type === "timespan") {
		return type;
	}
	if (type !== "text") {
		return null;
	}
	const filled = (values || []).map((v) => (v || "").trim()).filter((v) => !isBlankConfigCell(v));
	return filled.length > 0 && filled.every((v) => NUMBER_CELL_RE.test(v)) ? "number" : null;
}

// A cell text or range bound as a comparable value of its kind (numbers: the number, % ignored;
// dates: UTC milliseconds, a date without time is midnight; timespans: seconds), or null.
function kindValue(text, kind) {
	const t = (text || "").trim();
	if (kind === "number") {
		const s = t.replace(/\s/g, "");
		return NUMBER_CELL_RE.test(s) ? cellNumber(s) : null;
	}
	if (kind === "date") {
		const m = DATE_RE.exec(t);
		if (!m) {
			return null;
		}
		const [y, mo, d] = m[1].split("-").map(Number);
		const [hh, mm, ss] = (m[2] || "00:00:00").split(":").map(Number);
		const ms = Date.UTC(y, mo - 1, d, hh, mm, ss || 0);
		return Number.isFinite(ms) ? ms : null;
	}
	if (kind === "timespan") {
		return parseTimespan(t);
	}
	return null;
}

// A range token of a range column as { upper, lower, upperText, lowerText } (a missing bound is null,
// its text ""), or null when the token is no range: exactly one `>`, the text left of it the upper
// bound, right of it the lower bound, at least one bound, each bound a value of the kind.
function rangeOf(token, kind) {
	if (!kind) {
		return null;
	}
	const parts = token.split(">");
	if (parts.length !== 2) {
		return null;
	}
	const upperText = parts[0].trim();
	const lowerText = parts[1].trim();
	if (upperText === "" && lowerText === "") {
		return null;
	}
	const upper = upperText === "" ? null : kindValue(upperText, kind);
	const lower = lowerText === "" ? null : kindValue(lowerText, kind);
	if ((upperText !== "" && upper === null) || (lowerText !== "" && lower === null)) {
		return null;
	}
	return { upper, lower, upperText, lowerText };
}

// Whether a range has its bounds the wrong way round (smaller first, CF21).
function isReversedRange(r) {
	return r !== null && r.upper !== null && r.lower !== null && r.upper < r.lower;
}

// Whether a cell value matches one filter token in a column of the given kind.
function tokenMatches(token, value, kind) {
	const tok = (token || "").trim();
	const v = (value || "").trim();
	if (tok === NO_OPTION) {
		return isBlankConfigCell(v);
	}
	const range = rangeOf(tok, kind);
	if (range) {
		const x = kindValue(v, kind);
		if (x === null) {
			return false;
		}
		const lower = isReversedRange(range) ? range.upper : range.lower;
		const upper = isReversedRange(range) ? range.lower : range.upper;
		return (lower === null || x >= lower) && (upper === null || x < upper);
	}
	if (kind) {
		const a = kindValue(tok, kind);
		const b = kindValue(v, kind);
		if (a !== null && b !== null) {
			return a === b;
		}
	}
	return tok === v;
}

// Whether a cell value is shown under its column's col.hide / col.show.
function cellVisible(value, col, kind) {
	const hide = (col && col.hide) || [];
	const show = (col && col.show) || [];
	if (show.some((tok) => tokenMatches(tok, value, kind))) {
		return true;
	}
	if (hide.length > 0) {
		return !hide.some((tok) => tokenMatches(tok, value, kind));
	}
	return show.length === 0;
}

// The cell values (pipes unescaped) of column colIndex in the data rows of table t.
function columnValues(lines, t, colIndex) {
	const configLines = new Set(t.configLines || []);
	const out = [];
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		if (!configLines.has(ln)) {
			out.push(unescapePipes(splitRowCells(lines[ln])[colIndex] || ""));
		}
	}
	return out;
}

// The range kind of every column of table t (columnKind over its data values).
function columnKinds(lines, t) {
	return t.config.cols.map((col, i) => columnKind(col, columnValues(lines, t, i)));
}

// Whether a column has filter tokens.
function isFiltered(col) {
	return !!col && ((col.hide && col.hide.length > 0) || (col.show && col.show.length > 0));
}

// For the smart table t (findSmartTables entry) in lines: one boolean per data row (config rows
// skipped, source order), true when every column shows the row's value. The filter of column
// exceptCol is left out (the popup of a column lists the rows the other columns show, CF9).
function visibleDataRows(lines, t, exceptCol = -1) {
	const filtered = [];
	t.config.cols.forEach((col, i) => {
		if (i !== exceptCol && isFiltered(col)) {
			filtered.push({ col, i, kind: columnKind(col, columnValues(lines, t, i)) });
		}
	});
	const configLines = new Set(t.configLines || []);
	const out = [];
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		if (configLines.has(ln)) {
			continue;
		}
		const cells = splitRowCells(lines[ln]);
		out.push(filtered.every((f) => cellVisible(unescapePipes(cells[f.i] || ""), f.col, f.kind)));
	}
	return out;
}

// A filter cell's source text split around its token: [before, token, after] (before holds the
// padding, the mark, the key and the colon), or null when the cell is no filter cell.
const FILTER_CELL_SRC_RE = /^(\s*__\s*(?:hide|show|h|s):\s*)(.*?)(\s*)$/i;

// The lines with every reversed range of a range column's filter cells in table t written larger
// bound first (`__h:2>5` -> `__h:5>2`); only the token text inside such a cell changes, key spelling
// and padding stay. Returns { lines, changed } (a new array, changed line indices ascending).
function fixedFilterRows(lines, t) {
	const out = lines.slice();
	const changed = [];
	const kinds = columnKinds(lines, t);
	for (const ln of (t.configLines || []).slice().sort((a, b) => a - b)) {
		const text = lines[ln];
		const cells = getCellRanges(text, 0);
		let next = text;
		for (let i = cells.length - 1; i >= 0; i--) {
			const m = FILTER_CELL_SRC_RE.exec(cells[i].text);
			const range = m && kinds[i] ? rangeOf(m[2], kinds[i]) : null;
			if (!isReversedRange(range)) {
				continue;
			}
			const cell = m[1] + range.lowerText + ">" + range.upperText + m[3];
			next = next.slice(0, cells[i].from) + cell + next.slice(cells[i].to);
		}
		if (next !== text) {
			out[ln] = next;
			changed.push(ln);
		}
	}
	return { lines: out, changed };
}

// Ascending cut values that divide the values of a range column (numbers: plain numbers, dates:
// UTC milliseconds, timespans: seconds) into minRanges..maxRanges non-empty ranges: one per mode of
// a multi-modal distribution (cuts in the valleys), crowded ranges split into equal-count parts,
// every cut rounded to a readable value of its kind. Range tokens: `c1>`, `c2>c1`, ..., `>cN`.
function findRangeCuts(values, kind, opts = { minRanges: 3, maxRanges: 25 }) {
	const minRanges = opts.minRanges || 3;
	const maxRanges = opts.maxRanges || 25;
	const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
	const n = v.length;
	if (n < 2 || v[0] === v[n - 1]) {
		return [];
	}
	const min = v[0];
	const max = v[n - 1];
	const target = Math.min(maxRanges, Math.max(minRanges, Math.ceil(Math.log2(n)) + 1));
	// 1-2: the modes of a kernel density estimate, one cut in the valley between neighbouring modes.
	const modeCuts = densityValleys(v);
	// 3: ranges per mode segment in proportion to its count, crowded segments split at quantiles.
	const bounds = [min].concat(modeCuts, [Infinity]);
	const segments = [];
	for (let s = 0; s + 1 < bounds.length; s++) {
		const seg = v.filter((x) => x >= bounds[s] && x < bounds[s + 1]);
		if (seg.length > 0) {
			segments.push(seg);
		}
	}
	const alloc = allocateRanges(segments.map((seg) => seg.length), target);
	let cuts = modeCuts.slice();
	segments.forEach((seg, s) => {
		for (let j = 1; j < alloc[s]; j++) {
			const at = distinctBoundary(seg, Math.round((j * seg.length) / alloc[s]));
			if (at > 0) {
				cuts.push((seg[at - 1] + seg[at]) / 2);
			}
		}
	});
	cuts = Array.from(new Set(cuts)).sort((a, b) => a - b);
	// 4: each cut rounded to the most readable value within a quarter of the distance to its
	// neighbours that still leaves a value on each side before them (so no range runs empty).
	const spacing = (max - min) / target;
	const levels = cutLevels(kind, spacing);
	const hasValue = (a, b) => lowerIndex(v, a) < lowerIndex(v, b);
	cuts = cuts.map((c, i) => {
		const prev = i > 0 ? cuts[i - 1] : min;
		const next = i + 1 < cuts.length ? cuts[i + 1] : max;
		const lo = c - (c - prev) / 4;
		const hi = c + (next - c) / 4;
		const prevCut = i > 0 ? cuts[i - 1] : -Infinity;
		const nextCut = i + 1 < cuts.length ? cuts[i + 1] : Infinity;
		const ok = (x) => x >= lo && x <= hi && hasValue(prevCut, x) && hasValue(x, nextCut);
		return readableCut(c, ok, kind, levels, true);
	});
	// 5: no duplicate cut, no empty range; below minRanges the largest range is split at its median.
	cuts = withoutEmptyRanges(v, Array.from(new Set(cuts)).sort((a, b) => a - b));
	while (cuts.length + 1 < minRanges) {
		const split = splitLargestRange(v, cuts, kind);
		if (split === null) {
			break;
		}
		cuts = withoutEmptyRanges(v, Array.from(new Set(cuts.concat([split]))).sort((a, b) => a - b));
	}
	return cuts;
}

// The cut values between the modes of sorted values: a Gaussian kernel density on 512 grid points
// over [min, max] (Silverman bandwidth, range/20 when that is 0); a mode is a local maximum with a
// prominence of at least 10 % of the highest peak; one cut at the lowest grid point between two modes.
function densityValleys(v) {
	const n = v.length;
	const min = v[0];
	const max = v[n - 1];
	const mean = v.reduce((s, x) => s + x, 0) / n;
	const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) * (x - mean), 0) / Math.max(1, n - 1));
	const quantile = (q) => v[Math.min(n - 1, Math.floor(q * (n - 1)))];
	const iqr = quantile(0.75) - quantile(0.25);
	const spread = iqr > 0 ? Math.min(sd, iqr / 1.34) : sd;
	let h = 0.9 * spread * Math.pow(n, -0.2);
	if (!(h > 0)) {
		h = (max - min) / 20;
	}
	const G = 512;
	const grid = [];
	const d = [];
	for (let g = 0; g < G; g++) {
		const x = min + ((max - min) * g) / (G - 1);
		let sum = 0;
		// Values further than 6 bandwidths away add nothing visible; v is sorted, so skip to them.
		for (let k = lowerIndex(v, x - 6 * h); k < n && v[k] <= x + 6 * h; k++) {
			const z = (x - v[k]) / h;
			sum += Math.exp(-0.5 * z * z);
		}
		grid.push(x);
		d.push(sum);
	}
	const peaks = [];
	for (let g = 0; g < G; g++) {
		const left = g === 0 ? -Infinity : d[g - 1];
		const right = g === G - 1 ? -Infinity : d[g + 1];
		if (d[g] > left && d[g] >= right) {
			peaks.push(g);
		}
	}
	const highest = Math.max(...peaks.map((p) => d[p]));
	const prominent = peaks.filter((p) => {
		let leftMin = d[p];
		for (let g = p - 1; g >= 0 && d[g] <= d[p]; g--) {
			leftMin = Math.min(leftMin, d[g]);
		}
		let rightMin = d[p];
		for (let g = p + 1; g < G && d[g] <= d[p]; g++) {
			rightMin = Math.min(rightMin, d[g]);
		}
		return d[p] - Math.max(leftMin, rightMin) >= 0.1 * highest || d[p] === highest;
	});
	const cuts = [];
	for (let i = 0; i + 1 < prominent.length; i++) {
		let low = prominent[i] + 1;
		for (let g = low; g < prominent[i + 1]; g++) {
			if (d[g] < d[low]) {
				low = g;
			}
		}
		cuts.push(grid[low]);
	}
	return cuts;
}

// The first index of sorted values whose value is at least x.
function lowerIndex(v, x) {
	let lo = 0;
	let hi = v.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (v[mid] < x) {
			lo = mid + 1;
		} else {
			hi = mid;
		}
	}
	return lo;
}

// Ranges per segment: in proportion to the counts, at least one each, `target` in all (more only
// when there are more segments).
function allocateRanges(counts, target) {
	const total = counts.reduce((s, c) => s + c, 0);
	const ideal = counts.map((c) => (target * c) / total);
	const alloc = ideal.map((x) => Math.max(1, Math.floor(x)));
	let sum = alloc.reduce((s, a) => s + a, 0);
	while (sum < target) {
		let best = 0;
		for (let i = 1; i < alloc.length; i++) {
			if (ideal[i] - alloc[i] > ideal[best] - alloc[best]) {
				best = i;
			}
		}
		alloc[best]++;
		sum++;
	}
	while (sum > target) {
		let best = -1;
		for (let i = 0; i < alloc.length; i++) {
			if (alloc[i] > 1 && (best < 0 || ideal[i] - alloc[i] < ideal[best] - alloc[best])) {
				best = i;
			}
		}
		if (best < 0) {
			break;
		}
		alloc[best]--;
		sum--;
	}
	return alloc;
}

// The index i (1..length-1) closest to `at` where sorted values change (v[i - 1] < v[i]), or 0 when
// all values are equal.
function distinctBoundary(v, at) {
	let best = 0;
	for (let i = 1; i < v.length; i++) {
		if (v[i - 1] < v[i] && (best === 0 || Math.abs(i - at) < Math.abs(best - at))) {
			best = i;
		}
	}
	return best;
}

// Readable steps of a kind, coarsest first: date and timespan units (dates: year, quarter, month,
// day starts, then hours and minutes; timespans: day, hour, 30/15/5/1 minutes, then seconds), each
// with `forced` set for the finest unit not above the cut spacing: a cut is rounded at least to it
// even outside its window (dates over a year fall on month starts). Numbers have no fixed units.
function cutLevels(kind, spacing) {
	const day = kind === "date" ? 86400000 : 86400;
	const units = kind === "date"
		? [["year", 365.25 * day], ["quarter", 91.3 * day], ["month", 30.4 * day], ["day", day], ["hour", 3600000], ["minute", 60000]]
		: kind === "timespan"
			? [[86400, 86400], [3600, 3600], [1800, 1800], [900, 900], [300, 300], [60, 60], [1, 1]]
			: [];
	let forced = units.length - 1;
	for (let i = 0; i < units.length; i++) {
		if (units[i][1] <= spacing) {
			forced = i;
			break;
		}
	}
	return units.map(([unit], i) => ({ unit, forced: i === forced }));
}

// The values of `level` just below and above x (equal when x is one): numbers a power of ten,
// dates a calendar unit (UTC), timespans a number of seconds.
function levelNeighbours(x, kind, level) {
	if (kind === "number") {
		const e = level;
		const scaled = e >= 0 ? x / Math.pow(10, e) : x * Math.pow(10, -e);
		const at = (k) => (e >= 0 ? k * Math.pow(10, e) : k / Math.pow(10, -e));
		return [at(Math.floor(scaled)), at(Math.ceil(scaled))];
	}
	if (kind === "timespan") {
		return [Math.floor(x / level) * level, Math.ceil(x / level) * level];
	}
	const d = new Date(x);
	const y = d.getUTCFullYear();
	const m = d.getUTCMonth();
	let floor;
	let next;
	if (level === "year") {
		floor = Date.UTC(y, 0, 1);
		next = Date.UTC(y + 1, 0, 1);
	} else if (level === "quarter") {
		floor = Date.UTC(y, m - (m % 3), 1);
		next = Date.UTC(y, m - (m % 3) + 3, 1);
	} else if (level === "month") {
		floor = Date.UTC(y, m, 1);
		next = Date.UTC(y, m + 1, 1);
	} else {
		const step = level === "day" ? 86400000 : level === "hour" ? 3600000 : 60000;
		floor = Math.floor(x / step) * step;
		next = floor + step;
	}
	return floor === x ? [x, x] : [floor, next];
}

// The most readable value near cut c that `ok` accepts: the coarsest level with a value accepted,
// the one closest to c. Numbers try powers of ten from above the window down until one fits (fewest
// significant digits). When none fits, the closest value of the forced level (with useForced),
// else c itself.
function readableCut(c, ok, kind, levels, useForced) {
	const pick = (pair) => {
		const fits = pair.filter(ok);
		if (fits.length === 0) {
			return null;
		}
		return fits.reduce((a, b) => (Math.abs(b - c) < Math.abs(a - c) ? b : a));
	};
	if (kind === "number") {
		const top = Math.floor(Math.log10(Math.max(Math.abs(c), 1e-12))) + 1;
		for (let e = top; e >= top - 15; e--) {
			const got = pick(levelNeighbours(c, kind, e));
			if (got !== null) {
				return got;
			}
		}
		return c;
	}
	for (const level of levels) {
		const pair = levelNeighbours(c, kind, level.unit);
		const got = pick(pair);
		if (got !== null) {
			return got;
		}
		if (level.forced && useForced) {
			return Math.abs(pair[0] - c) <= Math.abs(pair[1] - c) ? pair[0] : pair[1];
		}
	}
	return c;
}

// Values per range for ascending cuts: ranges [cut_i, cut_i+1), open at both ends.
function rangeCounts(v, cuts) {
	const counts = new Array(cuts.length + 1).fill(0);
	for (const x of v) {
		let k = 0;
		while (k < cuts.length && x >= cuts[k]) {
			k++;
		}
		counts[k]++;
	}
	return counts;
}

// The ascending cuts without those that leave a range empty.
function withoutEmptyRanges(v, cuts) {
	let out = cuts.slice();
	for (;;) {
		const counts = rangeCounts(v, out);
		const empty = counts.findIndex((c) => c === 0);
		if (empty < 0 || out.length === 0) {
			return out;
		}
		out.splice(empty > 0 ? empty - 1 : 0, 1);
	}
}

// A readable cut that splits the range with the most values at its median, both parts non-empty;
// null when no range has two distinct values.
function splitLargestRange(v, cuts, kind) {
	const bounds = [-Infinity].concat(cuts, [Infinity]);
	const ranges = [];
	for (let k = 0; k + 1 < bounds.length; k++) {
		ranges.push(v.filter((x) => x >= bounds[k] && x < bounds[k + 1]));
	}
	ranges.sort((a, b) => b.length - a.length);
	for (const seg of ranges) {
		const at = distinctBoundary(seg, Math.floor(seg.length / 2));
		if (at > 0) {
			const a = seg[at - 1];
			const b = seg[at];
			return readableCut((a + b) / 2, (x) => x > a && x <= b, kind, cutLevels(kind, Infinity), false);
		}
	}
	return null;
}

// A cut value as token text: numbers plain with `.`, dates `yyyy-MM-dd` (`_HH:mm` when not
// midnight, UTC), timespans `h:mm:ss`.
function cutText(x, kind) {
	if (kind === "date") {
		const iso = new Date(x).toISOString();
		const time = iso.slice(11, 16);
		return iso.slice(0, 10) + (time === "00:00" ? "" : "_" + time);
	}
	if (kind === "timespan") {
		const s = Math.round(x);
		const p = (k) => String(k).padStart(2, "0");
		return Math.floor(s / 3600) + ":" + p(Math.floor((s % 3600) / 60)) + ":" + p(s % 60);
	}
	return String(x);
}

// The lines of a column's filter popup for its data values: [{ label, token, count }]. One line per
// distinct value (sorted as the column sorts) unless the column is a range column with more than
// maxValues distinct values: then one line per range of findRangeCuts. Blank cells last, as
// { label: "(blank)", token: "-" }.
function filterLines(values, col, maxValues) {
	const counts = new Map();
	let blanks = 0;
	for (const raw of values) {
		const value = (raw || "").trim();
		if (isBlankConfigCell(value)) {
			blanks++;
		} else {
			counts.set(value, (counts.get(value) || 0) + 1);
		}
	}
	const kind = columnKind(col, values);
	let lines = null;
	if (kind && counts.size > maxValues) {
		lines = rangeLines(counts, kind);
	}
	if (lines === null) {
		const distinct = Array.from(counts.keys());
		const sortCol = kind === "number" && col && col.type === "text" ? { type: "float" } : col;
		distinct.sort((a, b) => compareCellValues(a, b, sortCol));
		lines = distinct.map((value) => ({ label: value, token: value, count: counts.get(value) }));
	}
	if (blanks > 0) {
		lines.push({ label: "(blank)", token: NO_OPTION, count: blanks });
	}
	return lines;
}

// The range lines of a range column's distinct values (Map text -> count): `c1>` (< c1), `c2>c1`
// (c1 – c2), ..., `>cN` (≥ cN), empty ranges dropped; values that are not of the kind get a line
// each after them. Null when findRangeCuts gives no cut.
function rangeLines(counts, kind) {
	const parsed = [];
	const others = [];
	for (const [text, count] of counts) {
		const x = kindValue(text, kind);
		if (x === null) {
			others.push({ label: text, token: text, count });
		} else {
			for (let k = 0; k < count; k++) {
				parsed.push(x);
			}
		}
	}
	const cuts = findRangeCuts(parsed, kind);
	if (cuts.length === 0) {
		return null;
	}
	const texts = cuts.map((c) => cutText(c, kind));
	const rangeCount = rangeCounts(parsed, cuts);
	const lines = [];
	for (let k = 0; k <= cuts.length; k++) {
		const lower = k > 0 ? texts[k - 1] : "";
		const upper = k < cuts.length ? texts[k] : "";
		const label = lower === "" ? "< " + upper : upper === "" ? "≥ " + lower : lower + " – " + upper;
		if (rangeCount[k] > 0) {
			lines.push({ label, token: upper + ">" + lower, count: rangeCount[k] });
		}
	}
	return lines.concat(others);
}

// The tick of a popup line under the column's current filter: "on" when all its values are shown,
// "off" when none, "mixed" otherwise.
function lineState(line, values, col) {
	const kind = columnKind(col, values);
	let shown = 0;
	let hidden = 0;
	for (const v of values) {
		if (!tokenMatches(line.token, v, kind)) {
			continue;
		}
		if (cellVisible(v, col, kind)) {
			shown++;
		} else {
			hidden++;
		}
	}
	return hidden === 0 ? "on" : shown === 0 ? "off" : "mixed";
}

// The column's new { hide, show } tokens after OK in the popup: states[i] ("on", "off", "mixed")
// is the tick of lines[i]. Afterwards every value of an "on" line is shown, every value of an "off"
// line hidden, and a "mixed" line keeps its values' visibility; __s tokens are kept unless they
// match a value that must be hidden.
function filterAfterOk(lines, states, values, col) {
	const kind = columnKind(col, values);
	const hide = [];
	const mustHide = [];
	const mustShow = [];
	const add = (list, token) => {
		if (!list.includes(token)) {
			list.push(token);
		}
	};
	lines.forEach((line, i) => {
		const state = states[i];
		if (state === "off") {
			add(hide, line.token);
		}
		for (const raw of values) {
			if (!tokenMatches(line.token, raw, kind)) {
				continue;
			}
			const v = (raw || "").trim();
			const visible = state === "on" ? true : state === "off" ? false : cellVisible(v, col, kind);
			if (!visible && state === "mixed") {
				add(hide, isBlankConfigCell(v) ? NO_OPTION : v);
			}
			(visible ? mustShow : mustHide).push(v);
		}
	});
	let show = ((col && col.show) || []).filter((tok) => !mustHide.some((v) => tokenMatches(tok, v, kind)));
	// Show tokens alone hide every other value: without hide tokens they stay only when they show all
	// values that must be shown.
	if (hide.length === 0 && show.length > 0 && !mustShow.every((v) => show.some((tok) => tokenMatches(tok, v, kind)))) {
		show = [];
	}
	return { hide, show };
}

// The document lines with column colIndex of table t set to the hide and show tokens: the column's
// old filter cells become `-`, then each token (hide first, then show, written `__h:<token>` /
// `__s:<token>`, `|` as `\|`) goes into the first filter row whose cell in that column is blank; a
// new filter row is added after the last config row (after the --- row when there is none) when no
// row is left; filter rows left with only blank cells are removed.
function withFilterRows(lines, t, colIndex, hide, show) {
	const width = splitRowCells(lines[t.headerLine]).length;
	const configLines = new Set(t.configLines || []);
	const rows = [];
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		const config = configLines.has(ln);
		const cells = splitRowCells(lines[ln]);
		// A freeze, sort or key cell may share a filter row (SP5, CF30, PK1); it is kept and never overwritten.
		const filter = config && cells.every((c) => isBlankConfigCell(c) || isFilterCell(c) || isFreezeCell(c) || isSortCell(c) || isKeyCell(c));
		rows.push({ text: lines[ln], cells, config, filter, changed: false });
	}
	const blankAt = (row) => isBlankConfigCell(row.cells[colIndex] || "");
	for (const row of rows) {
		if (row.filter && isFilterCell(row.cells[colIndex] || "")) {
			row.cells[colIndex] = NO_OPTION;
			row.changed = true;
		}
	}
	let lastConfig = -1;
	rows.forEach((row, i) => {
		if (row.config) {
			lastConfig = i;
		}
	});
	const tokens = hide.map((tok) => "__h:" + escapePipes(tok)).concat(show.map((tok) => "__s:" + escapePipes(tok)));
	for (const cell of tokens) {
		let row = rows.find((r) => r.filter && blankAt(r));
		if (!row) {
			row = { text: "", cells: new Array(width).fill(NO_OPTION), config: true, filter: true, changed: true };
			lastConfig++;
			rows.splice(lastConfig, 0, row);
		}
		while (row.cells.length <= colIndex) {
			row.cells.push(NO_OPTION);
		}
		row.cells[colIndex] = cell;
		row.changed = true;
	}
	const body = rows
		.filter((row) => !(row.filter && row.cells.every((c) => isBlankConfigCell(c))))
		.map((row) => (row.changed ? "| " + row.cells.join(" | ") + " |" : row.text));
	return lines.slice(0, t.headerLine + 2).concat(body, lines.slice(t.lastRowLine + 1));
}

// Whether a config row cell (as written, with its mark) is a filter cell: `__h:`, `__s:`,
// `__hide:` or `__show:`.
function isFilterCell(c) {
	if (!c.startsWith(CONFIG_MARK)) {
		return false;
	}
	const m = KEYED_CELL_RE.exec(c.slice(CONFIG_MARK.length).trim());
	return m !== null && filterKeyOf(m[1]) !== null;
}

// Config encoded inside the table itself in rows of only "__"-prefixed and blank cells:
//   | Task   | Status   | Due    |    <- header
//   | ----   | ------   | ----   |    <- delimiter
//   | __text | __select | __     |    <- type row (empty = text, a lone __ = box = checkbox)
//   | -      | __Todo   | -      |    <- option rows: one option per row and column, - = none
//   | -      | __Done   | -      |
//   | PRD    | Doing    | ...    |    <- data rows
// The rows may stand anywhere in the table (sorting by a column moves them), so they are
// found by their cells, not by position: the type row is the config row of type names.
// Keyed config rows (`| __unit:ms | - |`, `| - | __scale:1000 |`) give unit and scale, never options.
// Without a type row there is no config unless allowNoType (a metadata table gives the types):
// then option rows alone are config rows and typeLine is null.
// Returns { config, typeLine, configLines, marked: true } (0-based lines) or null.
function parseMarkedRows(lines, headerLine, lastRowLine, allowNoType = false) {
	const configLines = [];
	for (let ln = headerLine + 2; ln <= lastRowLine; ln++) {
		if (isMarkedRow(lines[ln])) configLines.push(ln);
	}
	const keyedLines = configLines.filter((ln) => isKeyedRow(lines[ln]));
	const found = configLines.find((ln) => !keyedLines.includes(ln) && isTypeCells(typeCellsOf(lines[ln])));
	if (found === undefined && !(allowNoType && configLines.length > 0)) return null;
	const typeLine = found === undefined ? null : found;
	const optionRows = configLines.filter((ln) => ln !== typeLine && !keyedLines.includes(ln)).map((ln) => unmarkedCells(lines[ln]));
	const keyedRows = keyedLines.map((ln) => unmarkedCells(lines[ln]));
	const typeCells = typeLine === null ? [] : typeCellsOf(lines[typeLine]);
	const config = configOf(splitRowCells(lines[headerLine]), typeCells, optionRows, keyedRows);
	return { config, typeLine, configLines, marked: true };
}

// The older unmarked format: type row right after the delimiter, option rows, then a row
// of === (or a second --- row) before the data rows.
// Returns { config, typeLine, configLines, marked: false } (0-based lines) or null.
function parsePositionalRows(lines, headerLine, lastRowLine) {
	const typeLine = headerLine + 2;
	if (typeLine > lastRowLine) return null;
	const types = splitRowCells(lines[typeLine]);
	if (!isTypeCells(types)) return null;
	let endLine = typeLine + 1;
	while (endLine <= lastRowLine && !isSectionEndRow(lines[endLine])) endLine++;
	if (endLine > lastRowLine) return null;
	const optionRows = [];
	for (let ln = typeLine + 1; ln < endLine; ln++) optionRows.push(splitRowCells(lines[ln]));
	const configLines = [];
	for (let ln = typeLine; ln <= endLine; ln++) configLines.push(ln);
	// Keyed __ rows (filters, unit, scale) after the end row are config rows too.
	const keyedRows = [];
	for (let ln = endLine + 1; ln <= lastRowLine; ln++) {
		if (isMarkedRow(lines[ln]) && isKeyedRow(lines[ln])) {
			configLines.push(ln);
			keyedRows.push(unmarkedCells(lines[ln]));
		}
	}
	return { config: configOf(splitRowCells(lines[headerLine]), types, optionRows, keyedRows), typeLine, configLines, marked: false };
}

// The type rows of the table at headerLine..lastRowLine: marked, else the older positional
// format. Returns { config, typeLine, configLines, marked } or null.
function parseTypeRows(lines, headerLine, lastRowLine, allowNoType = false) {
	if (headerLine + 2 > lastRowLine || !isDelimiterRow(lines[headerLine + 1])) return null;
	return parseMarkedRows(lines, headerLine, lastRowLine, allowNoType) || parsePositionalRows(lines, headerLine, lastRowLine);
}

// Last row line of the table whose header is at headerLine.
function lastTableRow(lines, headerLine) {
	let m = headerLine;
	while (m + 1 < lines.length && lines[m + 1].trim() !== "" && lines[m + 1].includes("|")) m++;
	return m;
}

// Config of the table at headerLine..lastRowLine. Type rows inside the table win over a
// metadata table above it, which wins over a comment above it. A metadata table above makes the
// table smart even without a type row (the __ rows win for type, options, unit and scale; the
// description comes only from the metadata table). The metadata table itself is never smart.
// Returns { config, configLines, typeLine, marked, comment, meta } or null:
// configLines are the body lines holding config, not data (empty for the comment format);
// typeLine is set for type rows, comment ({ start, end }) for the comment format,
// meta ({ start, end }) for the metadata table, else null.
// A float column also gets `decimals`: the decimal places all its cells are shown with.
function resolveTable(lines, headerLine, lastRowLine) {
	const resolved = resolveTableConfig(lines, headerLine, lastRowLine);
	if (resolved) addFloatDecimals(lines, headerLine, lastRowLine, resolved);
	return resolved;
}

// Sets `decimals` on every float column of a resolved table: a first option of one digit
// (`__3`) wins, else the most decimal places of its number cells in the data rows.
function addFloatDecimals(lines, headerLine, lastRowLine, resolved) {
	const configLines = new Set(resolved.configLines || []);
	resolved.config.cols.forEach((col, i) => {
		if (col.type !== "float") return;
		const fixed = col.options && /^\d$/.test(col.options[0] || "") ? Number(col.options[0]) : null;
		let most = 0;
		if (fixed === null) {
			for (let ln = headerLine + 2; ln <= lastRowLine; ln++) {
				if (configLines.has(ln)) continue;
				const cell = splitRowCells(lines[ln])[i] || "";
				const fraction = FLOAT_CELL_RE.test(cell) ? splitDecimal(cell)[1] : "";
				most = Math.max(most, Math.max(0, fraction.length - 1));
			}
		}
		col.decimals = fixed === null ? Math.min(most, 20) : fixed;
	});
}

// The config of the table at headerLine..lastRowLine, as described at resolveTable.
function resolveTableConfig(lines, headerLine, lastRowLine) {
	const meta =metaColumns(splitRowCells(lines[headerLine] || "")) ? null : findMetaTableAbove(lines, headerLine);
	const metaRange = meta ? { start: meta.start, end: meta.end } : null;
	const rows = parseTypeRows(lines, headerLine, lastRowLine, meta !== null);
	if (rows) {
		if (meta) {
			const typeCells = rows.typeLine === null ? [] : typeCellsOf(lines[rows.typeLine]);
			mergeMeta(rows.config, meta, typeCells);
		}
		return Object.assign({ comment: null, meta: metaRange }, rows);
	}
	if (meta) {
		const config = configOf(splitRowCells(lines[headerLine]), [], []);
		mergeMeta(config, meta, []);
		return { config, configLines: [], typeLine: null, marked: false, comment: null, meta: metaRange };
	}
	const comment = findCommentAbove(lines, headerLine);
	if (comment && comment.config.cols.length > 0) {
		// Keyed __ rows (filters, unit, scale) also apply here; type and options stay the comment's (CF7).
		const keyed = parseMarkedRows(lines, headerLine, lastRowLine, true);
		const configLines = keyed ? keyed.configLines.filter((ln) => isKeyedRow(lines[ln])) : [];
		if (configLines.length > 0) {
			comment.config.cols.forEach((col, i) => {
				const k = keyed.config.cols[i];
				if (!k) {
					return;
				}
				col.hide = k.hide;
				col.show = k.show;
				if (k.unit !== null) {
					col.unit = k.unit;
				}
				if (k.scale !== null) {
					col.scale = k.scale;
				}
			});
		}
		withFreeze(comment.config, configLines.length > 0 ? keyed.config.freeze : null);
		withSort(comment.config, configLines.length > 0 ? keyed.config.sort : []);
		withKey(comment.config, configLines.length > 0 ? keyed.config.key : []);
		return { config: comment.config, configLines, typeLine: null, marked: false, comment, meta: null };
	}
	return null;
}

// Whether a config row is a keyed row: any of its cells is keyed (`__unit:`, `__h:`, ...).
function isKeyedRow(line) {
	return unmarkedCells(line).some((c) => KEYED_CELL_RE.test(c));
}

// Merges a metadata table into a config by column name: the __ rows win for type (a cell that
// is not blank), options, unit and scale (L7); the description comes only from the metadata table.
function mergeMeta(config, meta, typeCells) {
	const byName = new Map();
	for (const m of meta.cols) {
		if (!byName.has(m.name)) {
			byName.set(m.name, m);
		}
	}
	config.cols.forEach((col, i) => {
		const m = byName.get(col.name);
		if (!m) {
			return;
		}
		if (!fieldType(typeCells[i]) && m.type) {
			col.type = m.type;
			if (m.list) {
				col.list = m.list;
			}
		}
		if (col.options.length === 0) {
			col.options = m.options.slice();
		}
		if (col.unit === null) {
			col.unit = m.unit;
		}
		if (col.scale === null) {
			col.scale = m.scale;
		}
		col.description = m.description;
	});
}

// The known columns of a metadata table header as { type, options, unit, scale, description }
// (cell indices, any order), or null when the first cell is not `Column` or no other known
// column is there.
function metaColumns(headerCells) {
	if (headerCells.length === 0 || headerCells[0].toLowerCase() !== "column") {
		return null;
	}
	const map = {};
	headerCells.forEach((c, i) => {
		const key = c.toLowerCase();
		if (i > 0 && META_KEYS.includes(key) && !(key in map)) {
			map[key] = i;
		}
	});
	return Object.keys(map).length > 0 ? map : null;
}

const META_KEYS = ["type", "options", "unit", "scale", "description"];

// The options of a metadata table cell: comma separated, `\,` a comma and `\|` a pipe in an option.
function splitMetaOptions(text) {
	return (text || "")
		.split(/(?<!\\),/)
		.map((s) => s.trim().replace(/\\,/g, ",").replace(/\\\|/g, "|"))
		.filter((s) => s !== "");
}

// The metadata table above the table at headerLine: a table whose first header cell is
// `Column` with at least one other known column (Type, Options, Unit, Scale, Description; any
// order, others ignored); only blank lines, one title line and, above it, the metadata table's own
// block ID line `^<anchor>-meta` (G151) may stand between the two.
// Returns { start, end, cols: [{ name, type, options, unit, scale, description }] } (0-based
// lines of its header and last row; type as fieldType() or null, scale a number or null) or null.
function findMetaTableAbove(lines, headerLine) {
	let i = headerLine - 1;
	const skipBlank = () => {
		while (i >= 0 && lines[i].trim() === "") {
			i--;
		}
	};
	const isIdLine = line => /^\^[A-Za-z0-9-]+$/.test(line.trim());
	skipBlank();
	if (i >= 0 && !lines[i].includes("|") && !isIdLine(lines[i])) {
		i--; // the one title line
		skipBlank();
	}
	if (i >= 0 && isIdLine(lines[i])) {
		i--; // the metadata table's own block ID line (G151)
		skipBlank();
	}
	if (i < 0 || !lines[i].includes("|")) {
		return null;
	}
	const end = i;
	let start = i;
	while (start > 0 && lines[start - 1].trim() !== "" && lines[start - 1].includes("|")) {
		start--;
	}
	if (start + 1 > end || !isDelimiterRow(lines[start + 1])) {
		return null;
	}
	const map = metaColumns(splitRowCells(lines[start]));
	if (!map) {
		return null;
	}
	const cols = [];
	for (let ln = start + 2; ln <= end; ln++) {
		const cells = splitRowCells(lines[ln]);
		const name = unescapePipes(cells[0] || "");
		if (name === "") {
			continue;
		}
		const cell = (key) => (key in map ? cells[map[key]] || "" : "");
		const type = fieldType(cell("type"));
		const unit = unescapePipes(cell("unit"));
		const description = unescapePipes(cell("description"));
		cols.push(withListSpec({
			name,
			type: FIELD_TYPES.includes(type) ? type : null,
			options: splitMetaOptions(cell("options")),
			unit: unit === "" ? null : unit,
			scale: scaleOf(cell("scale")),
			description: description === "" ? null : description,
		}, cell("type")));
	}
	return { start, end, cols };
}

// The unit of a column with its scale, as "k EUR" (scale 1000 as k, 1e6 as M, else ×<scale>);
// "" without unit and scale.
function unitLabel(col) {
	const scale = col.scale && col.scale !== 1 ? col.scale : null;
	const prefix = scale === null ? "" : scale === 1000 ? "k" : scale === 1e6 ? "M" : "×" + scale;
	const unit = col.unit || "";
	return prefix !== "" && unit !== "" ? prefix + " " + unit : prefix + unit;
}

// The header cell tooltip of a column: its description, then unit and scale in parentheses
// ("fastest run (ms)", "cost of all runs (k EUR)"); unit alone without a description; "" if none.
function headerTooltip(col) {
	const label = unitLabel(col);
	if (!col.description) {
		return label;
	}
	return label === "" ? col.description : col.description + " (" + label + ")";
}

// The Reading view header suffix of a column: "[ms]", "[k EUR]" (scale 1000 as k, 1e6 as M,
// else ×<scale>), "" without unit and scale. Cell values are never reformatted.
function headerSuffix(col) {
	const label = unitLabel(col);
	return label === "" ? "" : "[" + label + "]";
}

// The lines of the metadata table (meta.start..meta.end) with the type of column `name` set to
// `typeText` in its Type cell: the cell is replaced in place; a missing row is appended and a
// missing Type column added as the last column; every other cell and column is kept.
function metaWithType(lines, meta, name, typeText) {
	const out = lines.slice(meta.start, meta.end + 1);
	const header = splitRowCells(out[0]);
	const map = metaColumns(header);
	const rebuild = (cells) => "| " + cells.join(" | ") + " |";
	let typeIdx = map && "type" in map ? map.type : -1;
	if (typeIdx < 0) {
		typeIdx = header.length;
		out.forEach((line, k) => {
			out[k] = rebuild(splitRowCells(line).concat(k === 0 ? ["Type"] : k === 1 ? ["---"] : [""]));
		});
	}
	const width = Math.max(header.length, typeIdx + 1);
	const target = escapePipes(name);
	for (let k = 2; k < out.length; k++) {
		const cells = splitRowCells(out[k]);
		if (unescapePipes(cells[0] || "") !== unescapePipes(name)) {
			continue;
		}
		const ranges = getCellRanges(out[k], 0);
		if (ranges[typeIdx]) {
			out[k] = out[k].slice(0, ranges[typeIdx].from) + " " + typeText + " " + out[k].slice(ranges[typeIdx].to);
		} else {
			while (cells.length < width) {
				cells.push("");
			}
			cells[typeIdx] = typeText;
			out[k] = rebuild(cells);
		}
		return out;
	}
	const cells = new Array(width).fill("");
	cells[0] = target;
	cells[typeIdx] = typeText;
	out.push(rebuild(cells));
	return out;
}

/* ------------------------------ cell utilities ------------------------------ */

const CHECKBOX_RE = /^\[[ xX]\]$/;

// ST115 (NET plan textdb-type-rows step 20b): a checkbox cell also reads the TextDb spellings, `x`/`X`
// ticked and `_` unticked; a toggle keeps the cell's family (`_` <-> `x`, `[ ]` <-> `[x]`).
function isCheckboxCell(raw) {
	const t = (raw || "").trim();
	return CHECKBOX_RE.test(t) || /^[xX_]$/.test(t);
}

function isChecked(raw) {
	return /^(\[[xX]\]|[xX])$/.test(raw.trim());
}

// The text of a checkbox cell after a toggle, in the spelling family of its old text.
function checkboxCellText(raw, checked) {
	if (/^[xX_]$/.test((raw || "").trim())) {
		return checked ? "x" : "_";
	}
	return checked ? "[x]" : "[ ]";
}

// Index of the next run of exactly n backticks at or after `from`, or -1.
function findBacktickRun(line, from, n) {
	let i = from;
	while (i < line.length) {
		if (line[i] !== "`") { i++; continue; }
		let k = 0;
		while (line[i + k] === "`") k++;
		if (k === n) return i;
		i += k;
	}
	return -1;
}

// Indices of the pipes in a table row that separate cells. A pipe is cell content,
// not a separator, when escaped (\|), inside a [[wikilink|alias]], or inside `code`
// - the same pipes Obsidian keeps inside a cell when it renders the table.
function findSeparatorPipes(line) {
	const pipes = [];
	let i = 0;
	while (i < line.length) {
		const ch = line[i];
		if (ch === "\\") { i += 2; continue; } // escaped char, e.g. \|
		if (ch === "`") {
			let n = 1;
			while (line[i + n] === "`") n++;
			const close = findBacktickRun(line, i + n, n);
			i = close < 0 ? i + n : close + n; // unclosed run is literal text
			continue;
		}
		if (ch === "[" && line[i + 1] === "[") {
			const close = line.indexOf("]]", i + 2);
			if (close >= 0) { i = close + 2; continue; }
		}
		if (ch === "|") pipes.push(i);
		i++;
	}
	return pipes;
}

// Cell source -> displayed value: \| shows as |.
function unescapePipes(s) {
	return s.replace(/\\\|/g, "|");
}

// Value -> cell source: every pipe written as \| so it cannot split the row.
function escapePipes(s) {
	return unescapePipes(s).replace(/\|/g, "\\|");
}

// Split a Markdown table row into { parts, cellOffset } so cell index -> parts index.
// parts.join("|") restores the line exactly.
function splitRow(line) {
	const parts = [];
	let from = 0;
	for (const p of findSeparatorPipes(line)) {
		parts.push(line.slice(from, p));
		from = p + 1;
	}
	parts.push(line.slice(from));
	// leading pipe => parts[0] is empty/whitespace; cells begin at index 1
	const leading = parts.length > 0 && parts[0].trim() === "";
	return { parts, cellOffset: leading ? 1 : 0 };
}

// A currency cell as shown: with an ISO code (the column's first option) in the locale's currency
// style; without one no currency sign, only two decimals and grouping, followed by the column's
// unit when it has one. Null when the cell is not a number.
function formatCurrency(raw, code, unit = null) {
	const n = Number(String(raw).replace(/[, ]/g, ""));
	if (!isFinite(n)) return null;
	if (!code) {
		const plain = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
		return unit ? plain + " " + unit : plain;
	}
	try {
		return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(n);
	} catch (e) {
		return code + " " + n.toFixed(2);
	}
}

// A date cell: `yyyy-MM-dd`, optionally with a time `HH:mm` or `HH:mm:ss` joined by `_` or `T`
// (`2026-11-11_08:32`, as SpocWeb.Capture writes it; the `_` keeps the cell one word).
const DATE_RE = /^(\d{4}-\d{2}-\d{2})(?:[_T](\d{2}:\d{2}(?::\d{2})?))?$/;

function formatDate(raw) {
	const m = DATE_RE.exec(raw.trim());
	if (!m) return null;
	const d = new Date(m[1] + "T" + (m[2] || "00:00:00"));
	if (isNaN(d.getTime())) return null;
	if (!m[2]) return d.toLocaleDateString();
	return d.toLocaleDateString() + " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

// A timespan cell: a clock `h:mm:ss` (hours may exceed 24, seconds may have a fraction) or an
// ISO 8601 duration without years and months (`PT3h`, `PT1H30M`, `P1DT12H`, `P2W`; case free).
const TIMESPAN_CLOCK_RE = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/;
const TIMESPAN_ISO_RE = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i;

// A timespan cell as seconds, or null when it is neither a clock nor an ISO duration.
function parseTimespan(raw) {
	const t = (raw || "").trim();
	const c = TIMESPAN_CLOCK_RE.exec(t);
	if (c) {
		return Number(c[1]) * 3600 + Number(c[2]) * 60 + Number(c[3]);
	}
	const m = TIMESPAN_ISO_RE.exec(t);
	if (!m || /^PT?$/i.test(t) || /T$/i.test(t)) {
		return null;
	}
	const n = (i) => (m[i] === undefined ? 0 : Number(m[i]));
	return n(1) * 604800 + n(2) * 86400 + n(3) * 3600 + n(4) * 60 + n(5);
}

// Seconds as `[<w>w-][<d>d_]hh:mm:ss`: weeks and days only when there are any (`2w-3d_04:05:06`,
// `1d_00:00:30`, `03:00:00`); fractions are rounded to whole seconds.
function formatTimespan(seconds) {
	let s = Math.round(seconds);
	const weeks = Math.floor(s / 604800);
	s -= weeks * 604800;
	const days = Math.floor(s / 86400);
	s -= days * 86400;
	const p = (n) => String(n).padStart(2, "0");
	const clock = p(Math.floor(s / 3600)) + ":" + p(Math.floor((s % 3600) / 60)) + ":" + p(s % 60);
	if (weeks > 0) {
		return weeks + "w-" + days + "d_" + clock;
	}
	return days > 0 ? days + "d_" + clock : clock;
}

// The displayed text of a timespan cell, or null when it cannot be parsed (shown as written).
function formatTimespanCell(raw) {
	const s = parseTimespan(raw);
	return s === null ? null : formatTimespan(s);
}

/* ------------------------- Insert table override ------------------------- */

// The text to insert for a template note at a cursor whose line holds `lineText` before the cursor
// and `lineRest` after it: front matter dropped, the table on lines of its own, so a blank line
// separates it from text before and after it (Obsidian renders no table glued to a paragraph).
function insertTableText(template, lineText, lineRest) {
	let body = template.replace(/\r\n/g, "\n");
	const fm = /^---\n[\s\S]*?\n---\n/.exec(body);
	if (fm) body = body.slice(fm[0].length);
	body = body.replace(/^\n+/, "").replace(/\s+$/, "");
	const before = lineText.trim() === "" ? "" : "\n\n";
	const after = lineRest.trim() === "" ? "\n" : "\n\n";
	return before + body + after;
}

// Replaces the run of an Obsidian command (`app.commands.commands[id]`) by `run(editor, view, original)`,
// where `original(editor, view)` runs the command as it was. Returns a function that restores it.
// Only the editor callbacks are touched; a command without one is left alone (restore is a no-op).
function overrideCommand(cmd, run) {
	if (!cmd || (typeof cmd.editorCallback !== "function" && typeof cmd.editorCheckCallback !== "function")) {
		return () => {};
	}
	const saved = { editorCallback: cmd.editorCallback, editorCheckCallback: cmd.editorCheckCallback };
	const original = (editor, view) => {
		if (typeof saved.editorCheckCallback === "function") return saved.editorCheckCallback.call(cmd, false, editor, view);
		return saved.editorCallback.call(cmd, editor, view);
	};
	if (typeof saved.editorCheckCallback === "function") {
		cmd.editorCheckCallback = (checking, editor, view) => {
			if (checking) return saved.editorCheckCallback.call(cmd, true, editor, view);
			run(editor, view, original);
			return true;
		};
	} else {
		cmd.editorCallback = (editor, view) => run(editor, view, original);
	}
	return () => {
		cmd.editorCallback = saved.editorCallback;
		cmd.editorCheckCallback = saved.editorCheckCallback;
		if (saved.editorCallback === undefined) delete cmd.editorCallback;
		if (saved.editorCheckCallback === undefined) delete cmd.editorCheckCallback;
	};
}

/* ------------------------------ the lookup index ------------------------------ */

// The notes' lookup tables for TableFields.lookup / rows (LK17): a Map from note path to
// lookupTablesOf entries. On desktop a note not yet indexed is read at once with Node's fs and parsed
// (0.2 ms, probe P0); on mobile, which has no fs, buildAll fills the index in the background and a note not
// yet read gives null (the caller answers `...`). onChange is called after a background read.
class LookupIndex {
	constructor(app, onChange) {
		this.app = app;
		this.onChange = onChange;
		this.entries = new Map();
		this.reading = new Set();
	}

	// The node fs module on desktop, else null.
	fs() {
		try {
			return !this.app.isMobile && typeof window.require === "function" ? window.require("fs") : null;
		} catch (e) {
			return null;
		}
	}

	has(path) {
		return this.entries.has(path);
	}

	// Parses text as the tables of note path and keeps them.
	set(path, text) {
		const tables = lookupTablesOf(text.replace(/\r\n/g, "\n"));
		this.entries.set(path, tables);
		return tables;
	}

	// The tables of note path: indexed, else read now on desktop; null when a mobile read is still to come.
	tablesOf(path) {
		const known = this.entries.get(path);
		if (known) {
			return known;
		}
		const fs = this.fs();
		if (fs) {
			return this.set(path, fs.readFileSync(this.app.vault.adapter.getFullPath(path), "utf8"));
		}
		this.load(path);
		return null;
	}

	// Mobile: reads note path in the background, once.
	async load(path) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!file || this.reading.has(path)) {
			return;
		}
		this.reading.add(path);
		try {
			this.set(path, await this.app.vault.cachedRead(file));
			this.onChange(path);
		} finally {
			this.reading.delete(path);
		}
	}

	// Mobile: reads every note whose cached sections hold a table.
	async buildAll() {
		for (const file of this.app.vault.getMarkdownFiles()) {
			const cache = this.app.metadataCache.getFileCache(file);
			if (cache && (cache.sections || []).some((s) => s.type === "table") && !this.entries.has(file.path)) {
				await this.load(file.path);
			}
		}
	}

	rename(oldPath, newPath) {
		if (this.entries.has(oldPath)) {
			this.entries.set(newPath, this.entries.get(oldPath));
			this.entries.delete(oldPath);
		}
	}

	remove(path) {
		this.entries.delete(path);
	}
}

/* ------------------------------ the plugin ------------------------------ */

module.exports = class MarkdownSmartTablesPlugin extends Plugin {
	async onload() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
		Object.assign(activeSettings, this.settings);

		// Reading view + inactive Live Preview content: markdown post-processor.
		this.registerMarkdownPostProcessor((el, ctx) => this.enhanceTables(el, ctx));

		// Live Preview (the native CM6-rendered table): a CodeMirror 6 editor extension
		// that replaces the table's source lines with our own interactive table widget.
		// Highest precedence: Obsidian's own table widget replaces the same lines, and for
		// replace decorations on the same range the higher-precedence source wins.
		this.registerEditorExtension([editedTableField, Prec.highest(smartTableField), resumeTablePlugin, revealSelectionPlugin, tabPaddingFilter(), tabPadOnLeavePlugin, resortOnLeavePlugin, keyCheckOnLeavePlugin, filterRangeFixPlugin, nativePanesPlugin]);
		// Each row's source line number in the editor's line-number gutter (Live Preview only).
		this.registerEditorExtension(tableLineNumbers());

		this.addCommand({
			id: "mark-as-table-fields",
			name: "Mark table under cursor as Table Fields",
			editorCallback: (editor) => this.markTableAsSmart(editor),
		});
		this.addCommand({
			id: "reapply-sort",
			name: "Re-apply sort in this note",
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!view || !view.file) return false;
				if (!checking) this.resortNote(view);
				return true;
			},
		});

		// Obsidian's "Insert table" inserts the template note named by insertTableTemplate (once the
		// core commands exist); restored on unload.
		this.app.workspace.onLayoutReady(() => {
			const cmd = this.app.commands && this.app.commands.commands && this.app.commands.commands["editor:insert-table"];
			this.restoreInsertTable = overrideCommand(cmd, (editor, view, original) => this.insertTemplateTable(editor, view, original));
			if (!cmd) console.log("[table-fields] editor:insert-table not found, Insert table not overridden");
		});

		// Settings tab: Usage guide + copy-pasteable AI skill (two sub-tabs).
		this.addSettingTab(new TableFieldsSettingTab(this.app, this));

		this.loadLookup();

		console.log("[table-fields] loaded (v0.1 spike)");
	}

	/* --- table lookup (plan table-lookup, LK1-LK19) --- */

	// The API (LK1), the index and its events (LK17), and the Dataview functions (LK15, LK19).
	loadLookup() {
		this.lookupIndex = new LookupIndex(this.app, () => this.scheduleLookupRefresh());
		this.api = {
			lookup: (address, key, column, options) => this.lookup(address, key, column, options),
			rows: (address, options) => this.lookupRows(address, options),
		};
		window.TableFields = this.api;

		// An indexed note that changes is parsed again from the text the cache saw; open notes with lookups follow.
		this.registerEvent(this.app.metadataCache.on("changed", (file, data) => {
			if (this.lookupIndex.has(file.path)) {
				this.lookupIndex.set(file.path, data);
				this.scheduleLookupRefresh();
			}
		}));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.lookupIndex.rename(oldPath, file.path)));
		this.registerEvent(this.app.vault.on("delete", (file) => this.lookupIndex.remove(file.path)));
		if (!this.lookupIndex.fs()) {
			this.app.workspace.onLayoutReady(() => this.lookupIndex.buildAll());
		}

		// Dataview's shared function table: now, else when Dataview announces its API.
		this.dataviewNames = [];
		this.addDataviewFunctions(this.app.plugins && this.app.plugins.plugins && this.app.plugins.plugins.dataview && this.app.plugins.plugins.dataview.api);
		this.registerEvent(this.app.metadataCache.on("dataview:api-ready", (dvApi) => this.addDataviewFunctions(dvApi)));
	}

	// Adds tableFields / tableRows (and their lowercase spellings) to Dataview's function table (LK15, LK19).
	addDataviewFunctions(dvApi) {
		if (!dvApi) {
			return;
		}
		const table = dvApi.evaluationContext && dvApi.evaluationContext.functions;
		if (!table) {
			console.log("[table-fields] Dataview function table not found, tableFields/tableRows not added");
			return;
		}
		const fns = dataviewFunctions(this.api);
		for (const name of Object.keys(fns)) {
			table[name] = fns[name];
		}
		this.dataviewTable = table;
		this.dataviewNames = Object.keys(fns);
	}

	// The path of the note an address names, resolved like a wikilink from the calling note (LK3, LK13).
	lookupPath(address, options) {
		const parsed = parseTableAddress(address);
		const activeFile = this.app.workspace.getActiveFile();
		const from = (options && options.from) || (activeFile ? activeFile.path : "");
		if (parsed.note === "") {
			if (from === "") {
				throw new Error("Table Fields lookup: no calling note for " + address + "; name the note or pass {from: path}");
			}
			return from;
		}
		// A calling note outside the vault (an external file in the active tab) resolves no link: then vault-wide.
		const file = this.app.metadataCache.getFirstLinkpathDest(parsed.note, from)
			|| (from !== "" ? this.app.metadataCache.getFirstLinkpathDest(parsed.note, "") : null);
		if (!file) {
			throw new Error("Table Fields lookup: no note " + parsed.note + " for " + address + " (from " + (from || "no calling note") + ")");
		}
		return file.path;
	}

	// TableFields.lookup (LK1): `...` on mobile while the note is not read yet (LK17).
	lookup(address, key, column, options) {
		const path = this.lookupPath(address, options);
		const tables = this.lookupIndex.tablesOf(path);
		return tables ? lookupIn(tables, { address, path }, key, column, options) : "…";
	}

	// TableFields.rows (LK1, LK11).
	lookupRows(address, options) {
		const path = this.lookupPath(address, options);
		const tables = this.lookupIndex.tablesOf(path);
		return tables ? rowsIn(tables, { address, path }) : [];
	}

	// 1 s after the last change of an indexed note, the open notes with lookups are rendered again (LK17).
	scheduleLookupRefresh() {
		window.clearTimeout(this.lookupTimer);
		this.lookupTimer = window.setTimeout(() => this.refreshLookupLeaves(), 1000);
	}

	// rebuildView of every open Markdown leaf whose text calls a lookup, except the editor being typed in:
	// the probe showed Live Preview inline fields only render again that way (LK17).
	refreshLookupLeaves() {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (!view || view.getViewType() !== "markdown" || typeof view.getViewData !== "function" || typeof leaf.rebuildView !== "function") {
				return;
			}
			if (!/\btable(fields|rows)\(|TableFields\./i.test(view.getViewData())) {
				return;
			}
			if (view.editor && typeof view.editor.hasFocus === "function" && view.editor.hasFocus()) {
				return;
			}
			leaf.rebuildView();
		});
	}

	onunload() {
		window.clearTimeout(this.lookupTimer);
		if (window.TableFields === this.api) {
			delete window.TableFields;
		}
		for (const name of this.dataviewNames || []) {
			delete this.dataviewTable[name];
		}
		if (openFilter) {
			openFilter.close(); // an open filter popup would stay in the page without its listeners
		}
		unstickAll();
		if (this.restoreInsertTable) this.restoreInsertTable();
		console.log("[table-fields] unloaded");
	}

	// Insert table: the template note's text at the cursor; without a setting or note, Obsidian's own table.
	async insertTemplateTable(editor, view, original) {
		const path = (this.settings.insertTableTemplate || "").trim();
		if (path === "") {
			original(editor, view);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!file || !("extension" in file)) {
			new Notice("Table Fields: Insert table template " + path + " not found, inserted Obsidian's empty table");
			original(editor, view);
			return;
		}
		const template = await this.app.vault.cachedRead(file);
		const cursor = editor.getCursor("from");
		const line = editor.getLine(cursor.line);
		const rest = line.slice(editor.getCursor("to").line === cursor.line ? editor.getCursor("to").ch : line.length);
		editor.replaceSelection(insertTableText(template, line.slice(0, cursor.ch), rest));
	}

	async saveSettings() {
		Object.assign(activeSettings, this.settings);
		await this.saveData(this.settings);
		restickAll();
	}

	/* --- rendering path (Reading view + inactive Live Preview tables) --- */

	enhanceTables(el, ctx) {
		try {
			const tables = el.findAll ? el.findAll("table") : Array.from(el.querySelectorAll("table"));
			if (tables.length === 0) return;
			// One section is one table: the section info and the split of the note are needed once.
			const info = ctx.getSectionInfo(el);
			if (!info) return; // cannot locate the source lines
			const lines = info.text.split("\n");
			for (const table of tables) {
				const lastRowLine = lastTableRow(lines, info.lineStart);
				const resolved = resolveTable(lines, info.lineStart, lastRowLine);
				if (!resolved) continue; // plain table -> untouched
				const config = resolved.config;
				// Type, option and end rows render as body rows (anywhere after a sort): hide
				// them, but keep counting them so rowIndex still maps to lineStart + 2 + rowIndex.
				const configLines = new Set(resolved.configLines);
				// Rows the column filters hide (one entry per data row), null while none is filtered.
				const t = Object.assign({ headerLine: info.lineStart, lastRowLine }, resolved);
				const visible = config.cols.some(isFiltered) ? visibleDataRows(lines, t) : null;
				const dups = duplicateKeys(lines, t); // PK4: duplicate key cells are marked
				let dataRow = 0;

				table.classList.add("tf-table");
				const rows = Array.from(table.querySelectorAll("tbody tr"));
				rows.forEach((tr, rowIndex) => {
					if (configLines.has(info.lineStart + 2 + rowIndex)) {
						tr.classList.add("tf-config-row");
						return;
					}
					if (visible && !visible[dataRow]) {
						tr.classList.add("tf-filtered");
					}
					const cells = Array.from(tr.children).filter((c) => c.tagName === "TD");
					cells.forEach((td, colIndex) => {
						const col = config.cols[colIndex];
						if (!col) return;
						// A json cell is read from the source: Markdown rendering eats escapes such as \".
						const source = JSON_TYPES.includes(col.type) ? unescapePipes(splitRowCells(lines[info.lineStart + 2 + rowIndex] || "")[colIndex] || "") : null;
						this.enhanceCell(td, col, rowIndex, colIndex, el, ctx, source);
					});
					markKeyCells(cells, config.key, dups, dataRow);
					dataRow++;
				});
				decorateHeaderCells(table, config);
				const headerCells = Array.from(table.querySelectorAll("thead th"));
				headerCells.forEach((th, colIndex) => {
					if (config.cols[colIndex]) {
						addFunnel(th, config.cols[colIndex], (funnel) => this.openReadingFilter(el, ctx, colIndex, funnel));
						th.addEventListener("contextmenu", (evt) => {
							evt.preventDefault();
							const menu = new Menu();
							if (config.sort && config.sort.length > 0) {
								menu.addItem((item) =>
									item
										.setTitle("Re-apply sort (" + sortLevelsText(config.cols, config.sort) + ")")
										.setIcon("refresh-cw")
										.onClick(() => this.writeReadingTable(el, ctx, (all, now) => linesResorted(all, now, activeSettings.tabPadding)))
								);
								menu.addSeparator();
							}
							addFreezeItems(menu, colIndex, config.freeze, (c, n) =>
								this.writeReadingTable(el, ctx, (all, now) => linesWithFreeze(all, now, c, n, activeSettings.tabPadding))
							);
							menu.addSeparator();
							addKeyItems(menu, colIndex, config.key, (cols) =>
								this.writeReadingTable(el, ctx, (all, now) => linesWithKey(all, now, cols, activeSettings.tabPadding))
							);
							menu.showAtMouseEvent(evt);
						});
					}
				});
				showSortMarks(headerCells, config.sort);
				showKeyMarks(headerCells, config.key);
				if (table.parentElement) {
					showFilterCount(table.parentElement, table, visible);
				}
				// Sticky panes (P3): Obsidian's .el-table around the table is the pane; config rows are
				// hidden body rows, counted so the frozen rows are the first data rows. Before
				// keepTickedRow, so the pane is scrolled back before the note is.
				const host = table.parentElement && table.parentElement.classList.contains("el-table") ? table.parentElement : null;
				const isConfig = rows.map((tr, rowIndex) => configLines.has(info.lineStart + 2 + rowIndex));
				const freeze = config.freeze;
				stickTable(table, host, freeze, () => frozenBodyCount(isConfig, freeze ? freeze.rows : 0), "rv:" + ctx.sourcePath + ":" + info.lineStart);
				this.keepTickedRow(el, ctx, info, table);
			}
		} catch (e) {
			console.error("[tf] enhanceTables error:", e);
		}
	}

	// Reading view: remembers where the row of a ticked box or changed dropdown is on screen, so the
	// table Obsidian renders again after the write can be scrolled back to it (keepTickedRow).
	rememberTickedRow(td, el, ctx, rowIndex) {
		const info = ctx.getSectionInfo(el);
		const scroller = td.closest(".markdown-preview-view");
		this.tickedRow = info && scroller
			? { path: ctx.sourcePath, line: info.lineStart + 2 + rowIndex, top: td.getBoundingClientRect().top, scroller, at: Date.now() }
			: null;
	}

	// Reading view: after a tick, Obsidian renders the table's section again and the ticked row
	// landed lower than it was (about 95 px, measured 2026-11-29). When this table holds the row
	// ticked a moment ago, the view is scrolled so the row is where it was, once it is laid out and
	// again on the next frames (Obsidian may still settle the section heights).
	keepTickedRow(el, ctx, info, table) {
		const a = this.tickedRow;
		if (!a || a.path !== ctx.sourcePath || Date.now() - a.at > 3000 || this.keepTickedRowOff) {
			return;
		}
		const tr = table.querySelectorAll("tbody tr")[a.line - info.lineStart - 2];
		if (!tr || a.line < info.lineStart + 2) {
			return;
		}
		let frames = 0;
		const fix = () => {
			if (tr.isConnected && a.scroller.isConnected) {
				const shift = tr.getBoundingClientRect().top - a.top;
				if (Math.abs(shift) >= 1) {
					a.scroller.scrollTop += shift;
				}
			}
			if (++frames < 10 && this.tickedRow === a) {
				requestAnimationFrame(fix);
			}
		};
		requestAnimationFrame(fix);
	}

	// Reading view: opens the filter popup of column colIndex of the table in section el.
	openReadingFilter(el, ctx, colIndex, funnel) {
		const info = ctx.getSectionInfo(el);
		if (!info) {
			return;
		}
		const lines = info.text.split("\n");
		const t = findSmartTables(info.text).find((x) => x.headerLine === info.lineStart);
		if (!t) {
			return;
		}
		openFilterPopup(
			funnel,
			lines,
			t,
			colIndex,
			(result) => this.writeReadingTable(el, ctx, (all, now) => linesWithFilter(all, now, colIndex, result, activeSettings.tabPadding)),
			(descending, extend) =>
				this.writeReadingTable(el, ctx, (all, now) => linesSortedBy(all, now, colIndex, descending, extend, activeSettings.tabPadding)),
			() => this.writeReadingTable(el, ctx, (all, now) => linesResorted(all, now, activeSettings.tabPadding))
		);
	}

	// Command "Re-apply sort in this note" (CF31): every table with `__o:` levels in the note of `view`
	// is sorted again (resortTables), through the editor in source or Live Preview mode (one change,
	// TF_WRITE, so tab padding applies), else vault.process in Reading view (CF24). Says how many moved.
	resortNote(view) {
		const report = (r) => {
			new Notice(
				r.sorted === 0
					? "Table Fields: no sorted table in this note (sort one by a column first)."
					: "Table Fields: re-sorted " + r.resorted + " of " + r.sorted + " sorted table" + (r.sorted === 1 ? "" : "s") +
					  (r.resorted < r.sorted ? " (the rest were in order)." : ".")
			);
		};
		const editor = typeof view.getMode === "function" && view.getMode() === "preview" ? null : view.editor;
		if (editor) {
			const text = editor.getValue();
			const lines = text.split("\n");
			const r = resortTables(lines, findSmartTables(text), false);
			if (r.changed.length > 0) {
				editor.transaction({
					changes: r.changed.map((ln) => ({ from: { line: ln, ch: 0 }, to: { line: ln, ch: lines[ln].length }, text: r.lines[ln] })),
				});
			}
			report(r);
			return;
		}
		let result = null;
		this.app.vault
			.process(view.file, (data) => {
				const lines = data.split("\n");
				result = resortTables(lines, findSmartTables(data), activeSettings.tabPadding);
				return result.changed.length > 0 ? result.lines.join("\n") : data;
			})
			.then(() => result && report(result));
	}

	// Reading view: rewrites the table of section el by change(lines, t) (linesWithFilter or
	// linesSorted), as writeBackCell writes a cell: through the note's editor in source or Live
	// Preview mode (one transaction), else vault.process (CF24).
	writeReadingTable(el, ctx, change) {
		const info = ctx.getSectionInfo(el); // fresh lookup: line numbers may have drifted
		if (!info) {
			new Notice("Table Fields: could not locate table source.");
			return;
		}
		const rewrite = (lines) => {
			const t = findSmartTables(lines.join("\n")).find((x) => x.headerLine === info.lineStart);
			return t ? { t, changed: change(lines, t) } : null;
		};
		const editor = noteEditor(this.app, ctx);
		if (editor) {
			const r = rewrite(editor.getValue().split("\n"));
			if (!r) {
				return;
			}
			const text = r.changed.lines.slice(r.changed.from, r.changed.to + 1).join("\n");
			const to = { line: r.t.lastRowLine, ch: editor.getLine(r.t.lastRowLine).length };
			if (text !== editor.getRange({ line: r.t.headerLine, ch: 0 }, to)) {
				editor.transaction({ changes: [{ from: { line: r.t.headerLine, ch: 0 }, to, text }] });
			}
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
		if (!file) {
			return;
		}
		this.app.vault.process(file, (data) => {
			const r = rewrite(data.split("\n"));
			return r ? r.changed.lines.join("\n") : data;
		});
	}

	enhanceCell(td, col, rowIndex, colIndex, el, ctx, source = null) {
		const raw = (td.textContent || "").trim();
		switch (col.type) {
			case "json":
			case "object":
			case "list": {
				renderJsonTypeCell(td, source != null ? source : raw, col);
				break;
			}
			case "checkbox": {
				if (!isCheckboxCell(raw)) return;
				const input = td.createEl("input", { type: "checkbox" });
				input.checked = isChecked(raw);
				input.classList.add("tf-checkbox");
				td.textContent = "";
				td.appendChild(input);
				td.classList.add("tf-cell-center");
				// The element owns its listener: registerDomEvent would keep one per cell until unload.
				input.addEventListener("change", () => {
					this.rememberTickedRow(td, el, ctx, rowIndex);
					this.writeBackCell(el, ctx, rowIndex, colIndex, checkboxCellText(raw, input.checked));
				});
				break;
			}
			case "select": {
				const select = activeDocument.createElement("select");
				select.classList.add("tf-select");
				const opts = col.options && col.options.length ? col.options : [raw];
				if (!opts.includes(raw)) opts.unshift(raw); // keep current value selectable
				for (const o of opts) {
					const opt = select.createEl("option", { text: o });
					if (o === raw) opt.selected = true;
				}
				td.textContent = "";
				td.appendChild(select);
				select.addEventListener("change", () => {
					this.rememberTickedRow(td, el, ctx, rowIndex);
					this.writeBackCell(el, ctx, rowIndex, colIndex, select.value);
				});
				break;
			}
			case "combo": {
				// The rendered value stays; value and choices come from the source when the list opens.
				renderComboCell(td, (text) => {
					while (td.firstChild) {
						text.appendChild(td.firstChild);
					}
				}, (anchor) => {
					const info = ctx.getSectionInfo(el);
					if (!info) {
						return;
					}
					const lines = info.text.split("\n");
					const lastRowLine = lastTableRow(lines, info.lineStart);
					const resolved = resolveTable(lines, info.lineStart, lastRowLine);
					if (!resolved) {
						return;
					}
					const t = Object.assign({ headerLine: info.lineStart, lastRowLine }, resolved);
					const current = unescapePipes(splitRowCells(lines[info.lineStart + 2 + rowIndex] || "")[colIndex] || "");
					openComboPopup(anchor, current, comboChoices(col.options, columnValues(lines, t, colIndex)), (value) => {
						this.rememberTickedRow(td, el, ctx, rowIndex);
						this.writeBackCell(el, ctx, rowIndex, colIndex, value);
					});
				});
				break;
			}
			case "currency": {
				const formatted = formatCurrency(raw, col.options && col.options[0], col.unit);
				if (formatted != null) td.textContent = formatted;
				td.classList.add("tf-cell-right");
				break;
			}
			case "percentage": {
				const formatted = formatPercentCell(raw);
				if (formatted !== raw) td.textContent = formatted;
				td.classList.add("tf-cell-right");
				break;
			}
			case "int":
			case "float": {
				const formatted = col.type === "int" ? formatIntCell(raw) : formatFloatCell(raw, col.decimals);
				if (formatted != null) {
					td.textContent = formatted;
					td.setAttr("title", raw);
				}
				td.classList.add("tf-cell-right");
				break;
			}
			case "date": {
				const formatted = formatDate(raw);
				if (formatted != null) {
					td.textContent = formatted;
					td.setAttr("title", raw); // keep ISO discoverable on hover
				}
				td.classList.add("tf-cell-date");
				break;
			}
			case "timespan": {
				const formatted = formatTimespanCell(raw);
				if (formatted != null) {
					td.textContent = formatted;
					td.setAttr("title", raw);
				}
				td.classList.add("tf-cell-right");
				break;
			}
			default:
				break; // text: leave as-is
		}
	}

	/* --- write-back: replace the exact cell in the Markdown source (Q2) --- */

	writeBackCell(el, ctx, rowIndex, colIndex, newValue) {
		const info = ctx.getSectionInfo(el); // fresh lookup — line numbers may have drifted
		if (!info) {
			new Notice("Table Fields: could not locate table source.");
			return;
		}
		// header = lineStart, delimiter = lineStart+1, data rows start at lineStart+2
		const dataLine = info.lineStart + 2 + rowIndex;

		const apply = (lineText) => {
			const { parts, cellOffset } = splitRow(lineText);
			const idx = cellOffset + colIndex;
			if (idx < 0 || idx >= parts.length) return null;
			parts[idx] = " " + escapePipes(newValue) + " ";
			return parts.join("|");
		};

		const editor = noteEditor(this.app, ctx);
		if (editor) {
			if (dataLine >= editor.lineCount()) return;
			const cur = editor.getLine(dataLine);
			const next = apply(cur);
			if (next == null) return;
			if (!activeSettings.tabPadding) {
				if (next !== cur) editor.setLine(dataLine, next);
				return;
			}
			// The cell and the table's padding in one editor transaction (one undo step).
			const lines = editor.getValue().split("\n");
			lines[dataLine] = next;
			const padded = tabPadTouchedTables(lines, [[dataLine, dataLine]]);
			const changedLines = new Set(padded.changed);
			if (next !== cur) changedLines.add(dataLine);
			const changes = Array.from(changedLines).map((ln) => ({
				from: { line: ln, ch: 0 },
				to: { line: ln, ch: editor.getLine(ln).length },
				text: padded.lines[ln],
			}));
			if (changes.length > 0) editor.transaction({ changes });
			return;
		}

		// fallback: no matching active editor — patch the file on disk safely
		const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
		if (!file) return;
		this.app.vault.process(file, (data) => {
			let lines = data.split("\n");
			if (dataLine >= lines.length) return data;
			const next = apply(lines[dataLine]);
			if (next != null) lines[dataLine] = next;
			if (activeSettings.tabPadding) lines = tabPadTouchedTables(lines, [[dataLine, dataLine]]).lines;
			return lines.join("\n");
		});
	}

	/* --- command: mark the table under the cursor as a smart table --- */

	markTableAsSmart(editor) {
		const cursor = editor.getCursor();
		let top = cursor.line;
		let bottom = cursor.line;
		const isTableRow = (n) =>
			n >= 0 && n < editor.lineCount() && editor.getLine(n).includes("|");

		if (!isTableRow(cursor.line)) {
			new Notice("Table Fields: place the cursor inside a Markdown table.");
			return;
		}
		while (isTableRow(top - 1)) top--;
		while (isTableRow(bottom + 1)) bottom++;

		const delimiter = editor.getLine(top + 1) || "";
		if (!isDelimiterRow(delimiter)) {
			new Notice("Table Fields: the table under the cursor has no --- line below its header.");
			return;
		}
		const lines = [];
		for (let n = 0; n < editor.lineCount(); n++) lines.push(editor.getLine(n));
		if (resolveTable(lines, top, bottom)) {
			new Notice("Table Fields: this table already has column types.");
			return;
		}

		// Type row inferred from the first data row, every cell prefixed with "__": the
		// table-internal config format (see parseMarkedRows).
		const headerCells = splitRowCells(lines[top]);
		const sampleCells = top + 2 <= bottom ? splitRowCells(lines[top + 2]) : [];
		const types = headerCells.map((_, i) => inferType((sampleCells[i] || "").trim()));
		const typeRow = "| " + types.map(typeCellText).join(" | ") + " |";

		if (activeSettings.tabPadding) {
			// The whole table with the new type row, padded, in one replacement.
			const withType = lines.slice(0, top + 2).concat([typeRow], lines.slice(top + 2));
			const padded = tabPadTouchedTables(withType, [[top, bottom + 1]]).lines;
			editor.replaceRange(padded.slice(top, bottom + 2).join("\n"), { line: top, ch: 0 }, { line: bottom, ch: lines[bottom].length });
		} else {
			editor.replaceRange("\n" + typeRow, { line: top + 1, ch: delimiter.length });
		}
		new Notice(
			`Table Fields: marked table (${headerCells.length} columns). Edit the type row; ` +
			`add options in rows of __-prefixed cells and - for none, like | - | __Todo |.`
		);
	}
};

// The editor to write a rendered table's change through: the active note's editor when it shows
// the note of ctx in source or Live Preview mode, else null (write the file with vault.process).
// In Reading view the editor is not used: Obsidian 1.15.1 neither saves nor renders a change made
// through it there (measured 2026-11-29: view.data and the rendering kept the old text).
function noteEditor(app, ctx) {
	const view = app.workspace.getActiveViewOfType(MarkdownView);
	if (!view || !view.file || view.file.path !== ctx.sourcePath || !view.editor) {
		return null;
	}
	return typeof view.getMode === "function" && view.getMode() === "preview" ? null : view.editor;
}

// Reading view: a column with a description, unit or scale gets it as its header cell's tooltip,
// and the unit as a small suffix after the header text ("Cost [k EUR]"). Cell values stay as written.
function decorateHeaderCells(table, config) {
	if (!config.cols.some((c) => headerTooltip(c) !== "")) {
		return;
	}
	const ths = Array.from(table.querySelectorAll("thead th"));
	ths.forEach((th, i) => {
		const col = config.cols[i];
		if (!col) {
			return;
		}
		const tip = headerTooltip(col);
		if (tip !== "") {
			th.setAttribute("title", tip);
		}
		const suffix = headerSuffix(col);
		if (suffix !== "" && !th.querySelector(".tf-unit")) {
			const span = activeDocument.createElement("span");
			span.className = "tf-unit";
			span.textContent = " " + suffix;
			th.appendChild(span);
		}
	});
}

/* ------------------------------ column filter UI ------------------------------ */
// The funnel in each header cell, the popup it opens, and the count line under a filtered table.
// Shared by the Live Preview widget (P4) and Reading view (P5); only how OK writes differs.

// Adds the funnel button to a header cell (once) and marks it active while the column is filtered.
// A click calls onOpen(funnel); a mousedown on it never starts the widget's click-to-edit.
function addFunnel(th, col, onOpen) {
	let funnel = th.querySelector(".tf-funnel");
	if (!funnel) {
		funnel = th.ownerDocument.createElement("span");
		funnel.className = "tf-funnel";
		funnel.setAttribute("aria-label", "Filter");
		try {
			setIcon(funnel, "filter");
		} catch (e) {
			funnel.textContent = "▾";
		}
		funnel.addEventListener("mousedown", (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
		});
		funnel.addEventListener("click", (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			onOpen(funnel);
		});
		th.appendChild(funnel);
	}
	funnel.classList.toggle("tf-funnel-active", isFiltered(col));
	return funnel;
}

// The count line `n of m rows` after `table` inside `host` while rows are hidden; removed otherwise.
function showFilterCount(host, table, visible) {
	let line = host.querySelector(":scope > .tf-filter-count");
	const total = visible ? visible.length : 0;
	const shown = visible ? visible.filter(Boolean).length : 0;
	if (!visible || shown === total) {
		if (line) {
			line.remove();
		}
		return;
	}
	if (!line) {
		line = host.ownerDocument.createElement("div");
		line.className = "tf-filter-count";
		table.after(line);
	}
	line.textContent = shown + " of " + total + " rows";
}

// The popup open now ({ close }), so a second funnel click closes it first.
let openFilter = null;

// Opens the filter popup of column colIndex of table t (in the document lines `lines`) below the
// funnel `anchor`: a sort row (ascending, descending: sort(descending, extend) at once and close,
// ticks dropped, CF26; extend for a Shift- or Ctrl-click, a "Then by" level, CF30), search box, (Select all) for the lines matching the search, one line per
// filterLines entry with its tick (on, off, mixed) and count, Invert (CF27), OK and Cancel. Lines
// come from the rows the other columns' filters show (CF9). OK calls apply({ hide, show }) with
// filterAfterOk's tokens; Escape or a click outside closes it like Cancel.
// While the table has `__o:` levels, a third button Re-apply calls resort() (CF31).
function openFilterPopup(anchor, lines, t, colIndex, apply, sort, resort) {
	if (openFilter) {
		openFilter.close();
	}
	const doc = anchor.ownerDocument;
	const win = doc.defaultView;
	const col = t.config.cols[colIndex];
	const allValues = columnValues(lines, t, colIndex);
	const shownByOthers = visibleDataRows(lines, t, colIndex);
	const values = allValues.filter((_, k) => shownByOthers[k]);
	const popupLines = filterLines(values, col, activeSettings.filterMaxValues || DEFAULT_SETTINGS.filterMaxValues);
	const states = popupLines.map((line) => lineState(line, values, col));

	const popup = doc.createElement("div");
	popup.className = "tf-filter-popup";
	const sortRow = popup.appendChild(doc.createElement("div"));
	sortRow.className = "tf-filter-sort";
	for (const [descending, icon, text] of [[false, "arrow-up-narrow-wide", "Ascending"], [true, "arrow-down-wide-narrow", "Descending"]]) {
		const b = sortRow.appendChild(doc.createElement("button"));
		b.setAttribute("aria-label", "Sort " + text.toLowerCase());
		b.setAttribute("title", "Sort by this column only\nShift- or Ctrl-click: then by this column");
		const i = b.appendChild(doc.createElement("span"));
		i.className = "tf-filter-sort-icon";
		try {
			setIcon(i, icon);
		} catch (e) {
			i.textContent = descending ? "↓" : "↑";
		}
		b.appendChild(doc.createTextNode(text));
		b.addEventListener("click", (evt) => {
			evt.preventDefault();
			close();
			sort(descending, extendsSort(evt));
		});
	}
	if (resort && t.config.sort && t.config.sort.length > 0) {
		const b = sortRow.appendChild(doc.createElement("button"));
		b.setAttribute("aria-label", "Re-apply sort");
		b.setAttribute("title", "Sort again by " + sortLevelsText(t.config.cols, t.config.sort) + " (rows added or edited since)");
		const i = b.appendChild(doc.createElement("span"));
		i.className = "tf-filter-sort-icon";
		try {
			setIcon(i, "refresh-cw");
		} catch (e) {
			i.textContent = "↻";
		}
		b.appendChild(doc.createTextNode("Re-apply"));
		b.addEventListener("click", (evt) => {
			evt.preventDefault();
			close();
			resort();
		});
	}
	const search = popup.appendChild(doc.createElement("input"));
	search.type = "search";
	search.placeholder = "Search";
	search.className = "tf-filter-search";
	const list = popup.appendChild(doc.createElement("div"));
	list.className = "tf-filter-list";
	const lineEl = (text, count) => {
		const label = list.appendChild(doc.createElement("label"));
		label.className = "tf-filter-line";
		const box = label.appendChild(doc.createElement("input"));
		box.type = "checkbox";
		const name = label.appendChild(doc.createElement("span"));
		name.className = "tf-filter-label";
		name.textContent = text;
		if (count !== null) {
			const n = label.appendChild(doc.createElement("span"));
			n.className = "tf-filter-n";
			n.textContent = String(count);
		}
		return { label, box };
	};
	const all = lineEl("(Select all)", null);
	all.label.classList.add("tf-filter-all");
	const rows = popupLines.map((line) => lineEl(line.label, line.count));
	const matching = () => {
		const words = searchWords(search.value);
		return popupLines.map((line) => matchesWords(line.label, words));
	};
	const paint = () => {
		const match = matching();
		rows.forEach((r, i) => {
			r.label.style.display = match[i] ? "" : "none";
			r.box.checked = states[i] === "on";
			r.box.indeterminate = states[i] === "mixed";
		});
		const shown = states.filter((s, i) => match[i]);
		all.box.checked = shown.length > 0 && shown.every((s) => s === "on");
		all.box.indeterminate = !all.box.checked && shown.some((s) => s !== "off");
	};
	rows.forEach((r, i) => {
		r.box.addEventListener("change", () => {
			states[i] = r.box.checked ? "on" : "off";
			paint();
		});
	});
	all.box.addEventListener("change", () => {
		const match = matching();
		states.forEach((s, i) => {
			if (match[i]) {
				states[i] = all.box.checked ? "on" : "off";
			}
		});
		paint();
	});
	search.addEventListener("input", paint);

	const bar = popup.appendChild(doc.createElement("div"));
	bar.className = "tf-filter-buttons";
	const button = (text, cta, onClick) => {
		const b = bar.appendChild(doc.createElement("button"));
		b.textContent = text;
		if (cta) {
			b.className = "mod-cta";
		}
		b.addEventListener("click", (evt) => {
			evt.preventDefault();
			onClick();
		});
		return b;
	};
	const close = () => {
		doc.removeEventListener("mousedown", onOutside, true);
		doc.removeEventListener("keydown", onKey, true);
		popup.remove();
		if (openFilter && openFilter.popup === popup) {
			openFilter = null;
		}
	};
	const onOutside = (evt) => {
		if (!popup.contains(evt.target) && evt.target !== anchor && !anchor.contains(evt.target)) {
			close();
		}
	};
	const onKey = (evt) => {
		if (evt.key === "Escape") {
			evt.preventDefault();
			evt.stopPropagation();
			close();
		} else if (evt.key === "Enter" && popup.contains(evt.target)) {
			evt.preventDefault();
			ok();
		}
	};
	const ok = () => {
		const result = filterAfterOk(popupLines, states, allValues, col);
		close();
		apply(result);
	};
	const invert = button("Invert", false, () => {
		const next = invertStates(states, matching());
		next.forEach((s, i) => {
			states[i] = s;
		});
		paint();
	});
	invert.classList.add("tf-filter-invert");
	invert.setAttribute("aria-label", "Invert selection");
	button("OK", true, ok);
	button("Cancel", false, close);
	paint();

	doc.body.appendChild(popup);
	const box = (anchor.closest("th") || anchor).getBoundingClientRect();
	const width = popup.offsetWidth;
	popup.style.left = Math.max(4, Math.min(box.left, win.innerWidth - width - 4)) + "px";
	popup.style.top = box.bottom + 2 + "px";
	doc.addEventListener("mousedown", onOutside, true);
	doc.addEventListener("keydown", onKey, true);
	openFilter = { popup, close };
	search.focus();
}

// The words of a search text: split at whitespace, lower case, empty words dropped.
function searchWords(query) {
	return (query || "").toLowerCase().split(/\s+/).filter((w) => w !== "");
}

// Whether `text` contains every word of `words` (searchWords), ignoring case, in any order; true
// for no words. The combo list and the filter popup's search match with it.
function matchesWords(text, words) {
	const t = (text || "").toLowerCase();
	return words.every((w) => t.includes(w));
}

// The values a combo cell offers: the column's options in their order (none needed), then the
// other distinct values of its data cells, sorted as text with numbers by value; blank and -
// cells left out.
function comboChoices(options, values) {
	const seen = new Set();
	const take = (list) => {
		const out = [];
		for (const raw of list || []) {
			const v = (raw || "").trim();
			if (!isBlankConfigCell(v) && !seen.has(v)) {
				seen.add(v);
				out.push(v);
			}
		}
		return out;
	};
	const fixed = take(options);
	const rest = take(values).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
	return fixed.concat(rest);
}

// The combo list open now ({ anchor, close }), so a second click on its cell closes it.
let openCombo = null;

// Opens the list of a combo cell below `anchor`: an input holding the cell's value `current`
// (selected, so typing replaces it) and the choices. Until the first keystroke every choice is
// listed with `current` highlighted; then only the choices containing every typed word
// (matchesWords), the first one highlighted. Arrow up and down move the highlight; Enter writes the
// highlighted value (the typed text when nothing matches), Shift+Enter the typed text as it is, a
// click the clicked value; Escape or a click outside close without writing. write(value) runs only
// for a value other than `current`.
function openComboPopup(anchor, current, choices, write) {
	if (openCombo) {
		const again = openCombo.anchor === anchor;
		openCombo.close();
		if (again) {
			return;
		}
	}
	const doc = anchor.ownerDocument;
	const win = doc.defaultView;
	const popup = doc.createElement("div");
	popup.className = "tf-combo-popup";
	const input = popup.appendChild(doc.createElement("input"));
	input.type = "text";
	input.className = "tf-combo-input";
	input.spellcheck = false;
	input.value = current;
	const list = popup.appendChild(doc.createElement("div"));
	list.className = "tf-combo-list";
	let typed = false;
	let shown = choices;
	let active = choices.indexOf(current);
	let items = [];
	const paint = () => {
		shown = typed ? choices.filter((c) => matchesWords(c, searchWords(input.value))) : choices;
		list.textContent = "";
		items = shown.map((value, i) => {
			const item = list.appendChild(doc.createElement("div"));
			item.className = "tf-combo-item";
			item.textContent = value;
			if (value === current) {
				item.classList.add("tf-combo-current");
			}
			item.addEventListener("mousedown", (evt) => {
				evt.preventDefault(); // keep the focus in the input
				commit(shown[i]);
			});
			return item;
		});
		if (shown.length === 0) {
			const hint = list.appendChild(doc.createElement("div"));
			hint.className = "tf-combo-hint";
			hint.textContent = input.value.trim() === "" ? "No values yet" : "Enter writes the new value";
		}
		highlight();
	};
	const highlight = () => {
		items.forEach((item, i) => item.classList.toggle("is-active", i === active));
		if (items[active] && items[active].scrollIntoView) {
			items[active].scrollIntoView({ block: "nearest" });
		}
	};
	const close = () => {
		doc.removeEventListener("mousedown", onOutside, true);
		doc.removeEventListener("keydown", onKey, true);
		popup.remove();
		if (openCombo && openCombo.popup === popup) {
			openCombo = null;
		}
	};
	const commit = (value) => {
		close();
		const v = (value || "").trim();
		if (v !== current) {
			write(v);
		}
	};
	const onOutside = (evt) => {
		if (!popup.contains(evt.target) && !anchor.contains(evt.target)) {
			close();
		}
	};
	const onKey = (evt) => {
		if (evt.key === "Escape") {
			evt.preventDefault();
			evt.stopPropagation();
			close();
		} else if (evt.target === input && evt.key === "Enter") {
			evt.preventDefault();
			evt.stopPropagation();
			commit(evt.shiftKey || active < 0 ? input.value : shown[active]);
		} else if (evt.target === input && (evt.key === "ArrowDown" || evt.key === "ArrowUp")) {
			evt.preventDefault();
			evt.stopPropagation();
			if (shown.length > 0) {
				const step = evt.key === "ArrowDown" ? 1 : -1;
				active = active < 0 ? (step > 0 ? 0 : shown.length - 1) : (active + step + shown.length) % shown.length;
				highlight();
			}
		}
	};
	input.addEventListener("input", () => {
		typed = true;
		active = 0;
		paint();
		if (shown.length === 0) {
			active = -1;
		}
	});
	paint();

	doc.body.appendChild(popup);
	const box = (anchor.closest("td") || anchor).getBoundingClientRect();
	popup.style.minWidth = Math.max(160, Math.round(box.width)) + "px";
	const width = popup.offsetWidth;
	const height = popup.offsetHeight;
	popup.style.left = Math.max(4, Math.min(box.left, win.innerWidth - width - 4)) + "px";
	const below = box.bottom + 2;
	popup.style.top = (below + height > win.innerHeight - 4 && box.top - height - 2 > 4 ? box.top - height - 2 : below) + "px";
	doc.addEventListener("mousedown", onOutside, true);
	doc.addEventListener("keydown", onKey, true);
	openCombo = { anchor, popup, close };
	input.focus();
	input.select();
	highlight();
}

// Draws a combo cell into td: its value (fill(span) puts it into the span) and a ▾; a click or
// Enter, Space or Arrow down on it calls open(anchor), a click on a link in it follows the link.
function renderComboCell(td, fill, open) {
	const doc = td.ownerDocument || activeDocument;
	const box = doc.createElement("span");
	box.className = "tf-combo";
	box.tabIndex = 0;
	const text = box.appendChild(doc.createElement("span"));
	text.className = "tf-combo-text";
	fill(text);
	const chevron = box.appendChild(doc.createElement("span"));
	chevron.className = "tf-combo-chevron";
	chevron.textContent = "▾";
	td.textContent = "";
	td.appendChild(box);
	const start = (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		open(box);
	};
	box.addEventListener("click", (evt) => {
		if (evt.target.closest && evt.target.closest("a")) {
			return;
		}
		start(evt);
	});
	box.addEventListener("keydown", (evt) => {
		if (evt.key === "Enter" || evt.key === " " || evt.key === "ArrowDown") {
			start(evt);
		}
	});
}

// The popup ticks after Invert Selection: on and off swap on the lines matching the search
// (match[i]), a mixed line keeps its hand-written exceptions, other lines stay (CF27).
function invertStates(states, match) {
	return states.map((s, i) => (!match[i] || s === "mixed" ? s : s === "on" ? "off" : "on"));
}

// The document lines with the body of table t sorted by column colIndex or by a list of sort keys
// (sortTableRows: config and filter rows on top, a stable sort, so sorting by several columns one
// after the other, lowest priority first, sorts by all of them, CF28; a key list sorts by all its
// levels at once, CF30), tab padded when `pad`; same shape as linesWithFilter.
function linesSorted(lines, t, colIndex, descending, pad) {
	const body = sortTableRows(lines, t, colIndex, descending);
	let next = lines.slice(0, t.headerLine + 2).concat(body, lines.slice(t.lastRowLine + 1));
	if (pad) {
		next = tabPadTouchedTables(next, [[t.headerLine, t.lastRowLine]]).lines;
	}
	return { lines: next, from: t.headerLine, to: t.lastRowLine };
}

// A click on Ascending or Descending of column colIndex of table t (CF30): the sort keys after it
// (nextSortKeys of the table's `__o:` cells; `extend` for Shift or Ctrl) are written as `__o:` cells
// (withSortCells), then the body is sorted by all of them, tab padded when `pad`; same shape as
// linesWithFreeze.
function linesSortedBy(lines, t, colIndex, descending, extend, pad) {
	const keys = nextSortKeys(t.config.sort, colIndex, descending, extend);
	const withCells = withSortCells(lines, t, keys);
	const delta = withCells.length - lines.length;
	const lastRowLine = t.lastRowLine + delta;
	const resolved = resolveTable(withCells, t.headerLine, lastRowLine);
	if (!resolved) {
		return { lines: lines.slice(), from: t.headerLine, to: t.lastRowLine };
	}
	const now = Object.assign({ headerLine: t.headerLine, lastRowLine }, resolved);
	const body = sortTableRows(withCells, now, keys);
	let next = withCells.slice(0, t.headerLine + 2).concat(body, withCells.slice(lastRowLine + 1));
	if (pad) {
		next = tabPadTouchedTables(next, [[t.headerLine, lastRowLine]]).lines;
	}
	return { lines: next, from: t.headerLine, to: lastRowLine };
}

// Re-apply sort (CF31): the document lines with the body of table t sorted again by its `__o:`
// levels (rows added or edited by hand move to their place), tab padded when `pad`; the `__o:`
// cells stay. Same shape as linesSorted; the lines unchanged when the table has no levels.
function linesResorted(lines, t, pad) {
	if (!t.config.sort || t.config.sort.length === 0) {
		return { lines: lines.slice(), from: t.headerLine, to: t.lastRowLine };
	}
	return linesSorted(lines, t, t.config.sort, false, pad);
}

// Re-apply sort to several tables of one document (CF31): `tables` are tables of `lines`
// (findSmartTables, smartTablesOf(...).tables[].t); a re-sort only reorders body lines, so the line
// numbers of every table stay valid. Returns { lines, changed: [line], sorted, resorted }: sorted
// counts the tables with `__o:` levels, resorted those whose rows moved.
function resortTables(lines, tables, pad) {
	let next = lines;
	const changed = [];
	let sorted = 0;
	let resorted = 0;
	for (const t of tables) {
		if (!t.config.sort || t.config.sort.length === 0) {
			continue;
		}
		sorted++;
		const r = linesResorted(next, t, pad);
		let moved = false;
		for (let ln = t.headerLine; ln <= t.lastRowLine; ln++) {
			if (r.lines[ln] !== next[ln]) {
				changed.push(ln);
				moved = true;
			}
		}
		if (moved) {
			resorted++;
		}
		next = r.lines;
	}
	return { lines: next, changed, sorted, resorted };
}

// The sort levels as menu text (CF31): "Owner ↑, Hours ↓".
function sortLevelsText(cols, keys) {
	return (keys || []).map((k) => ((cols[k.col] && cols[k.col].name) || "?") + " " + (k.descending ? "↓" : "↑")).join(", ");
}

// The document lines with the filter of column colIndex of table t set to { hide, show }, tab padded
// when that setting is on: { lines, from, to } with from..to the changed table's line range in the
// new lines (0-based, inclusive), for one replacement of the old range t.headerLine..t.lastRowLine.
function linesWithFilter(lines, t, colIndex, result, pad) {
	let next = withFilterRows(lines, t, colIndex, result.hide, result.show);
	const to = t.lastRowLine + next.length - lines.length;
	if (pad) {
		next = tabPadTouchedTables(next, [[t.headerLine, to]]).lines;
	}
	return { lines: next, from: t.headerLine, to };
}

/* ------------------------------ helpers for the command ------------------------------ */

function splitRowCells(line) {
	const { parts, cellOffset } = splitRow(line);
	const cells = parts.slice(cellOffset);
	// drop trailing empty from a trailing pipe
	if (cells.length && cells[cells.length - 1].trim() === "") cells.pop();
	return cells.map((c) => c.trim());
}

// A delimiter cell (---, :--, --:, :-:) stretched to `width` dashes and colons, colons kept.
function fillDelimiterCell(cell, width) {
	const lead = cell.startsWith(":") ? ":" : "";
	const trail = cell.length > 1 && cell.endsWith(":") ? ":" : "";
	return lead + "-".repeat(Math.max(1, width - lead.length - trail.length)) + trail;
}

// The minimal --- cell of an alignment (TT17): "left" -, "start" :- (an explicit left), "center" :-:,
// "right" -:. Obsidian reads all four in Live Preview and Reading view (probed 2026-12-04).
function minimalDelimiter(align) {
	return align === "right" ? "-:" : align === "center" ? ":-:" : align === "start" ? ":-" : "-";
}

// A table row with its padding replaced, maximally compressed for elastic-tabstop editors
// (AI root plan decision-table-tabs, TT15). `specs`: column index -> { align, width, decimal }
// (align "left", "start", "center" or "right"; decimal(text) gives the decimal-aligned text or
// null); a column without a spec is left-aligned.
// - left (and start): the trimmed text and one tab, no space after the pipe (`|text→|`);
// - center: the left half of the spare width as spaces, the text and one tab (`|  text→|`);
// - right: the text padded on the left with spaces to the column width, closed by the pipe
//   directly (`|   12.50|`); an empty cell is all spaces.
// In the --- row (`delimiter`) every cell is its minimal form (-, :-, :-:, -:; TT17): a tab after
// it, a right one padded on the left to the width instead (`|    -:|`).
// Whitespace-only text before the first pipe (indentation) and after the last pipe (a trailing \r)
// stays; a last cell without a closing pipe gets no tab.
function tabPadRow(line, specs = null, delimiter = false) {
	const pipes = findSeparatorPipes(line);
	if (pipes.length === 0) return line;
	const segs = [];
	let from = 0;
	for (const p of pipes) {
		segs.push(line.slice(from, p));
		from = p + 1;
	}
	const tail = line.slice(from);
	const leading = segs[0].trim() === "";
	// A spec may also be the older form: a width (right-aligned) or { width, align: decimal function }.
	const specOf = (k) => {
		const s = specs ? specs.get(leading ? k - 1 : k) : undefined;
		if (s === undefined) return { align: "left", width: 0 };
		if (typeof s === "number") return { align: "right", width: s };
		if (typeof s.align === "function") return { align: "right", width: s.width, decimal: s.align };
		return s;
	};
	const cellText = (text, k) => {
		const spec = specOf(k);
		if (delimiter) {
			const d = minimalDelimiter(spec.align);
			return spec.align === "right" ? d.padStart(spec.width) : d + "\t";
		}
		if (spec.align === "right") {
			if (text === "") return " ".repeat(spec.width);
			const aligned = spec.decimal ? spec.decimal(text) : null;
			return (aligned === null ? text : aligned).padStart(spec.width);
		}
		if (spec.align === "center" && text !== "") return " ".repeat(Math.max(0, Math.floor((spec.width - text.length) / 2))) + text + "\t";
		return text + "\t";
	};
	const out = segs.map((s, k) => {
		if (k === 0) return leading ? s : s.match(/^\s*/)[0] + cellText(s.trim(), 0);
		return cellText(s.trim(), k);
	});
	const end = tail.trim() === "" ? tail : tail.trim() + (tail.endsWith("\r") ? "\r" : "");
	return out.join("|") + "|" + end;
}

// Types whose columns are written right-aligned with tab padding.
const NUMBER_TYPES = ["int", "float", "currency", "percentage", "timespan"];

// A data cell that makes an untyped column a number column: a number, optionally signed, with
// . or , separators and an optional %.
const NUMBER_CELL_RE = /^[+-]?(\d+([.,]\d+)*|[.,]\d+)%?$/;

// The value of a NUMBER_CELL_RE cell, % ignored. With a dot, commas group thousands (1,200.50);
// without one, a single comma followed by other than three digits is the decimal mark (1,5),
// other commas group thousands (1,200 and 1,200,000).
function cellNumber(s) {
	const [whole, fraction] = splitDecimal(s.replace(/%$/, ""));
	return Number(whole.replace(/,/g, "") + (fraction ? "." + fraction.slice(1) : ""));
}

// A number's text split at its decimal mark: [whole part, mark and decimals or ""]. The mark is
// the last dot, else a single comma followed by other than three digits (as in cellNumber).
function splitDecimal(text) {
	const dot = text.lastIndexOf(".");
	if (dot >= 0) return [text.slice(0, dot), text.slice(dot)];
	if (/^[^,]*,(\d{1,2}|\d{4,})$/.test(text)) {
		const comma = text.indexOf(",");
		return [text.slice(0, comma), text.slice(comma)];
	}
	return [text, ""];
}

// An int cell: a whole number, optionally signed. A float cell: any number without %.
const INT_CELL_RE = /^[+-]?\d+$/;
const FLOAT_CELL_RE = /^[+-]?(\d+([.,]\d+)*|[.,]\d+)$/;

// An int cell as shown (locale grouping), or null when it is not a whole number.
function formatIntCell(raw) {
	if (!INT_CELL_RE.test(raw)) return null;
	return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Number(raw));
}

// A float cell as shown with `decimals` places and locale grouping, or null when not a number.
function formatFloatCell(raw, decimals) {
	if (!FLOAT_CELL_RE.test(raw)) return null;
	const d = decimals || 0;
	return new Intl.NumberFormat(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }).format(cellNumber(raw));
}

// The alignment of a --- cell: "right" (--:), "center" (:-:), "start" (:--) or "left" (---).
function delimiterAlign(cell) {
	const c = (cell || "").trim();
	const lead = c.startsWith(":");
	const trail = c.length > 1 && c.endsWith(":");
	return lead && trail ? "center" : trail ? "right" : lead ? "start" : "left";
}

// The alignment a column under a plain --- gets: its type decides, "right" for a number type and
// "center" for checkbox (TT19); a column of another type goes by its non-empty data cells `data`,
// all numbers "right", all [ ] or [x] "center", else "left".
function impliedAlign(type, data) {
	if (NUMBER_TYPES.includes(type)) return "right";
	if (type === "checkbox") return "center";
	if (data.length === 0) return "left";
	if (data.every((c) => NUMBER_CELL_RE.test(c))) return "right";
	return data.every((c) => CHECKBOX_RE.test(c)) ? "center" : "left";
}

// The tab-padded lines start..end (header, --- row, body) of one table, as a Map line -> text
// (format: tabPadRow). The --- row decides a column's alignment; a column under a plain --- gets the
// one its type in `types` (by column index) or its data cells imply (impliedAlign; data: body lines not
// in `configLines`, - counted as empty): a number column -:, a checkbox column :-: (TT15, TT17, TT19).
// The width of a right or centered column is its longest cell of the header and body, at least its
// minimal --- cell (2 for -:, 3 for :-:).
// In a right-aligned column of type float the number cells are also decimal-aligned:
// whole parts right-aligned, decimal marks in one place, decimals padded on the right with spaces.
function tabPadTableLines(lines, start, end, types, configLines) {
	const cells = new Map();
	for (let ln = start; ln <= end; ln++) cells.set(ln, splitRowCells(lines[ln]));
	const columns = Math.max(0, ...Array.from(cells.values(), (c) => c.length));
	const specs = new Map();
	for (let i = 0; i < columns; i++) {
		let align = delimiterAlign(cells.get(start + 1)[i]);
		if (align === "left") {
			const data = [];
			for (let ln = start + 2; ln <= end; ln++) {
				const c = cells.get(ln)[i] || "";
				if (!configLines.has(ln) && c !== "" && c !== NO_OPTION) data.push(c);
			}
			align = impliedAlign(types[i], data);
		}
		if (align === "left" || align === "start") {
			specs.set(i, { align, width: 0 });
			continue;
		}
		let width = minimalDelimiter(align).length;
		for (let ln = start; ln <= end; ln++) {
			if (ln !== start + 1) width = Math.max(width, (cells.get(ln)[i] || "").length);
		}
		if (align === "center" || types[i] !== "float") {
			specs.set(i, { align, width });
			continue;
		}
		let wholeWidth = 0;
		let fractionWidth = 0;
		for (let ln = start + 2; ln <= end; ln++) {
			const c = cells.get(ln)[i] || "";
			if (configLines.has(ln) || !FLOAT_CELL_RE.test(c)) continue;
			const [whole, fraction] = splitDecimal(c);
			wholeWidth = Math.max(wholeWidth, whole.length);
			fractionWidth = Math.max(fractionWidth, fraction.length);
		}
		const decimal = (text) => {
			if (!FLOAT_CELL_RE.test(text)) return null;
			const [whole, fraction] = splitDecimal(text);
			return whole.padStart(wholeWidth) + fraction.padEnd(fractionWidth);
		};
		specs.set(i, { align, width: Math.max(width, wholeWidth + fractionWidth), decimal });
	}
	const out = new Map();
	for (let ln = start; ln <= end; ln++) out.set(ln, tabPadRow(lines[ln], specs, ln === start + 1));
	return out;
}

// The lines with tab padding (tabPadTableLines) in every smart table that a touched line range
// [first, last] (0-based, inclusive) overlaps: header to last row, and its metadata table above
// (number and checkbox columns found by content there). A touched config comment above also counts, but the
// comment itself is not changed.
// Returns { lines, changed } (a new array of the same length, changed line indices ascending).
function tabPadTouchedTables(lines, touched) {
	const out = lines.slice();
	const changed = [];
	for (const t of findSmartTables(lines.join("\n"))) {
		const ranges = [[t.headerLine, t.lastRowLine]].concat(t.meta ? [[t.meta.start, t.meta.end]] : []);
		const hit = ranges.concat(t.comment ? [[t.comment.start, t.comment.end]] : []);
		if (!hit.some(([a, b]) => touched.some(([c, d]) => c <= b && a <= d))) continue;
		const types = t.config.cols.map((c) => c.type);
		const padded = [tabPadTableLines(lines, t.headerLine, t.lastRowLine, types, new Set(t.configLines))];
		if (t.meta) padded.push(tabPadTableLines(lines, t.meta.start, t.meta.end, [], new Set()));
		for (const m of padded) {
			for (const [ln, text] of m) {
				if (text !== lines[ln]) {
					out[ln] = text;
					changed.push(ln);
				}
			}
		}
	}
	changed.sort((x, y) => x - y);
	return { lines: out, changed };
}

// Editor extension: a plugin write (userEvent TF_WRITE) to a smart table, while the tabPadding
// setting is on, also rewrites that table's padding in the same transaction (one undo step).
function tabPaddingFilter() {
	return EditorState.transactionFilter.of((tr) => {
		if (!activeSettings.tabPadding || !tr.docChanged || !tr.isUserEvent(TF_WRITE)) return tr;
		const doc = tr.newDoc;
		const touched = [];
		tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
			touched.push([doc.lineAt(fromB).number - 1, doc.lineAt(toB).number - 1]);
		});
		const { lines, changed } = tabPadTouchedTables(doc.toString().split("\n"), touched);
		if (changed.length === 0) return tr;
		const changes = changed.map((ln) => {
			const line = doc.line(ln + 1);
			return { from: line.from, to: line.to, insert: lines[ln] };
		});
		return [tr, { changes, sequential: true }];
	});
}

function inferType(sample) {
	if (CHECKBOX_RE.test(sample)) return "box";
	if (DATE_RE.test(sample)) return "date";
	if (parseTimespan(sample) !== null) return "timespan";
	if (/^\d+(\.\d+)?%$/.test(sample)) return "percentage";
	if (INT_CELL_RE.test(sample)) return "int";
	if (FLOAT_CELL_RE.test(sample)) return "float";
	return "text";
}

/* ============================================================================
 * Live Preview path — CodeMirror 6 editor extension.
 * Replaces each smart table's source lines with an interactive table widget,
 * unless the cursor is inside the table (then show source for editing).
 * Only active in Live Preview (editorLivePreviewField); Source mode stays raw.
 * ==========================================================================*/

// Scan the whole document for smart tables (type rows or a config comment), skipping
// fenced code blocks. Returns, per table, resolveTable()'s result plus the 0-based
// header and last row line indices.
function findSmartTables(text) {
	const lines = text.split("\n");
	const out = [];
	let fence = null;
	for (let i = 0; i < lines.length; i++) {
		const fm = lines[i].match(/^\s*(`{3,}|~{3,})/);
		if (fm) {
			if (fence === null) fence = fm[1][0];
			else if (fm[1][0] === fence) fence = null;
			continue;
		}
		if (fence !== null) continue;
		if (!lines[i].includes("|") || !isDelimiterRow(lines[i + 1])) continue;
		if (i > 0 && lines[i - 1].trim() !== "" && lines[i - 1].includes("|")) continue; // not a header
		const lastRowLine = lastTableRow(lines, i);
		const resolved = resolveTable(lines, i, lastRowLine);
		if (resolved) out.push(Object.assign({ headerLine: i, lastRowLine }, resolved));
		i = lastRowLine; // continue scanning after this table
	}
	return out;
}

// Serialize a config object back into a `<!-- table-fields ... -->` comment block.
function serializeConfig(config) {
	const lines = config.cols.map((c) => {
		let s = `  - {name: "${c.name}", type: "${c.type}"`;
		if (c.options && c.options.length) s += `, options: [${c.options.map((o) => `"${o}"`).join(",")}]`;
		return s + "}";
	});
	return (
		`<!-- table-fields id="${config.id || "table"}" v="${config.version || "1"}"\n` +
		`cols:\n` +
		lines.join("\n") +
		`\n-->`
	);
}

// Split a table row into cell segments with absolute doc offsets (between pipes).
function getCellRanges(lineText, lineFrom) {
	const pipes = findSeparatorPipes(lineText);
	const cells = [];
	for (let k = 0; k < pipes.length - 1; k++) {
		const innerFrom = pipes[k] + 1;
		const innerTo = pipes[k + 1];
		cells.push({ text: lineText.slice(innerFrom, innerTo), from: lineFrom + innerFrom, to: lineFrom + innerTo });
	}
	return cells;
}

// Compares two non-empty cell values of a column by its type: numbers by value, boxes
// unchecked first, select values in option order (others after them), the rest as text.
function compareCellValues(a, b, col) {
	const type = col ? col.type : "text";
	if (type === "currency" || type === "percentage") {
		const na = Number(a.replace(/[%, ]/g, ""));
		const nb = Number(b.replace(/[%, ]/g, ""));
		if (isFinite(na) && isFinite(nb)) return na - nb;
	}
	if ((type === "int" || type === "float") && FLOAT_CELL_RE.test(a) && FLOAT_CELL_RE.test(b)) {
		return cellNumber(a) - cellNumber(b);
	}
	if (type === "timespan") {
		const ta = parseTimespan(a);
		const tb = parseTimespan(b);
		if (ta !== null && tb !== null) return ta - tb;
	}
	if (type === "checkbox" && isCheckboxCell(a) && isCheckboxCell(b)) return isChecked(a) - isChecked(b);
	if ((type === "select" || type === "combo") && col.options && col.options.length) {
		const rank = (v) => (col.options.includes(v) ? col.options.indexOf(v) : col.options.length);
		const diff = rank(a) - rank(b);
		if (diff !== 0) return diff;
	}
	return a.localeCompare(b, undefined, { numeric: true });
}

// The table's body lines (headerLine + 2 .. lastRowLine) sorted by one column or by several: the
// config rows first (type row, then option rows in their order), then the data rows ordered by
// the sort keys, empty cells last in both directions for each key. Equal values keep their order.
// `keys` is a column index (then `descending` gives the direction) or a list of
// { col, descending }, highest priority first (Excel's "Sort by" and "Then by" levels, CF30).
function sortTableRows(lines, table, keys, descending) {
	const levels = Array.isArray(keys) ? keys : [{ col: keys, descending: !!descending }];
	const configLines = Array.from(table.configLines || []);
	const configSet = new Set(configLines);
	const head = configLines.filter((ln) => ln === table.typeLine).concat(configLines.filter((ln) => ln !== table.typeLine));
	const data = [];
	for (let ln = table.headerLine + 2; ln <= table.lastRowLine; ln++) {
		if (!configSet.has(ln)) data.push(lines[ln]);
	}
	const rows = data.map((line) => ({ line, cells: splitRowCells(line) }));
	const compares = levels.map((level) => {
		const colIndex = level.col;
		const col = table.config.cols[colIndex];
		const values = rows.map((r) => unescapePipes(r.cells[colIndex] || ""));
		// An untyped column whose data cells are all numbers (as for tab padding) sorts by value; - is empty there.
		const filled = values.filter((v) => v !== "" && v !== NO_OPTION);
		const numeric = (!col || col.type === "text") && filled.length > 0 && filled.every((v) => NUMBER_CELL_RE.test(v));
		if (numeric) {
			values.forEach((v, k) => {
				if (v === NO_OPTION) values[k] = "";
			});
		}
		return (x, y) => {
			const a = values[x];
			const b = values[y];
			if (a === "" || b === "") return (a === "") - (b === "");
			const c = numeric ? cellNumber(a) - cellNumber(b) : compareCellValues(a, b, col);
			return level.descending ? -c : c;
		};
	});
	const order = rows.map((_, k) => k);
	order.sort((x, y) => {
		for (const compare of compares) {
			const c = compare(x, y);
			if (c !== 0) return c;
		}
		return 0;
	});
	return head.map((ln) => lines[ln]).concat(order.map((k) => rows[k].line));
}

// The sort keys after a click on Ascending or Descending of column colIndex (CF30): a plain click
// sorts by that column alone; with Shift or Ctrl (`extend`) the column becomes the next "Then by"
// level, or, when it is a level already, only its direction changes. `keys` is not changed.
function nextSortKeys(keys, colIndex, descending, extend) {
	const level = { col: colIndex, descending: !!descending };
	if (!extend || !keys || keys.length === 0) {
		return [level];
	}
	const at = keys.findIndex((k) => k.col === colIndex);
	return at < 0 ? keys.concat([level]) : keys.map((k, i) => (i === at ? level : k));
}

// Whether a click or key event asks for a "Then by" level: Shift, Ctrl, or Cmd on macOS (CF30).
function extendsSort(evt) {
	return !!evt && !!(evt.shiftKey || evt.ctrlKey || evt.metaKey);
}

// The text of a header's sort mark for column colIndex (CF30): an arrow while the column is a
// sort key, with its level when there are two or more (↑1, ↓2), else "".
function sortMarkText(keys, colIndex) {
	const at = (keys || []).findIndex((k) => k.col === colIndex);
	if (at < 0) {
		return "";
	}
	return (keys[at].descending ? "↓" : "↑") + (keys.length > 1 ? String(at + 1) : "");
}

// Shows the sort marks (sortMarkText) in the header cells `ths`, before each funnel.
function showSortMarks(ths, keys) {
	Array.from(ths || []).forEach((th, colIndex) => {
		const text = sortMarkText(keys, colIndex);
		let mark = th.querySelector(".tf-sort-mark");
		if (!text) {
			if (mark) mark.remove();
			return;
		}
		if (!mark) {
			mark = th.ownerDocument.createElement("span");
			mark.className = "tf-sort-mark";
			th.insertBefore(mark, th.querySelector(".tf-funnel"));
		}
		mark.textContent = text;
		mark.setAttribute("aria-label", "Sort level " + text);
	});
}

// Replace one cell's source range via a CM6 transaction (the write-back, Q2).
function dispatchCell(view, cell, newValue) {
	view.dispatch({ changes: { from: cell.from, to: cell.to, insert: " " + escapePipes(newValue) + " " }, userEvent: TF_WRITE });
}

/* --- json cells (intent v7): one value in YAML flow style, a superset of JSON, so quotes around
   strings are optional: {name: Anna, tags: [a, b]} reads as {"name": "Anna", "tags": ["a", "b"]}.
   Obsidian's own parseYaml checks it (no extra library); colours come from a tokenizer on the text. --- */

// Characters that end a plain (unquoted) scalar in YAML flow style.
const JSON_FLOW_CHARS = "{}[],";

// { ok: true, json } with the strict JSON of the cell ("" for an empty cell), or { ok: false, error }
// with the parser's message. `parse` is parseYaml; tests pass their own.
function checkJsonCell(raw, parse = parseYaml) {
	const text = (raw || "").trim();
	if (text === "") {
		return { ok: true, json: "" };
	}
	const r = parseJsonValue(text, parse);
	return r.ok ? { ok: true, json: strictJson(r.value) } : { ok: false, error: parseErrorText(r) };
}

// Parses one value in YAML flow style: { ok: true, value } or { ok: false, reason, column } (column
// 0-based, null when the parser gives none).
function parseJsonValue(text, parse = parseYaml) {
	try {
		const value = parse(text);
		return { ok: true, value: value === undefined ? null : value };
	} catch (e) {
		// Obsidian 1.15 bundles the `yaml` library: "<reason> at line 1, column 6:" and linePos [{ line, col }]
		// (1-based); js-yaml gives reason and mark.column (0-based).
		const first = String((e && e.message) || e).split("\n")[0];
		const reason = e && e.reason ? e.reason : first.replace(/\s+at line \d+, column \d+:?\s*$/, "");
		const column = e && e.mark && typeof e.mark.column === "number" ? e.mark.column
			: e && Array.isArray(e.linePos) && e.linePos[0] && typeof e.linePos[0].col === "number" ? e.linePos[0].col - 1
			: null;
		return { ok: false, reason, column };
	}
}

function parseErrorText(r) {
	return r.reason + (r.column !== null && r.column >= 0 ? " at column " + (r.column + 1) : "");
}

function strictJson(value) {
	const json = JSON.stringify(value);
	return json === undefined ? "null" : json;
}

// An object cell (intent v8, JS6): a json cell whose value is a mapping; the braces may be left
// off (`name: Anna, n: 2` reads as `{name: Anna, n: 2}`). Same result shape as checkJsonCell.
function checkObjectCell(raw, parse = parseYaml) {
	const text = (raw || "").trim();
	if (text === "") {
		return { ok: true, json: "" };
	}
	// Wrapped only when it can be key: value pairs: YAML reads `{[1, 2]}` as a mapping with a list
	// key and `{hello}` as {hello: null}.
	const wrapped = !text.startsWith("{") && !text.startsWith("[");
	if (wrapped && !text.includes(":")) {
		return { ok: false, error: "not an object (key: value pairs)" };
	}
	const r = parseJsonValue(wrapped ? "{" + text + "}" : text, parse);
	if (!r.ok) {
		return { ok: false, error: parseErrorText(wrapped && r.column !== null ? Object.assign({}, r, { column: r.column - 1 }) : r) };
	}
	if (r.value === null || typeof r.value !== "object" || Array.isArray(r.value)) {
		return { ok: false, error: "not an object (key: value pairs)" };
	}
	return { ok: true, json: strictJson(r.value) };
}

// The index of the bracket closing the one at `open`, outside quotes; -1 when it is not closed.
function closingBracket(text, open) {
	let depth = 0;
	let quote = null;
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === "\\" && quote === '"') {
				i++;
			} else if (c === quote) {
				quote = null;
			}
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === "[" || c === "{") {
			depth++;
		} else if (c === "]" || c === "}") {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return -1;
}

// The items of a list cell (intent v8, JS7): `text` split at `sep` outside quotes and brackets,
// as { from, to } offsets of each trimmed item; outer [ ] around the whole text are left off
// first (so `[1, 2]` under `__list;` is the list of 1, 2, not one item). "" gives [].
function splitListItems(text, sep) {
	let start = 0;
	let end = text.length;
	while (start < end && /\s/.test(text[start])) {
		start++;
	}
	while (end > start && /\s/.test(text[end - 1])) {
		end--;
	}
	if (start === end) {
		return [];
	}
	if (text[start] === "[" && closingBracket(text, start) === end - 1) {
		start++;
		end--;
	}
	const items = [];
	const push = (from, to) => {
		while (from < to && /\s/.test(text[from])) {
			from++;
		}
		while (to > from && /\s/.test(text[to - 1])) {
			to--;
		}
		items.push({ from, to });
	};
	let depth = 0;
	let quote = null;
	let itemStart = start;
	for (let i = start; i < end; i++) {
		const c = text[i];
		if (quote) {
			if (c === "\\" && quote === '"') {
				i++;
			} else if (c === quote) {
				quote = null;
			}
		} else if (c === '"' || c === "'") {
			quote = c;
		} else if (c === "[" || c === "{") {
			depth++;
		} else if ((c === "]" || c === "}") && depth > 0) {
			depth--;
		} else if (c === sep && depth === 0) {
			push(itemStart, i);
			itemStart = i + 1;
		}
	}
	push(itemStart, end);
	return items;
}

// A quoted item ('...' or "...") as its string, any other as written.
function unquoteItem(item, parse) {
	if (/^(".*"|'.*')$/.test(item)) {
		const r = parseJsonValue(item, parse);
		if (r.ok && typeof r.value === "string") {
			return r.value;
		}
	}
	return item;
}

// One list item checked against the item type: { ok: true, value } (the JSON value) or
// { ok: false, error }. Without an item type the item is a json value.
function checkListItem(item, itemType, options, parse = parseYaml) {
	if (item === "") {
		return { ok: false, error: "empty" };
	}
	const bad = (what) => ({ ok: false, error: JSON.stringify(item) + " is not " + what });
	switch (itemType) {
		case null:
		case undefined: {
			const r = parseJsonValue(item, parse);
			return r.ok ? { ok: true, value: r.value } : { ok: false, error: parseErrorText(r) };
		}
		case "int":
			return INT_CELL_RE.test(item) ? { ok: true, value: Number(item) } : bad("an int");
		case "float":
		case "currency":
			return FLOAT_CELL_RE.test(item) ? { ok: true, value: cellNumber(item) } : bad(itemType === "float" ? "a float" : "an amount");
		case "percentage":
			return /^[-+]?(\d+([.,]\d+)?|[.,]\d+)%?$/.test(item) ? { ok: true, value: cellNumber(item.replace(/%$/, "")) } : bad("a percentage");
		case "date":
			return DATE_RE.test(item) ? { ok: true, value: item } : bad("a date (YYYY-MM-DD)");
		case "timespan":
			return parseTimespan(item) !== null ? { ok: true, value: item } : bad("a timespan (h:mm:ss or PT1H30M)");
		case "checkbox":
			return isCheckboxCell(item) ? { ok: true, value: isChecked(item) } : bad("a box ([x] or [ ])");
		case "select": {
			const value = unquoteItem(item, parse);
			return (options || []).includes(value) ? { ok: true, value } : bad("an option");
		}
		default:
			return { ok: true, value: unquoteItem(item, parse) }; // text, combo
	}
}

// A list cell checked item by item: { ok, json, error, items: [{ from, to, ok, error }] } with the
// offsets in the trimmed text; json is the strict JSON array when every item is valid.
function checkListCell(raw, spec, options = [], parse = parseYaml) {
	const text = (raw || "").trim();
	const sep = (spec && spec.sep) || ",";
	const itemType = spec ? spec.item : null;
	const items = splitListItems(text, sep).map((r) => Object.assign(r, checkListItem(text.slice(r.from, r.to), itemType, options, parse)));
	const errors = items.map((it, k) => (it.ok ? null : "item " + (k + 1) + ": " + it.error)).filter((e) => e !== null);
	return {
		ok: errors.length === 0,
		json: errors.length === 0 ? (text === "" ? "" : strictJson(items.map((it) => it.value))) : null,
		error: errors.length === 0 ? null : errors.join("; "),
		items: items.map((it) => ({ from: it.from, to: it.to, ok: it.ok, error: it.ok ? null : it.error })),
	};
}

// Kind of a plain scalar: number, bool, null or string (YAML 1.2 core schema).
function plainScalarKind(text) {
	if (/^[-+]?(\d[\d_]*(\.\d*)?|\.\d+)([eE][-+]?\d+)?$|^0x[0-9a-fA-F]+$|^0o[0-7]+$|^[-+]?\.(inf|Inf|INF)$|^\.(nan|NaN|NAN)$/.test(text)) {
		return "number";
	}
	if (/^(true|True|TRUE|false|False|FALSE)$/.test(text)) {
		return "bool";
	}
	if (/^(null|Null|NULL|~)$/.test(text)) {
		return "null";
	}
	return "string";
}

// The tokens of a json cell for syntax colours: { text, kind } with kind key, string, number, bool,
// null, punct, comment or space. Works on the text alone, so a cell that does not parse is coloured
// too; joining the token texts gives the cell text back.
function jsonCellTokens(raw) {
	const text = raw || "";
	const tokens = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (/\s/.test(ch)) {
			let j = i;
			while (j < text.length && /\s/.test(text[j])) {
				j++;
			}
			tokens.push({ text: text.slice(i, j), kind: "space" });
			i = j;
		} else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
			tokens.push({ text: text.slice(i), kind: "comment" });
			i = text.length;
		} else if (JSON_FLOW_CHARS.includes(ch) || ch === ":") {
			tokens.push({ text: ch, kind: "punct" });
			i++;
		} else if (ch === '"' || ch === "'") {
			let j = i + 1;
			while (j < text.length) {
				if (ch === '"' && text[j] === "\\") {
					j += 2;
					continue;
				}
				if (text[j] === ch) {
					if (ch === "'" && text[j + 1] === "'") {
						j += 2;
						continue;
					}
					j++;
					break;
				}
				j++;
			}
			tokens.push({ text: text.slice(i, Math.min(j, text.length)), kind: "string", quoted: true });
			i = Math.min(j, text.length);
		} else {
			// A plain scalar runs to a flow character, a ": " (or ":" before a flow character or the end)
			// or a " #"; spaces inside belong to it, trailing ones do not.
			let j = i;
			while (j < text.length) {
				const c = text[j];
				if (JSON_FLOW_CHARS.includes(c)) {
					break;
				}
				if (c === ":" && (j + 1 === text.length || /\s/.test(text[j + 1]) || JSON_FLOW_CHARS.includes(text[j + 1]))) {
					break;
				}
				if (c === "#" && /\s/.test(text[j - 1])) {
					break;
				}
				j++;
			}
			let end = j;
			while (end > i && /\s/.test(text[end - 1])) {
				end--;
			}
			const scalar = text.slice(i, end);
			tokens.push({ text: scalar, kind: plainScalarKind(scalar) });
			i = end;
		}
	}
	// A scalar followed by ":" is a key.
	for (let k = 0; k < tokens.length; k++) {
		const tok = tokens[k];
		if (tok.kind === "punct" || tok.kind === "space" || tok.kind === "comment") {
			continue;
		}
		let n = k + 1;
		while (n < tokens.length && tokens[n].kind === "space") {
			n++;
		}
		if (n < tokens.length && tokens[n].text === ":") {
			tok.kind = "key";
		}
	}
	return tokens.map((t) => ({ text: t.text, kind: t.kind }));
}

// Renders a json cell into `td`: the text as typed, coloured by token, in a span that gets a wavy
// underline when the value does not parse; the tooltip shows the strict JSON or the error.
// `check` is checkJsonCell, or checkObjectCell for an object cell.
function renderJsonCell(td, raw, parse = parseYaml, check = checkJsonCell) {
	td.textContent = "";
	td.classList.add("tf-cell-json");
	const text = (raw || "").trim();
	if (text === "") {
		return;
	}
	const span = td.ownerDocument.createElement("span");
	span.className = "tf-json";
	appendJsonTokens(span, text);
	td.appendChild(span);
	const r = check(text, parse);
	if (r.ok) {
		td.setAttribute("title", r.json);
	} else {
		markInvalid(span);
		td.setAttribute("title", (check === checkObjectCell ? "Invalid object: " : "Invalid JSON: ") + r.error);
	}
}

// Appends the coloured tokens of `text` to `parent`.
function appendJsonTokens(parent, text) {
	const doc = parent.ownerDocument;
	for (const tok of jsonCellTokens(text)) {
		if (tok.kind === "space") {
			parent.appendChild(doc.createTextNode(tok.text));
		} else {
			const part = doc.createElement("span");
			part.className = "tf-json-" + tok.kind;
			part.textContent = tok.text;
			parent.appendChild(part);
		}
	}
}

function markInvalid(span) {
	span.classList.add("tf-json-invalid");
	span.setAttribute("aria-invalid", "true");
}

// Renders a list cell: each item coloured in its own span (a wavy underline on an invalid one),
// separators and outer brackets as punctuation; the tooltip shows the strict JSON array or the
// invalid items.
function renderListCell(td, raw, spec, options = [], parse = parseYaml) {
	td.textContent = "";
	td.classList.add("tf-cell-json");
	const text = (raw || "").trim();
	if (text === "") {
		return;
	}
	const doc = td.ownerDocument;
	const span = doc.createElement("span");
	span.className = "tf-json";
	const r = checkListCell(text, spec, options, parse);
	// Between items only separators, outer brackets and spaces stand: punctuation and text.
	const gap = (from, to) => {
		for (const part of text.slice(from, to).match(/\s+|\S+/g) || []) {
			if (/\s/.test(part[0])) {
				span.appendChild(doc.createTextNode(part));
			} else {
				const p = doc.createElement("span");
				p.className = "tf-json-punct";
				p.textContent = part;
				span.appendChild(p);
			}
		}
	};
	let at = 0;
	for (const it of r.items) {
		gap(at, it.from);
		const item = doc.createElement("span");
		item.className = "tf-json-item";
		appendJsonTokens(item, text.slice(it.from, it.to));
		if (!it.ok) {
			markInvalid(item);
			if (it.from === it.to) {
				item.textContent = " "; // an empty item gets a visible underline
			}
		}
		span.appendChild(item);
		at = it.to;
	}
	gap(at, text.length);
	td.appendChild(span);
	td.setAttribute("title", r.ok ? r.json : "Invalid list: " + r.error);
}

// Renders a json, object or list cell.
function renderJsonTypeCell(td, raw, col, parse = parseYaml) {
	if (col.type === "list") {
		renderListCell(td, raw, col.list, col.options, parse);
	} else {
		renderJsonCell(td, raw, parse, col.type === "object" ? checkObjectCell : checkJsonCell);
	}
}

const JSON_TYPES = ["json", "object", "list"];

// Render a text cell's Markdown (<br>, links, bold, code, ...) the way a native table
// cell shows it. Without a render context (no app found) it falls back to plain text.
// Characters and shapes that can make a cell render differently as Markdown (emphasis, code,
// links, HTML, math, tags, escapes, bare URLs). A cell without any is plain text, and skipping
// MarkdownRenderer for it is the main saving on large tables.
const MARKDOWN_HINT_RE = /[\\`*_~<>\[\]!&$^=#|]|:\/\/|www\./;

function renderCellMarkdown(td, text, md) {
	if (!md || !text || !MARKDOWN_HINT_RE.test(text)) {
		td.textContent = text;
		return;
	}
	// markdown-rendered: Obsidian scopes its Markdown CSS to it, e.g. the colors of `==🟠 text==`
	// (`mark[data-highlight=orange]`), which the Live Preview widget lacks as an ancestor.
	td.classList.add("tf-cell-md", "markdown-rendered");
	renderMarkdownInto(md.app, text, td, md.component, md.sourcePath);
}

// Render a single interactive/formatted cell into `td` for the Live Preview widget.
// `md` is { app, sourcePath, component } for Markdown rendering of text cells, or null.
// `resolve()` gives the cell's current source range when a control writes back (the widget keeps
// its DOM across edits, so the range seen at render time may have moved); without it, `cell`.
// `valuesOf()` gives the column's data cell values for a combo cell's list.
function renderWidgetCell(td, col, cell, view, md, resolve = null, valuesOf = null) {
	const raw = unescapePipes((cell.text || "").trim());
	const write = (value) => {
		const target = resolve ? resolve() : cell;
		if (target) {
			dispatchCell(view, target, value);
		}
	};
	switch (col.type) {
		case "checkbox": {
			if (!isCheckboxCell(raw)) { td.textContent = raw; return; }
			const input = td.createEl("input", { type: "checkbox" });
			input.checked = isChecked(raw);
			input.classList.add("tf-checkbox");
			td.classList.add("tf-cell-center");
			input.addEventListener("change", () => write(checkboxCellText(raw, input.checked)));
			break;
		}
		case "select": {
			const select = activeDocument.createElement("select");
			select.classList.add("tf-select");
			const opts = col.options && col.options.length ? col.options.slice() : [raw];
			if (!opts.includes(raw)) opts.unshift(raw);
			for (const o of opts) {
				const opt = select.createEl("option", { text: o });
				if (o === raw) opt.selected = true;
			}
			td.appendChild(select);
			select.addEventListener("change", () => write(select.value));
			break;
		}
		case "combo": {
			renderComboCell(td, (text) => renderCellMarkdown(text, raw, md), (anchor) =>
				openComboPopup(anchor, raw, comboChoices(col.options, valuesOf ? valuesOf() : [raw]), write)
			);
			break;
		}
		case "currency": {
			const f = formatCurrency(raw, col.options && col.options[0], col.unit);
			td.textContent = f != null ? f : raw;
			td.classList.add("tf-cell-right");
			break;
		}
		case "percentage": {
			td.textContent = formatPercentCell(raw);
			td.classList.add("tf-cell-right");
			break;
		}
		case "int":
		case "float": {
			const f = col.type === "int" ? formatIntCell(raw) : formatFloatCell(raw, col.decimals);
			td.textContent = f != null ? f : raw;
			if (f != null) td.setAttr("title", raw);
			td.classList.add("tf-cell-right");
			break;
		}
		case "date": {
			const f = formatDate(raw);
			td.textContent = f != null ? f : raw;
			if (f != null) td.setAttr("title", raw);
			td.classList.add("tf-cell-date");
			break;
		}
		case "timespan": {
			const f = formatTimespanCell(raw);
			td.textContent = f != null ? f : raw;
			if (f != null) td.setAttr("title", raw);
			td.classList.add("tf-cell-right");
			break;
		}
		case "json":
		case "object":
		case "list":
			renderJsonTypeCell(td, raw, col);
			break;
		default:
			renderCellMarkdown(td, raw, md);
	}
}

// Attributes on a widget cell: its data row (-1 the header, 0.. the data rows in source order,
// config rows not counted) and its column. Source offsets are looked up when needed
// (liveTableCell), because the widget keeps its DOM while the text around it changes.
const ROW_ATTR = "data-tf-k";
const COL_ATTR = "data-tf-col";

// Where a click on a cell puts the cursor: at its text, after the padding space.
function cellSourcePos(cell) {
	const lead = (cell.text || "").length - (cell.text || "").trimStart().length;
	return Math.min(cell.from + lead, cell.to);
}

// The cell { row, col } a mousedown in the widget hits (row -1 the header), or null for a
// click that is not a left click or that lands on a checkbox, dropdown, link or button.
function clickedCellOf(evt) {
	if (evt.button !== 0) return null;
	const target = evt.target;
	if (!target || !target.closest || target.closest("input, select, a, button, .tf-combo")) return null;
	const cell = target.closest("[" + ROW_ATTR + "]");
	if (!cell) return null;
	const row = Number(cell.getAttribute(ROW_ATTR));
	const col = Number(cell.getAttribute(COL_ATTR));
	return Number.isFinite(row) && Number.isFinite(col) ? { row, col } : null;
}

// The 0-based source line of data row `row` (-1 the header) of table t, or -1 when there is none.
function dataLineOf(t, row) {
	if (row < 0) return t.headerLine;
	const configLines = new Set(t.configLines);
	let k = 0;
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		if (configLines.has(ln)) continue;
		if (k === row) return ln;
		k++;
	}
	return -1;
}

// Cell `col` of data row `row` (-1 the header) of the smart table that holds document position
// `pos`, in the current state: { cell: { text, from, to }, item, nativeRow } (nativeRow: the row
// in Obsidian's own table, -1 the header, config rows counted), or null when there is none.
function liveTableCell(state, pos, row, col) {
	const item = smartTablesOf(state).tables.find((x) => pos >= x.from && pos <= x.to);
	if (!item) return null;
	const ln = dataLineOf(item.t, row);
	if (ln < 0) return null;
	const line = state.doc.line(ln + 1);
	const cell = getCellRanges(line.text, line.from)[col];
	if (!cell) return null;
	return { cell, item, nativeRow: row < 0 ? -1 : ln - (item.t.headerLine + 2) };
}

// liveTableCell for a cell of the widget whose DOM is `dom`.
function widgetCell(view, dom, row, col) {
	let pos;
	try {
		pos = view.posAtDOM(dom);
	} catch (e) {
		return null;
	}
	return liveTableCell(view.state, pos, row, col);
}

// The part of a widget's data that decides how its cells look: the columns' names, types,
// options, tooltips, float decimals and alignment. Two widgets with the same key draw equal cells equally.
function renderKeyOf(data) {
	if (data.renderKey === undefined) {
		data.renderKey = renderKeyText(data);
	}
	return data.renderKey;
}

function renderKeyText(data) {
	return data.config.cols.map((c, i) => [c.name, c.type, (c.options || []).join("\u0001"), headerTooltip(c), c.decimals === undefined ? "" : c.decimals, (data.aligns || [])[i] || ""].join("\u0002")).join("\u0003");
}

// The align attribute of each column of a --- line, as Obsidian writes it in Reading view:
// "left" (:--), "center" (:-:), "right" (--:), or "" (---, no attribute).
function columnAligns(delimiterLine) {
	return splitRowCells(delimiterLine).map((c) => {
		const align = delimiterAlign(c);
		return align === "left" ? "" : align === "start" ? "left" : align;
	});
}

// Aligns a header or data cell of the widget like Obsidian's own table. styles.css lets the attribute
// win over the classes of typed cells (tf-cell-right, tf-cell-center): they align a column under a plain --- only.
function alignWidgetCell(cell, align) {
	if (align) {
		cell.setAttribute("align", align);
	}
}

// The cells to draw again when a widget's rows change from oldRows to newRows (same count):
// [{ row, col }] for every cell whose text differs, and { row, col: -1 } for a row whose cell
// count differs (the whole row is drawn again). Only rows below `built` exist in the DOM.
function changedCells(oldRows, newRows, built = oldRows.length) {
	const out = [];
	const n = Math.min(built, oldRows.length, newRows.length);
	for (let k = 0; k < n; k++) {
		const a = oldRows[k].cells;
		const b = newRows[k].cells;
		if (a.length !== b.length) {
			out.push({ row: k, col: -1 });
			continue;
		}
		for (let c = 0; c < b.length; c++) {
			if ((a[c].text || "").trim() !== (b[c].text || "").trim()) out.push({ row: k, col: c });
		}
	}
	return out;
}

// Rows the widget builds before it returns, and the time one later frame spends on more rows.
const FIRST_ROWS = 60;
const SLICE_MS = 8;

// One body row of the widget: data row k (0-based, config rows not counted) of the table, hidden
// (tf-filtered) when the table's filters hide it.
function renderWidgetRow(wrap, view, row, k) {
	const tr = activeDocument.createElement("tr");
	const visible = wrap.tfWidget.data.visible;
	if (visible && !visible[k]) {
		tr.classList.add("tf-filtered");
	}
	row.cells.forEach((cell, colIndex) => {
		const td = activeDocument.createElement("td");
		td.setAttribute(ROW_ATTR, String(k));
		td.setAttribute(COL_ATTR, String(colIndex));
		alignWidgetCell(td, wrap.tfWidget.data.aligns[colIndex]);
		fillWidgetCell(wrap, view, td, k, colIndex, cell);
		tr.appendChild(td);
	});
	const keyCols = wrap.tfWidget.data.config.key || [];
	if (keyCols.length > 0) {
		wrap.tfKeyed = true;
		markKeyCells(tr.children, keyCols, wrap.tfWidget.data.dups, k);
	}
	return tr;
}

// Marks the duplicate key cells of every built row of the widget the DOM `wrap` shows now (PK4):
// a changed cell can make or end a duplicate in another row; marks of a removed key go.
function applyWidgetKeyMarks(wrap) {
	const data = wrap.tfWidget.data;
	const keyCols = data.config.key || [];
	const tbody = wrap.querySelector("tbody");
	if (!tbody || (keyCols.length === 0 && !wrap.tfKeyed)) {
		return; // a table that never had a key has no marks to update
	}
	wrap.tfKeyed = keyCols.length > 0;
	for (let k = 0; k < tbody.rows.length; k++) {
		const cells = tbody.rows[k].cells;
		markKeyCells(cells, keyCols, data.dups, k);
		for (let i = 0; i < cells.length; i++) {
			if (!keyCols.includes(i) && cells[i].classList.contains("tf-key-dup")) {
				cells[i].classList.remove("tf-key-dup"); // a column that is no key column any more
				cells[i].removeAttribute("title");
			}
		}
	}
}

// Draws (or draws again) the cell of data row k and column colIndex into td; its controls write
// to the cell's source range as it is when they are used.
function fillWidgetCell(wrap, view, td, k, colIndex, cell) {
	td.textContent = "";
	td.className = "";
	td.removeAttribute("title");
	const col = wrap.tfWidget.data.config.cols[colIndex];
	const md = wrap.tfMd || null;
	const resolve = () => {
		const live = widgetCell(view, wrap, k, colIndex);
		return live ? live.cell : null;
	};
	if (col) {
		const valuesOf = () => wrap.tfWidget.data.rows.map((r) => unescapePipes(((r.cells[colIndex] || {}).text || "").trim()));
		renderWidgetCell(td, col, cell, view, md, resolve, valuesOf);
	} else {
		renderCellMarkdown(td, unescapePipes((cell.text || "").trim()), md);
	}
}

// Shows the filters of the widget the DOM `wrap` shows now: built rows hidden or shown, funnels
// active or not, the count line. Returns whether a row changed visibility.
function applyWidgetFilters(wrap) {
	const data = wrap.tfWidget.data;
	const visible = data.visible;
	let moved = false;
	const tbody = wrap.querySelector("tbody");
	if (tbody) {
		for (let k = 0; k < tbody.rows.length; k++) {
			const hide = !!visible && !visible[k];
			if (tbody.rows[k].classList.contains("tf-filtered") !== hide) {
				tbody.rows[k].classList.toggle("tf-filtered", hide);
				moved = true;
			}
		}
	}
	wrap.querySelectorAll("thead th").forEach((th, i) => {
		const funnel = th.querySelector(".tf-funnel");
		if (funnel) {
			funnel.classList.toggle("tf-funnel-active", isFiltered(data.config.cols[i]));
		}
	});
	const table = wrap.querySelector("table");
	if (table) {
		showFilterCount(wrap, table, visible);
	}
	return moved;
}

// The cached table item whose widget the DOM `wrap` shows, looked up in the current state, or null.
function tableItemOfWrap(view, wrap) {
	let pos;
	try {
		pos = view.posAtDOM(wrap);
	} catch (e) {
		return null;
	}
	return smartTablesOf(view.state).tables.find((x) => pos >= x.from && pos <= x.to) || null;
}

// Opens the filter popup of column colIndex of the widget's table; OK replaces the table's lines
// in one change (userEvent TF_WRITE, so tab padding applies).
function openLiveFilter(view, wrap, colIndex, anchor) {
	const item = tableItemOfWrap(view, wrap);
	if (!item) {
		return;
	}
	const write = (rewrite) => writeLiveTable(view, wrap, rewrite);
	openFilterPopup(
		anchor,
		smartTablesOf(view.state).text.split("\n"),
		item.t,
		colIndex,
		(result) => write((lines, t) => linesWithFilter(lines, t, colIndex, result, false)),
		(descending, extend) => write((lines, t) => linesSortedBy(lines, t, colIndex, descending, extend, false)),
		() => write((lines, t) => linesResorted(lines, t, false))
	);
}

// Replaces the lines of the widget's table (as it is now) by rewrite(lines, t) (linesWithFilter,
// linesSorted, linesWithFreeze) in one change (userEvent TF_WRITE, so tab padding applies).
function writeLiveTable(view, wrap, rewrite) {
	const now = tableItemOfWrap(view, wrap);
	if (!now) {
		return;
	}
	const doc = view.state.doc;
	const changed = rewrite(doc.toString().split("\n"), now.t);
	const insert = changed.lines.slice(changed.from, changed.to + 1).join("\n");
	const from = doc.line(now.t.headerLine + 1).from;
	const to = doc.line(now.t.lastRowLine + 1).to;
	if (insert !== doc.sliceString(from, to)) {
		view.dispatch({ changes: { from, to, insert }, userEvent: TF_WRITE });
	}
}

// The freeze commands of a header's context menu (SP9), in Live Preview and Reading view:
// write(col, rows) sets the freeze (col null removes it).
function addFreezeItems(menu, colIndex, freeze, write) {
	menu.addItem((item) => item.setTitle("Freeze columns up to here").setIcon("snowflake").onClick(() => write(colIndex, freeze ? freeze.rows : 0)));
	for (const n of [0, 1, 2, 3, 5, 10]) {
		menu.addItem((item) =>
			item
				.setTitle("Freeze rows: " + n)
				.setChecked(!!freeze && freeze.rows === n)
				.onClick(() => write(freeze ? freeze.cols - 1 : 0, n))
		);
	}
	if (freeze) {
		menu.addItem((item) => item.setTitle("Unfreeze").setIcon("x").onClick(() => write(null, 0)));
	}
}

// The data rows a widget freezes now (its current widget's freeze).
function widgetFreezeRows(wrap) {
	const f = wrap.tfWidget && wrap.tfWidget.data.config.freeze;
	return f ? f.rows : 0;
}

// Gives the widget's table its sticky panes (SP4-SP7).
function stickWidget(view, wrap) {
	const table = wrap.querySelector("table");
	if (table) {
		const data = wrap.tfWidget.data;
		stickTable(table, wrap, data.config.freeze, () => widgetFreezeRows(wrap), liveTableKey(view, data.headerLine));
	}
}

// Styles Obsidian's table editor of smart tables (SP6) after each update that may have drawn one.
const nativePanesPlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.schedule();
		}
		update(u) {
			if (u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged || u.transactions.some((tr) => tr.effects.length > 0)) {
				this.schedule();
			}
		}
		schedule() {
			this.view.requestMeasure({ key: this, read: () => null, write: () => stickNativeTables(this.view) });
		}
	}
);

/* ------------------- row line numbers in the editor's gutter ------------------- */
// A smart table in Live Preview is one block widget, so CodeMirror's line-number gutter has one
// element for all its lines. A marker for the widget (lineNumberWidgetMarker) fills that element
// with the source line number of the header and of every shown data row, each beside its row:
// config rows and filtered rows have no number, so the numbers skip their lines. It exists only
// while Obsidian shows line numbers (the gutter is there), never in Reading view (user's choice
// 2026-12-21). Positions are measured from each row's first cell, which carries the sticky and
// pinned offsets, so wrapped rows, panes and frozen rows stay aligned.
// Obsidian's own table editor (the cursor in a table) is a block widget too: every Markdown table
// there gets the same numbers, plain tables included (user's choice B, 2026-12-21).

// The 1-based source line numbers of a widget's rows: [header, data row 0, data row 1, ...], in
// the order of the widget's thead row and tbody rows.
function gutterLineNumbers(data) {
	return [data.headerLine + 1].concat(data.rows.map((r) => r.line + 1));
}

// The same for Obsidian's table editor, which shows every source line of the table but the `---`
// line: the header at headerNumber (1-based), body row k at headerNumber + 2 + k.
function nativeLineNumbers(headerNumber, bodyCount) {
	const out = [headerNumber];
	for (let k = 0; k < bodyCount; k++) {
		out.push(headerNumber + 2 + k);
	}
	return out;
}

// Whether the line at pos starts a Markdown table: a line with a pipe, then a delimiter row.
function startsTable(doc, pos) {
	const line = doc.lineAt(pos);
	if (line.number >= doc.lines || !line.text.includes("|")) {
		return false;
	}
	const sep = doc.line(line.number + 1).text.trim();
	return sep.includes("-") && /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/.test(sep);
}

// The labels of one gutter element. rows: [{ line, top, height, frozen }] with top relative to the
// gutter element (a hidden row has height 0); clip { top, bottom }: the shown part of the table
// (a pane's box); cover: the bottom of the header and the frozen rows, which hide the rows that
// scroll under them. Returns [{ text, top }].
function gutterLineLabels(rows, clip, cover) {
	const out = [];
	for (const r of rows) {
		if (!(r.height > 0)) {
			continue; // filtered, or not displayed
		}
		if (r.top < clip.top - 0.5 || r.top >= clip.bottom) {
			continue; // scrolled out of its pane
		}
		if (!r.frozen && r.top < cover - 0.5) {
			continue; // under the sticky header or a frozen row
		}
		out.push({ text: String(r.line), top: r.top });
	}
	return out;
}

// The gutter elements that show row numbers (TableLinesMarker.toDOM), each with .tfTarget: a
// SmartTableWidget, or { from, to } of a table in Obsidian's table editor.
const gutterLineEls = new Set();
const gutterLinesKey = {};

const TableLinesMarker = GutterMarker
	? class extends GutterMarker {
			constructor(target) {
				super();
				this.target = target;
			}
			eq(other) {
				if (!(other instanceof TableLinesMarker)) {
					return false;
				}
				const a = this.target, b = other.target;
				return a === b || (!(a instanceof SmartTableWidget) && !(b instanceof SmartTableWidget) && a.from === b.from && a.to === b.to);
			}
			toDOM(view) {
				const el = view.dom.ownerDocument.createElement("div");
				el.className = "tf-gutter-lines";
				el.tfTarget = this.target;
				gutterLineEls.add(el);
				scheduleGutterLines(view);
				return el;
			}
			destroy(dom) {
				gutterLineEls.delete(dom);
			}
		}
	: null;

// An empty marker on the first line of each widget: the line-number gutter draws no number of its
// own where a line has a marker with toDOM, so the header line is not shown twice (seen in run one).
const BlankLineNumber = GutterMarker
	? class extends GutterMarker {
			eq(other) {
				return other instanceof BlankLineNumber;
			}
			toDOM(view) {
				return view.dom.ownerDocument.createElement("span");
			}
		}
	: null;

// The markers of BlankLineNumber: one at the start of each table the widget shows.
function blankLineNumbers(state) {
	const builder = new RangeSetBuilder();
	const blank = new BlankLineNumber();
	const deco = state.field(smartTableField, false);
	if (deco) {
		deco.between(0, state.doc.length, (from) => {
			builder.add(from, from, blank);
		});
	}
	return builder.finish();
}

// The same for the tables in Obsidian's table editor: only the DOM knows which tables it draws, so
// each measure sets their first lines (setNativeTableStarts) when they changed.
const setNativeTableStarts = StateEffect.define();
const nativeTableBlanks = StateField.define({
	create() {
		return new RangeSetBuilder().finish();
	},
	update(value, tr) {
		for (const e of tr.effects) {
			if (e.is(setNativeTableStarts)) {
				const builder = new RangeSetBuilder();
				const blank = new BlankLineNumber();
				for (const pos of e.value) {
					if (pos <= tr.state.doc.length) {
						builder.add(pos, pos, blank);
					}
				}
				return builder.finish();
			}
		}
		return tr.docChanged ? value.map(tr.changes) : value;
	},
});

function rangeStarts(set, length) {
	const out = [];
	set.between(0, length, (from) => {
		out.push(from);
	});
	return out;
}

// The tables of Obsidian's table editor in view: [{ el, from }], from the start of their first line.
function nativeTables(view) {
	const out = [];
	for (const el of view.contentDOM.querySelectorAll(".cm-table-widget")) {
		let pos;
		try {
			pos = view.posAtDOM(el);
		} catch (e) {
			continue;
		}
		const from = view.state.doc.lineAt(pos).from;
		if (startsTable(view.state.doc, from)) {
			out.push({ el, from }); // not a table drawn inside another widget (a callout)
		}
	}
	return out;
}

// The shown widget DOM of widget in view (the same widget, or one equal to it), or null.
function wrapOfWidget(view, widget) {
	let equal = null;
	for (const wrap of liveWraps) {
		if (wrap.tfView !== view || !wrap.isConnected || !wrap.tfWidget) {
			continue;
		}
		if (wrap.tfWidget === widget) {
			return wrap;
		}
		if (!equal && wrap.tfWidget.eq(widget)) {
			equal = wrap;
		}
	}
	return equal;
}

function scheduleGutterLines(view) {
	view.requestMeasure({ key: gutterLinesKey, read: () => readGutterLines(view), write: writeGutterLines });
}

// Measures the labels of every gutter element of view: { view, items: [{ el, labels, lineHeight }],
// starts } with starts the first lines of the tables in Obsidian's table editor.
function readGutterLines(view) {
	const items = [];
	const natives = nativeTables(view);
	const doc = view.state.doc;
	for (const el of gutterLineEls) {
		if (!el.isConnected || !view.dom.contains(el)) {
			continue;
		}
		const target = el.tfTarget;
		const none = { el, labels: [], lineHeight: 0 };
		if (target instanceof SmartTableWidget) {
			const wrap = wrapOfWidget(view, target);
			const table = wrap && wrap.querySelector("table");
			items.push(table ? measureGutterLines(view, el, table, wrap, gutterLineNumbers(wrap.tfWidget.data), widgetFreezeRows(wrap)) : none);
			continue;
		}
		const native = natives.find((n) => n.from >= target.from && n.from <= target.to);
		const table = native && native.el.querySelector("table");
		if (!table) {
			items.push(none);
			continue;
		}
		const header = doc.lineAt(native.from).number;
		const body = table.tBodies[0] ? table.tBodies[0].rows.length : 0;
		const sticky = table.tfSticky;
		const freezeRows = sticky && sticky.freeze ? sticky.bodyCount() : 0;
		items.push(measureGutterLines(view, el, table, native.el, nativeLineNumbers(header, body), freezeRows));
	}
	const starts = Array.from(new Set(natives.map((n) => n.from))).sort((a, b) => a - b);
	return { view, items, starts };
}

// Per document: a ResizeObserver of the measured tables. A row can change height without the
// editor noticing (Markdown cells rendered later, a pane whose box keeps its height), so a table
// that changes size has its labels placed again.
const gutterResizers = new WeakMap();

function observeGutterTable(view, table) {
	table.tfGutterView = view;
	const doc = table.ownerDocument;
	let ro = gutterResizers.get(doc);
	if (!ro) {
		const win = doc.defaultView || window;
		ro = new win.ResizeObserver((entries) => {
			const views = new Set();
			for (const entry of entries) {
				if (entry.target.isConnected && entry.target.tfGutterView) {
					views.add(entry.target.tfGutterView);
				}
			}
			for (const view of views) {
				scheduleGutterLines(view);
			}
		});
		gutterResizers.set(doc, ro);
	}
	if (table.tfGutterObserved !== ro) {
		table.tfGutterObserved = ro;
		ro.observe(table);
	}
}

// The labels of gutter element el for table: lines[i] is the source line of row i (thead row, then
// tbody rows), host the box that shows the table (a pane scrolls inside it), freezeRows the body
// rows frozen below the header.
function measureGutterLines(view, el, table, host, lines, freezeRows) {
	const head = table.tHead && table.tHead.rows[0];
	if (!head || !head.cells[0]) {
		return { el, labels: [], lineHeight: 0 };
	}
	observeGutterTable(view, table);
	const win = el.ownerDocument.defaultView || window;
	const cs = win.getComputedStyle(head.cells[0]);
	// The label sits in the first text line of its row's first cell.
	const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.borderTopWidth) || 0);
	let lineHeight = parseFloat(cs.lineHeight);
	if (!(lineHeight > 0)) {
		lineHeight = (parseFloat(cs.fontSize) || 16) * 1.5; // "normal"
	}
	const base = el.getBoundingClientRect().top;
	const trs = [head].concat(Array.from(table.tBodies[0] ? table.tBodies[0].rows : []));
	const rows = [];
	let cover = -Infinity;
	for (let i = 0; i < trs.length && i < lines.length; i++) {
		const cell = trs[i].cells[0];
		if (!cell) {
			continue;
		}
		const r = cell.getBoundingClientRect();
		const frozen = i <= freezeRows; // the header and the frozen data rows
		rows.push({ line: lines[i], top: r.top - base, height: r.height, frozen });
		if (frozen && r.height > 0) {
			cover = Math.max(cover, r.bottom - base);
		}
	}
	const box = host.getBoundingClientRect();
	const clip = { top: box.top - base, bottom: box.top - base + (host.clientHeight || box.height) };
	const labels = gutterLineLabels(rows, clip, cover).map((l) => ({ text: l.text, top: l.top + pad }));
	return { el, labels, lineHeight };
}

function writeGutterLines(measured) {
	// The first lines of Obsidian's table editor tables changed: set their empty markers. Not in the
	// measure cycle, which may not dispatch.
	const view = measured.view;
	const field = view.state.field(nativeTableBlanks, false);
	if (field) {
		const now = rangeStarts(field, view.state.doc.length);
		if (now.length !== measured.starts.length || now.some((p, i) => p !== measured.starts[i])) {
			setTimeout(() => {
				try {
					view.dispatch({ effects: setNativeTableStarts.of(measured.starts) });
				} catch (e) {
					// the editor was closed meanwhile
				}
			}, 0);
		}
	}
	for (const m of measured.items) {
		const el = m.el;
		while (el.children.length > m.labels.length) {
			el.lastChild.remove();
		}
		m.labels.forEach((label, i) => {
			let d = el.children[i];
			if (!d) {
				d = el.ownerDocument.createElement("div");
				d.className = "tf-gutter-line";
				el.appendChild(d);
			}
			if (d.textContent !== label.text) {
				d.textContent = label.text;
			}
			const top = Math.round(label.top) + "px";
			if (d.style.top !== top) {
				d.style.top = top;
			}
			const lh = m.lineHeight > 0 ? m.lineHeight + "px" : "";
			if (d.style.lineHeight !== lh) {
				d.style.lineHeight = lh;
			}
		});
	}
}

// Places the labels again when rows may have moved against the gutter: an edit, a change of the
// block heights, a scrolled pane, or (pinned mode) a scroll of the note.
const gutterLinesPlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.onScroll = (evt) => {
				if (gutterLineEls.size === 0) {
					return;
				}
				const target = evt.target;
				const pane = target && target.classList && target.classList.contains("tf-pane");
				if (pane || (target === view.scrollDOM && stickyPinned())) {
					scheduleGutterLines(view);
				}
			};
			view.scrollDOM.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
		}
		update(u) {
			const blanks = u.state.field(nativeTableBlanks, false);
			const any = gutterLineEls.size > 0 || (blanks && blanks.size > 0);
			if (any && (u.docChanged || u.geometryChanged || u.viewportChanged || u.heightChanged)) {
				scheduleGutterLines(this.view);
			}
		}
		destroy() {
			this.view.scrollDOM.removeEventListener("scroll", this.onScroll, { capture: true });
		}
	}
);

// The editor extension, or none where Obsidian's CodeMirror has no lineNumberWidgetMarker.
function tableLineNumbers() {
	if (!TableLinesMarker || !lineNumberWidgetMarker || typeof lineNumberWidgetMarker.of !== "function") {
		return [];
	}
	// Table Fields' widget, or Obsidian's table editor (any other block widget that starts a table).
	const marker = lineNumberWidgetMarker.of((view, widget, block) => {
		if (widget instanceof SmartTableWidget) {
			return new TableLinesMarker(widget);
		}
		return block && startsTable(view.state.doc, block.from) ? new TableLinesMarker({ from: block.from, to: block.to }) : null;
	});
	const out = [Prec.highest(marker), gutterLinesPlugin];
	if (lineNumberMarkers && typeof lineNumberMarkers.compute === "function") {
		out.push(lineNumberMarkers.compute([smartTableField], blankLineNumbers));
		out.push(nativeTableBlanks, lineNumberMarkers.from(nativeTableBlanks));
	}
	return out;
}

// The widget DOMs (`.tf-lp-wrap`) not yet cleaned up, so a rebuilt table can take over its old DOM.
const liveWraps = new Set();

// The DOM a new widget of the same table can take over instead of building one, or null: a wrap
// of the same editor whose widget is no longer drawn (no widget of the current decorations has its
// signature), with the same columns and number of data rows; the closest header line wins.
// Obsidian's CodeMirror builds a changed table with toDOM without offering the old DOM to
// updateDOM, and a fresh DOM shows only its first rows, so the editor jumped (measured 2026-11-29).
function adoptableWrap(view, widget, wraps = liveWraps) {
	const deco = view.state.field(smartTableField, false);
	const drawn = new Set();
	if (deco && typeof deco.between === "function") {
		deco.between(0, view.state.doc.length, (from, to, value) => {
			const w = value && (value.widget || (value.spec && value.spec.widget));
			if (w && w.data) drawn.add(w.data.signature);
		});
	}
	const key = renderKeyOf(widget.data);
	let best = null;
	for (const wrap of wraps) {
		const old = wrap.tfWidget;
		if (wrap.tfView !== view || !old || old === widget || drawn.has(old.data.signature)) continue;
		if (renderKeyOf(old.data) !== key || old.data.rows.length !== widget.data.rows.length) continue;
		const distance = Math.abs(old.data.headerLine - widget.data.headerLine);
		if (!best || distance < best.distance) best = { wrap, distance };
	}
	return best ? best.wrap : null;
}

// The block widget that renders a whole smart table interactively in Live Preview.
// Its DOM outlives the widget object: a change of the table's text gives a new widget, which
// patches the existing DOM (updateDOM) instead of building it again, so the block keeps its
// height and the editor's scroll position stays. `dom.tfWidget` is the widget the DOM shows.
class SmartTableWidget extends WidgetType {
	constructor(data) {
		super();
		this.data = data;
	}
	eq(other) {
		return other && other.data && other.data.signature === this.data.signature;
	}
	// The measured height of the shown DOM of this table (same columns and rows, closest header
	// line), or -1. Without it the editor estimates a rebuilt table from its line count, far below
	// its real height, and shifts the scroll position by the difference (measured 2026-11-29).
	get estimatedHeight() {
		const key = renderKeyOf(this.data);
		let best = null;
		for (const wrap of liveWraps) {
			const old = wrap.tfWidget;
			if (!old || !wrap.isConnected) continue;
			if (renderKeyOf(old.data) !== key || old.data.rows.length !== this.data.rows.length) continue;
			const distance = Math.abs(old.data.headerLine - this.data.headerLine);
			if (!best || distance < best.distance) best = { distance, height: wrap.offsetHeight };
		}
		return best && best.height > 0 ? best.height : -1;
	}
	// Patches the DOM of the previous widget of this table when only cell texts changed (same
	// columns, same number of data rows): only the changed cells are drawn again. Otherwise
	// returns false and the editor builds the DOM anew (toDOM).
	updateDOM(dom, view) {
		const old = dom.tfWidget;
		if (!old || renderKeyOf(old.data) !== renderKeyOf(this.data) || old.data.rows.length !== this.data.rows.length) {
			return false;
		}
		const tbody = dom.querySelector("tbody");
		if (!tbody) {
			return false;
		}
		const changes = changedCells(old.data.rows, this.data.rows, dom.tfBuilt || 0);
		dom.tfWidget = this;
		for (const ch of changes) {
			const tr = tbody.rows[ch.row];
			if (!tr) {
				continue;
			}
			const row = this.data.rows[ch.row];
			if (ch.col < 0) {
				tr.replaceWith(renderWidgetRow(dom, view, row, ch.row));
			} else if (tr.cells[ch.col]) {
				fillWidgetCell(dom, view, tr.cells[ch.col], ch.row, ch.col, row.cells[ch.col]);
			}
		}
		// Filters (only where the old or the new widget has any): rows, funnels, count line.
		if ((this.data.visible || old.data.visible) && applyWidgetFilters(dom)) {
			view.requestMeasure();
		}
		stickWidget(view, dom); // the freeze may have changed (it is not part of the render key)
		const headRow = dom.querySelector("thead tr");
		if (headRow) {
			showSortMarks(headRow.children, this.data.config.sort); // nor are the sort keys (CF30)
			showKeyMarks(headRow.children, this.data.config.key); // nor is the primary key (PK5)
		}
		applyWidgetKeyMarks(dom); // a changed cell can make or end a duplicate in another row (PK4)
		return true;
	}
	toDOM(view) {
		const adopted = adoptableWrap(view, this);
		if (adopted && this.updateDOM(adopted, view)) {
			return adopted;
		}
		const wrap = activeDocument.createElement("div");
		wrap.className = "tf-lp-wrap";
		wrap.tfWidget = this;
		wrap.tfView = view;
		liveWraps.add(wrap);

		// Render context for Markdown text cells; the component owns the rendered
		// children and is unloaded in destroy().
		const info = view.state.field(editorInfoField, false);
		const app = info && info.app;
		let md = null;
		if (app) {
			const component = new Component();
			component.load();
			wrap.tfComponent = component;
			md = { app, sourcePath: info.file ? info.file.path : "", component };
			wrap.tfMd = md;
			// ignoreEvent() keeps the editor from handling clicks, so open internal links here.
			wrap.addEventListener("click", (evt) => {
				const a = evt.target.closest && evt.target.closest("a.internal-link");
				if (!a) return;
				evt.preventDefault();
				const target = a.getAttribute("data-href") || a.getAttribute("href");
				if (target) app.workspace.openLinkText(target, md.sourcePath, Keymap.isModEvent(evt));
			});
		}
		// A left click on a cell (not on a control or link) hands the table to Obsidian's own
		// table editor: the widget steps aside for this table (editedTableField), and the click
		// is repeated on the same cell of Obsidian's table so its cell editor opens there.
		wrap.addEventListener("mousedown", (evt) => {
			const hit = clickedCellOf(evt);
			if (hit === null) return;
			const live = widgetCell(view, wrap, hit.row, hit.col);
			if (!live) return;
			evt.preventDefault();
			const range = { from: live.item.from, to: live.item.to, since: Date.now() };
			if (wrap.classList.contains("tf-pane")) {
				// Obsidian's table editor takes over the pane at this scroll position (stickTable).
				paneScrolls.set(liveTableKey(view, wrap.tfWidget.data.headerLine), { top: wrap.scrollTop, left: wrap.scrollLeft });
			}
			view.dispatch({ effects: editTable.of(range), selection: { anchor: cellSourcePos(live.cell) } });
			requestAnimationFrame(() => {
				if (!clickNativeCell(view, range, live.nativeRow, hit.col)) {
					console.warn("[tf] click to edit: cell", live.nativeRow, hit.col, "not found in Obsidian's table");
				}
			});
		});
		const table = activeDocument.createElement("table");
		table.className = "tf-table tf-lp-table";

		const thead = activeDocument.createElement("thead");
		const htr = activeDocument.createElement("tr");
		this.data.config.cols.forEach((col, colIndex) => {
			const th = activeDocument.createElement("th");
			th.textContent = col.name;
			th.classList.add("tf-th");
			th.setAttribute(ROW_ATTR, "-1");
			th.setAttribute(COL_ATTR, String(colIndex));
			alignWidgetCell(th, this.data.aligns[colIndex]);
			const tip = headerTooltip(col);
			th.setAttr("title", (tip !== "" ? tip + "\n" : "") + "Right-click to set column type or sort");
			th.addEventListener("contextmenu", (evt) => {
				evt.preventDefault();
				evt.stopPropagation(); // not the data cell menu below
				const current = wrap.tfWidget;
				current.showColumnMenu(view, colIndex, current.data.config.cols[colIndex], evt, wrap);
			});
			addFunnel(th, col, (funnel) => openLiveFilter(view, wrap, colIndex, funnel));
			htr.appendChild(th);
		});
		showSortMarks(htr.children, this.data.config.sort);
		showKeyMarks(htr.children, this.data.config.key);
		thead.appendChild(htr);
		table.appendChild(thead);

		const tbody = activeDocument.createElement("tbody");
		// The first rows are built at once, the rest in time-boxed slices of later frames, so a
		// large table shows up (and the editor stays responsive) before every row exists. Each
		// slice reads the rows of the widget the DOM shows now (updateDOM may have replaced it).
		wrap.tfBuilt = 0;
		const rowCount = () => wrap.tfWidget.data.rows.length;
		const renderSlice = (budgetMs, maxRows) => {
			const rows = wrap.tfWidget.data.rows;
			const start = performance.now();
			const frag = activeDocument.createDocumentFragment();
			while (wrap.tfBuilt < rows.length && wrap.tfBuilt < maxRows && performance.now() - start < budgetMs) {
				frag.appendChild(renderWidgetRow(wrap, view, rows[wrap.tfBuilt], wrap.tfBuilt));
				wrap.tfBuilt++;
			}
			tbody.appendChild(frag);
		};
		renderSlice(Infinity, FIRST_ROWS);
		if (wrap.tfBuilt < rowCount()) {
			const step = () => {
				wrap.tfFrame = 0;
				renderSlice(SLICE_MS, rowCount());
				if (wrap.tfBuilt < rowCount()) {
					wrap.tfFrame = requestAnimationFrame(step);
				}
				view.requestMeasure(); // the block grew: let the editor re-measure its height
			};
			wrap.tfFrame = requestAnimationFrame(step);
		}
		table.appendChild(tbody);
		wrap.appendChild(table);
		showFilterCount(wrap, table, this.data.visible);
		// A data cell's right-click: freeze the rows and columns through it (SP9).
		wrap.addEventListener("contextmenu", (evt) => {
			const cell = evt.target && evt.target.closest ? evt.target.closest("td[" + ROW_ATTR + "]") : null;
			if (!cell) {
				return;
			}
			const row = Number(cell.getAttribute(ROW_ATTR));
			const col = Number(cell.getAttribute(COL_ATTR));
			if (!Number.isFinite(row) || !Number.isFinite(col)) {
				return;
			}
			evt.preventDefault();
			const freeze = wrap.tfWidget.data.config.freeze;
			const write = (c, n) => writeLiveTable(view, wrap, (lines, t) => linesWithFreeze(lines, t, c, n, false));
			const menu = new Menu();
			menu.addItem((item) => item.setTitle("Freeze up to here").setIcon("snowflake").onClick(() => write(col, row + 1)));
			if (freeze) {
				menu.addItem((item) => item.setTitle("Unfreeze").setIcon("x").onClick(() => write(null, 0)));
			}
			menu.showAtMouseEvent(evt);
		});
		stickWidget(view, wrap);
		return wrap;
	}
	// Cleans up a little later, so a new widget of the same table can still take the DOM over
	// (adoptableWrap); a DOM taken over or still shown is left alone.
	destroy(dom) {
		setTimeout(() => {
			if (dom.tfWidget !== this || dom.isConnected) return;
			liveWraps.delete(dom);
			if (dom.tfFrame) cancelAnimationFrame(dom.tfFrame);
			if (dom.tfComponent) dom.tfComponent.unload();
		}, 0);
	}
	// Right-click a header -> sort the rows by the column, or pick the column's type (rewrites
	// the type cell or the comment).
	showColumnMenu(view, colIndex, col, evt, wrap) {
		const menu = new Menu();
		menu.addItem((item) => item.setTitle("Sort ascending").setIcon("arrow-up-narrow-wide").onClick((e) => this.sortRows(view, colIndex, false, extendsSort(e))));
		menu.addItem((item) => item.setTitle("Sort descending").setIcon("arrow-down-wide-narrow").onClick((e) => this.sortRows(view, colIndex, true, extendsSort(e))));
		const levels = this.data.config.sort || [];
		if (wrap && levels.length > 0) {
			menu.addItem((item) =>
				item
					.setTitle("Re-apply sort (" + sortLevelsText(this.data.config.cols, levels) + ")")
					.setIcon("refresh-cw")
					.onClick(() => writeLiveTable(view, wrap, (lines, t) => linesResorted(lines, t, false)))
			);
		}
		menu.addSeparator();
		if (wrap) {
			addFreezeItems(menu, colIndex, this.data.config.freeze, (c, n) => writeLiveTable(view, wrap, (lines, t) => linesWithFreeze(lines, t, c, n, false)));
			menu.addSeparator();
			addKeyItems(menu, colIndex, this.data.config.key, (cols) => writeLiveTable(view, wrap, (lines, t) => linesWithKey(lines, t, cols, false)));
			menu.addSeparator();
		}
		menu.addItem((i) => i.setTitle("Column: " + col.name).setDisabled(true));
		menu.addSeparator();
		const types = ["text", "box", "select", "combo", "date", "int", "float", "currency", "percentage", "timespan", "json", "object", "list"];
		for (const ty of types) {
			menu.addItem((item) => {
				item
					.setTitle(ty)
					.setChecked(col.type === fieldType(ty))
					.onClick(() => {
						if (ty === "list" && col.type === "list") {
							return; // keeps a written separator and item type (`__list;float`)
						}
						// Where the column's type already is: a filled type row cell, else the
						// metadata table (also when it has none yet), else the type row, else the comment.
						const typeCell = this.data.typeCells ? this.data.typeCells[colIndex] : null;
						const inRow = typeCell && !isBlankConfigCell((typeCell.text || "").trim());
						const meta = this.data.table && this.data.table.meta;
						if (!inRow && meta) {
							const doc = view.state.doc;
							const lines = [];
							for (let ln = 0; ln <= meta.end; ln++) {
								lines.push(doc.line(ln + 1).text);
							}
							const insert = metaWithType(lines, meta, col.name, shortTypeName(ty)).join("\n");
							view.dispatch({ changes: { from: doc.line(meta.start + 1).from, to: doc.line(meta.end + 1).to, insert }, userEvent: TF_WRITE });
							return;
						}
						if (this.data.typeCells) {
							if (typeCell) dispatchCell(view, typeCell, this.data.typeMark ? typeCellText(ty) : shortTypeName(ty));
							return;
						}
						// The comment format keeps the long name the original plugin reads.
						const cols = this.data.config.cols.map((c, i) =>
							i === colIndex ? Object.assign({}, c, { type: fieldType(ty) }) : c
						);
						const cfg = { id: this.data.config.id, version: this.data.config.version, cols };
						view.dispatch({
							changes: { from: this.data.configRange.from, to: this.data.configRange.to, insert: serializeConfig(cfg) },
							userEvent: TF_WRITE,
						});
					});
			});
		}
		menu.showAtMouseEvent(evt);
	}

	// Rewrites the table's body rows sorted by the column (linesSortedBy: alone, or as the next
	// "Then by" level when `extend`, CF30), config rows kept at the top, the `__o:` cells updated.
	sortRows(view, colIndex, descending, extend) {
		const doc = view.state.doc;
		const t = this.data.table;
		if (!t || t.lastRowLine < t.headerLine + 2) return;
		const lines = [];
		for (let ln = 0; ln <= t.lastRowLine; ln++) lines.push(doc.line(ln + 1).text);
		const changed = linesSortedBy(lines, t, colIndex, descending, extend, false);
		const from = doc.line(t.headerLine + 1).from;
		const to = doc.line(t.lastRowLine + 1).to;
		const insert = changed.lines.slice(changed.from, changed.to + 1).join("\n");
		if (insert !== doc.sliceString(from, to)) view.dispatch({ changes: { from, to, insert }, userEvent: TF_WRITE });
	}

	// Let our controls handle their own events instead of the editor.
	ignoreEvent() {
		return true;
	}
}

// The smart tables of a document with their widgets, built once per document object: a move of
// the cursor or a scroll never re-parses the note, only a change of the text does.
// Cached as { text, tables: [{ t, from, to, metaRange, widget }] }; each widget is built on first
// use. metaRange is the { from, to } of the metadata table above, or null.
const tableCache = new WeakMap();

function smartTablesOf(state) {
	const doc = state.doc;
	let entry = tableCache.get(doc);
	if (!entry) {
		const text = doc.toString();
		const tables = findSmartTables(text).map((t) => ({
			t,
			// Replace the table, type rows included; a config comment above stays visible.
			from: doc.line(t.headerLine + 1).from,
			to: doc.line(t.lastRowLine + 1).to,
			metaRange: t.meta ? { from: doc.line(t.meta.start + 1).from, to: doc.line(t.meta.end + 1).to } : null,
			widget: null,
		}));
		entry = { text, tables };
		tableCache.set(doc, entry);
	}
	return entry;
}

// The data rows of a table: its body lines without the config rows, each as { cells, line }.
function tableRows(doc, t) {
	const rows = [];
	const configLines = new Set(t.configLines);
	for (let ln = t.headerLine + 2; ln <= t.lastRowLine; ln++) {
		if (configLines.has(ln)) continue; // type, option and end rows are not data
		const line = doc.line(ln + 1);
		rows.push({ cells: getCellRanges(line.text, line.from), line: ln });
	}
	return rows;
}

// The widget of a cached table; its rows are only computed when the widget draws itself.
function widgetOf(state, entry, item) {
	if (item.widget) return item.widget;
	const doc = state.doc;
	const { t, from, to } = item;
	const signature =
		from + ":" + to + ":" + t.config.cols.map((c) => c.name + "/" + c.type + "/" + (c.options || []).join(".") + "/" + headerTooltip(c)).join(",") + ":" + entry.text.slice(from, to);
	// Where a column type change is written: the comment, or the type row's cells.
	const configRange = t.comment
		? { from: doc.line(t.comment.start + 1).from, to: doc.line(t.comment.end + 1).to }
		: null;
	let typeCells = null;
	if (t.typeLine !== null) {
		const typeRow = doc.line(t.typeLine + 1);
		typeCells = getCellRanges(typeRow.text, typeRow.from);
	}
	const typeMark = t.marked ? CONFIG_MARK : "";
	const headerLine = doc.line(t.headerLine + 1);
	const headerCells = getCellRanges(headerLine.text, headerLine.from);
	const aligns = columnAligns(doc.line(t.headerLine + 2).text);
	const data = { config: t.config, signature, configRange, typeCells, typeMark, headerCells, aligns, from, to, headerLine: t.headerLine, table: t };
	let rows = null;
	Object.defineProperty(data, "rows", {
		enumerable: true,
		get() {
			if (!rows) rows = tableRows(doc, t);
			return rows;
		},
	});
	// One boolean per data row (visibleDataRows), or null while no column is filtered.
	let visible;
	Object.defineProperty(data, "visible", {
		enumerable: true,
		get() {
			if (visible === undefined) {
				if (!entry.lines) entry.lines = entry.text.split("\n");
				visible = t.config.cols.some(isFiltered) ? visibleDataRows(entry.lines, t) : null;
			}
			return visible;
		},
	});
	// The duplicate primary keys (duplicateKeys, PK4), or null while the table has no key.
	let dups;
	Object.defineProperty(data, "dups", {
		enumerable: false,
		get() {
			if (dups === undefined) {
				if (!entry.lines) entry.lines = entry.text.split("\n");
				dups = duplicateKeys(entry.lines, t);
			}
			return dups;
		},
	});
	item.widget = new SmartTableWidget(data);
	return item.widget;
}

// Build the decoration set for the current editor state.
function buildSmartTableDecorations(state) {
	try {
		if (!state.field(editorLivePreviewField, false)) return Decoration.none; // Source mode -> raw
		const entry = smartTablesOf(state);
		if (!entry.tables.length) return Decoration.none;
		const sel = state.selection.main;
		const editedValue = state.field(editedTableField, false);
		const edited = editedValue && typeof editedValue === "object" ? editedValue : null;
		const builder = new RangeSetBuilder();
		for (const item of entry.tables) {
			const { from, to } = item;
			if (sel.to >= from && sel.from <= to) continue; // cursor inside table -> show source
			if (edited && edited.from <= to && edited.to >= from) continue; // handed to Obsidian's table editor
			builder.add(from, to, Decoration.replace({ widget: widgetOf(state, entry, item), block: true }));
		}
		return builder.finish();
	} catch (e) {
		console.error("[tf] LP buildDecorations error:", e);
		return Decoration.none;
	}
}

const smartTableField = StateField.define({
	create(state) {
		return buildSmartTableDecorations(state);
	},
	update(deco, tr) {
		// Also rebuild when Live Preview is switched on/off (Obsidian does that after the
		// editor is created), or the table only appears once the cursor moves.
		const modeChanged =
			tr.startState.field(editorLivePreviewField, false) !== tr.state.field(editorLivePreviewField, false);
		const editChanged = (tr.effects || []).some((e) => e.is && e.is(editTable));
		if (!tr.docChanged && !tr.selection && !modeChanged && !tr.reconfigured && !editChanged) return deco;
		return buildSmartTableDecorations(tr.state);
	},
	provide(f) {
		return EditorView.decorations.from(f);
	},
});

/* --- click to edit: hand a table to Obsidian's table editor and take it back after --- */

// Sets the table being edited in Obsidian's table editor ({ from, to, since }) or null.
const editTable = StateEffect.define();

// The table the widget stepped aside for, its range mapped through edits; null if none.
const editedTableField = StateField.define({
	create() {
		return null;
	},
	update(value, tr) {
		let next = value && tr.docChanged
			? { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1), since: value.since }
			: value;
		for (const e of tr.effects || []) {
			if (e.is && e.is(editTable)) next = e.value;
		}
		return next;
	},
});

// Whether the edited table should get its widget back: the edit started a moment ago at the
// earliest, the cursor is outside the table source, and the focus is not in one of
// Obsidian's cell editors of that table.
function shouldResumeTable(edited, head, now, focusInTable) {
	if (!edited) return false;
	if (now - edited.since < 500) return false;
	if (head >= edited.from && head <= edited.to) return false;
	return !focusInTable;
}

// Obsidian's own rendered table for the table source in range, or null.
function nativeTableElement(view, range) {
	for (const el of view.dom.querySelectorAll(".cm-table-widget, .cm-embed-block")) {
		let pos;
		try {
			pos = view.posAtDOM(el);
		} catch (e) {
			continue;
		}
		if (pos >= range.from && pos <= range.to && el.querySelector("table")) return el;
	}
	return null;
}

// Repeats a left click on cell (row, col) of Obsidian's table for range: row -1 is the
// header row, 0.. the body rows in source order. Returns whether the cell was found.
function clickNativeCell(view, range, row, col) {
	const widget = nativeTableElement(view, range);
	const table = widget && widget.querySelector("table");
	if (!table) return false;
	const tr = row < 0 ? table.tHead && table.tHead.rows[0] : table.tBodies[0] && table.tBodies[0].rows[row];
	const cell = tr && tr.cells[col];
	if (!cell) return false;
	// Sticky panes: Obsidian's table becomes a pane at the widget's scroll position before the click.
	stickNativeTables(view);
	measureSticky(view.dom.ownerDocument);
	if (widget.classList.contains("tf-pane")) {
		cell.scrollIntoView({ block: "nearest", inline: "nearest" });
	}
	const target = cell.querySelector(".table-cell-wrapper") || cell;
	const box = target.getBoundingClientRect();
	const win = cell.ownerDocument.defaultView;
	const init = {
		bubbles: true, cancelable: true, composed: true, view: win, detail: 1, button: 0, buttons: 1,
		clientX: box.left + Math.min(8, box.width / 2), clientY: box.top + box.height / 2,
		pointerId: 1, pointerType: "mouse", isPrimary: true,
	};
	// Obsidian opens its cell editor on pointer events, so send those along with mouse events.
	target.dispatchEvent(new win.PointerEvent("pointerdown", init));
	target.dispatchEvent(new win.MouseEvent("mousedown", init));
	target.dispatchEvent(new win.PointerEvent("pointerup", Object.assign({}, init, { buttons: 0 })));
	target.dispatchEvent(new win.MouseEvent("mouseup", Object.assign({}, init, { buttons: 0 })));
	target.dispatchEvent(new win.MouseEvent("click", Object.assign({}, init, { buttons: 0 })));
	// If a cell editor opened but did not take the focus, give it the focus at its end.
	setTimeout(() => {
		const editable = cell.querySelector("[contenteditable='true']");
		if (editable && !editable.contains(cell.ownerDocument.activeElement)) {
			editable.focus();
			const sel = win.getSelection();
			if (sel) {
				sel.selectAllChildren(editable);
				sel.collapseToEnd();
			}
		}
	}, 60);
	return true;
}

// Gives the edited table its widget back once the user has left it (shouldResumeTable).
const resumeTablePlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.onFocus = () => this.schedule();
			view.dom.ownerDocument.addEventListener("focusin", this.onFocus);
		}
		update(u) {
			if (u.selectionSet || u.focusChanged || u.docChanged) this.schedule();
		}
		schedule() {
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.check(), 50);
		}
		check() {
			const edited = this.view.state.field(editedTableField, false);
			if (!edited) return;
			const native = nativeTableElement(this.view, edited);
			const active = this.view.dom.ownerDocument.activeElement;
			const focusInTable = !!(native && active && native.contains(active));
			const head = this.view.state.selection.main.head;
			if (shouldResumeTable(edited, head, Date.now(), focusInTable)) {
				this.view.dispatch({ effects: editTable.of(null) });
			} else if (Date.now() - edited.since < 500) {
				this.schedule();
			}
		}
		destroy() {
			clearTimeout(this.timer);
			this.view.dom.ownerDocument.removeEventListener("focusin", this.onFocus);
		}
	}
);

/* --- tab padding after an edit outside the plugin --- */

// userEvent of the padding this plugin adds after the user (or Obsidian's table editor, which
// pads every row with spaces) changed a smart table.
const TF_PAD = "tf.pad";

// Splits the edited tables (`dirty`: a position inside each) into those to pad now and those to
// keep waiting: a table waits while the cursor is in its source or its metadata table's, or the
// focus is in Obsidian's editor of one of them (focusIn(range)); a position no longer inside a
// smart table is dropped.
// tables: smartTablesOf(...).tables. Returns { ready: [table item], keep: [position] }.
function splitEditedTables(dirty, tables, head, focusIn) {
	const ready = [];
	const keep = [];
	for (const p of dirty) {
		const item = tables.find((x) => p >= x.from && p <= x.to);
		if (!item || ready.includes(item)) continue;
		const ranges = item.metaRange ? [item.metaRange, item] : [item];
		if (ranges.some((r) => (head >= r.from && head <= r.to) || focusIn(r))) keep.push(p);
		else ready.push(item);
	}
	return { ready, keep };
}

// While tabPadding is on: a smart table, or the metadata table above it, changed by anything but
// this plugin (typing, Obsidian's table editor) is padded with tabs again once the cursor and the
// focus have left both, so the spaces Obsidian's table editor writes do not stay. Tables only passed through stay as they are.
const tabPadOnLeavePlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.dirty = [];
			this.onFocus = () => this.schedule();
			view.dom.ownerDocument.addEventListener("focusin", this.onFocus);
		}
		update(u) {
			if (u.docChanged) {
				this.dirty = this.dirty.map((p) => u.changes.mapPos(p));
				const own = u.transactions.some((tr) => tr.isUserEvent(TF_PAD) || tr.isUserEvent(TF_WRITE));
				if (activeSettings.tabPadding && !own) {
					const tables = smartTablesOf(u.state).tables;
					u.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
						for (const item of tables) {
							const meta = item.metaRange;
							const hit = (fromB <= item.to && toB >= item.from) || (meta && fromB <= meta.to && toB >= meta.from);
							if (hit && !this.dirty.includes(item.from)) this.dirty.push(item.from);
						}
					});
				}
			}
			if (u.selectionSet || u.focusChanged || u.docChanged) this.schedule();
		}
		schedule() {
			if (this.dirty.length === 0) return;
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.check(), 300);
		}
		check() {
			if (!activeSettings.tabPadding) {
				this.dirty = [];
				return;
			}
			const state = this.view.state;
			const active = this.view.dom.ownerDocument.activeElement;
			const focusIn = (item) => {
				const native = nativeTableElement(this.view, item);
				return !!(native && active && native.contains(active));
			};
			const { ready, keep } = splitEditedTables(this.dirty, smartTablesOf(state).tables, state.selection.main.head, focusIn);
			this.dirty = keep;
			if (ready.length === 0) return;
			const { lines, changed } = tabPadTouchedTables(state.doc.toString().split("\n"), ready.map((x) => [x.t.headerLine, x.t.lastRowLine]));
			if (changed.length === 0) return;
			const changes = changed.map((ln) => {
				const line = state.doc.line(ln + 1);
				return { from: line.from, to: line.to, insert: lines[ln] };
			});
			this.view.dispatch({ changes, userEvent: TF_PAD });
		}
		destroy() {
			clearTimeout(this.timer);
			this.view.dom.ownerDocument.removeEventListener("focusin", this.onFocus);
		}
	}
);

// While autoResort is on (CF31): a smart table with `__o:` sort levels changed by anything but this
// plugin (typing, Obsidian's table editor, a paste) is sorted again by its levels once the cursor and
// the focus have left it, as one change (TF_WRITE: tab padding applies, the user can undo it).
// Tables only passed through, and ticks or dropdown choices (the plugin's own writes), stay as they are.
const resortOnLeavePlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.dirty = [];
			this.onFocus = () => this.schedule();
			view.dom.ownerDocument.addEventListener("focusin", this.onFocus);
		}
		update(u) {
			if (u.docChanged) {
				this.dirty = this.dirty.map((p) => u.changes.mapPos(p));
				// Undo and redo never re-sort: Ctrl+Z after an automatic re-sort must stay undone.
				const own = u.transactions.some(
					(tr) => tr.isUserEvent(TF_PAD) || tr.isUserEvent(TF_WRITE) || tr.isUserEvent("undo") || tr.isUserEvent("redo")
				);
				if (activeSettings.autoResort !== false && !own) {
					const tables = smartTablesOf(u.state).tables;
					u.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
						for (const item of tables) {
							const levels = item.t.config.sort;
							if (levels && levels.length > 0 && fromB <= item.to && toB >= item.from && !this.dirty.includes(item.from)) {
								this.dirty.push(item.from);
							}
						}
					});
				}
			}
			if (u.selectionSet || u.focusChanged || u.docChanged) this.schedule();
		}
		schedule() {
			if (this.dirty.length === 0) return;
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.check(), 300);
		}
		check() {
			if (activeSettings.autoResort === false) {
				this.dirty = [];
				return;
			}
			const state = this.view.state;
			const active = this.view.dom.ownerDocument.activeElement;
			const focusIn = (item) => {
				const native = nativeTableElement(this.view, item);
				return !!(native && active && native.contains(active));
			};
			const { ready, keep } = splitEditedTables(this.dirty, smartTablesOf(state).tables, state.selection.main.head, focusIn);
			this.dirty = keep;
			if (ready.length === 0) return;
			const r = resortTables(state.doc.toString().split("\n"), ready.map((x) => x.t), false);
			if (r.changed.length === 0) return;
			const changes = r.changed.map((ln) => {
				const line = state.doc.line(ln + 1);
				return { from: line.from, to: line.to, insert: r.lines[ln] };
			});
			this.view.dispatch({ changes, userEvent: TF_WRITE });
		}
		destroy() {
			clearTimeout(this.timer);
			this.view.dom.ownerDocument.removeEventListener("focusin", this.onFocus);
		}
	}
);

// Primary key check on leaving (PK4): a smart table with `__k:` key columns changed by anything but
// this plugin (typing, Obsidian's table editor, a paste, undo) is checked for duplicate keys once the
// cursor and the focus have left it; duplicates give one notice per table. Registered after
// resortOnLeavePlugin, so a re-sort comes first and the rows named are the sorted ones. Ticks and
// dropdown choices (the plugin's own writes) are not checked on leaving; their marks show at once.
const keyCheckOnLeavePlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.dirty = [];
			this.onFocus = () => this.schedule();
			view.dom.ownerDocument.addEventListener("focusin", this.onFocus);
		}
		update(u) {
			if (u.docChanged) {
				this.dirty = this.dirty.map((p) => u.changes.mapPos(p));
				const own = u.transactions.some((tr) => tr.isUserEvent(TF_PAD) || tr.isUserEvent(TF_WRITE));
				if (!own) {
					const tables = smartTablesOf(u.state).tables;
					u.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
						for (const item of tables) {
							const key = item.t.config.key;
							if (key && key.length > 0 && fromB <= item.to && toB >= item.from && !this.dirty.includes(item.from)) {
								this.dirty.push(item.from);
							}
						}
					});
				}
			}
			if (u.selectionSet || u.focusChanged || u.docChanged) this.schedule();
		}
		schedule() {
			if (this.dirty.length === 0) return;
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.check(), 300);
		}
		check() {
			const state = this.view.state;
			const active = this.view.dom.ownerDocument.activeElement;
			const focusIn = (item) => {
				const native = nativeTableElement(this.view, item);
				return !!(native && active && native.contains(active));
			};
			const { ready, keep } = splitEditedTables(this.dirty, smartTablesOf(state).tables, state.selection.main.head, focusIn);
			this.dirty = keep;
			if (ready.length === 0) return;
			const lines = smartTablesOf(state).text.split("\n");
			for (const item of ready) {
				const dups = duplicateKeys(lines, item.t);
				if (dups && dups.groups.length > 0) {
					new Notice(duplicateKeysNotice(item.t.config.cols, item.t.config.key, dups.groups), 10000);
				}
			}
		}
		destroy() {
			clearTimeout(this.timer);
			this.view.dom.ownerDocument.removeEventListener("focusin", this.onFocus);
		}
	}
);

/* --- column filters: reversed ranges are written larger bound first (CF21) --- */

// Whether a table has a filter token with a `>` (a range that might be reversed).
function hasRangeToken(t) {
	return t.config.cols.some((c) => (c.hide || []).concat(c.show || []).some((tok) => tok.includes(">")));
}

// A smart table drawn as a widget (the cursor outside it) in an editor on screen, whose filter cells
// hold a range with the smaller bound first, gets it rewritten larger first (fixedFilterRows), as its
// own undo step (userEvent TF_PAD, so it is not padded again and the padding plugin does not count it
// as an edit). An editor in a background tab waits until it is shown (it rewrote the note unseen).
const filterRangeFixPlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
			this.schedule();
		}
		update(u) {
			if (u.docChanged || u.selectionSet || u.geometryChanged || u.viewportChanged) this.schedule();
		}
		schedule() {
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.check(), 300);
		}
		check() {
			const state = this.view.state;
			if (!state.field(editorLivePreviewField, false)) return;
			if (!this.view.dom.isConnected || this.view.dom.getClientRects().length === 0) return; // not on screen
			const deco = state.field(smartTableField, false);
			const entry = smartTablesOf(state);
			const changes = [];
			for (const item of entry.tables) {
				if (!hasRangeToken(item.t) || !decorationCovers(deco, item.from)) continue;
				if (!entry.lines) entry.lines = entry.text.split("\n");
				const fixed = fixedFilterRows(entry.lines, item.t);
				for (const ln of fixed.changed) {
					const line = state.doc.line(ln + 1);
					changes.push({ from: line.from, to: line.to, insert: fixed.lines[ln] });
				}
			}
			if (changes.length > 0) this.view.dispatch({ changes, userEvent: TF_PAD });
		}
		destroy() {
			clearTimeout(this.timer);
		}
	}
);

/* --- find in note: show a hit inside a table --- */

// Whether a decoration set has a range at pos (a widget over the table that holds pos).
function decorationCovers(deco, pos) {
	if (!deco || typeof deco.between !== "function") return false;
	let hit = false;
	deco.between(pos, pos, () => {
		hit = true;
		return false;
	});
	return hit;
}

// A find (Ctrl+F), a search result or an arrow key can put the selection inside a table that was
// drawn as a widget. The table then turns into its source lines, but the editor had already
// computed its scroll target from the widget's height, so the hit ends up off screen or in the
// wrong place. This plugin waits until the layout has settled and scrolls the hit into view
// (centered) when it is not visible. Moves that start a click-to-edit or change the text are left alone.
const revealSelectionPlugin = ViewPlugin.fromClass(
	class {
		constructor(view) {
			this.view = view;
		}
		update(u) {
			if (!u.selectionSet || u.docChanged) return;
			if (u.transactions.some((tr) => (tr.effects || []).some((e) => e.is && e.is(editTable)))) return;
			const head = u.state.selection.main.head;
			const before = u.startState.field(smartTableField, false);
			const after = u.state.field(smartTableField, false);
			if (!decorationCovers(before, head) || decorationCovers(after, head)) return;
			clearTimeout(this.timer);
			this.timer = setTimeout(() => requestAnimationFrame(() => this.reveal(head)), 0);
		}
		reveal(head) {
			const view = this.view;
			if (!view.dom.isConnected || view.state.selection.main.head !== head) return;
			const c = view.coordsAtPos(head);
			const box = view.scrollDOM.getBoundingClientRect();
			if (c && c.top >= box.top && c.bottom <= box.bottom) return;
			view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "center" }) });
		}
		destroy() {
			clearTimeout(this.timer);
		}
	}
);

/* ============================================================================
 * Settings tab — two sub-tabs: "Usage guide" and "AI skill" (copy-paste).
 * ==========================================================================*/

function buildUsageMd(img) {
	return [
	"# Table Fields",
	"",
	"Plain Markdown tables you can click: checkboxes, dropdowns, and tidy dates, money, and",
	"percentages — all inside your note. It stays a normal table underneath.",
	"",
	"![Dropdown, date, money, and checkbox fields render right in the note.](" + img("01-dropdown-field.png") + ")",
	"",
	"## What it does",
	"",
	"- **Checkboxes you can tick** — click to mark something done, right in the table.",
	"- **Dropdowns** — pick a status or category from a fixed list, so values never drift.",
	"- **Money, %, and dates that look right** — amounts line up with a currency symbol, dates read",
	"  in your local format, percentages align neatly.",
	"- **Right-click a column header** to set what it is or to sort by it, type and option rows",
	"  kept at the top — no config screen to hunt through.",
	"- **Works while you read *and* while you edit.**",
	"- **Nothing locked in** — it is always a plain Markdown table on disk.",
	"",
	"## Set up a table",
	"",
	"Below the header's --- line, add a row with each column's type, then one row per dropdown",
	"option (or currency code). Start their cells with __ and put a - in the option cells without",
	"an option:",
	"",
	"    | Task      | Status   | Due        | Done  |",
	"    | --------- | -------- | ---------- | ----- |",
	"    | __text    | __select | __date     | __    |",
	"    | -         | __Todo   | -          | -     |",
	"    | -         | __Doing  | -          | -     |",
	"    | -         | __Done   | -          | -     |",
	"    | Draft PRD | Doing    | 2026-07-22 | [x]   |",
	"",
	"An empty type cell means text, a lone __ means a checkbox (box). The plugin hides these rows",
	"when it shows the table, and finds them wherever sorting the table by a column moves them.",
	"Sorting ascending keeps the type row first and the option rows right below it.",
	"",
	"Or: put your cursor in any normal table and run the command **Table Fields: Mark table under",
	"cursor as Table Fields** — it adds the type row from your data. Then right-click a header to",
	"change a type.",
	"",
	"Tables set up with the older config comment above the table keep working.",
	"",
	"![Right-click a column header to choose its field type.](" + img("02-field-type-menu.png") + ")",
	"",
	"## Field types",
	"",
	"- **text** — plain text.",
	"- **box** (or **x**, **checkbox**) — stored as [x] or [ ], shown as a clickable box.",
	"- **select** — a dropdown; the choices come from the column's options list.",
	"- **combo** — pick a value already in the column (or an option) or type a new one; typed words narrow the list.",
	"- **date** — stored as YYYY-MM-DD, shown in your local date style.",
	"- **currency** — a plain number (e.g. 1200.00); the symbol comes from options (e.g. EUR), none without one.",
	"- **int** — a whole number, shown with thousands separators, right-aligned, sorted by value.",
	"- **float** — a decimal number; every cell shows as many decimals as the one with the most",
	"  (or as an option like __2 says), so the decimal separators line up.",
	"- **percentage** (or **%**) — stored as a bare number (60), shown with % (60%), right-aligned; a cell written as 60% stays as written.",
	"- **timespan** (or **time**, **duration**) — written as h:mm:ss or as an ISO duration like PT3h or PT1H30M;",
	"  shown as [w-][d_]hh:mm:ss (2w-3d_04:05:06), right-aligned, sorted by length. The text stays as written.",
	"- **json** — one JSON value per cell; quotes around strings are optional ({name: Anna, tags: [a, b]},",
	"  YAML flow style). Shown in code colours; a value that does not parse gets a wavy red underline,",
	"  and hovering shows why (or the strict JSON when it parses).",
	"- **object** — a json value of key: value pairs; the braces may be left off (name: Anna, n: 2).",
	"- **list** — a json list; the brackets may be left off (a, b, c). A separator and an item type may follow:",
	"  __list;float (1.5; 2), __list,int, __list\\|text. With __list,select the option rows are the allowed",
	"  items (a multi-select). An invalid item gets its own wavy underline.",
	"",
	"![Ticking a checkbox writes the value straight back to the Markdown table.](" + img("03-checkbox-field.png") + ")",
	"",
	"## Filters",
	"",
	"Click the funnel in a column header to filter like in Excel: untick values, press OK, and those",
	"rows are hidden; a line under the table says how many rows are shown. The filter is saved in the",
	"table as config rows, so it applies again when the note is reopened:",
	"",
	"    | -         | __h:Done | __s:5>2    | -     |",
	"",
	"- __h:<value> hides the rows with that value, __s:<value> shows them (__hide: and __show: work",
	"  too); one value per cell, - means empty cells.",
	"- In number, date and timespan columns upper>lower is a range, larger bound first: 5>2 is 2 up to",
	"  below 5, >-2 is -2 and above, -5> is below -5.",
	"- Above 25 different values (Options tab) such a column lists 3-25 ranges instead of values.",
	"- Invert swaps ticked and unticked lines; (Select all) and OK removes the filter.",
	"- Ascending and Descending sort the table at once by that column alone. Shift- or Ctrl-click adds",
	"  the column as the next level (Excel's Then by), or flips its direction when it is a level already;",
	"  the header shows each level's arrow (Owner ↑1, Hours ↓2). The levels are kept as __o:1, __o:2d",
	"  cells in a config row. A table edited by hand is sorted again by them once the cursor leaves it",
	"  (setting Re-sort after editing), or by Re-apply sort (command, header menu, funnel popup).",
	"  Equal values keep their order, so sorting by the least important column",
	"  first and the most important last also sorts by several columns.",
	"",
	"## Primary key",
	"",
	"Cells __k:1, __k:2, ... in a config row make their columns the table's primary key, in that order",
	"(right-click a header: Primary key). Once the cursor leaves an edited table, a notice lists the",
	"keys two or more rows share; their key cells are marked in red. Empty cells count as a value, numbers",
	"compare by value (5 = 5.0), text is case-sensitive.",
	"",
	"## Frozen rows and columns",
	"",
	"The header row stays visible while a table scrolls. Right-click a header for Freeze columns up",
	"to here, Freeze rows (0-10 data rows below the header) and Unfreeze; in Live Preview a data",
	"cell's Freeze up to here freezes the rows and columns through it. The freeze is a config cell",
	"in the last frozen column (__f:2 = these columns and 2 rows); frozen rows come with at least",
	"the first column. Options tab: Sticky header, Sticky mode (Pane: a tall table scrolls in its",
	"own pane; Pinned: the header stays at the top of the note while the table passes), Pane height.",
	"",
	"## Good to know",
	"",
	"- Your values stay plain, readable text; the pretty formatting is only on screen.",
	"- There are no formulas — this is on purpose.",
	"- Turn the plugin off and every table is still plain Markdown; the type and option rows then",
	"  show as ordinary rows.",
	"",
	"![With the plugin off, the note is still a clean Markdown table.](" + img("04-markdown-fallback.png") + ")",
	].join("\n");
}

const SKILL_TEXT = [
	"You are assisting a user who uses the Table Fields plugin for Obsidian. Table Fields adds typed,",
	"interactive columns (checkbox, dropdown, date, currency, percentage) to PLAIN Markdown tables,",
	"using config rows inside each table. The table on disk stays a GFM pipe table.",
	"Help the user read, create, and edit these tables while following the syntax and storage rules",
	"below. Never add formulas and never convert a table into a database or JSON.",
	"",
	"THE CONFIG ROWS",
	"Config rows are rows whose cells each start with __, are a single - or are empty (at least one",
	"starts with __). They usually follow the header's --- row, but sorting the table may move them:",
	"",
	"    | Task   | Status   | Due    | Amount     | Done  |",
	"    | ----   | ------   | ----   | --------   | ----  |",
	"    | __text | __select | __date | __currency | __    |",
	"    | -      | __Todo   | -      | __USD      | -     |",
	"    | -      | __Doing  | -      | -          | -     |",
	"    | -      | __Done   | -      | -          | -     |",
	"    | ...    | ...      | ...    | ...        | ...   |",
	"",
	"- Type row: the config row of type names, one per column: text, box, select, combo, date, int, float,",
	"  currency, percentage, timespan, json, object, list (also list<separator><item type>, e.g. list;float). Short names: x for box, % for percentage, time for timespan",
	"  (the plugin writes these: __x, __%, __time). An empty cell means text, a lone __ means box;",
	"  checkbox is an alias of box, duration of timespan.",
	"- Option rows: the other config rows, one option per row and column. For select, the allowed",
	"  values; for combo, optional suggestions listed first (any value is allowed); for currency, a single ISO currency code such as USD; for float, optionally one digit,",
	"  the decimal places shown (e.g. __2). Write a single - in a cell",
	"  without an option, so an ascending sort keeps the option rows right below the type row",
	"  (older tables leave such cells empty). Write a | inside an option as \\|.",
	"- Filter rows: config rows of cells __h:<value> (hide rows with that value) and __s:<value> (show",
	"  them; __hide: and __show: are the long names), one value per cell, - elsewhere, shared across",
	"  columns like option rows. - as a value means empty cells. A column with only __s: shows only",
	"  those values; beside __h: an __s: is an exception. In number, date and timespan columns",
	"  upper>lower is a range, larger bound first: 5>2 is 2 <= x < 5, >-2 is x >= -2, -5> is x < -5.",
	"  Rows a filter hides are still data: read and edit them as usual.",
	"- Freeze cell: __f:<rows> in a config row (it may share a filter or unit row) freezes the",
	"  columns from the first through its own column and <rows> data rows below the header (Excel's",
	"  frozen panes); only one per table, the last one counts. It changes only the display.",
	"- Sort cells: __o:<level> (ascending) or __o:<level>d (descending) in a config row record the sort",
	"  levels the user clicked (1 = sort by, 2 = then by, ...); they may share a filter or freeze row.",
	"  They do not reorder rows by themselves; keep them when editing, and keep the rows' order.",
	"- Key cells: __k:<n> (__key:<n> the long name) in a config row mark the primary key columns,",
	"  1 = first key column, 2 = second, ...; they may share a filter, sort or freeze row. Every data row",
	"  must have a unique combination of the key columns' values (an empty cell is a value too): never",
	"  add a row whose key another row has already; numbers compare by value, text case-sensitively.",
	"- All other rows are data rows. Never add a second --- row: Obsidian deletes it.",
	"Older tables may have the type and option rows unprefixed right after the --- row, ended by a",
	"row of === or ---, or an HTML comment above the table (<!-- table-fields ... cols: ... -->)",
	"listing {name, type, options} per column in column order; read them the same way.",
	"",
	"HOW VALUES ARE STORED (use these exact forms when writing cells)",
	"- text: plain text. Example: Draft PRD",
	"- box: [x] for checked, [ ] for unchecked.",
	"- select: the exact option text. Example: Doing",
	"- date: ISO date YYYY-MM-DD. Example: 2026-07-22",
	"- currency: a plain number, no symbol or commas. Example: 1200.50",
	"- int: a whole number, no separators. Example: 1234",
	"- float: a decimal number with a dot, no thousands separators. Example: 12.25",
	"- percentage: a bare number, shown with a percent sign. Example: 60 (shown as 60%); 60% is read too.",
	"- timespan (alias duration): h:mm:ss or an ISO 8601 duration without years and months. Examples: 12:34:56, PT3h, PT1H30M, P1DT12H",
	"- json: one JSON value on one line, quotes around strings optional (YAML flow style); write a | as \\|.",
	"  Examples: {name: Anna, tags: [a, b]}, [1, 2, 3], {\"id\": 7}. Keep the user's quoting style.",
	"- object: key: value pairs as in json, braces optional. Example: name: Anna, n: 2",
	"- list: items separated by the type's separator (default comma), brackets optional; each item in the",
	"  form of the item type (list;float: 1.5; 2), or a json value without one. With list,select every item",
	"  is one of the column's options. Quote an item that contains the separator.",
	"Values are stored in this plain, canonical form; the plugin only formats them on screen.",
	"",
	"RULES",
	"1. Keep it a valid GFM pipe table: a header row, a --- delimiter row, the config rows, then data",
	"   rows. Every row starts and ends with a pipe and has the same number of cells as there are columns.",
	"2. In type and option rows, start every cell with __, except empty type cells and - option",
	"   cells. A data row must have at least one cell that is neither empty, - nor starts with __.",
	"3. Do not invent formulas or computed cells. Percentages and currency are literal values.",
	"4. For select cells, only use values listed in that column's option rows. If a new value is",
	"   needed, add it as an option too (add an option row if the column has no free cell left).",
	"5. For box cells, only use [x] or [ ].",
	"6. For dates, always write ISO YYYY-MM-DD in the source (the plugin displays them localized).",
	"7. For currency, store the number only (e.g. 59.00); the symbol comes from the column's option.",
	"8. Preserve the user's other columns and rows; do not reorder columns unless asked.",
	"",
	"READING A TABLE",
	"Read the config rows to learn each column's type, then interpret the data cells: [x] means",
	"done/true, a currency number is money in that column's currency, 60% means sixty percent, a",
	"select value is one of the allowed options, a combo value is free text that usually repeats",
	"values already in its column. Use these meanings to summarize, filter, or answer.",
	"",
	"CREATING OR EDITING A TABLE",
	"- Create: write the header row, ---, the __type row, any __option rows, then the data rows,",
	"  using the storage forms above.",
	"- Edit a value: change only the target cell, keeping its canonical form.",
	"- Add a column: add a cell to every row - header, --- row, type and option rows and data rows.",
	"- Add a data row: add one pipe row after the config rows with a value per column in canonical form.",
	"- Change a column's type: update its cell in the type row (keeping the __, and its options if",
	"  needed), and make sure existing cell values match the new type's storage form.",
	"",
	"LOOKING UP VALUES FROM OTHER NOTES",
	"A table with a title-line anchor (Rates <a id=\"rates\"></a>:) or a block ID line (^rates) after it can be",
	"queried from any note through Dataview; the key is the __k: column, else the first column:",
	"- `= tableFields(\"Rates#rates\", \"EUR\", \"Rate\")` (also tablefields; a 4th argument is the default)",
	"- `= length(tableRows(\"Rates#rates\"))` and TABLE ..., tableFields(\"Rates#rates\", currency, \"Rate\") AS Rate",
	"- `$= TableFields.lookup(\"Rates#rates\", \"EUR\", \"Rate\", {default: \"-\"})` and TableFields.rows(\"Rates#rates\")",
	"  (JavaScript needs Dataview's JavaScript settings on; {from: dv.currentFilePath} names the calling note)",
	"An address is Note#name or Note#^blockid; an array is the key of several columns. Errors start with",
	"\"Table Fields lookup:\".",
	"",
	"EXAMPLE",
	"User: \"Mark 'Draft PRD' as done and add a Priority column with Low/Medium/High.\"",
	"You: set that row's Done cell to [x]; add a Priority column whose type cell is __select and whose",
	"option cells are __Low, __Medium and __High (adding option rows if needed), with --- in the",
	"delimiter row, - in its cells of the other option rows and a value such as High in every data row.",
].join("\n");

async function renderMarkdownInto(app, md, el, component, sourcePath = "") {
	try {
		if (MarkdownRenderer && typeof MarkdownRenderer.render === "function") {
			await MarkdownRenderer.render(app, md, el, sourcePath, component);
		} else if (MarkdownRenderer && typeof MarkdownRenderer.renderMarkdown === "function") {
			await MarkdownRenderer.renderMarkdown(md, el, sourcePath, component);
		} else {
			el.setText(md);
		}
	} catch (e) {
		el.setText(md);
	}
}

class TableFieldsSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
		this.activeTab = "usage";
		this.previewComponent = null;
	}

	hide() {
		if (this.previewComponent) {
			this.previewComponent.unload();
			this.previewComponent = null;
		}
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("tf-settings");

		const tabbar = containerEl.createDiv({ cls: "tf-tabbar" });
		const body = containerEl.createDiv({ cls: "tf-tabbody" });

		const buttons = {};
		const show = (key) => {
			this.activeTab = key;
			for (const k in buttons) buttons[k].toggleClass("tf-tab-active", k === key);
			body.empty();
			if (key === "skill") this.renderSkill(body);
			else if (key === "options") this.renderOptions(body);
			else this.renderUsage(body);
		};
		const defs = [
			{ key: "usage", label: "Usage guide" },
			{ key: "skill", label: "AI skill" },
			{ key: "options", label: "Options" },
		];
		for (const d of defs) {
			const btn = tabbar.createEl("button", { text: d.label, cls: "tf-tab" });
			buttons[d.key] = btn;
			btn.onclick = () => show(d.key);
		}
		show(this.activeTab);
	}

	renderUsage(el) {
		const md = el.createDiv({ cls: "tf-usage markdown-rendered" });
		const dir = (this.plugin.manifest && this.plugin.manifest.dir) || ".obsidian/plugins/table-fields";
		const img = (file) => {
			try {
				return this.app.vault.adapter.getResourcePath(dir + "/assets/readme/" + file);
			} catch (e) {
				return "";
			}
		};
		if (this.previewComponent) this.previewComponent.unload();
		this.previewComponent = new Component();
		this.previewComponent.load();
		renderMarkdownInto(this.app, buildUsageMd(img), md, this.previewComponent);
	}

	renderOptions(el) {
		new Setting(el)
			.setName("Insert table template")
			.setDesc(
				"Vault path of a note whose text Obsidian's Insert table command inserts instead of its empty " +
				"table, for example a table with a type row and every __ row. Front matter is dropped. Empty: " +
				"Insert table works as without Table Fields. A missing note inserts Obsidian's table and says so."
			)
			.addText((text) =>
				text
					.setPlaceholder("_Templates/Table-Rows.md")
					.setValue(this.plugin.settings.insertTableTemplate || "")
					.onChange(async (value) => {
						this.plugin.settings.insertTableTemplate = value.trim();
						await this.plugin.saveSettings();
					})
			);
		new Setting(el)
			.setName("Save space using Tabs")
			.setDesc(
				"When Table Fields writes a table (checkbox, dropdown, sort, type change, mark command), " +
				"every row of that table, header and --- row included, is compressed: a left-aligned cell is " +
				"its text and one tab (|text<Tab>|), a centered one gets half its spare width as spaces before, " +
				"a right-aligned one is padded on the left and closed by the | directly (|   12.50|). The --- row " +
				"decides the alignment and holds only -, :-, :-: or -:; number columns (int, float, currency, " +
				"percentage, timespan or only numbers) under a plain --- get -:, checkbox columns :-:. Smaller files whose columns still line up " +
				"in an elastic-tabstop (Rubberband) editor. A table you edit (Obsidian's table editor pads it with spaces) gets its tabs " +
				"back when you leave it. Tables you do not edit stay as they are."
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.tabPadding).onChange(async (value) => {
					this.plugin.settings.tabPadding = value;
					await this.plugin.saveSettings();
				})
			);
		new Setting(el)
			.setName("Re-sort after editing")
			.setDesc(
				"A table sorted by the funnel or header menu keeps its sort levels in __o: cells. On: after you edit such a " +
				"table by hand (new rows, changed values), it is sorted again once the cursor leaves it. Off: use " +
				"Re-apply sort (command, header menu or funnel popup)."
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.autoResort !== false).onChange(async (value) => {
					this.plugin.settings.autoResort = value;
					await this.plugin.saveSettings();
				})
			);
		new Setting(el)
			.setName("Filter: values listed before ranges")
			.setDesc(
				"The funnel in a column header opens its filter. A number, date or timespan column with " +
				"more distinct values than this shows 3-25 ranges instead (one per cluster of values, " +
				"cut at readable values). Text and dropdown columns always list every value. 3-200, default 25."
			)
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "3";
				text.inputEl.max = "200";
				text.setValue(String(this.plugin.settings.filterMaxValues)).onChange(async (value) => {
					const n = Math.round(Number(value));
					if (!Number.isFinite(n) || n < 3 || n > 200) {
						return;
					}
					this.plugin.settings.filterMaxValues = n;
					await this.plugin.saveSettings();
				});
			});
		new Setting(el)
			.setName("Sticky header")
			.setDesc(
				"The header row of every Table Fields table stays visible while the table scrolls (Live Preview, " +
				"Reading view and Obsidian's table editor). Off: only tables with a __f: cell (frozen rows and columns) stick."
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.stickyHeader !== false).onChange(async (value) => {
					this.plugin.settings.stickyHeader = value;
					await this.plugin.saveSettings();
				})
			);
		new Setting(el)
			.setName("Sticky mode")
			.setDesc(
				"Pane: a table taller than the pane height scrolls in its own pane, header and frozen rows and columns " +
				"stay inside it. Pinned: the note scrolls as usual and the header (and frozen rows) stays at the top of " +
				"the note while the table passes. Frozen columns stick in both."
			)
			.addDropdown((dd) =>
				dd
					.addOption("pane", "Pane")
					.addOption("pinned", "Pinned")
					.setValue(this.plugin.settings.stickyMode === "pinned" ? "pinned" : "pane")
					.onChange(async (value) => {
						this.plugin.settings.stickyMode = value;
						await this.plugin.saveSettings();
					})
			);
		new Setting(el)
			.setName("Pane height")
			.setDesc("Pane mode: the largest height of a table, in % of the window height. 20-100, default 80.")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "20";
				text.inputEl.max = "100";
				text.setValue(String(this.plugin.settings.paneMaxHeight)).onChange(async (value) => {
					const n = Math.round(Number(value));
					if (!Number.isFinite(n) || n < 20 || n > 100) {
						return;
					}
					this.plugin.settings.paneMaxHeight = n;
					await this.plugin.saveSettings();
				});
			});
	}

	renderSkill(el) {
		el.createEl("p", {
			cls: "tf-skill-desc",
			text:
				"Copy this and paste it into your AI assistant (Claude, ChatGPT, etc.) so it understands " +
				"Table Fields and can read or edit your tables for you.",
		});
		const bar = el.createDiv({ cls: "tf-skill-bar" });
		const copyBtn = bar.createEl("button", { text: "Copy to clipboard", cls: "mod-cta" });
		const ta = el.createEl("textarea", { cls: "tf-skill-text" });
		ta.value = SKILL_TEXT;
		ta.readOnly = true;
		ta.spellcheck = false;
		ta.setAttr("rows", "22");
		copyBtn.onclick = () => {
			void (async () => {
				try {
					await navigator.clipboard.writeText(SKILL_TEXT);
					new Notice("Copied Table Fields AI skill to clipboard");
				} catch (e) {
					ta.select();
					new Notice("Press Ctrl/Cmd-C to copy the selected text");
				}
			})();
		};
	}
}
