# Commit selected staged paths

Use only for an authorized commit of staged versions when unrelated paths are
also staged. Work at the repository root. Resolve the complete path list first,
including both sides of renames. Stop on conflicts or an in-progress Git operation.

1. In the original index, save the tree ID from `git write-tree` and the current
   HEAD. Note the remaining staged and unstaged diffs.
2. In a subshell, set `GIT_INDEX_FILE` to a **new, nonexistent** file in a private
   temporary directory outside the repository. Initialize it with `git read-tree HEAD`
   (use `git read-tree --empty` only for an unborn branch).
3. Run `git --literal-pathspecs restore --staged --source=<saved-tree> -- <paths>`.
   This copies staged additions, changes and deletions into the isolated index.
4. Review `git diff --cached` there. Confirm HEAD and the selected versions are
   unchanged, then commit that index **without path arguments**. Stop on any
   failure. Keep hooks enabled.
5. Leave the subshell and remove only the temporary index and directory.
   Verify the commit, original index and working files. The original staged
   versions now match HEAD for committed paths. Other staged changes and any
   unstaged edits must remain. Never reset the original index to hide a discrepancy.
