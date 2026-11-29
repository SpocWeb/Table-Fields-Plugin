# Handoff

State 2026-11-29, branch `type-rows`, last code commit 2b1c67a.
Plan, decisions and verification steps live in the AI root (kept out of this repo so they do not travel upstream; drop this file before a PR):
`skills/ByteSafeEdit/plans/table-column-filters.md` (status `verifying`) and `DECISIONS.md#table-column-filters` beside it (CF1-CF29).

## Intent (user's words)

- "the table jumps down on ticking, it does not stay at the same line with large tables"
- "I want filters similar to excel table column filters and I want these filter-settings persisted in the leading meta-rows,
  so on the next re-open they are applied again"; above 25 distinct values in a numeric or date/time column
  "divide the full range into 3-25 ranges. Try to make each mode a range, when the distribution is multi-modal."
- v2: "use shorter names and put each into its own row" (`__h:` / `__s:`, one token per cell).
- v3: "instead of '..' use > and reverse the order with the larger leading" (`__s:5>2`, open `__s:>-2`, `__h:-5>`).
- v4: "instead of Button Clear I'd rather have a Button Invert Selection"; sort buttons Asc and Desc;
  "Use a stable Sort algorithm so i can sort by multiple columns from lowest to highest prio".

## State

- Scroll jump on ticking: fixed in 66dbd45 (`adoptableWrap`, `estimatedHeight`); runs one and two passed, run three is the next real use.
- Column filters built and probed: P1 7a67647, P2 dd30283, P3 bc10c19, P4 e0316d4, P5 d93b4db, P6 9974fc4, b652162 (range fixer only on screen),
  v4 2b1c67a (sort row on top, Invert instead of Clear; CF26-CF29). `npm test`: 202 tests, 0 failed, none pending.
- Decisions a fresh session must not re-derive:
  `col.hide` / `col.show` are non-enumerable (CF23: older tests compare whole column objects);
  Reading view writes through `vault.process` (`noteEditor`, CF24: Obsidian 1.15.1 neither saves nor renders an editor change made in Reading view);
  the reversed-range fixer runs only in an editor on screen (CF25);
  a sort button sorts at once and closes the popup (CF26); Invert swaps on/off of the lines matching the search, mixed stays (CF27);
  multi-column sort = sort one column after the other, lowest priority first, stable (CF28).
- The plan body still describes Clear in P4; the change is recorded in CF26-CF29 only, so the plan needs no new listening.
- Test note `<obsidian-root>/TestVault/Table-Fields-Samples.md` (TestVault is a local git repo without remote, last commit b30d350):
  section 6 is a 400-row table, section 7 "Filters" expects 4 of 8 rows and holds a reversed `__h:2>5` that must turn into `__h:5>2` in Live Preview.
  The plugin folder is linked into that vault as a junction; reload it with `app.plugins.disablePlugin("table-fields")` / `enablePlugin`.
- Machine checks of the UI: CDP probe helper and examples in the AI root, `skills/ByteSafeEdit/plans/probes/` (ReadMe there).

## Next

1. (100%) The user's run one in TestVault: plan "Verification" steps 1-6, section 7 of the sample note,
   Invert in a popup, and a two-column sort (Hours, then Owner) in Live Preview and Reading view.
   Every reported error is the user's call (Fix / Ignore now / Ignore forever); a fix restarts at run one.
2. (50%) Open observation for the user to judge during run one: Due (modes in March and October) gets ranges on day starts
   inside its modes (2026-03-13, 2026-03-20) and month starts elsewhere; plan step 4 expects month starts.
   If the user wants month starts: force the month level in `cutLevels` for date columns spanning more than about two months.
3. (25%) Runs two and three: the next two real uses, recorded in the plan with date and result; then consolidate the plan (plan-handover-detail "After implementation").
4. (25%) After the filters passed run one: sticky rows and columns (Excel-like frozen panes, Live Preview and Reading view),
   plan `skills/ByteSafeEdit/plans/table-sticky-rows-columns.md` in the AI root (status parked; decisions SP1, SP2).
   It starts with three open decisions (SP-A to SP-C) and a CDP probe (P0); the Live Preview wrapper's `overflow-x: auto`
   is why a plain CSS sticky header does not work today.
