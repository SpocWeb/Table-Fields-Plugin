# Table Fields

> Your Markdown tables, but you can actually **click** them — tick checkboxes, pick from
> dropdowns, and see dates and money formatted nicely — all inside your note.

**English** · [中文](README.zh-CN.md) — [Engineering ›](ENGINEERING.md)

Table Fields gives each **column a meaning**. Tell it "this column is a checkbox", "this one is a
status dropdown", "this one is money" — and your plain table turns into something you can operate
like a tiny spreadsheet. And here's the promise: **underneath, it's still just a normal Markdown
table.** Turn the plugin off and your note is exactly as readable as before. No database, no hidden
file, no lock-in.

## Dropdown, date, money, and checkbox fields render in the note

![Dropdown fields keep table values consistent while dates, currency, and checkboxes stay readable.](assets/readme/01-dropdown-field.png)

- ☑️ **Checkboxes you can tick** — click to mark something done, right in the table.
- 🔽 **Dropdowns** — pick a status or category from a fixed list, so values never drift.
- 🔎 **Combo fields** — pick a value already in the column or type a new one; typed words narrow the list.
- 💲 **Money, %, and dates that look right** — amounts line up with a currency symbol, dates read in
  your local format, percentages align neatly.
- 🖱️ **Right-click a column to set what it is or sort by it** — no settings screen to hunt through.
- 👀 **Works while you read *and* while you edit** — the controls show up in both modes.
- 🧹 **Nothing locked in** — it's always a plain Markdown table on disk.

## A type row or a comment gives each column its field type

You can describe the columns in one of three ways. They give the same result, and the plugin reads
all of them.

### Option 1: `__` type rows inside the table

Below the header's `---` line you write a row with each column's type 
and one row per dropdown option. 
These cells need to start with `__`, 
which is how the plugin finds them, even after you sort the table by a column.
An option cell without an option holds a single `-`. 
When you sort ascending, the `__` cells come first and the `-` cells next, 
so the type row stays at the top and the option rows right below it. 
The data rows follow:

```markdown
| Task           | Status   | Due        | Done  |
| -------------- | -------- | ---------- | ----- |
| __text         | __select | __date     | __    |
| -              | __Todo   | -          | -     |
| -              | __Doing  | -          | -     |
| -              | __Done   | -          | -     |
| Draft PRD      | Doing    | 2026-07-22 | [x]   |
| Review designs | Todo     | 2026-07-24 | [ ]   |
```

The plugin hides the type and option rows; without the plugin they show as ordinary rows. This is
the format the plugin writes when you mark a table or change a column's type.

### Option 2: an HTML comment above the table

You write (or generate) a small comment like this. Leave one empty line between the comment and the
table, otherwise Obsidian does not render the table:

```markdown
<!-- table-fields id="tasks" v="1"
cols:
  - {name: "Task",   type: "text"}
  - {name: "Status", type: "select", options: ["Todo","Doing","Done"]}
  - {name: "Due",    type: "date"}
  - {name: "Done",   type: "box"}
-->

| Task           | Status | Due        | Done |
| -------------- | ------ | ---------- | ---- |
| Draft PRD      | Doing  | 2026-07-22 | [x]  |
| Review designs | Todo   | 2026-07-24 | [ ]  |
```

The comment is invisible in Reading view and keeps the table itself free of extra rows.

Either way, in your note it becomes a table where **Status** is a dropdown, **Due** shows a tidy
date, and **Done** is a real checkbox you can click. Tick it, and the change is saved straight into
the table.

### Option 3: a metadata table above the table

A visible table whose first header cell is `Column` describes the columns of the table below it.
It may have the columns `Type`, `Options`, `Unit`, `Scale` and `Description` in any order;
other columns are kept and ignored.
Only blank lines and one title line may stand between the two tables.
An empty `Type` means `text`; `box` is the checkbox.
`Scale` is a plain number, the divisor of the shown values:
`4.2` with Scale `1000` and Unit `EUR` means 4 200 EUR.
`Options` are comma separated (`Todo, Doing`; write `\,` for a comma inside an option);
the plugin reads them but writes options only as `__` option rows.
Option rows (and keyed rows `__unit:ms`, `__scale:1000`, one row per key; filter, sort, freeze and [primary key](#primary-key-columns-are-checked-for-unique-rows) cells) in the data table work as in Option 1,
without a type row:

```markdown
Columns of Runs:

| Column | Type   | Unit | Scale | Description                 |
|--------|--------|------|------:|-----------------------------|
| Min    |        | ms   |       | fastest run                 |
| Cost   |        | EUR  |  1000 | cost of all runs            |
| Status | select |      |       | state of the job's last run |
| Done   | box    |      |       | reviewed by me              |

| Min | Cost | Status  | Done |
|----:|-----:|---------|------|
| -   | -    | __Todo  | -    |
| -   | -    | __Doing | -    |
| 340 |  4.2 | Doing   | [ ]  |
```

The metadata table stays an ordinary visible table.
The plugin shows each column's description, unit and scale as the header cell's tooltip,
and in Reading view the unit as a suffix (`Cost [k EUR]`; Scale `1000` as `k`, `1000000` as `M`, else `×<scale>`).
Cell values are never reformatted.
If a type, option, unit or scale is given both here and in `__` rows, the `__` rows win;
the description exists only here.
Changing a column's type in the header menu writes it where that column's type already is,
else into the metadata table, never into a comment.

### Checkbox columns have several spellings

A checkbox column can be written as `x`, `box` or `checkbox`; all mean the same. In a type row a lone
`__` is the short form of `__box`, so `__`, `__x`, `__box` and `__checkbox` are equivalent. An empty cell
in the type row means `text`.
Two more short names: `%` for `percentage` and `time` for `timespan` (`duration` is read too).
The plugin writes the short names `__x`, `__%` and `__time` (and `x`, `%`, `time` in a metadata table);
the long names keep working.
In a type row a bare `_` cell (without the `__` mark) is a checkbox too; `___` is no type. A row needs at least one `__` cell to be read as a type row, so a data row of only `_`, `-` and empty cells stays data. 
In a box cell `x` and `X` (ticked) and `_` (unticked) are read beside `[x]` and `[ ]`; a click keeps the cell's spelling (`_` becomes `x`, `[ ]` becomes `[x]`). 
The plugin also reads the TextDb type characters as aliases in a type row (case-sensitive, read only, never written; `__5` is rewritten as `__int`): 
`$` text, `0` checkbox, `B 3 4 5 6` int, `7` currency, `8 9` float, `D` date, `T` timespan, `J` json, `{` object, `[` list (also `[;float`). 
The type row is the 1st `__` row whose cells are all type names, so keep it above the option rows (the plugin writes it there): 
an option row of only aliases or type names (`| __B | __D |`, `| __date | __text |`) above it, 
or in a table typed only by a metadata table, is read as the type row (NET stx-tables ST126). 

![Right-click a column header to choose its Table Fields type.](assets/readme/02-field-type-menu.png)

## Dropdown choices are edited in Source mode

Switch the note to **Source mode** and edit the choices of the `select` column. With type rows, each
choice is a `__`-prefixed cell in that column's option rows, for example `__Low`, `__Medium`,
`__High`; add an option row if the column needs more choices than there are rows, with `-` in the
other columns. Tables written with empty option cells keep working. With a comment,
edit the column's `options` list, for example `options: ["Low","Medium","High"]`. When you switch
back to Reading view or Live Preview, the dropdown uses the new choices. Tip: if they do not appear
immediately, leave the note and open it again to refresh the rendered dropdown.

![Edit dropdown choices in Source mode by changing the select column's options list.](assets/readme/05-edit-dropdown-options.png)

## Checkbox clicks write back to the Markdown table

![Checkbox fields can be ticked directly from the table, with the value saved back to Markdown.](assets/readme/03-checkbox-field.png)

## Turning the plugin off leaves a readable Markdown table

- **It's not a database.** Tools like Obsidian Bases turn every row into a separate note. Table
  Fields keeps everything in *one table in one note*.
- **It's not a separate spreadsheet.** Other table tools store your data as a block of code you can
  no longer read. Table Fields never does that — it stays a plain table.
- **Disable it anytime.** Your note is still a clean, readable Markdown table. You never lose your
  data or your ability to read it in any other app.

![With Table Fields disabled, the note is still a Markdown table; display-only formatting such as the US$ currency prefix falls back to the stored plain number.](assets/readme/04-markdown-fallback.png)

## Mark any ordinary Markdown table to start

1. Write a normal Markdown table.
2. Put your cursor in it and run the command **"Table Fields: Mark table under cursor as Table
   Fields"** — it looks at your data and sets up the columns for you.
3. Want to change a column? **Right-click its header** and pick the type (text, box (checkbox), dropdown,
   combo, date, money, or percent).
4. Want to sort? The same menu has **Sort ascending** and **Sort descending**. The type and option
   rows stay at the top; the data rows are ordered by the column's type (numbers by value, dates
   by date, unchecked boxes before checked ones, dropdown values in the order of their options),
   and empty cells go last.
   A column without a type whose cells are all numbers (like `4.2`, `1,5`, `60%`) also sorts by value,
   with `-` cells last.

That's it. Click your checkboxes and dropdowns; everything saves back into the note automatically.

## Insert table starts from your own typed table

While **Settings → Table Fields → Options → Insert table template** names a note (default `_Templates/Table-Rows.md`),
Obsidian's **Insert table** command inserts that note's text at the cursor instead of its empty table,
on lines of its own and without the note's front matter.
Keep a table there with a type row and every `__` row you use, and each new table starts typed.
A missing note inserts Obsidian's table and says so; an empty setting, or turning the plugin off, gives Obsidian's command back.

Two ready-made notes are in [templates/](templates/), with 1 column per type and every kind of `__` row:
[Table-Rows.md](templates/Table-Rows.md) keeps types and options in `__` rows,
[Table-Meta.md](templates/Table-Meta.md) in a metadata table above the data table.
Copy them into your templates folder (`_Templates` by default) to start from them.
They also work without the plugin, through Obsidian's core Templates or Templater.

## Each field type keeps one kind of value tidy

- **Checkbox columns** — turn a column of `done / not done` into clickable boxes.
- **Dropdown (select) columns** — give a column a fixed set of choices (like *Todo / Doing / Done*)
  so everyone uses the same words.
- **Combo columns** (`__combo`) — pick a value already in the column or type a new one; no option rows needed.
  Click the cell (or its ▾): typed words narrow the list to the values containing all of them, in any order.
  Enter writes the highlighted value, Shift+Enter what you typed, Esc cancels.
  Option rows, if any, are listed first and set the sort order, as for `select`.
  The search box of the column filter matches several words the same way.
- **Money columns** — type a plain number; it's lined up on the right with two decimals,
  and with a currency symbol when the column's option row names a currency code such as `__EUR`.
  Without a code no symbol is shown, only the column's unit if it has one.
- **Number columns** — `int` for whole numbers, `float` for decimals; both right-aligned with
  thousands separators and sorted by value. A `float` column shows every value with as many
  decimals as the value with the most (`1.5`, `12.25`, `0.125` show as `1.500`, `12.250`, `0.125`),
  so the decimal separators line up; an option row such as `__2` fixes the count.
  An `int` cell with decimals is shown as written.
- **Percent columns** — store the bare number (`60`), shown as `60%` and right-aligned;
  a cell written as `60%` is shown as written.
- **Date columns** — stored in a standard form, shown in your local date style.
- **JSON columns** (`__json`) — one JSON value per cell, checked as you write it.
  Quotes around strings are optional: `{name: Anna, tags: [a, b]}` reads as `{"name": "Anna", "tags": ["a", "b"]}`,
  because the cell is read as YAML flow style, a superset of JSON (Obsidian's own YAML parser, no extra library).
  Keys, strings, numbers and booleans are shown in the theme's code colours;
  a value that does not parse gets a wavy red underline, and hovering shows the parser's message.
  Hovering a valid cell shows its strict JSON.
  A value containing `,` `[` `]` `{` `}`, a `: ` or a ` #` still needs quotes, and `true`, `null` or `1.5` are read as typed values, not text.
  Write a `|` inside a cell as `\|`.
- **Object columns** (`__object`) — a JSON column whose value must be key: value pairs;
  the braces may be left off: `name: Anna, n: 2` reads as `{"name": "Anna", "n": 2}`.
- **List columns** (`__list`) — a JSON column of items; the brackets may be left off: `a, 2, true` reads as `["a", 2, true]`.
  A separator and an item type may follow `list` in the type row:

  | Type row | Cell | Reads as |
  |-|-|-|
  | __text | __text | __text |
  | `__list` | `a, 2, [x, y]` | `["a", 2, ["x", "y"]]` |
  | `__list;float` | `1.5; 2; 3.25` | `[1.5, 2, 3.25]` |
  | `__list,int` | `[1, 2, 3]` | `[1, 2, 3]` |
  | `__list\|text` | `a \| b c` | `["a", "b c"]` |
  | `__list,select` | `bug, urgent` | `["bug", "urgent"]`, each one of the column's option rows |

  The separator is any single character but a letter, digit, space, quote or bracket (a pipe written `\|`), `,` by default.
  The item type is any scalar type (`int`, `float`, `currency`, `%`, `date`, `time`, `x`, `text`, `select`, `combo`);
  without one each item is a JSON value.
  Items are split outside quotes and brackets, so `"a, b", c` has 2 items.
  Brackets around the whole cell are left off before splitting: under `__list;`, `[1, 2]` is the list of `1` and `2`.
  An invalid item gets its own wavy underline; hovering names it (`item 2: "x" is not a float`).
- **Right-click setup** — change any column's type or sort by it from the table itself, no config
  screen needed.

## Let your AI read and edit your tables

Table Fields ships a ready-made prompt for your AI. Open **Settings → Table Fields → AI skill** and
hit **Copy to clipboard**, then paste it into Claude, ChatGPT, or any assistant — now it understands
the Table Fields syntax and can read, create, and edit your tables for you.

![The AI skill tab in Table Fields settings, with a Copy to clipboard button and the ready-made prompt.](assets/readme/06-ai-skill-in-settings.png)

## Column sorting 

**Ascending** and **Descending** in a column's funnel popup (see the filters below),
or **Sort ascending** and **Sort descending** in a header's right-click menu in Live Preview,
sort the table by the column at once (the popup closes, its ticks are not applied).
The type, option and filter rows stay on top, empty cells go last in both directions.

Sort by several columns like Excel's **Sort by** and **Then by** levels:

| Click | Sort keys after it |
| --- | --- |
| __text | __text |
| **Ascending** on Owner | Owner ↑ |
| **Shift**- or **Ctrl**-click **Descending** on Hours | Owner ↑, then Hours ↓ |
| **Shift**- or **Ctrl**-click **Ascending** on Date | Owner ↑, then Hours ↓, then Date ↑ |
| **Shift**- or **Ctrl**-click **Ascending** on Hours | Owner ↑, then Hours ↑, then Date ↑ |
| **Ascending** on Task, no key held | Task ↑ (a new sort) |

- A **plain click drops the earlier levels** and sorts by that column alone.
- **Shift**-click or **Ctrl**-click (**Cmd**-click on macOS) adds the column as the **next, lower level**.
  On a column that is a level already, it **changes that level's direction**.
- The table is sorted by all levels at once: Hours decides only between rows with the same Owner, and so on.
- While a table has sort levels, each level's header shows an arrow, with its number from 2 levels on (`Owner ↑1`, `Hours ↓2`).

The levels are written into the table as `__o:` cells in a config row, like the filter cells,
so the arrows and the next **Shift**-click still know them when you reopen the note, on any device:

    | Task   | Owner    | Hours   |
    | ------ | -------- | ------: |
    | __text | __select | __float |
    | -      | __o:1    | __o:2d  |
    | Spec   | Anna     | 8       |
    | Review | Anna     | 3       |
    | Tests  | Ben      | 5       |

- `__o:<level>` sorts ascending, `__o:<level>d` descending; level 1 is **Sort by**, 2 the first **Then by**, and so on.
  The long name `__order:` is read too.
- A sort cell goes into the first config row with a free cell in its column, beside filter or freeze cells,
  else into a new row after the config rows.
  A plain click replaces all `__o:` cells by the new one.
- The cells only record the levels; delete them to drop the levels.

### Re-apply sort after editing the table

After you add rows or change values by hand, the table is sorted again by its `__o:` levels:

| Where | When |
| --- | --- |
| __text | __text |
| Automatically | once the cursor leaves the edited table (source mode, Live Preview, Obsidian's table editor) |
| Command **Table Fields: Re-apply sort in this note** | every table with `__o:` cells in the note, in any view; bind a hotkey in **Settings → Hotkeys** |
| Header right-click menu **Re-apply sort (Owner ↑, Hours ↓)** | this table, Live Preview and Reading view |
| **Re-apply** in the funnel popup, beside **Ascending** and **Descending** | this table, while it has `__o:` cells |

- Re-applying only reorders the rows; the `__o:` cells, the config rows and everything outside the table stay.
  **Ctrl+Z** undoes an automatic re-sort.
- Ticks and dropdown choices made in the rendered table do not re-sort it, as in Excel; use one of the commands above.
- Turn the automatic re-sort off in **Settings → Table Fields → Re-sort after editing**.
- Filters need no re-apply: the `__h:` and `__s:` cells are evaluated every time the table is shown,
  so a row you add is hidden or shown at once.

#### Sorts are stable 

Sorting keeps the order of equal values, 
so **you can also sort by several columns** without holding a key:
sort by the **least important column first** and by the most important last.
To sort by Owner and, within each owner, by Hours: sort by Hours, then by Owner.


## Column Filters __h hide and __s show rows 

Every Column header cell has a small funnel.
Similar to Excel column filters these are stored in the table.

Click it to open the column's filter: **Ascending** and **Descending**, a search box, **(Select all)**,
one line per value with how often it occurs, and **Invert**, **OK** and **Cancel**.

Untick the values to hide and press **OK**:
those rows disappear, the funnel turns to the accent color,
and a line under the table says how many rows are shown (`300 of 400 rows`).

**Invert** swaps ticked and unticked lines (only those matching the search).
To remove a filter, tick **(Select all)** and press **OK**.
A value's line counts only the rows the other columns' filters show, as in Excel.
Filters work in Live Preview and in Reading view.

The filter is written into the table itself, as config rows like the option rows,
so it applies again when you reopen the note, on any device:

    | Task   | Status   | Hours    |
    | ------ | -------- | -------: |
    | __text | __select | __float  |
    | -      | __Todo   | -        |
    | -      | __Done   | -        |
    | -      | __h:Done | __h:4>2  |
    | -      | __h:-    | __s:5>3  |
    | -      | -        | __h:-5>  |
    | PRD    | Doing    | 12.5     |

- `__h:<value>` hides the rows with that value, `__s:<value>` shows them.
  One value per cell; more values go into more rows, like options. `-` means empty cells.
  The long names `__hide:` and `__show:` are read too.
- A column with only `__s:` cells shows only those values.
  Beside `__h:` cells, an `__s:` cell is an exception: `__h:100>` with `__s:50>42` hides everything below 100 except 42 to 50.
- In a number, date or timespan column, `upper>lower` is a range with the larger bound first:
  `5>2` is 2 up to below 5, `>-2` is -2 and above, `-5>` is below -5.
  Dates are written `2026-04-01>2026-03-01`, timespans `2:00:00>1:00:00`.
  A range typed the other way round (`__h:2>5`) works too and is rewritten larger first once the cursor leaves the table.
- With more than 25 different values, such a column lists ranges instead of values:
  3 to 25 of them, one per cluster of values where the values cluster, cut at round numbers, month starts or whole hours.
  Change the 25 in **Settings → Table Fields → Options → Filter: values listed before ranges**.
  Text and dropdown columns always list every value; use the search box to narrow a long list.
  The search keeps the values containing every word you type, in any order (`ber ma` finds *Max Berger* and *Berta Mahler*).
- A popup line can show a mixed tick (`–`) when only some of its values are hidden, for example by a hand-written cell.
  **OK** leaves those values as they are unless you tick or untick the line.

## Frozen rows and columns

The header row of a Table Fields table stays visible while the table scrolls,
in Live Preview, in Reading view and in Obsidian's table editor.
Like Excel's frozen panes, you can also freeze the first columns and the first data rows:
right-click a header for **Freeze columns up to here**, **Freeze rows** (0, 1, 2, 3, 5 or 10 data rows below the header) and **Unfreeze**.
In Live Preview, a data cell's **Freeze up to here** freezes the rows and columns through that cell.

The freeze is one config cell in the last frozen column, so it travels with the note:

    | Code   | Name   | Region   |
    | ------ | ------ | -------- |
    | __text | __text | __select |
    | -      | __f:2  | -        |
    | C001   | Item 1 | North    |

`__f:2` in Name freezes the columns Code and Name and the first 2 data rows.
Frozen rows always come with at least the first column; `__f:0` freezes only columns.
The cell may share a row with filter or unit cells.

**Settings → Table Fields → Options**:

- **Sticky header**: on by default; off leaves only tables with a `__f:` cell sticky.
- **Sticky mode**: **Pane** (default) gives a table taller than the pane its own scrollbars, with header, frozen rows and columns kept inside it;
  **Pinned** keeps the note scrolling as usual and holds the header (and frozen rows) at the top of the note while the table passes.
- **Pane height**: the largest height of a pane in % of the window, default 80.

## Primary key columns are checked for unique rows 

Like a database table, a table can name the columns whose values identify a row,
its **primary key**, with `__k:` cells in a config row:

    | Code   | Date       | Hours   | Anchor                       |
    | ------ | ---------- | ------: | ---------------------------- |
    | __text | __date     | __float | __text                       |
    | __k:1  | __k:2      | -       | -                            |
    | C001   | 2026-03-01 | 5       | <a id="C001-2026-03-01"></a> |
    | C002   | 2026-03-02 | 3       | <a id="C002-2026-03-02"></a> |
    | C002   | 2026-03-02 | 1       |                              |

`__k:1` in Code and `__k:2` in Date make (Code, Date) the key, Code first:
2 rows may share a Code or a Date, but not both.
The rows 2 and 3 above share the key `C002 · 2026-03-02`;
row 3 has no anchor, since its anchor would repeat the one of row 2.
The Anchor column gives each row a link target, see below.

- `__k:<n>` gives the column's position in the key, 1 for the first; the long name `__key:<n>` is read too.
  A key cell may share a config row with filter, sort or freeze cells.
- Right-click a header (Live Preview and Reading view) for **Primary key: this column**,
  **Primary key: add as column 2** (3, ...), **Primary key: remove this column** and **Remove primary key**;
  the menu renumbers the `__k:` cells.
  Each key column's header shows 🔑, with its position from 2 key columns on (`Code 🔑1`, `Date 🔑2`).
- **Once the cursor leaves a table you edited** (source mode, Live Preview, Obsidian's table editor),
  a notice lists each key that 2 or more rows share, with their data row numbers:

      Table Fields: 1 duplicate key (Code, Date)
      C002 · 2026-03-02: rows 2, 3

- **The key cells of those rows are marked in red** in Live Preview and Reading view, at once and after every change,
  with a tooltip naming the key and its rows.
  A tick or a dropdown choice in the rendered table updates the marks but gives no notice.
- Rows a filter hides count too.

When two key values are equal:

| Column type | Equal | Different |
| --- | --- | --- |
| __text | __text | __text |
| `int`, `float`, `currency`, `percentage`, `timespan` | `5` and `5.0` (by value) | `5` and `6` |
| a text column whose cells are all numbers | `7` and `7.0` | |
| text, `date`, `select` and all others | `Abc` and ` Abc ` (trimmed) | `Abc` and `abc` (case-sensitive) |
| any | 2 empty cells (empty is a value) | an empty cell and `-` |
| any | `<a id="eur"></a>EUR`, `<a id="eur">EUR</a>` and `EUR` (an anchor counts as the text it wraps) | |

An `<a id>` anchor in a key cell gives the row a link target (`Rates.md#eur` on GitHub and in VS Code)
without changing its key, so lookups still find the row by `EUR`.
The values a lookup returns keep the anchor.

With a key of several columns no single cell names the row, so put its anchor in a last column `Anchor`,
named after the whole key:

    | Code   | Date       | Hours   | Anchor                       |
    | ------ | ---------- | ------: | ---------------------------- |
    | __text | __date     | __float | __text                       |
    | __k:1  | __k:2      | -       | -                            |
    | C002   | 2026-03-02 | 3       | <a id="C002-2026-03-02"></a> |

The key cells stay plain data, and the column looks empty when rendered.
Although the anchor costs another column, it is easier to manage there:
it can be added or removed without touching the key cells.
`Hours.md#C002-2026-03-02` links the row (in Obsidian through a plugin that follows `<a id>` links);
`tableRows` returns the anchor as the row's `Anchor` value.

The check only reports; it never changes or reorders a row.

### Why keyed cells have a colon 

All keyed cells write their key, a colon and the value: `__k:1`, `__o:2d`, `__h:Done`, `__f:2`, `__unit:ms`.

- **It reads as key and value**, like `key: value` in YAML front matter.
  Without it the reader has to know where the key ends: `__o2d`, `__h4>2`, `__f2`.
- **It tells keyed cells from option cells.**
  An option cell is `__` and the option itself (`__Done`), so `__hDone` could be the option *hDone*;
  `__h:Done` can only be the filter.
  Long and short names stay apart too: `__hide` is a key name, `__h:ide` hides the value *ide*.
- **It costs 1 character in 1 cell.**
  With [tab padding](#tab-padding-keeps-tables-small-and-aligned-in-elastic-tabstop-editors) every cell ends at its own tab,
  so a longer cell never pads the other rows: the tabs cut the column in every other row.
  With space padding a cell 1 character wider than the rest of its column would add 1 space to every row of that column,
  but a keyed cell is rarely the widest: `__k:1` has 5 characters, the type cells `__text` 6 and `__float` 7.

| Padding | Rows | Cost of the colon in `__k:1` |
| --- | --: | --- |
| __text | __int | __text |
| tabs | 100 | 1 byte, in the key row only |
| spaces, the column's widest cell is longer than `__k:1` | 100 | 1 byte, in the key row only |
| spaces, `__k:1` is the column's widest cell | 100 | 104 bytes: the colon and 1 more space in each of the 103 other rows (header, `---`, type row, data) |

## Look up values from other notes

A table in a note can serve as a lookup table that any other note queries,
like a small rates or price list kept in one place.
The note `Rates.md` holds the table, with a name at the end of its title line (`<a id="rates"></a>`)
and optionally a block ID (`^rates`) on its own line after the table:

    Rates <a id="rates"></a>:

    | Code   | Rate | Since      |
    | ------ | ---: | ---------- |
    | __text | __%  | __date     |
    | __k:1  | -    | -          |
    | EUR    | 3.5  | 2026-01-01 |
    | USD    | 4.25 | 2026-03-15 |

    ^rates

A table without a type row works too; its cells are then text.

### Calls from Dataview

In Dataview's query language (inline `=` fields and `TABLE` queries), no setting is needed:

    `= tableFields("Rates#rates", "EUR", "Rate")`       3.5
    `= tablefields("Rates#rates", "EUR", "Rate")`       3.5, lowercase works too
    `= tableFields("Rates#rates", "CHF", "Rate", "-")`  -, the 4th argument is the default
    `= length(tableRows("Rates#rates"))`                2, all data rows

    TABLE amount, tableFields("Rates#rates", currency, "Rate") AS Rate
    FROM #invoice

To list a whole table (`SELECT * FROM Rates#rates`), flatten its rows into one result row each.
The query language has no `*`, so name each column;
`WHERE file.path = this.file.path` keeps the query to the calling note, so each table row shows once:

    TABLE WITHOUT ID r.Code AS Code, r.Rate AS Rate, r.Since AS Since
    WHERE file.path = this.file.path
    FLATTEN tableRows("Rates#rates") AS r

A column name with a space is written `r["Unit Price"]`.

In JavaScript (inline `$=` fields and `dataviewjs` blocks), use the global `TableFields`:

    `$= TableFields.lookup("Rates#rates", "EUR", "Rate")`                  3.5
    `$= TableFields.lookup("Rates#^rates", "EUR", "Rate")`                 3.5, by block ID
    `$= TableFields.lookup("#rates", "EUR")`                               the whole row, in the calling note
    `$= TableFields.lookup("Hours#log", ["C002", "2026-03-02"], "Hours")`  a key of 2 columns
    `$= TableFields.lookup("Rates#rates", "CHF", "Rate", {default: "-"})`  -

    dv.table(["Code", "Rate"], TableFields.rows("Rates#rates")
      .filter(r => r.Rate > 4).map(r => [r.Code, r.Rate]))

All columns without naming them, a real `SELECT *`:

    const rows = TableFields.rows("Rates#rates", {from: dv.currentFilePath});
    dv.table(Object.keys(rows[0] ?? {}), rows.map(r => Object.values(r)));

`TableFields` is also reachable as `app.plugins.plugins["table-fields"].api`.
The JavaScript calls cannot see the calling note and use the active file instead.
In an embedded or hovered note, name the note in the address or pass `{from: dv.currentFilePath}`.

### Rules

- **The address** is `Note#name`: the note is found like a wikilink from the calling note,
  `#name` alone means the calling note, `name` is the title-line name and `^name` the block ID.
- **The key** is the primary key (`__k:`), else the first column.
  Pass an array for a key of several columns.
  A key that 2 rows share is an error.
- **A missing key** is an error, unless you give a default: the 4th argument of `tableFields`, `{default: ...}` in JavaScript.
- **Values are typed** by the type row: numbers and percentages arrive as numbers (`3.5` for 3.5 %), checkboxes as `true` or `false`,
  dates and all other cells as text, an empty cell or `-` as `null`.
  Without a column name you get the whole row as an object.
- **`rows` gives all data rows**, rows a filter hides included.
- **Errors** are thrown with a message that starts with `Table Fields lookup:` and says what to fix:

      Table Fields lookup: no row with Code = CHF in Rates#rates (2 rows); add a default to allow a missing key
      Table Fields lookup: column Rat not in Rates#rates; columns: Code, Rate, Since
      Table Fields lookup: no note Rats for Rats#rates (from Budget.md)

### When lookups refresh

Answers come at once: a note not read yet is read on the spot (desktop).
After you change a note that others look up, the open notes with lookups are redrawn 1 second later.
The editor you are typing in is skipped, so your cursor and scroll position stay.

### Dataview settings and limits

- `=` fields and `TABLE` queries need no setting.
- `$=` fields and `dataviewjs` blocks need Dataview's **Enable JavaScript queries** and **Enable inline JavaScript queries**.
- `tableFields` and `tableRows` are added to an internal function table of Dataview (checked with Dataview 0.5.68).
  If a Dataview version lacks that table, the console shows `[table-fields] Dataview function table not found`
  and only the JavaScript API works.

## Tab padding keeps tables small and aligned in elastic-tabstop editors

Obsidian and most table plugins pad every cell with spaces up to the column's width.
That keeps a table readable in a plain text editor, but every edit of a long value
re-pads the whole column, and the spaces can make up a large part of the file.
Instead, an elastic-tabstop editor such as Rubberband lines up cells that end in a tab.
Table Fields can write its tables in that form.

Turn it on in **Settings → Table Fields → Options → Save space using Tabs**.
It is off by default.

### What gets rewritten

Whenever Table Fields itself writes a table, it rewrites that whole table:
a checkbox click or a dropdown choice (Live Preview and Reading view),
a sort, a type change from the header menu, and the **Mark table** command.
Every row is rewritten, including the header, the `---` row and the type and option rows,
and so is the metadata table above it, if there is one.
The cell change and the new padding are one step, so one undo reverts both.

A table you edit yourself is rewritten too, once the cursor and the focus have left it.
Obsidian's table editor, which opens when you click into a cell, pads every row with spaces
and aligns the cells as the `---` row says;
when you leave the table, Table Fields turns that padding back into tabs.
This is a separate step: the first undo after leaving the table restores the spaces.

### How a cell is written

The table is compressed as far as it goes; spaces stay only where an elastic-tabstop editor needs them to align a cell.
The `---` row decides each column's alignment:

- **Left-aligned** (`-` or `:-`): no space after the `|`, the text and **one tab** before the next `|` (`|Draft PRD→|`).
  An empty cell is only the tab.
- **Centered** (`:-:`): the left half of the column's spare width as spaces, the text and one tab (`|  Draft PRD→|`).
  An empty cell is only the tab.
- **Right-aligned** (`-:`): the text padded on the left with spaces to the column's widest cell,
  ending **directly at the `|`**, without a tab (`|   1200.00|`);
  all its cells have the same width, so the next column stays aligned. An empty cell is spaces only.
- **Number columns become right-aligned**: a column under a plain `---` whose type is `int`, `float`, `currency`, `percentage` or `timespan`,
  or whose data cells are all numbers such as `12`, `4.2`, `1,5` or `60%` (`-` and empty cells do not count), gets `-:`,
  so Obsidian shows it right-aligned too. An explicit `:-` or `:-:` stays.
  In a `float` column the decimal separators line up too: `|  1.5  |`, `| 12.25 |`, `|  0.125|`;
  the values themselves are never changed.
- **Checkbox columns become centered**: a column under a plain `---` whose type is `checkbox` (`__`, `__box`, `__x`),
  or whose data cells are all `[ ]` or `[x]` (`-` and empty cells do not count), gets `:-:`,
  so Obsidian shows it centered too. An explicit `:-` or `-:` stays.
- **The `---` row** holds the minimal cells `-`, `:-` and `:-:`, each followed by a tab,
  and `-:` padded on the left to the column's width (`|        -:|`).
  Obsidian reads these single-dash cells in Live Preview and Reading view.

### Example: a typed table

In the examples, `→` stands for one tab character.
This table is padded with spaces, as Obsidian writes it:

```markdown
| Task           | Status   | Amount     | Share   | Done |
| :------------: | -------- | ---------: | ------- | ---- |
| __text         | __select | __currency | __percentage | __ |
| -              | __Todo   | __EUR      | -       | -    |
| -              | __Done   | -          | -       | -    |
| Draft PRD      | Done     | 1200.00    | 60%     | [x]  |
| Review designs | Todo     | 59.5       |         | [ ]  |
```

After a checkbox click, the file holds:

```text
|     Task→|Status→|    Amount|       Share|Done→|
|:-:→|-→|        -:|          -:|:-:→|
|    __text→|__select→|__currency|__percentage| __→|
|      -→|__Todo→|     __EUR|           -| -→|
|      -→|__Done→|         -|           -| -→|
|  Draft PRD→|Done→|   1200.00|         60%|[x]→|
|Review designs→|Todo→|      59.5|            |[ ]→|
```

`Task` is centered by its `:-:` cell.
`Amount` (currency) and `Share` (percentage) are number columns under a plain `---`,
so they get `-:` and are right-aligned to their widest cell, which here is the type cell, and need no tab.
`Done` is a checkbox column under a plain `---`, so it gets `:-:` and is centered.
The table shrinks from 422 to 339 characters.
An elastic-tabstop editor shows it as:

```text
|     Task      |Status   |    Amount|       Share|Done |
|:-:            |-        |        -:|          -:|:-:  |
|    __text     |__select |__currency|__percentage| __  |
|      -        |__Todo   |     __EUR|           -| -   |
|      -        |__Done   |         -|           -| -   |
|  Draft PRD    |Done     |   1200.00|         60%|[x]  |
|Review designs |Todo     |      59.5|            |[ ]  |
```

### Example: number columns found by their values, and a metadata table

Here the data table has no type row; its types come from the metadata table above it:

```markdown
| Column | Type   | Unit | Scale | Description      |
|--------|--------|------|------:|------------------|
| Cost   |        | EUR  |  1000 | cost of all runs |
| Done   | box    |      |       | reviewed by me   |

| Run    | Cost | Code | Done |
|--------|-----:|------|------|
| first  |  4.2 | 7    | [ ]  |
| second | 12   | x1   | [x]  |
| third  | -    | 9    | [ ]  |
```

After a checkbox click, both tables are rewritten:

```text
|Column→|Type→|Unit→|Scale|Description→|
|-→|-→|-→|   -:|-→|
|Cost→|→|EUR→| 1000|cost of all runs→|
|Done→|box→|→|     |reviewed by me→|

|Run→|Cost|Code→|Done→|
|-→|  -:|-→|:-:→|
|first→| 4.2|7→|[ ]→|
|second→|  12|x1→|[x]→|
|third→|   -|9→|[ ]→|
```

`Cost` holds only numbers (and a `-`), so it is right-aligned although it has no type.
`Scale` in the metadata table is right-aligned for the same reason.
`Code` stays left-aligned because `x1` is not a number.
`Done` is a checkbox column by its type in the metadata table, so it is centered.

### What stays as it is

- Tables you neither edit nor change through the plugin, also when the cursor passes through them.
- Plain Markdown tables without a type row, comment or metadata table.
- Tables inside fenced code blocks, and a config comment above a table.
- Tables edited in Reading view or by another program, until the plugin next writes them.

## Privacy & payment

**Free, and fully local.** Table Fields only reads and writes the tables in your own notes — nothing
is sent off your device, there are no accounts or API keys, and the developer collects nothing. See
**[PRIVACY.md](PRIVACY.md)** for the full data-flow.

---

Curious how it works under the hood? See the **[Engineering README ›](ENGINEERING.md)**.
