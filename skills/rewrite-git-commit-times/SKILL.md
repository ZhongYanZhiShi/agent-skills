---
name: rewrite-git-commit-times
description: Use when a user asks to reorganize Git author and committer dates into specified working-hour ranges, defaulting to today's commits in the computer's local timezone, with official holiday and makeup-workday lookup for explicit date ranges or all history.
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

## Resolve Holidays for Explicit Scopes

Skip network holiday lookup only for the implicit-today default. For every
explicit date, date range, or `all` scope:

1. Resolve the holiday jurisdiction separately from timezone. Use the user's
   stated jurisdiction; otherwise use the computer locale only when
   unambiguous, and ask before writing if it is ambiguous.
2. Determine every year covered by the selected commits' author and committer
   dates in the resolved timezone. For `all`, inspect the matching commits first.
3. For each required year, check the system temporary directory for
   `<country>_holiday_schedule_<YYYY>.md`, using a lowercase country slug; for
   example, `china_holiday_schedule_2026.md`.
4. If that year's file exists and contains calendar data, read it directly.
   Do not expire it by fetch month or file age.
5. If the file is absent or empty, its calendar data is unusable, or the user
   asks to search again, query official sources. A refresh bypasses cached data
   and replaces the cache only after successful validation.
6. Run dry-run with the verified `calendar_years`. Scheduling checks every date
   it visits, including dates reached by forward adjustment. If a year is
   missing, load that year's schedule, extend the rules, and repeat dry-run.
   Stop if the required official schedule is unavailable; do not apply an
   incomplete calendar.

Only when the holiday jurisdiction is mainland China (`china`), search the
State Council results by incrementing `pageNo`:

```text
https://sousuo.www.gov.cn/sousuo/search.shtml?code=17da70961a7&searchWord=%E8%8A%82%E5%81%87%E6%97%A5%E5%AE%89%E6%8E%92%E7%9A%84%E9%80%9A%E7%9F%A5&dataTypeId=107&pageNo=<N>
```

This endpoint is not a global holiday source. Do not use it for Hong Kong,
Macau, Taiwan, or any other jurisdiction. Locate that jurisdiction's official
government source and keep its cache under its own country or region slug.

Open the official notice for each required year. Extract inclusive holiday
ranges and explicit makeup workdays from the notice itself, not from a search
snippet. Cache each year separately with the fetch time, jurisdiction,
normalized dates, and source URLs. Stop instead of guessing when a schedule is
unavailable.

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
Source and target must resolve to different refs, including symbolic aliases.
Do not flatten merges without a separate explicit request.

```bash
python3 <skill-directory>/scripts/rewrite_commit_times.py --self-test
python3 -B <skill-directory>/tests/test_work_windows.py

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
  --apply
```

The default run is a dry run. Before `--apply`, show the resolved timezone,
scope, author policy, work windows, calendar sources, selected count, changed
count, target, and signature loss. Obtain fresh confirmation for a public or
shared repository, signature loss, or any remote publication. Source-ref
replacement requires a separate workflow; this script always preserves it.
Never force-push or skip hooks automatically.

`--apply` verifies the rebuilt chain, writes its source/result TSV, and
atomically updates the target ref. It refuses a target checked out in any
worktree. Each successful run returns its own TSV path in `map`, even when two
runs produce the same tip. The default is a new file in the system temporary
directory. For long-term retention, pass `--map <archive-path>`. An existing
path stops the run before the ref update and preserves the existing file.

Each field keeps its original offset when its UTC instant stays the same,
including when a changed parent requires a new commit. A moved field uses the
rules timezone's offset at its new instant. Reuse the original commit when
the parent and both instants match. The TSV fields `author_after` and
`committer_after` contain the times and offsets read back from the result commit.

If Git rejects the update because the target moved, report Git's reason. The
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
- the target has no missing objects.

Report the new target head, selected and changed counts, resolved calendar
sources or cache path, mapping path, signature impact, and publication state.
Content sanitization belongs to `audit-git-history-sensitive-data` and a
separately approved remediation workflow.
