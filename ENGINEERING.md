# Table Fields — Engineering

> How typed, interactive columns are layered onto a plain Markdown pipe table without ever leaving
> plain Markdown. Single-file plugin (`main.js`), plain JS, no build step.

**English** · [中文](ENGINEERING.zh-CN.md) — [‹ User README](README.md)

## Architecture

```mermaid
flowchart TD
    MD["📄 Markdown note<br/>(source of truth)<br/>pipe table + &lt;!-- table-fields --&gt; config comment"]

    MD --> PARSE["Parse layer<br/>findSmartTables · parseConfigBlock<br/>getCellRanges"]

    PARSE --> RV["Reading view<br/>registerMarkdownPostProcessor<br/>→ enhanceTables()"]
    PARSE --> LP["Live Preview<br/>CM6 StateField (smartTableField)<br/>→ buildSmartTableDecorations()"]
    PARSE --> SM["Source mode<br/>editorLivePreviewField guard<br/>→ no-op, raw Markdown"]

    RV --> CELLS["Interactive / formatted cells<br/>checkbox · select · combo · date · currency · percentage"]
    LP --> WIDGET["SmartTableWidget (block Decoration.replace)<br/>renders its own &lt;table&gt;"]
    WIDGET --> CELLS
    WIDGET --> MENU["Right-click header<br/>showColumnMenu() → Obsidian Menu"]

    CELLS -->|"toggle / pick"| WB["Write-back<br/>editor.setLine · vault.process · view.dispatch"]
    MENU -->|"set type"| WCFG["Rewrite config comment<br/>serializeConfig()"]

    WB --> MD
    WCFG --> MD

    LP -. "cursor enters table range" .-> RAW["Yield to source<br/>(decoration skipped)"]
```

The Markdown note is the **single source of truth**. Nothing is stored outside it — configuration
lives in an HTML comment above each table, and every edit is written straight back into the
pipe table. Three render surfaces read the same source; only Live Preview replaces the rendering.

## How the features work

### Config as an adjacent HTML comment
Each smart table is declared by a `<!-- table-fields id="…" v="1" cols: … -->` comment above the
pipe table, separated from it by one empty line (Obsidian does not render a table that directly
follows the comment; the mark-table command inserts that line). `findSmartTables()` scans the doc for these, pairs each with the table below
it (skipping blank lines), and records the comment's line span, the header line, and the last data
row. `parseConfigBlock()` turns the comment body into `{ id, version, cols[] }`. A table with **no**
comment is never touched.

### Reading view — markdown post-processor
`registerMarkdownPostProcessor` fires per rendered block. `enhanceTables()` calls
`ctx.getSectionInfo(el)` to recover the table's **source line range**, matches the config, then
rewrites each `<td>` into a control (`enhanceCell`). This is the low-risk path and works in both
Reading view and inactive Live Preview blocks.

### Live Preview — CodeMirror 6 state field
Obsidian renders Live Preview tables with its own CM6 extension, so a post-processor can't reach
them. Instead, `smartTableField` (a `StateField`) computes a `DecorationSet`:

- For each table whose source range the cursor is **outside**, it adds a **block**
  `Decoration.replace({ widget, block: true })` spanning the table lines only (header to last row),
  rendering a `SmartTableWidget` (our own interactive `<table>`). The config comment above stays
  visible and editable.
- When the selection intersects a table's range, that table is **skipped** → Obsidian shows raw
  source so the user can edit it directly. This is the deliberate "controls when idle, source when
  editing" behavior.
- `editorLivePreviewField` gates the whole thing off in Source mode.

Block-spanning replacements must come from a `StateField` (a view plugin throws on line-break
replacement), which is why this is a field, not a view plugin.

### Write-back to the exact source range
Cell offsets are computed by `getCellRanges()` (character ranges between pipes). Editing a control
replaces exactly that range:

- Live Preview widget → `view.dispatch({ changes: { from, to, insert } })` (`dispatchCell`).
- Reading view → the active `MarkdownView` editor's `setLine`, or `vault.process` as a fallback.

Values are stored canonically (`[x]`/`[ ]`, ISO dates, plain numbers, `NN%`); formatting is
display-only.

### Right-click column typing
`SmartTableWidget.showColumnMenu()` opens an Obsidian `Menu` on header right-click. Choosing a type
rebuilds the config object and writes it back with `serializeConfig()` over the comment's source
range — no settings UI, no sidebar.

### The "mark table" command
`markTableAsSmart()` finds the table around the cursor, infers each column's type from a sample row
(`inferType`: checkbox / date / percentage / currency / text), and inserts a ready-made config
comment.

## Key modules (all in `main.js`)

| Symbol | Responsibility |
| --- | --- |
| `parseConfigBlock` / `serializeConfig` | Parse ⇄ serialize the `<!-- table-fields … -->` comment |
| `findConfigForTable` / `findSmartTables` | Locate config for a table (reading view / whole-doc scan) |
| `findMetaTableAbove` / `resolveTable` / `mergeMeta` | Read the metadata table above a table (`Column`, `Type`, `Options`, `Unit`, `Scale`, `Description`) and merge it by column name with the `__` rows (rows win); the table below is smart even without a type row |
| `parseMarkedRows` / `configOf` | `__` type, option and keyed rows (`__unit:`, `__scale:`, filter cells `__h:` / `__s:`, read also under a config comment and after a positional type section) |
| `columnKind` / `kindValue` / `tokenMatches` / `cellVisible` / `visibleDataRows` | Column filters: the range kind of a column, a token against a value (`upper>lower` ranges, `-` blank), which data rows show; `col.hide` / `col.show` are non-enumerable (CF23) |
| `fixedFilterRows` / `filterRangeFixPlugin` | A range written smaller bound first is rewritten larger first once the table is drawn (own undo step, `TF_PAD`) |
| `filterLines` / `findRangeCuts` | Popup lines: distinct values, or 3-25 ranges above `filterMaxValues` (kernel density modes, valley cuts, quantile splits, readable rounding by kind) |
| `lineState` / `filterAfterOk` / `withFilterRows` / `invertStates` | Popup ticks (on, off, mixed), the tokens after OK, the rewrite of the shared filter rows, Invert (matching lines, mixed stays) |
| `linesSorted` / `sortTableRows` | The table body sorted by one column or a key list, config and filter rows on top, a stable sort (several columns: lowest priority first) |
| `linesSortedBy` / `nextSortKeys` / `withSortCells` | The popup's sort buttons and the header menu: a plain click sorts by one column, Shift/Ctrl adds a "Then by" level; the levels are written as `__o:<level>[d]` keyed cells (read by `configOf` into the non-enumerable `config.sort`) and shown by `showSortMarks` |
| `checkJsonCell` / `jsonCellTokens` / `renderJsonCell` | `__json` cells: parsed as YAML flow style by Obsidian's `parseYaml` (quotes optional), coloured by a tokenizer on the text (`.tf-json-<kind>`), `.tf-json-invalid` with the parser's message as tooltip; Reading view passes the source cell, since Markdown rendering eats `\"` |
| `listSpecOf` / `checkObjectCell` / `splitListItems` / `checkListCell` / `renderListCell` | `__object` (braces optional) and `__list<sep><item type>` (brackets optional): the list spec is `col.list` on list columns only; items split outside quotes and brackets, each checked by its item type (select: an option) or as a json value, an invalid item underlined alone |
| `linesResorted` / `resortTables` / `resortOnLeavePlugin` | Re-apply sort: the body sorted again by `config.sort` (command `reapply-sort` = `resortNote`, header menus, popup button), and automatically once the cursor and focus leave a table edited by hand (setting `autoResort`, same dirty tracking as `tabPadOnLeavePlugin`) |
| `addFunnel` / `openFilterPopup` / `showFilterCount` | The funnel, popup and `n of m rows` line, shared by Live Preview (`openLiveFilter`, `applyWidgetFilters`) and Reading view (`openReadingFilter`, `writeReadingFilter`) |
| `withFreeze` / `withFreezeCell` / `linesWithFreeze` / `addFreezeItems` | Frozen panes: `config.freeze` = `{ cols, rows }` from the keyed cell `__f:<rows>` (non-enumerable, not in the render key), its rewrite and the header / data cell menu items |
| `freezeOffsets` / `frozenBodyCount` / `stickyRules` | The left of each frozen column, the top of each frozen row, and the generated CSS rules of one table (`data-tf-pane`) in `style#tf-sticky-rules` |
| `stickTable` / `measureSticky` / `updatePins` / `stickNativeTables` / `nativePanesPlugin` | Sticky panes in the DOM: pane mode (the widget wrap, `.el-table` or `.cm-table-widget` scrolls, cells `position: sticky`) or pinned mode (`--tf-pin` moves header and frozen rows along the note); pane scroll kept across rebuilds (`paneScrolls`); Obsidian's table editor styled too |
| `noteEditor` | The editor to write through: in source and Live Preview mode only; Reading view writes with `vault.process`, because Obsidian 1.15 neither saves nor renders an editor change made there |
| `headerTooltip` / `headerSuffix` / `decorateHeaderCells` | Header cell tooltip (description, unit, scale) and the Reading view unit suffix |
| `metaWithType` | Write-back of a header-menu type change into the metadata table (type row cell first, if the type is already there) |
| `getCellRanges` | Character offsets of each cell (between pipes) — the basis of write-back |
| `enhanceTables` / `enhanceCell` | Reading-view rendering + controls |
| `smartTableField` / `buildSmartTableDecorations` | Live Preview CM6 decorations |
| `SmartTableWidget` | The block widget: renders the interactive table + right-click menu |
| `renderWidgetCell` / `dispatchCell` | Live Preview cell controls + write-back |
| `parseTableAddress` / `lookupTablesOf` / `typedCellValue` / `lookupIn` / `rowsIn` / `dataviewFunctions` / `LookupIndex` | Table lookup (section `table lookup`): split `Note#name`, the tables of a note by anchor or block ID (reusing `findSmartTables`), a typed cell value, one lookup or all rows with `Table Fields lookup:` errors, the Dataview query functions `tableFields` / `tableRows`; `LookupIndex` maps note path to tables |
| `loadLookup` / `lookup` / `lookupRows` / `refreshLookupLeaves` | Plugin methods: the index and its `metadataCache` / `vault` listeners, the API `window.TableFields`, the Dataview function table (added at load or on `dataview:api-ready`, removed on unload), `rebuildView()` of open notes with lookups 1 s after a looked-up note changed |
| `MarkdownSmartTablesPlugin` | `onload`: registers post-processor, editor extension, command |

### Large tables and find in note
- `smartTablesOf` parses the note once per document object (`WeakMap` on `state.doc`); a cursor move or
  scroll only re-selects which cached widgets show. A widget computes its `rows` lazily.
- `SmartTableWidget.toDOM` builds the first `FIRST_ROWS` rows at once and the rest in `SLICE_MS` slices of
  later frames (cancelled in `destroy`); text cells without Markdown hints skip `MarkdownRenderer`.
- A tick, a dropdown choice, a sort or an edit above the table gives a new widget, but its `updateDOM`
  patches the old DOM (`changedCells`: only cells whose text changed are drawn again) as long as the
  columns (`renderKeyOf`) and the number of data rows stay; so the block never shrinks to its first rows
  and the editor does not jump. Cells carry only their data row and column (`data-tf-k`, `data-tf-col`);
  controls and click-to-edit look up the source range when used (`liveTableCell`), and `dom.tfWidget` is
  the widget the DOM currently shows.
- Obsidian's CodeMirror (1.15) builds a changed table with `toDOM` without offering the old DOM to
  `updateDOM`, so `toDOM` itself takes over the old DOM of the same table (`adoptableWrap` over
  `liveWraps`; `destroy` cleans up a moment later and only a DOM nobody took over), and
  `estimatedHeight` returns the measured height of that DOM: without it the editor estimated the rebuilt
  block from its line count and shifted the scroll position by thousands of pixels.
  Measured over the Chrome DevTools Protocol (Obsidian started with `--remote-debugging-port=9222`):
  ticking row 300 of a 400-row table moved `scrollTop` 19080 -> 5431 before, 18805 -> 18805 after.
- `revealSelectionPlugin`: when a selection lands in a table whose widget just stepped aside (Ctrl+F hit),
  it scrolls the hit into view after the layout settled, because the editor had computed its scroll
  target from the widget's height.

## Extending it

- **New column type:** add a `case` in both `enhanceCell` (reading) and `renderWidgetCell` (LP);
  add it to the `types` list in `showColumnMenu` and to `inferType` if it should be auto-detected.
- **New right-click action** (add/delete row, edit options, sort): add a `menu.addItem` in
  `showColumnMenu` (or a cell-level `contextmenu`), compute the target source range from
  `getCellRanges` / the table's line span, and `view.dispatch` the text edit. Everything is a source
  transform — no new storage.

## Dev & build

- **No bundler.** `require("obsidian")` and `require("@codemirror/*")` resolve to Obsidian's bundled
  copies at runtime — never bundle your own copies or the CM6 classes won't match.
- Ship `main.js`, `manifest.json`, `styles.css`, `versions.json`.
- Syntax check: `node --check main.js`.

## Testing

Pure logic (config parsing, pipe-cell range replacement, load/wiring) is verified with an offline
Node harness that stubs the `obsidian` module — no Obsidian GUI needed. The CM6 Live Preview path
and the post-processor path are verified manually in Obsidian against the example note.
