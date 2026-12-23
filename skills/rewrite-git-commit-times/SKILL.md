---
name: rewrite-git-commit-times
description: Use when previewing or rewriting Git author and committer dates into specified working hours for today, an explicit date range, or all history.
---

# Rewrite Git Commit Times

Rewrite time metadata only. Leave trees, messages, identities, the source ref,
the current worktree, and remotes unchanged.

## Resolve Rules

Resolve these inputs before mutation:

- one or more half-open working windows such as `[09:00,12:00)` and
  `[14:00,18:00)`; require them when the user did not provide them;
- the computer's current IANA timezone unless the user names another timezone;
- author email, defaulting to the repository's effective `git config
  user.email`; require an explicit value when it is missing, and require
  explicit approval for all authors;
- source ref and a separate, existing, local target branch.

When the user omits a date scope, select only commits whose original committer
date is today in the resolved timezone. Materialize that date in the rules file
so a later run cannot cross midnight. Accept an explicit inclusive
`start`/`end` range or the literal `all`.

Do not infer a timezone from a numeric UTC offset when the computer exposes an
IANA zone. Do not infer working hours.

Skip holiday lookup only for implicit today. For any explicit date (even today)
or all history, follow the [holiday calendar instructions](references/holiday-calendar.md)
to verify the jurisdiction's official holidays and makeup workdays. Cover every year
visited by the schedule, including spillover. Stop if coverage cannot be completed.

## Build the Rules File

Write the JSON file under the system temporary directory:

```json
{
  "timezone": "Asia/Shanghai",
  "date_scope": {
    "start": "2026-07-01",
    "end": "2026-07-31"
  },
  "author_emails": ["developer@example.com"],
  "calendar_years": [2026],
  "work_windows": [
    {"start": "09:00", "end": "12:00"},
    {"start": "14:00", "end": "18:00"}
  ],
  "holidays": [
    {"start": "2026-10-01", "end": "2026-10-07"}
  ],
  "workdays": ["2026-10-10"]
}
```

Omit `date_scope` only to let the script resolve today immediately; prefer an
explicit resolved date. Use `"date_scope": "all"` only for an explicit all-date
request. Use `"author_emails": ["*"]` only for an explicit all-author request.
Date ranges are inclusive. Work windows are half-open, ordered, non-overlapping,
and cannot cross midnight. `workdays` overrides weekends; `holidays` overrides
weekdays, and the sets cannot overlap.

Schedule author and committer times independently. For each field, take the
earliest eligible instant at or after its original time and at least one second
after the previous selected commit's corresponding field, comparing in UTC.
Test workdays and windows in the rules timezone. When clocks jump forward, use
the remaining part of a window, then later windows that day, then the next
eligible workday. When clocks go back, both occurrences of a window count.

For an explicit date scope, `calendar_years` must list the years whose complete
official holiday and makeup-workday data has been loaded, even when a year has
no exceptions. The JSON above illustrates structure, not a complete calendar.
Existing explicit-scope rules without this field are rejected. Only for the
implicit-today default may it be omitted when `date_scope` is omitted, or set
to `null` with the materialized today scope. The script rejects `null` for any
other scope, including a materialized date that is no longer today.

## Dry Run and Apply

Inspect repository instructions, status, refs, worktrees, signatures, and the
selected count. Dry runs and apply runs reject shallow repositories before
rebuilding objects or updating refs; use complete history and do not fetch or
deepen history automatically. The script accepts only linear source history
with standard tree, parent, identity, date, and optional signature headers. Dry runs and apply runs
reject unsupported headers, including `encoding`, before rebuilding objects.
Use an unambiguous source ref, `HEAD`, or a full commit ID. The target must be
a separate direct local branch. Check this before resolving any alias or
expression such as `main~1` to a full ID. Run outside hooks without environment
overrides for the Git directory, worktree, index or object store.
Do not flatten merges without a separate explicit request.

```bash
python3 <skill-directory>/scripts/rewrite_commit_times.py --self-test
python3 -B -m unittest discover -s <skill-directory>/tests

python3 <skill-directory>/scripts/rewrite_commit_times.py \
  --repo <repo> \
  --source <linear-source-ref> \
  --target <existing-target-branch> \
  --rules <rules.json>

python3 <skill-directory>/scripts/rewrite_commit_times.py \
  --repo <repo> \
  --source <linear-source-ref> \
  --target <existing-target-branch> \
  --rules <rules.json> \
  --apply <preview_id>
```

Run the preview first. Show timezone, scope, author policy, windows, calendar
sources, source and target IDs, `proposed_tip`, selected, changed and rebuilt
counts, and signature loss. If `target_update` is `no-match`, no commits were
selected. Report the filters and stop. The target stays put and apply is refused.
When commits are selected, check `target_update` even when zero dates change.
An identical result leaves the target unchanged. `target_only_commits` counts
commits unique to the target relative to the original source. If the proposed
history would drop such commits, `requires_target_overwrite` is true. Obtain
explicit approval before adding `--allow-target-overwrite`.

Pass the reviewed `preview_id` to `--apply` (the old bare flag is rejected).
It binds the actual Git, common and object directories, source and its aliases,
target, rules file and resolved schedule.
On mismatch, show a new preview and reconsider its impact before proceeding.
Never retry with a silently refreshed ID. Obtain fresh confirmation for shared
or public repositories, signature loss (`--allow-signature-loss`), or remote
publication. Never replace the source, force-push or skip hooks automatically.

`--apply` verifies the rebuilt chain, writes its source/result TSV, and
atomically updates the target ref. It briefly locks existing worktree indexes
and HEADs and refuses a checked-out target. Avoid creating, moving or removing
worktrees during apply. Each successful run returns its own TSV path in `map`, even when two
runs produce the same tip. The default is a new file in the system temporary
directory. For long-term retention, pass `--map <archive-path>`. An existing
path stops the run before the ref update and preserves the existing file.

Each field keeps its original offset when its UTC instant stays the same,
including when a changed parent requires a new commit. A moved field uses the
rules timezone's offset at its new instant. Reuse the original commit when
the parent and both instants match. The TSV fields `author_after` and
`committer_after` contain the times and offsets read back from the result commit.

If Git rejects the update because a checked ref moved, report Git's reason. The
script removes only this run's TSV and leaves the branch at its current tip.
The same mapping path is available for a retry. If the outcome of the update
is unknown, the script retains the TSV. When it can report a diagnostic, it
lists the mapping path, target ref, previous tip, and intended new tip.
Check them before retrying. The retained path still has overwrite protection.

## Validate

Verify that:

- only commits selected by original committer date and author policy receive
  new dates;
- selected author and committer dates land on workdays inside a work window,
  with calendar coverage for every year visited unless using the implicit-today
  exemption;
- commit count, trees, messages, names, and emails remain identical;
- the source ref, worktree, unrelated files, and remotes remain unchanged;
- the new target matches `proposed_tip` and has no missing objects.

Report the new target head, selected and changed counts, resolved calendar
sources or cache path, mapping path, signature impact, and publication state.
Content sanitization belongs to `audit-git-history-sensitive-data` and a
separately approved remediation workflow.
