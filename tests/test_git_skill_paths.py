"""Run the Git examples from both language versions against real file names."""

import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest


SKILLS = Path(__file__).resolve().parents[1] / "skills"


def example(skill, command, placeholder):
    def read(filename):
        text = (SKILLS / skill / filename).read_text(encoding="utf-8")
        return next(args for args in re.findall(r"`git ([^`\n]+)`", text)
                    if command in args.split() and args.endswith(placeholder))

    en, zh = read("SKILL.md"), read("SKILL.zh-Hans.md")
    if en != zh:
        raise AssertionError(f"Git examples differ: {en!r} vs {zh!r}")
    return en.replace("...", "-qm selected").split()[:-1]


class GitPathTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="Test", GIT_AUTHOR_EMAIL="test@example.invalid",
                        GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.invalid")
        self.git("init", "-q", "--initial-branch=main", "--template=")

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.repo, env=self.env)

    def test_review_stage_and_commit_only_literal_names(self):
        diff = example("commit-message", "diff", "<paths>")
        add = example("commit-message", "add", "<paths>")
        commit = example("commit-message", "commit", "<paths>")
        selected, sibling = "list[1].tsx", "list1.tsx"
        for name in (selected, sibling, "notes"):
            (self.repo / name).write_text("before\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "initial")
        for name in (selected, sibling, "notes", "new[1].tsx", "new1.tsx"):
            (self.repo / name).write_text("after\n")
        self.git("add", "notes")
        self.git(*add, "new[1].tsx")
        self.assertEqual(self.git("diff", "--cached", "--name-only").splitlines(), [b"new[1].tsx", b"notes"])
        patch = self.git(*diff, selected)
        self.assertIn(selected.encode(), patch)
        self.assertNotIn(sibling.encode(), patch)
        self.git(*commit, selected, "new[1].tsx")
        files = self.git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")
        self.assertEqual(files.splitlines(), [selected.encode(), b"new[1].tsx"])
        self.assertEqual(self.git("diff", "--cached", "--name-only"), b"notes\n")
        self.assertEqual(self.git("diff", "--name-only"), sibling.encode() + b"\n")

    def test_subdirectory_audit_includes_all_copies_and_the_tip(self):
        tree = example("audit-git-history-sensitive-data", "ls-tree", "<commit>")
        sub = self.repo / "nested"
        sub.mkdir()
        (sub / "copy").write_bytes(b"example")
        (self.repo / "original").write_bytes(b"example")
        self.git("add", "-A")
        self.git("commit", "-qm", "two copies")
        blob = self.git("rev-parse", "HEAD:original").strip()
        self.git("mv", "original", "renamed")
        self.git("commit", "-qm", "rename")
        (sub / "copy").unlink()
        self.git("commit", "-qam", "remove one copy")
        sub.mkdir(exist_ok=True)
        matches = []
        for revision in self.git("rev-list", "--reverse", "HEAD").decode().splitlines():
            entries = self.git(*tree, revision, cwd=sub).split(b"\0")
            pairs = (entry.split(b"\t", 1) for entry in entries if entry)
            matches.append({path for header, path in pairs if header.split()[2] == blob})
        self.assertEqual(matches, [{b"nested/copy", b"original"}, {b"nested/copy", b"renamed"}, {b"renamed"}])


if __name__ == "__main__":
    unittest.main()
