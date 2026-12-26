# Handoff

State 2026-12-06 19:00, branch `type-rows` (remote `originMH`); primary key `__k:` (PK1-PK7) built, tested and run one passed, see "Primary key" under State.
Plans, decisions and verification steps live in the AI root (kept out of this repo so they do not travel upstream; drop this file before a PR):
`skills/ByteSafeEdit/plans/table-column-filters.md` (status `verifying`, run one passed) with `DECISIONS.md#table-column-filters` (CF1-CF31),
`skills/ByteSafeEdit/plans/table-sticky-rows-columns.md` (status `verifying`) with `DECISIONS.md#table-sticky-rows-columns` (SP1-SP10),
`skills/ByteSafeEdit/plans/table-lookup.md` (status `verifying`: `TableFields.lookup`/`rows` and Dataview `tableFields`/`tableRows`) with `DECISIONS.md#table-lookup` (LK1-LK19);
spec 3544564/ac6e499, P2 1c77bce (`npm test` 322 pass); run one passed 2026-12-14 05:31 by CDP probe `probes/obsidian-cdp-lookup.js` in TestVault
(8 `=`/`$=` lookups, 3 errors, a TABLE query, both views, refresh after an edit in a focused split: all as expected; scroll position after `rebuildView` not checked);
deployed 2026-12-14 05:33 from cae54c1 into 25 vaults (0 not verified; open vaults pick it up after an Obsidian restart or plugin reload);
runs two and three: the next real uses of `tableFields` in a vault (check the value, a refresh after editing the looked-up table, the console for `[table-fields]` lines);
the first real use is the join query in `_Standards` `Switzerland.md` (`#cities-by-canton`, 7 rows expected, Basel first).
PK9 (key cells compare `<a id>` anchors by the text they wrap) and LK21 (a note name that does not resolve from the calling note is resolved vault-wide)
in e8bf936 (`npm test` 325 pass); run one passed 2026-12-14 10:09 and 10:12 by CDP probes in TestVault (`Table-Fields-PK9-Probe.md`);
deployed 2026-12-14 10:15 from e8bf936 into 25 vaults (0 not verified);
runs two and three: the next real lookups by an anchored key cell, and the next lookup without `{from}` while a file outside the vault is active.
Colored highlights (`==🟠 text==`, Obsidian 1.15 `mark[data-highlight]`, styled only under `.markdown-rendered`) in Live Preview cells:
the widget's Markdown cells get the class `markdown-rendered` (`renderCellMarkdown`) in b469f80 (markdown-cells and large-table tests 11 pass);
run one passed 2026-12-20 by the user in TestVault (`Table-Fields-Highlight-Probe.md`: orange, red, blue, default as in Reading view);
deployed 2026-12-20 21:14 from b469f80 into 25 vaults (0 not verified);
runs two and three: the next real notes with colored highlights in a Table Fields table (also check that links, tags and code in cells look as before).
Column alignment in Live Preview (user 2026-12-26: "does not honor column alignments"): 
header and data cells carry the `align` attribute of their `---` cell (`columnAligns`, `alignWidgetCell`), part of the render key; 
an explicit marker wins over the alignment of the column's type, a plain `---` leaves it to the type; 
run one passed 2026-12-26 over the DevTools port on copies (Inference chapter 06 and a table with every form, both views; `npm test` 340 pass); 
in 58a3330, deployed 2026-12-26 13:28 (see below), user ok in chat; 
runs two and three: the next real notes with aligned columns; 
seen there, older and unchanged: under a plain `---` Reading view shows typed number and checkbox cells on the left, Live Preview right and centered. 
Row line numbers in the gutter (user 2026-12-21: "change the rendering of a table to also show the line number in the left gutter"; 
choices: the real line-number gutter, Live Preview only): `lineNumberWidgetMarker` gives each widget a `TableLinesMarker` 
whose labels `gutterLineLabels` places at each row's first cell (config and filtered rows skipped, rows under the sticky header or outside the pane hidden), 
`BlankLineNumber` on the table's first line through `lineNumberMarkers` stops the header number showing twice, a `ResizeObserver` places the labels again; 
v2 (user's choice B, same day): Obsidian's own table editor gets the same numbers for every Markdown table, plain tables included
(in Live Preview Obsidian draws every plain table with it, so plain tables are numbered always, Table Fields tables while the cursor is in them):
the marker also takes any block widget whose first line `startsTable`, rows map by `nativeLineNumbers` (header, then every line after `---`),
the field `nativeTableBlanks` holds the first lines of the `.cm-table-widget`s each measure finds (`setNativeTableStarts`, dispatched after the measure);
in 6627359, deployed 2026-12-21 15:14 into 52 config folders of 26 vaults (0 not verified; open vaults pick it up after a plugin reload); `test/gutter-lines.test.js` and the Live Preview tests 57 pass; 
run one passed 2026-12-21 14:54 by CDP probe `obsidian-cdp-gutter-lines.js` (AI root probes) on `Table-Fields-Samples.md` and `TestVault/Probe/Gutter-Lines-Plain.md`: 
16 tables (12 widgets, the cursor in a Table Fields table, 2 plain tables, one without outer pipes), 0 wrong or missing labels, at most 1.2 px off the row's first text line, 0 doubled numbers, 
the 400-row pane scrolled to 600 px numbered 121 on, a callout's and a code block's lines keep their own numbers; 
runs two and three: the next real notes with tables and line numbers on (wrapped rows, a filtered table, a scrolled pane, typing in Obsidian's table editor).
Correction 2026-12-21 (user found it in GraphTheory): every deploy since about 2026-12-03 reached only `<vault>/.obsidian`,
but desktop Obsidian runs 15 vaults from `.obsidian.desktop` (`"configDir"` in `%APPDATA%/obsidian/snapshots/<vault id>.snapshot`),
so the "deployed into N vaults, 0 not verified" lines above were true only for `.obsidian`; those vaults ran a version of 2026-11-26 to 2026-12-03 or none.
`Deploy-TableFields.ps1` now deploys and verifies every config folder a vault has (`.obsidian`, `.obsidian.desktop`, `.obsidian.ios`);
redeployed 2026-12-21 15:14 from 6627359: 52 config folders of 26 vaults, 0 not verified; every folder a snapshot names as used is current and enabled.
Metadata table and tab padding (2026-12-25, 659e0f4): the leave handler marked a table only for changes inside its data table, 
so the metadata table above stayed space-padded; it now counts both, and waits while the cursor or focus is in either (`test/tab-padding-leave.test.js`, `npm test` 337 pass). 
Deployed 2026-12-25 from 66f6f8e into 54 config folders of 27 vaults, the new tutorial vault Inference included (0 not verified); not probed in Obsidian (it ran with another vault), so run one is the next edit in a metadata table; TestVault's plugin folder is a junction to this repo. 
Centered checkbox columns (2026-12-26, TT19 in the AI root `skills/ByteSafeEdit/plans/DECISIONS.md#decision-table-tabs`, a103bf9): `impliedAlign` gives a checkbox column under a plain `---` the cell `:-:`, 
as a number column gets `-:`; an explicit alignment stays (`npm test` 338 pass, byte-equal to `bse md-pad-tables --tabs`). 
Not probed by machine; probe note `TestVault/Table-Fields-Checkbox-Align-Probe.md` (TestVault runs it through its junction after a plugin reload); 
deployed 2026-12-26 13:28 from 58a3330 into 54 config folders of 27 vaults (0 not verified) and by hand into 3 the script does not reach 
(`_heuerm` `.obsidian.desktop` and `.obsidian.ios`, `Obsidian.SpocWeb/journals` `.obsidian.ios`); open vaults pick it up after an Obsidian restart or plugin reload; 
`bse` with TT19 is deployed since 2026-12-26 13:05, which `md-mirror --keep-ticks` needs before the vaults get this version. 
built without a plan: `DECISIONS.md#combo-column` (CB1-CB4), `#table-insert-template` (IT1-IT23), `#json-column` (JS1-JS9), `#primary-key` (PK1-PK9).
Another session works in this repo at the same time (tab padding, 7e9ded9): commit only your own hunks.
In the AI root another session left uncommitted edits (`DECISIONS.md` row FF61, `plans/md-style.md`, `CellHygieneListTests.cs`, `state/mcp-discover-verdicts.json`): never commit them with your work.
Obsidian was started again 2026-12-06 18:52 with `--remote-debugging-port=9222` (TestVault open), so the CDP probes connect until it is restarted.

## Intent (user's words)

- "the table jumps down on ticking, it does not stay at the same line with large tables"
- "I want filters similar to excel table column filters and I want these filter-settings persisted in the leading meta-rows,
  so on the next re-open they are applied again"; above 25 distinct values in a numeric or date/time column
  "divide the full range into 3-25 ranges. Try to make each mode a range, when the distribution is multi-modal."
- v2: "use shorter names and put each into its own row" (`__h:` / `__s:`, one token per cell).
- v3: "instead of '..' use > and reverse the order with the larger leading" (`__s:5>2`, open `__s:>-2`, `__h:-5>`).
- v4: "instead of Button Clear I'd rather have a Button Invert Selection"; sort buttons Asc and Desc;
  "Use a stable Sort algorithm so i can sort by multiple columns from lowest to highest prio".
- Sticky panes: "I want sticky rows (at least the Heading) and sticky columns for tables in Live-Preview and Reading View".
- v5 (2026-12-06): "make sure that the Table-fields-plugin supports building multi-sort like Excel by pressing Shift and / or Ctrl during sorting";
  "do the same as excel does"; store: keyed cell `__o:` (alternatives discussed, user picked B).
- v6 (2026-12-06): "add a command to re-apply sorting (and filtering if necessary) after manually editing the table (adding new rows etc.)".
- v7 (2026-12-06): "add a __json type to the plugin and let it validate the syntax. is there a way to skip the quotes around strings?";
  user choices: always relaxed (YAML flow style), wavy underline for invalid, syntax colours for valid (JS1-JS4).
- v8 (2026-12-06): "add an __object and a __list Type as specializations of __json; Both can omit the Brackets {} or [] respectively
  __list optionally specifies the Separator and type e.g. __list;float or __list,int";
  user choices: scalar item types with select as multi-select, untyped items are json values, items as typed and coloured,
  any non-letter separator (JS5-JS9).
- v9 (2026-12-06): "add another keyed Metdata row: __k: or __key: marking the primary Key Columns and their order, starting with __k:1
  add automatic validation on uniqueness when leaving the table. Update the documentation and add a reasoning why using the :
  makes it more readable without costing much size, because the tabs cut it in any other row";
  user choices: notice on leaving plus red marks, empty is an ordinary value, typed comparison case-sensitive, typing plus header menu (PK1-PK5).

## State

- Sticky panes built and probed: spec 16dac4e, P1 01e8c7c, P2-P6 9bd73c3; `npm test` 218 tests, 0 failed, none pending.
  Settled: both modes by setting `stickyMode` (pane default, pinned; SP4, SP7), the keyed cell `__f:<rows>` in the last frozen column (SP5),
  at least one frozen column (SP8), header menu in both views plus a data cell menu in Live Preview (SP9),
  pinned by `translateY` of the real cells, not a copy (SP10), Obsidian's table editor sticky too (SP6).
  Not to re-derive: `config.freeze` is non-enumerable (render key unchanged, a freeze change re-styles); the generated rules start with
  `body table.tf-sticky` to outrank Obsidian's `position: relative` on table editor cells; Reading view tables are re-registered by a `ResizeObserver`
  because they are post-processed before they are attached.

- Scroll jump on ticking: fixed in 66dbd45 (`adoptableWrap`, `estimatedHeight`); runs one and two passed, run three is the next real use.
- Column filters built and probed: P1 7a67647, P2 dd30283, P3 bc10c19, P4 e0316d4, P5 d93b4db, P6 9974fc4, b652162 (range fixer only on screen),
  v4 2b1c67a (sort row on top, Invert instead of Clear; CF26-CF29). `npm test`: 202 tests, 0 failed, none pending.
- Decisions a fresh session must not re-derive:
  `col.hide` / `col.show` are non-enumerable (CF23: older tests compare whole column objects);
  Reading view writes through `vault.process` (`noteEditor`, CF24: Obsidian 1.15.1 neither saves nor renders an editor change made in Reading view);
  the reversed-range fixer runs only in an editor on screen (CF25);
  a sort button sorts at once and closes the popup (CF26); Invert swaps on/off of the lines matching the search, mixed stays (CF27);
  multi-column sort = sort one column after the other, lowest priority first, stable (CF28).
- Test note `<obsidian-root>/TestVault/Table-Fields-Samples.md` (TestVault is a local git repo without remote, last commit fd7090a):
  section 6 is a 400-row table, section 7 "Filters" expects 4 of 8 rows and holds a reversed `__h:2>5` that must turn into `__h:5>2` in Live Preview,
  section 8 "Frozen panes" is a 15-column table with `__f:2` in Name.
  The plugin folder is linked into that vault as a junction; reload it with `app.plugins.disablePlugin("table-fields")` / `enablePlugin`.
- Deployed 2026-11-29 (commit 55d5d9b) as a copy into 23 vaults, enabled, with TestVault's settings; the LPA work vaults (Commerzbank, Statics.LpaOL) are excluded.
  Redeploy after a change: `Deploy-TableFields.ps1` in the AI root `skills/ByteSafeEdit/plans/probes/` (keeps each vault's data.json; refuses linked folders).
- Machine checks of the UI: CDP probe helper and examples in the AI root, `skills/ByteSafeEdit/plans/probes/` (ReadMe there).

- Combo column (`__combo`, 2026-12-04, decisions CB1-CB4 in the AI root `skills/ByteSafeEdit/plans/DECISIONS.md#combo-column`):
  `comboChoices`, `openComboPopup`, `renderComboCell`, both cell renderers, `.tf-combo*` styles; the filter popup search matches every word.
  `npm test` 241 passed. Run one passed 2026-12-06 by CDP probe `obsidian-cdp-combo.js` (AI root probes, `-Clicks 13`,
  note `TestVault/Table-Fields-Combo-Probe.md`, the table of sample section 9): 13 of 13 steps, real clicks open the cells.
  Live Preview: list order (CB1), `ber ma` keeps Berta Mahler and Max Berger, arrows, Enter, Shift+Enter, Escape, a click on an item,
  Enter on a new value, a click outside; Reading view: Enter, Shift+Enter, Escape, a click on an item. Only the target cells changed.
  Insert table (`obsidian-cdp-insert-table.js`) inserts `_Templates/Table-Rows.md` with Combo, Json, Object and List columns, all rendered.
- Multi-sort and re-apply sort (2026-12-06, decisions CF30, CF31 in the AI root `skills/ByteSafeEdit/plans/DECISIONS.md#table-column-filters`):
  plain click = sort by one column, Shift/Ctrl/Cmd-click = next "Then by" level; levels stored as `__o:<level>[d]` keyed cells
  (non-enumerable `config.sort`, placed by `withKeyedCells` like `__f:`), header marks ↑1 ↓2; every sort now writes `__o:` cells.
  Re-apply: command `reapply-sort` (whole note), header menus, popup button, and `resortOnLeavePlugin` (setting `autoResort`, default on).
  `npm test` 252 passed; the Reading view test fakes now share `test/fake-reading-table.js` (the 4 `enhanceTables error` log lines are gone).
  Run one passed 2026-12-06 by CDP probe (`obsidian-cdp-multisort.js` in the AI root probes, note `TestVault/Table-Fields-MultiSort-Probe.md`):
  plain, Shift- and Ctrl-click (real clicks), `__o:` row, header marks ↑1 ↓2, auto re-sort of a typed row, one undo reverts it and stays
  (undo/redo never re-sort, fixed during run one), header menu item, popup Re-apply in both views, the command in Reading view with its notice.
  Redeployed 2026-12-06 11:53 into 24 vaults, 0 not verified.

- Json column (2026-12-06, decisions JS1-JS4 in the AI root `skills/ByteSafeEdit/plans/DECISIONS.md#json-column`):
  `checkJsonCell` (Obsidian's `parseYaml`, strict JSON or error), `jsonCellTokens`, `renderJsonCell` in both renderers
  (Reading view passes the source cell), `.tf-json*` styles, column menu, help and AI texts, README, templates.
  Object and list columns (v8, JS5-JS9): `listSpecOf` (type name `list<sep><item>`, kept as `col.list` on list columns only),
  `checkObjectCell`, `splitListItems`, `checkListCell`, `renderListCell`, `renderJsonTypeCell`.
  `npm test` 277 passed (tests use a fake parser; the real YAML behaviour is only checked in Obsidian).
  Run one passed 2026-12-06 by CDP probe `obsidian-cdp-json.js` (AI root probes, note `TestVault/Table-Fields-Json-Probe.md`):
  26 of 26 cases in Live Preview and Reading view, equal tooltips in both. Found and fixed in run one: Obsidian 1.15.1 bundles the
  `yaml` library, not js-yaml: its message ends "at line 1, column N:" and the column is `linePos[0].col` (1-based).
  Redeployed 2026-12-06 13:52 into 24 vaults with both templates (0 not verified, 0 kept); TestVault's template copies updated by hand.
  Obsidian must run with `--remote-debugging-port=9222` for the probes.

- Primary key (2026-12-06, decisions PK1-PK7 in the AI root `skills/ByteSafeEdit/plans/DECISIONS.md#primary-key`):
  `KEYED_CELL_RE` (`k`, `key`), `configOf` -> non-enumerable `config.key`, `withKeyCells`/`linesWithKey`, `keyValueOf`, `duplicateKeys`,
  `duplicateKeysNotice`, `markKeyCells`, `showKeyMarks`, `addKeyItems`, `applyWidgetKeyMarks`, lazy `data.dups` in `widgetOf`,
  `keyCheckOnLeavePlugin` (registered after `resortOnLeavePlugin`), `.tf-key-mark`/`.tf-key-dup`, help and AI texts, README section
  "Primary key columns are checked for unique rows" with "Why keyed cells have a colon".
  PK6 fixed on the way: `withFilterRows` treats rows with sort or key cells beside filter cells as filter rows.
  `npm test` 289 passed (`test/primary-key.test.js`, 12 tests).
  Run one passed 2026-12-06 18:54 by CDP probe `obsidian-cdp-primary-key.js` (AI root probes, `-Clicks 2`, note `TestVault/Table-Fields-Key-Probe.md`):
  6 of 6 steps: Live Preview marks 🔑1 🔑2 and 4 marked cells, hand edit plus leave gives the notice
  "2 duplicate keys (Code, Date)" with rows 1, 4 and 2, 3, unique keys give no notice and no marks, LP header menu
  "Primary key: add as column 3" (real click), Reading view marks of a 3-column duplicate, RV menu "Remove primary key" (real click) removes the row.
  README tables of the new section not padded with `bse md-pad-tables --tabs` (precedent above: it would re-pad the older README tables).
  Redeployed 2026-12-06 19:01 from `016528e` into 24 vaults (0 not verified, 0 kept); TestVault has it through its junction.

## Next

0c. (50%) Primary key runs two and three: the next two real uses (a `__k:` table edited by hand and left, a key set from the header menu),
   recorded here with date and result; any error restarts at run one.

0b. (50%) Json, object and list runs two and three: the next two real uses (a typed list or an object column in a note),
   recorded here with date and result; any error restarts at run one.

0a. (50%) Multi-sort and re-apply sort runs two and three: the next two real uses (a Shift-click sort, a row added and the table left),
   recorded here with date and result; any error restarts at run one.

0. (50%) Combo column runs two and three: the next two real uses (a `__combo` column in a note, a value picked and a new one typed),
   recorded here with date and result; run one passed 2026-12-06.

1. (100%) The user's run one of the sticky panes in TestVault: plan table-sticky-rows-columns "Verification" steps 1-6,
   sample sections 6 and 8, Live Preview, Reading view and Obsidian's table editor, in both sticky modes (Settings, Options tab).
   Every reported error is the user's call (Fix / Ignore now / Ignore forever); a fix restarts at run one.
2. (50%) Filters runs two and three: the next two real uses, recorded in the filter plan with date and result; then consolidate the plan (plan-handover-detail "After implementation").
3. (25%) Open observation of the filters, not raised in their run one: Due (modes in March and October) gets ranges on day starts
   inside its modes (2026-03-13, 2026-03-20) and month starts elsewhere; plan step 4 expects month starts.
   If the user wants month starts: force the month level in `cutLevels` for date columns spanning more than about two months.
4. (25%) Sticky panes runs two and three after its run one, recorded in its plan.
