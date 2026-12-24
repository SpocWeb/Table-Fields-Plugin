# Handoff archive (append only; drop it together with HANDOFF.md before a PR)

## Archived 2026-12-24 (G159 clean-up): answered questions and superseded deploys 

The deploys are superseded by that of 2026-12-21 15:14 (6627359, 52 config folders); the README type rows are committed (working tree clean on 2026-12-24). 

## Answered questions (2026-12-06)

- TestVault `review-syntax-sample 1.md` is no plain duplicate: it holds the user's 2026-12-01 13:11 test edits
  (a `?@ai` question on "comment", an accepted substitution `2021`). User's choice: keep both.
- README "## Column sorting": the Click and the Where/When tables got `| __text | __text |` type rows (user's choice, rule 6.4,
  [L28](../../../_/_AI/skills/ByteSafeEdit/plans/DECISIONS.md#L28)); not padded with `bse md-pad-tables --tabs`,
  which would also re-pad the two older typed README tables. Uncommitted until the user says so.

- checkbox spellings x/X/_ (ST115, step 20b); deployed 2026-12-07 12:59 from 6de922e into 24 vaults (0 not verified, 0 kept) in aa86e4c, `node --test` 300 pass; not deployed to any vault. 
- TypeChar aliases and bare `_` (ST75, ST77, NET plan textdb-type-rows step 20) in ff28929, `node --test` 296 pass; not deployed to any vault. 
- The plan body still describes Clear in P4; the change is recorded in CF26-CF29 only, so the plan needs no new listening.
- Templates: master copies in `templates/` (IT19); `Deploy-TableFields.ps1` now also copies them (IT17, IT21, IT23).
  Deployed 2026-12-04 22:43 from `17c1704` into 24 vaults, `D:\_\_AI` included (user's call), 0 not verified, 0 `KEPT`.
