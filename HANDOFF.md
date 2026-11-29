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
- Filter spec 693d6fd: stubs in `main.js` (section "column filters") and 37 tests
  (`test/filter-rows.test.js` P1, `test/filter-ranges.test.js` P2, `test/filter-popup.test.js` P3).
- Plan listened 2026-11-29 (cb8aaeee). Column filters built, one commit per part:
  P1 7a67647, P2 dd30283, P3 bc10c19, P4 e0316d4, P5 d93b4db, P6 9974fc4, fixer on screen only b652162.
  `npm test`: 199 tests, 0 failed, none pending; only the three pending markers changed in `test/`.
  New decisions CF23-CF25 in the plan's DECISIONS.md: non-enumerable `col.hide` / `col.show`
  (three older metadata tests compare whole column objects), Reading view writes through `vault.process`
  (Obsidian 1.15.1 neither saves nor renders an editor change made in Reading view), range fixer only in an editor on screen.
- P4/P5 checked by CDP probe (details in the commit messages). The 95 px Reading view shift did not reproduce
  once Reading view writes through `vault.process`; `keepTickedRow` stays as a guard.
- Probe notes: Obsidian behind other windows reports `visibilityState` hidden and pauses animation frames;
  `require("@electron/remote").getCurrentWindow().webContents.setBackgroundThrottling(false)` makes them run without raising the window
  (set back to true afterwards). Helper: PowerShell `ClientWebSocket` script, `Page.bringToFront`, `Runtime.evaluate`, `Input.dispatchMouseEvent`.
- Test note: `<obsidian-root>/TestVault/Table-Fields-Samples.md` (local git repo, no remote); the plugin folder is linked into that vault as a junction.
  Section 7 "Filters" added (TestVault b30d350): expected 4 of 8 rows, its `__h:2>5` turns into `__h:5>2` in Live Preview.

- Intent v4 (user 2026-11-29: "instead of Button Clear I'd rather have a Button Invert Selection", sort buttons Asc and Desc,
  "Use a stable Sort algorithm so i can sort by multiple columns from lowest to highest prio"): 2b1c67a, decisions CF26-CF29.
  Probed over CDP in both views; 202 tests. The plan body still says Clear (P4); it was not edited, so it needs no new listening;
  the decisions record the change.

## Next

1. The user's run one in TestVault: plan "Verification" steps 1-6, plus section 7 of the sample note,
   plus intent v4: Invert in a popup, and a two-column sort (Hours, then Owner) in both views.
2. Runs two and three: the next two real uses, recorded in the plan with date and result.
3. Open observation: Due (two modes, March and October) gets ranges on day starts inside its modes
   (2026-03-13, 2026-03-20), month starts elsewhere; the plan's run-one step 4 expects month starts.
4. After the filters passed run one: sticky rows and columns (Excel-like frozen panes, Live Preview and Reading view),
   plan `skills/ByteSafeEdit/plans/table-sticky-rows-columns.md` in the AI root (status parked; decisions SP1, SP2).
   It starts with three open decisions (SP-A to SP-C) and a CDP probe (P0); the Live Preview wrapper's `overflow-x: auto`
   is why a plain CSS sticky header does not work today.
