"use strict";

/*
 * A fake rendered Reading view <table> for enhanceTables tests: `rows` are its tbody <tr> fakes,
 * it has no header cells ("thead th" finds none; they are not under test), and it carries just
 * enough DOM (dataset, classList, style, an ownerDocument with a ResizeObserver and a
 * requestAnimationFrame that never fires) for the sticky pane registration (stickTable) to run.
 * classes: the classes added to or toggled on the table.
 */

function fakeDocument() {
	return {
		createElement: () => ({}),
		head: { appendChild: () => {} },
		addEventListener: () => {},
		defaultView: {
			ResizeObserver: class {
				observe() {}
			},
			requestAnimationFrame: () => 1,
		},
	};
}

function fakeReadingTable(rows) {
	const classes = new Set();
	const table = {
		classes,
		classList: {
			add: (c) => classes.add(c),
			toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
			contains: (c) => classes.has(c),
		},
		dataset: {},
		style: { setProperty: () => {}, removeProperty: () => {} },
		ownerDocument: fakeDocument(),
		querySelectorAll: (sel) => (sel === "tbody tr" ? rows : []),
	};
	return table;
}

// The `this` of enhanceTables in a test: enhanceCell as given, the other plugin methods it calls as no-ops.
function fakeReadingPlugin(enhanceCell = () => {}) {
	return { enhanceCell, keepTickedRow: () => {} };
}

module.exports = { fakeReadingTable, fakeReadingPlugin };
