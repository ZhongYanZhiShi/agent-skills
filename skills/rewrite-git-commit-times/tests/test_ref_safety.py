"""Exercise rewrite approvals and ref transactions against disposable Git repositories."""

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import rewrite_commit_times as rewrite


class RefSafetyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.archive = self.root / "result.tsv"
        self.rules = self.root / "rules.json"
        self.settings = {
            "timezone": "UTC", "date_scope": "all", "calendar_years": [2026],
            "work_windows": [{"start": "09:00", "end": "18:00"}], "author_emails": ["*"],
        }
        self.rules.write_text(json.dumps(self.settings))
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, LC_ALL="C")
        for role in ("AUTHOR", "COMMITTER"):
            env[f"GIT_{role}_NAME"] = "Test"
            env[f"GIT_{role}_EMAIL"] = "test@example.invalid"
            env[f"GIT_{role}_DATE"] = "2026-01-05T08:00:00Z"
        clean = patch.dict(os.environ, env, clear=True)
        clean.start()
        self.addCleanup(clean.stop)
        self.git("init", "-q", "--initial-branch=main", "--template=")
        self.git("commit", "--allow-empty", "-qm", "sample")
        self.original = self.git("rev-parse", "HEAD")
        for branch in ("source", "result", "other"):
            self.git("branch", branch)

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.repo, text=True).strip()

    def run_script(self, *options, source="source", repo=None):
        argv = ["rewrite", "--repo", str(repo or self.repo), "--source", source, "--target", "result",
                "--rules", str(self.rules), "--map", str(self.archive), *options]
        with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()) as output:
            rewrite.main()
        return json.loads(output.getvalue())

    def test_environment_cannot_redirect_refs_or_objects(self):
        other = shutil.copytree(self.repo, self.root / "other")
        preview = self.run_script()
        before = self.git("count-objects", "-v")
        for key, path in (("GIT_DIR", other / ".git"), ("GIT_COMMON_DIR", other / ".git"),
                          ("GIT_OBJECT_DIRECTORY", other / ".git/objects")):
            with self.subTest(key=key), patch.dict(os.environ, {key: str(path)}):
                with self.assertRaisesRegex(SystemExit, key):
                    self.run_script("--apply", preview["preview_id"])
        for directory in (self.repo, other):
            self.assertEqual(self.git("rev-parse", "result", cwd=directory), self.original)
            self.assertEqual(self.git("count-objects", "-v", cwd=directory), before)
            self.git("fsck", "--no-dangling", cwd=directory)
        self.assertFalse(self.archive.exists())

    def test_same_path_and_tips_do_not_identify_a_repository(self):
        other = shutil.copytree(self.repo, self.root / "other")
        view = self.root / "view"
        view.mkdir()
        pointer = view / ".git"
        pointer.write_text(f"gitdir: {self.repo / '.git'}\n")
        preview = self.run_script(repo=view)
        pointer.write_text(f"gitdir: {other / '.git'}\n")
        with self.assertRaisesRegex(SystemExit, "Preview mismatch"):
            self.run_script("--apply", preview["preview_id"], repo=view)
        self.assertEqual(self.git("rev-parse", "result", cwd=other), self.original)
        self.assertFalse(self.archive.exists())

    def test_source_requires_a_tracked_ref_or_full_id(self):
        for source in ("result^0", "refs/heads/result^{commit}", "source~0", self.original[:10]):
            with self.subTest(source=source), self.assertRaisesRegex(SystemExit, "full commit ID"):
                self.run_script(source=source)
        self.assertEqual(self.run_script(source=self.original)["source_tip"], self.original)

    def test_remote_shorthand_binds_the_default_branch_even_at_the_same_tip(self):
        default = "refs/remotes/origin/HEAD"
        for branch in ("main", "other"):
            self.git("update-ref", f"refs/remotes/origin/{branch}", self.original)
        self.git("symbolic-ref", default, "refs/remotes/origin/main")
        preview = self.run_script(source="origin")
        self.assertEqual(preview["source_tip"], self.original)
        self.git("symbolic-ref", default, "refs/remotes/origin/other")
        with self.assertRaisesRegex(SystemExit, "Preview mismatch"):
            self.run_script("--apply", preview["preview_id"], source="origin")
        self.assertEqual(self.git("rev-parse", "result"), self.original)
        self.assertFalse(self.archive.exists())

    def assert_race_refused(self, change, source="source"):
        preview = self.run_script(source=source)
        lock_index = rewrite.lock_index
        injected = False

        def race(*args):
            nonlocal injected
            if not injected:
                change()
                injected = True
            return lock_index(*args)

        with patch.object(rewrite, "lock_index", race), self.assertRaises(SystemExit):
            self.run_script("--apply", preview["preview_id"], source=source)
        self.assertTrue(injected)
        self.assertEqual(self.git("rev-parse", "result"), self.original)
        self.assertEqual(self.git("rev-parse", "main"), self.original)
        self.assertFalse(self.archive.exists())

    def test_target_becoming_a_symref_at_the_same_oid_is_not_followed_or_replaced(self):
        self.assert_race_refused(lambda: self.git("symbolic-ref", "refs/heads/result", "refs/heads/main"))
        self.assertEqual(self.git("symbolic-ref", "refs/heads/result"), "refs/heads/main")

    def test_checkout_after_validation(self):
        self.assert_race_refused(lambda: self.git("switch", "-q", "result"))
        self.assertEqual(self.git("branch", "--show-current"), "result")

    def test_checkout_in_another_worktree_after_validation(self):
        linked = self.root / "linked tree"
        self.git("worktree", "add", "-q", str(linked), "other")
        self.assert_race_refused(lambda: self.git("switch", "-q", "result", cwd=linked))
        self.assertEqual(self.git("branch", "--show-current", cwd=linked), "result")

    def test_source_alias_and_head_cannot_switch_to_another_branch_at_the_same_oid(self):
        self.git("symbolic-ref", "refs/heads/alias", "refs/heads/source")
        self.assert_race_refused(lambda: self.git("symbolic-ref", "refs/heads/alias", "refs/heads/other"), "alias")
        self.assert_race_refused(lambda: self.git("switch", "-q", "other"), "HEAD")

    def test_busy_index_in_another_worktree_preserves_preexisting_lock(self):
        linked = self.root / "linked"
        self.git("worktree", "add", "-q", str(linked), "other")
        lock = Path(self.git("rev-parse", "--absolute-git-dir", cwd=linked)) / "index.lock"
        lock.write_bytes(b"other process")
        preview = self.run_script()
        with self.assertRaisesRegex(SystemExit, "index already locked"):
            self.run_script("--apply", preview["preview_id"])
        self.assertEqual(lock.read_bytes(), b"other process")
        self.assertFalse((self.repo / ".git/index.lock").exists())
        self.assertEqual(self.git("rev-parse", "result"), self.original)
        self.assertFalse(self.archive.exists())

    def test_checkout_cannot_change_either_index_or_head_through_commit(self):
        (self.repo / "extra").write_bytes(b"only on main")
        self.git("add", "extra")
        self.git("commit", "-qm", "extra file")
        self.git("branch", "linked-source")
        linked = self.root / "linked tree"
        self.git("worktree", "add", "-q", str(linked), "linked-source")
        preview = self.run_script(source="HEAD")
        commit = rewrite.commit_refs

        def during_commit(process):
            for directory in (self.repo, linked):
                for args in (["switch", "result"], ["symbolic-ref", "HEAD", "refs/heads/result"]):
                    result = subprocess.run(["git", *args], cwd=directory, capture_output=True)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(b"lock", result.stderr)
            commit(process)

        with patch.object(rewrite, "commit_refs", during_commit):
            self.run_script("--apply", preview["preview_id"], source="HEAD")
        self.assertEqual(self.git("rev-parse", "result"), preview["proposed_tip"])
        for directory in (self.repo, linked):
            self.assertEqual(self.git("rev-parse", "HEAD", cwd=directory), preview["source_tip"])
            self.assertEqual(self.git("status", "--porcelain", cwd=directory), "")
            self.assertEqual((directory / "extra").read_bytes(), b"only on main")
        self.git("switch", "-q", "result", cwd=linked)  # locks were released

    def test_unmatched_filters_do_not_offer_to_overwrite_a_target(self):
        tip = self.git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "target only")
        self.git("update-ref", "refs/heads/result", tip)
        for filters in ({"author_emails": ["other@example.invalid"]},
                        {"date_scope": {"start": "2026-01-06", "end": "2026-01-06"}}):
            with self.subTest(filters=filters):
                self.rules.write_text(json.dumps(self.settings | filters))
                preview = self.run_script()
                self.assertEqual(preview["selected_commits"], 0)
                self.assertEqual(preview["target_update"], "no-match")
                self.assertEqual(preview["proposed_tip"], tip)
                self.assertFalse(preview["requires_target_overwrite"])
                with self.assertRaisesRegex(SystemExit, "no commits match"):
                    self.run_script("--apply", preview["preview_id"], "--allow-target-overwrite")
                self.assertEqual(self.git("rev-parse", "result"), tip)
                self.assertFalse(self.archive.exists())


if __name__ == "__main__":
    unittest.main()
