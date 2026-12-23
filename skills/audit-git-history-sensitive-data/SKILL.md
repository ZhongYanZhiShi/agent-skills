---
name: audit-git-history-sensitive-data
description: Use when a user asks to inspect Git history for secrets, API keys, credentials, private keys, personal information, local computer paths, databases, environment files, or other sensitive data without rewriting history.
---

# Audit Git History Sensitive Data

Perform a read-only audit. Report evidence without exposing the sensitive value,
and do not rewrite, delete, push, or garbage-collect anything.

## Resolve the Scope

Read repository instructions first. Resolve the repository and reachable-history
scope before scanning:

- Default to commits reachable from `HEAD`.
- Use `--all` only when the user requests all local refs.
- Honor explicit refs, SHA endpoints, dates, and author filters.
- Detect shallow history before scanning. A shallow boundary hides older
  ancestors and their deleted files. Continue auditing the available local
  fragment, but report history coverage as incomplete. Do not fetch or deepen
  history automatically.
- Record submodules and Git LFS separately; ordinary object traversal does not
  inspect the content stored in their external object stores.

Use commands that return only booleans, counts, or object IDs for initial
visible output:

```bash
git rev-parse --is-inside-work-tree
git rev-parse --is-shallow-repository
git rev-list --count <scope>
```

Capture status, paths, commit metadata, messages, blobs, and scanner output inside
a local process or a restricted temporary file, including stdout and stderr. Detect and redact there before
returning evidence through any tool output. Raw `git log`, `git show`, object
listings, and scanner output must not stream into the conversation; even a
filename or commit subject can contain a sensitive value.

## Scan the Reachable History

Prefer an already-installed history-aware secret scanner. Do not install a new
dependency merely for the audit. Regardless of the scanner, inspect these
surfaces:

1. Commit messages, author and committer metadata, filenames, and symlink
   targets.
2. Scan each unique reachable blob once. Separately map each matching object
   to every in-scope commit and path that exposes it.
3. Deleted and renamed files, not only the current tree.
4. Text and decodable structured files; classify unreadable binaries for
   follow-up instead of treating them as clean.

For example, `git rev-list --objects` can list only one name for a shared blob.
Inside the redacting process, run `git ls-tree -r -z --full-tree <commit>` for
each selected commit and tip. Keep `--full-tree` even in a subdirectory so
sibling paths are included. Split records at NUL, then the first tab. Match the blob ID in the
header and retain every matching path, including copies and renames. Reuse
results for identical root trees. Report each requested tip separately.

Cover at least:

- API keys, access tokens, passwords, cookies, private keys, certificates,
  connection strings, and credential assignments;
- `.env` files, local configuration, shell histories, cloud credentials,
  database files, backups, archives, and debug dumps;
- names, personal email addresses, phone numbers, physical addresses,
  government identifiers, account numbers, and other personal information;
- absolute local paths such as `/Users/<name>/`, `/home/<name>/`,
  `C:\Users\<name>\`, `file://` URLs, and paths embedded in logs or tool
  metadata.

Treat pattern or entropy matches as candidates, not proof. Verify candidates in
context without contacting the credential's service. Treat ordinary names and
email addresses in Git's author and committer fields as expected attribution.
Omit those occurrences from findings and counts unless the user explicitly
requests an audit of contributor identities. Apply this exception by field:
evaluate the same value in commit messages, paths, or files in its own context.

## Protect Sensitive Output

Never print a full matched value. Redact it and identify the finding with a
detector name or a one-way digest. Do not place raw findings in the repository,
shell history, command arguments, tool output, or chat output. Store any necessary detailed
artifact under the system temporary directory with restrictive permissions.

## Report

Report:

- exact scope, refs, commit count, surfaces scanned, and shallow-history status;
- severity and confidence;
- first reachable commit, abbreviated object ID, path, and line when available;
- category and redacted evidence;
- whether the value is present at each requested tip or only reachable in its history;
- scanner limitations and uninspected external stores.

Return zero findings only after checking commit metadata, paths, and reachable
blob content. For a shallow repository, explicitly limit zero findings to the
available local fragment and mark older history as uninspected; never describe
it as a complete-history audit. Recommend remediation separately; perform it
only when the user explicitly asks to rewrite history.
