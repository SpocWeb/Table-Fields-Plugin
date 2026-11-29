# Handoff

State 2026-11-29, branch `type-rows`.
The full plan, its decisions (CF1-CF22) and the verification steps live outside this repo,
in the AI root: `skills/ByteSafeEdit/plans/table-column-filters.md` and `DECISIONS.md#table-column-filters` beside it
(kept there so they do not travel upstream with a pull request; drop this file before a PR).

## Intent (user's words)

- "the table jumps down on ticking, it does not stay at the same line with large tables"
- "I want filters similar to excel table column filters and I want these filter-settings persisted in the leading meta-rows,
  so on the next re-open they are applied again"; "derive the filter lines by grouping the existing entries";
  above 25 distinct values (configurable) in a numeric or date/time column "identify intervals of similar count
  and divide the full range into 3-25 ranges. Try to make each mode a range, when the distribution is multi-modal."
- v2: "use shorter names and put each into its own row": `__h:` / `__s:`, one token per cell.
- v3: "instead of '..' use > and reverse the order with the larger leading": `__s:5>2`, open `__s:>-2`, `__h:-5>`.

## Done

- Scroll jump on ticking (Live Preview), two attempts:
  1. bb8d7fc: `updateDOM` patches changed cells in place. Failed run one (user: ticking row 300 scrolled to about row 60):
     a CDP probe showed Obsidian 1.15.1 builds the changed table with `toDOM` and never offers the old DOM to `updateDOM`.
  2. 66dbd45: `toDOM` takes over the old DOM of the same table (`adoptableWrap`), `destroy` cleans up deferred,
     `estimatedHeight` returns the measured height (without it the view still shifted 5600 px).
     Run one by probe (3 ticks, `scrollTop` unchanged); run two: the user's ticks 2026-11-29 ("now it worked").
     Run three: the next real use.
- Filter spec 693d6fd: stubs in `main.js` (section "column filters") and 37 pending tests
  (`test/filter-rows.test.js` P1, `test/filter-ranges.test.js` P2, `test/filter-popup.test.js` P3), red against the stubs.
- Test note: `<obsidian-root>/TestVault/Table-Fields-Samples.md`; the plugin folder is linked into that vault as a junction.

## Next

1. The user listens to the plan (recording in the listen tray, v3 plus small later edits; re-render only if asked).
2. Build P1-P7 as the plan says; remove a part's `pending` marker only, never edit a test.
   Reading view: keep the ticked row in place (it lands about 95 px lower today), part of P5.
3. Check P4/P5 with the CDP probe before the user's run: start Obsidian with `--remote-debugging-port=9222`,
   evaluate JavaScript in the note's window (PowerShell `ClientWebSocket`, `Page.bringToFront` first), click with `Input.dispatchMouseEvent`.
4. After the filters passed run one: sticky rows and columns (Excel-like frozen panes, Live Preview and Reading view),
   plan `skills/ByteSafeEdit/plans/table-sticky-rows-columns.md` in the AI root (status parked; decisions SP1, SP2).
   It starts with three open decisions (SP-A to SP-C) and a CDP probe (P0); the Live Preview wrapper's `overflow-x: auto`
   is why a plain CSS sticky header does not work today.
