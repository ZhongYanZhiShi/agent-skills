"""Check the dry-run schedule against real Git commits and the apply TSV."""

import json
import os
from datetime import datetime
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "rewrite_commit_times.py"
sys.path.insert(0, str(SCRIPT.parent))
import rewrite_commit_times as rewrite


def both(stamp):
    return (stamp, stamp)


class WorkWindowTests(unittest.TestCase):
    def check_schedule(self, windows, source_dates, expected, reused, zone="America/New_York"):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
            env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                       GIT_AUTHOR_NAME="Test", GIT_AUTHOR_EMAIL="test@example.invalid",
                       GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.invalid")

            def git(*args, dates=None, stdin=""):
                git_env = env
                if dates is not None:
                    git_env = env | {"GIT_AUTHOR_DATE": dates[0], "GIT_COMMITTER_DATE": dates[1]}
                return subprocess.run(["git", *args], cwd=repo, env=git_env, input=stdin,
                                      capture_output=True, text=True, check=True).stdout.strip()

            git("init", "-q", "--initial-branch=source", "--template=")
            tree = git("mktree")
            originals = []
            for dates in source_dates:
                parent = ["-p", originals[-1]] if originals else []
                originals.append(git("commit-tree", tree, *parent, "-m", "sample", dates=dates))
            git("update-ref", "refs/heads/source", originals[-1])
            git("branch", "result", originals[-1])
            rules = repo / "rules.json"
            rules.write_text(json.dumps({
                "timezone": zone, "date_scope": "all", "calendar_years": [2026],
                "workdays": ["2026-03-08", "2026-11-01", "2026-10-04"],
                "work_windows": [dict(start=s, end=e) for s, e in windows], "author_emails": ["*"],
            }))
            archive = repo / "map.tsv"
            command = [sys.executable, str(SCRIPT), "--repo", tmp, "--source", "source",
                       "--target", "result", "--rules", str(rules), "--map", str(archive)]

            def run(*options):
                result = subprocess.run([*command, *options], env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                return json.loads(result.stdout)

            preview = run()
            self.assertEqual(git("rev-parse", "result"), originals[-1])
            self.assertFalse(archive.exists())
            self.assertEqual(preview["source_tip"], originals[-1])
            self.assertEqual(preview["target_tip"], originals[-1])
            self.assertEqual(preview["target_only_commits"], 0)
            self.assertFalse(preview["requires_target_overwrite"])
            self.assertEqual(preview["rebuilt_commits"], reused.count(False))
            self.assertEqual(preview["changed_commits"], sum(
                a != b for a, b in zip(source_dates, expected, strict=True)
            ))
            self.assertEqual(preview["selected_commits"], len(originals))
            self.assertEqual(preview["first_result"], expected[0][1])
            self.assertEqual(preview["last_result"], expected[-1][1])
            for i, key in enumerate(("changed_author_dates", "changed_committer_dates")):
                moved = sum(datetime.fromisoformat(before[i]) != datetime.fromisoformat(after[i])
                            for before, after in zip(source_dates, expected, strict=True))
                self.assertEqual(preview[key], moved)
            # The public summary shows the first and last committer times only.
            with patch.dict(os.environ, env, clear=True):
                commits = rewrite.load_commits(rewrite.Repository.discover(repo), "source")
            plan, _ = rewrite.calculate_schedule(commits, rewrite.load_rules(rules))
            self.assertEqual([(a.isoformat(), c.isoformat()) for a, c in plan], expected)

            applied = run("--apply", preview["preview_id"])
            for key in preview.keys() - {"mode"}:
                self.assertEqual(applied[key], preview[key], key)
            results = git("rev-list", "--reverse", "result").splitlines()
            self.assertEqual(applied["new_tip"], results[-1])
            self.assertEqual(preview["proposed_tip"], results[-1])
            self.assertEqual(git("rev-parse", "source"), originals[-1])
            rows = archive.read_text().splitlines()[2:]
            parent = []
            for original, result, before, after, reuse, row in zip(
                originals, results, source_dates, expected, reused, rows, strict=True
            ):
                self.assertEqual(result, git("commit-tree", tree, *parent, "-m", "sample", dates=after))
                parent = ["-p", result]
                self.assertEqual(original == result, reuse)
                # Some Git versions spell zero offset as Z. Keep all offset values intact.
                stored = tuple(datetime.fromisoformat(field.replace("Z", "+00:00")).isoformat()
                               for field in git("show", "-s", "--format=%aI %cI", result).split())
                self.assertEqual(stored, after)
                self.assertEqual(row.split("\t"), [original, result, before[0], stored[0], before[1], stored[1]])

    def test_entire_gap_then_later_window(self):
        self.check_schedule([("02:00", "03:00"), ("09:00", "10:00")],
                            [both("2026-03-08T01:55:00-05:00")], [both("2026-03-08T09:00:00-04:00")], [False])

    def test_entire_gap_then_next_workday(self):
        self.check_schedule([("02:00", "03:00")],
                            [both("2026-03-08T01:55:00-05:00")], [both("2026-03-09T02:00:00-04:00")], [False])

    def test_partial_gap(self):
        self.check_schedule([("02:30", "03:15")],
                            [both("2026-03-08T01:55:00-05:00")], [both("2026-03-08T03:00:00-04:00")], [False])

    def test_half_hour_gap(self):
        self.check_schedule([("02:15", "02:45")],
                            [both("2026-10-04T01:55:00+10:30")], [both("2026-10-04T02:30:00+11:00")],
                            [False], zone="Australia/Lord_Howe")

    def test_both_occurrences_of_one_window(self):
        self.check_schedule([("01:30", "01:45")],
                            [both("2026-11-01T01:10:00-04:00"), both("2026-11-01T01:50:00-04:00")],
                            [both("2026-11-01T01:30:00-04:00"), both("2026-11-01T01:30:00-05:00")], [False, False])

    def test_previous_plus_one_second_crosses_fold(self):
        first = both("2026-11-01T01:59:59-04:00")
        self.check_schedule([("01:00", "02:00")], [first, first],
                            [first, both("2026-11-01T01:00:00-05:00")], [True, False])

    def test_reuse_and_preserve_offsets_in_repeated_hour(self):
        first = both("2026-11-01T05:45:00+00:00")
        second = both("2026-11-01T07:10:00+01:00")
        self.check_schedule([("01:00", "02:00")], [first, second], [first, second], [True, True])

    def test_independent_fields_and_parent_only_rebuild(self):
        author = "2026-11-02T15:00:00+00:00"
        committer = "2026-11-02T16:00:00+01:00"
        child = ("2026-11-02T11:00:00-05:00", "2026-11-02T17:00:00+01:00")
        for source, expected in [
            (("2026-11-02T13:00:00+00:00", committer), ("2026-11-02T09:00:00-05:00", committer)),
            ((author, "2026-11-02T13:00:00+00:00"), (author, "2026-11-02T09:00:00-05:00")),
        ]:
            with self.subTest(source=source):
                self.check_schedule([("09:00", "12:00")], [source, child], [expected, child], [False, False])

    def test_each_field_follows_only_its_own_previous_instant(self):
        first = ("2026-11-01T06:45:00+00:00", "2026-11-01T05:15:00+00:00")
        second = both("2026-11-01T05:30:00+00:00")
        expected = ("2026-11-01T01:45:01-05:00", second[1])
        for parent, after in [(first, expected), (first[::-1], expected[::-1])]:
            with self.subTest(parent=parent):
                self.check_schedule([("01:00", "02:00")], [parent, second], [parent, after], [True, False])


if __name__ == "__main__":
    unittest.main()
