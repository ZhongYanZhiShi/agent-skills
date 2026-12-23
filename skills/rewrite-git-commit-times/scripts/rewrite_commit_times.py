"""Rewrite selected Git commit times into configured working windows."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import signal
import subprocess
import sys
import tempfile
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from itertools import pairwise
from pathlib import Path
from typing import Iterator, TextIO
from zoneinfo import ZoneInfo


@dataclass(frozen=True)
class Window:
    start: int
    end: int


@dataclass(frozen=True)
class DateScope:
    start: date
    end: date

    def contains(self, day: date) -> bool:
        return self.start <= day <= self.end

    def describe(self) -> str:
        if self.start == self.end:
            return self.start.isoformat()
        return f"{self.start.isoformat()}..{self.end.isoformat()}"


@dataclass(frozen=True)
class Rules:
    timezone: ZoneInfo
    holidays: frozenset[date]
    workdays: frozenset[date]
    windows: tuple[Window, ...]
    scope: DateScope | None
    author_emails: frozenset[str]
    calendar_years: frozenset[int] | None
    file_digest: str

    def is_workday(self, day: date) -> bool:
        if self.calendar_years is not None and day.year not in self.calendar_years:
            raise ValueError(
                f"holiday calendar missing for year {day.year}; load its official "
                "schedule, update calendar_years, and re-run dry-run before applying"
            )
        if day in self.workdays:
            return True
        if day in self.holidays:
            return False
        return day.weekday() < 5

    def is_allowed(self, value: datetime) -> bool:
        local = value.astimezone(self.timezone)
        second = local.hour * 3600 + local.minute * 60 + local.second
        return self.is_workday(local.date()) and any(
            window.start <= second < window.end for window in self.windows
        )

    def move_forward(self, value: datetime) -> datetime:
        instant = value.astimezone(timezone.utc)
        while True:
            local = instant.astimezone(self.timezone)
            second = local.hour * 3600 + local.minute * 60 + local.second
            boundary = 24 * 3600
            if self.is_workday(local.date()):
                for window in self.windows:
                    if second < window.start:
                        boundary = window.start
                        break
                    if second < window.end:
                        return local

            # The next window or midnight may be preceded by an IANA offset change.
            # Recheck the local calendar at the first second with the new offset.
            step = boundary - second
            next_local = (instant + timedelta(seconds=step)).astimezone(self.timezone)
            offset = local.utcoffset()
            if next_local.utcoffset() != offset:
                low, high = 1, step
                while low < high:
                    mid = (low + high) // 2
                    probe = (instant + timedelta(seconds=mid)).astimezone(self.timezone)
                    if probe.utcoffset() == offset:
                        low = mid + 1
                    else:
                        high = mid
                step = low
            instant += timedelta(seconds=step)

    def adjust(self, value: datetime, previous: datetime | None) -> datetime:
        candidate = self.move_forward(value)
        if previous is not None and candidate.timestamp() <= previous.timestamp():
            candidate = self.move_forward(previous.astimezone(timezone.utc) + timedelta(seconds=1))
        return value if candidate.timestamp() == value.timestamp() else candidate

    def selects(self, commit: Commit) -> bool:
        local_day = commit.committer_date.astimezone(self.timezone).date()
        in_scope = self.scope is None or self.scope.contains(local_day)
        author_matches = (
            "*" in self.author_emails or commit.author_email in self.author_emails
        )
        return in_scope and author_matches

    def describe_scope(self) -> str:
        return "all" if self.scope is None else self.scope.describe()


@dataclass(frozen=True)
class Commit:
    oid: str
    tree: str
    parent: str | None
    author_name: str
    author_email: str
    author_date: datetime
    committer_name: str
    committer_email: str
    committer_date: datetime
    message: bytes
    signed: bool


@dataclass(frozen=True)
class Repository:
    path: Path
    git_dir: Path
    common_dir: Path
    objects: Path
    directory_ids: tuple[tuple[int, int], ...]

    @classmethod
    def discover(cls, path: Path) -> Repository:
        # Refuse redirection, including quarantined objects inherited from a hook.
        for key in ("GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
                    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_QUARANTINE_PATH", "GIT_NAMESPACE",
                    "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_REPLACE_REF_BASE"):
            if key in os.environ:
                raise SystemExit(f"Unset {key} before using --repo. Review a new dry-run.")
        output = subprocess.check_output(
            ["git", "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir",
             "--git-path", "objects"], cwd=path,
        )
        dirs = output.removesuffix(b"\n").split(b"\n")
        if len(dirs) != 3:
            raise SystemExit("Cannot identify repository directories unambiguously.")
        git_dir, common, objects = (Path(os.fsdecode(line)).resolve(strict=True) for line in dirs)
        stats = (p.stat() for p in (git_dir, common, objects))
        return cls(path, git_dir, common, objects, tuple((s.st_dev, s.st_ino) for s in stats))

    def environment(self, git_dir: Path | None = None) -> dict[str, str]:
        # Pin every Git invocation even if a .git file is redirected during the run.
        return os.environ | {
            "LC_ALL": "C", "GIT_DIR": str(git_dir or self.git_dir),
            "GIT_COMMON_DIR": str(self.common_dir), "GIT_OBJECT_DIRECTORY": str(self.objects),
        }

    def check_identity(self) -> None:
        if self.discover(self.path) != self:
            raise SystemExit("Repository changed. Review a new dry-run before applying.")


def run_git(
    repo: Repository,
    args: list[str],
    *,
    input_bytes: bytes | None = None,
    git_dir: Path | None = None,
) -> bytes:
    return subprocess.run(
        ["git", *args],
        cwd=repo.path, env=repo.environment(git_dir),
        input=input_bytes,
        capture_output=True,
        check=True,
    ).stdout


def parse_time(value: str, *, allow_24: bool = False) -> int:
    if allow_24 and value == "24:00":
        return 24 * 3600
    parsed = time.fromisoformat(value)
    if parsed.tzinfo is not None:
        raise ValueError(f"time must not include an offset: {value}")
    return parsed.hour * 3600 + parsed.minute * 60 + parsed.second


def expand_dates(values: list[object]) -> frozenset[date]:
    result: set[date] = set()
    for value in values:
        if isinstance(value, str):
            result.add(date.fromisoformat(value))
            continue
        if not isinstance(value, dict) or set(value) != {"start", "end"}:
            raise ValueError("dates must be YYYY-MM-DD or {start, end}")
        current = date.fromisoformat(str(value["start"]))
        end = date.fromisoformat(str(value["end"]))
        if end < current:
            raise ValueError(f"date range ends before it starts: {value}")
        while current <= end:
            result.add(current)
            current += timedelta(days=1)
    return frozenset(result)


def load_rules(path: Path) -> Rules:
    raw_rules = path.read_bytes()
    payload = json.loads(raw_rules.decode("utf-8"))
    timezone = ZoneInfo(payload["timezone"])
    holidays = expand_dates(payload.get("holidays", []))
    workdays = expand_dates(payload.get("workdays", []))
    overlap = holidays & workdays
    if overlap:
        raise ValueError(
            f"dates cannot be both holidays and workdays: {sorted(overlap)}"
        )

    windows = []
    for raw in payload.get("work_windows", []):
        start = parse_time(raw["start"])
        end = parse_time(raw["end"], allow_24=True)
        if start >= end:
            raise ValueError(
                "work windows must be non-crossing half-open ranges; split "
                "cross-midnight ranges"
            )
        windows.append(Window(start, end))
    windows.sort(key=lambda item: item.start)
    if not windows:
        raise ValueError("at least one work window is required")
    for previous, current in pairwise(windows):
        if current.start < previous.end:
            raise ValueError("work windows must not overlap")

    today = datetime.now(timezone).date()
    raw_scope = payload.get("date_scope")
    if raw_scope is None:
        scope = DateScope(today, today)
    elif raw_scope == "all":
        scope = None
    elif isinstance(raw_scope, dict) and set(raw_scope) == {"start", "end"}:
        scope = DateScope(
            date.fromisoformat(str(raw_scope["start"])),
            date.fromisoformat(str(raw_scope["end"])),
        )
        if scope.end < scope.start:
            raise ValueError("date_scope ends before it starts")
    else:
        raise ValueError("date_scope must be 'all' or {start, end}")

    if raw_scope is not None and "calendar_years" not in payload:
        raise ValueError("explicit date_scope requires calendar_years")
    raw_years = payload.get("calendar_years")
    if raw_years is None:
        if scope != DateScope(today, today):
            raise ValueError("null calendar_years is only allowed for implicit-today rules")
        calendar_years = None
    else:
        if (
            not isinstance(raw_years, list)
            or not raw_years
            or not all(type(year) is int and 1 <= year <= 9999 for year in raw_years)
        ):
            raise ValueError(
                "calendar_years must be a non-empty list of integer years (1..9999)"
            )
        calendar_years = frozenset(raw_years)

    raw_authors = payload.get("author_emails")
    if (
        not isinstance(raw_authors, list)
        or not raw_authors
        or not all(isinstance(value, str) and value for value in raw_authors)
    ):
        raise ValueError("author_emails must be a non-empty string list")
    author_emails = frozenset(raw_authors)
    if "*" in author_emails and len(author_emails) != 1:
        raise ValueError("'*' must be the only author_emails entry")

    return Rules(
        timezone,
        holidays,
        workdays,
        tuple(windows),
        scope,
        author_emails,
        calendar_years,
        hashlib.sha256(raw_rules).hexdigest(),
    )


def parse_commit(repo: Repository, oid: str) -> Commit:
    raw = run_git(repo, ["cat-file", "commit", oid])
    header, message = raw.split(b"\n\n", 1)
    header_names = {
        line.split(b" ", 1)[0]
        for line in header.splitlines()
        if not line.startswith(b" ")
    }
    unsupported = header_names - {
        b"tree", b"parent", b"author", b"committer", b"gpgsig"
    }
    if unsupported:
        names = ", ".join(
            name.decode("ascii", "backslashreplace") for name in sorted(unsupported)
        )
        raise ValueError(
            f"unsupported commit headers in {oid}: {names}; branches unchanged. "
            "Use a workflow that preserves these headers."
        )
    fields = (
        run_git(
            repo,
            [
                "show",
                "-s",
                "--format=%T%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI",
                oid,
            ],
        )
        .decode()
        .rstrip("\n")
        .split("\0")
    )
    (
        tree,
        parents,
        author_name,
        author_email,
        author_date,
        committer_name,
        committer_email,
        committer_date,
    ) = fields
    parent_list = parents.split()
    if len(parent_list) > 1:
        raise ValueError(f"merge commit is not supported: {oid}")
    return Commit(
        oid=oid,
        tree=tree,
        parent=parent_list[0] if parent_list else None,
        author_name=author_name,
        author_email=author_email,
        author_date=datetime.fromisoformat(author_date),
        committer_name=committer_name,
        committer_email=committer_email,
        committer_date=datetime.fromisoformat(committer_date),
        message=message,
        signed=b"gpgsig" in header_names,
    )


def format_git_date(value: datetime) -> str:
    return value.isoformat(timespec="seconds")


def metadata_digest(commit: Commit) -> str:
    digest = hashlib.sha256()
    for value in (
        commit.tree,
        commit.author_name,
        commit.author_email,
        commit.committer_name,
        commit.committer_email,
    ):
        digest.update(value.encode())
        digest.update(b"\0")
    digest.update(commit.message)
    return digest.hexdigest()


def normalize_target(repo: Repository, target: str) -> str:
    name = target.removeprefix("refs/heads/")
    run_git(repo, ["check-ref-format", "--branch", name])
    ref = run_git(
        repo, ["rev-parse", "--verify", "--symbolic-full-name", f"refs/heads/{name}"]
    ).decode().strip()
    if ref != f"refs/heads/{name}":
        raise SystemExit("Use separate source and target refs. The target must be a direct local branch.")
    return ref


def ref_chain(repo: Repository, ref: str, resolved: str, git_dir: Path | None = None) -> tuple[str, ...]:
    refs = [ref]
    while ref != resolved:
        ref = run_git(repo, ["symbolic-ref", "--no-recurse", ref], git_dir=git_dir).decode().strip()
        if ref in refs:
            raise SystemExit("Symbolic ref cycle. Review a new dry-run.")
        refs.append(ref)
    return tuple(refs)


@dataclass(frozen=True)
class Source:
    name: str
    refs: tuple[str, ...]
    oid: str

    @classmethod
    def resolve(cls, repo: Repository, name: str) -> Source:
        # Git can return success with an empty symbolic name for both ambiguous
        # refs and revision expressions. Only a complete object ID can be unbound.
        query = subprocess.run(
            ["git", "-c", "core.warnAmbiguousRefs=true", "rev-parse", "--verify",
             "--symbolic-full-name", "--end-of-options", name],
            cwd=repo.path, env=repo.environment(), capture_output=True,
        )
        if b"ambiguous" in query.stderr:
            raise SystemExit("Source is ambiguous. Use a fully qualified ref or commit ID.")
        if query.returncode:
            raise SystemExit("Cannot resolve source. Use an existing ref or full commit ID.")
        resolved = query.stdout.decode().strip()
        oid = run_git(repo, ["rev-parse", "--verify", "--end-of-options", resolved or name]).decode().strip()
        if not resolved:
            if name.lower() != oid:
                raise SystemExit("Use a named source ref, HEAD or full commit ID, not a revision expression.")
            return cls(name, (), oid)

        # Keep the spelling before dereferencing too. An alias or HEAD may
        # switch to a different branch without changing the original branch.
        ref = "HEAD"
        if name != "HEAD":
            choices = {name, f"refs/{name}", f"refs/heads/{name}", f"refs/tags/{name}",
                       f"refs/remotes/{name}", f"refs/remotes/{name}/HEAD"}
            matches = run_git(repo, ["for-each-ref", "--format=%(refname)", "--", *choices])
            exact = choices.intersection(matches.decode().splitlines())
            if len(exact) != 1:
                raise SystemExit("Use an unambiguous source ref, HEAD or full commit ID.")
            ref, = exact
        return cls(name, ref_chain(repo, ref, resolved), oid)


def load_commits(repo: Repository, source: str) -> list[Commit]:
    if run_git(repo, ["rev-parse", "--is-shallow-repository"]).strip() == b"true":
        raise ValueError(
            "shallow repository is not supported; use complete history before "
            "rewriting time; objects and branches unchanged"
        )
    merge_count = int(
        run_git(repo, ["rev-list", "--count", "--merges", source]).strip()
    )
    if merge_count:
        raise ValueError(
            "source contains merges; resolve the topology before rewriting time"
        )
    oids = run_git(repo, ["rev-list", "--reverse", source]).decode().splitlines()
    if not oids:
        raise ValueError("source has no commits")
    return [parse_commit(repo, oid) for oid in oids]


def calculate_schedule(
    commits: list[Commit],
    rules: Rules,
) -> tuple[list[tuple[datetime, datetime]], dict[str, int]]:
    schedule = []
    previous_selected_author = None
    previous_selected_committer = None
    selected = 0
    changed_author = 0
    changed_committer = 0
    signature_loss = 0
    changed = 0
    rebuilt = 0

    for commit in commits:
        if rules.selects(commit):
            selected += 1
            author = rules.adjust(commit.author_date, previous_selected_author)
            committer = rules.adjust(
                commit.committer_date,
                previous_selected_committer,
            )
            previous_selected_author = author
            previous_selected_committer = committer
        else:
            author = commit.author_date
            committer = commit.committer_date
        author_changed = author.timestamp() != commit.author_date.timestamp()
        committer_changed = committer.timestamp() != commit.committer_date.timestamp()
        changed_author += author_changed
        changed_committer += committer_changed
        if author_changed or committer_changed:
            changed += 1
        if changed:
            rebuilt += 1
            signature_loss += commit.signed
        schedule.append((author, committer))

    return schedule, {
        "selected_commits": selected,
        "changed_commits": changed,
        "rebuilt_commits": rebuilt,
        "changed_author_dates": changed_author,
        "changed_committer_dates": changed_committer,
        "signatures_invalidated": signature_loss,
    }


def prepare_commits(
    repo: Repository,
    commits: list[Commit],
    schedule: list[tuple[datetime, datetime]],
    rebuilt: int,
) -> tuple[str, dict[str, bytes]]:
    """Ask Git to hash the exact unsigned objects without writing them."""
    objects = {}
    if not rebuilt:
        return commits[-1].oid, objects
    first = len(commits) - rebuilt
    parent = commits[first].parent
    for index in range(first, len(commits)):
        source = commits[index]
        author, committer = schedule[index]
        header = f"tree {source.tree}\n"
        if parent:
            header += f"parent {parent}\n"
        header += (
            f"author {source.author_name} <{source.author_email}> {int(author.timestamp())} {author:%z}\n"
            f"committer {source.committer_name} <{source.committer_email}> "
            f"{int(committer.timestamp())} {committer:%z}\n\n"
        )
        data = header.encode() + source.message
        parent = run_git(repo, ["hash-object", "-t", "commit", "--stdin"], input_bytes=data).decode().strip()
        objects[parent] = data
    assert parent is not None
    return parent, objects


def write_map(
    output: TextIO,
    old_target: str,
    rows: list[tuple[Commit, Commit]],
) -> None:
    lines = [
        f"# previous_target={old_target}",
        (
            "# source\tnew\tauthor_before\tauthor_after"
            "\tcommitter_before\tcommitter_after"
        ),
    ]
    for source, result in rows:
        lines.append(
            "\t".join(
                (
                    source.oid,
                    result.oid,
                    format_git_date(source.author_date),
                    format_git_date(result.author_date),
                    format_git_date(source.committer_date),
                    format_git_date(result.committer_date),
                )
            )
        )
    output.write("\n".join(lines) + "\n")


def worktree_heads(repo: Repository, target_ref: str) -> dict[Path, tuple[str, tuple[str, ...]]]:
    """Include HEAD's intermediate aliases as well as its final branch."""
    records = run_git(repo, ["worktree", "list", "--porcelain", "-z"])
    heads = {}
    for index, record in enumerate(records.rstrip(b"\0").split(b"\0\0")):
        fields = dict(field.partition(b" ")[::2] for field in record.split(b"\0"))
        if b"bare" in fields:
            continue
        branch = fields.get(b"branch", b"").decode()
        if branch == target_ref:
            raise SystemExit(f"target branch is checked out in a worktree: {target_ref}")
        git_dir = repo.common_dir
        if index:
            linked = Repository.discover(Path(os.fsdecode(fields[b"worktree"])))
            git_dir = linked.git_dir
            if linked.common_dir != repo.common_dir or git_dir in heads:
                raise SystemExit("Worktree registration changed. Check worktrees before retrying.")
        refs = ref_chain(repo, "HEAD", branch or "HEAD", git_dir)
        heads[git_dir] = fields[b"HEAD"].decode(), refs
    return heads


@contextmanager
def prepared_refs(
    repo: Repository, git_dir: Path, commands: str,
) -> Iterator[subprocess.Popen[bytes]]:
    """Hold Git's locks through the final identity checks. Only an explicit commit writes refs."""
    args = ["git", "update-ref", "--no-deref", "-z", "--stdin", "-m",
            "rewrite selected commit times into work windows"]
    with tempfile.TemporaryFile() as errors, subprocess.Popen(
        args, cwd=repo.path, env=repo.environment(git_dir),
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors,
    ) as process:
        assert process.stdin and process.stdout
        try:
            process.stdin.write(f"start\0{commands}prepare\0".encode())
            process.stdin.flush()
            if process.stdout.readline() != b"start: ok\n" or process.stdout.readline() != b"prepare: ok\n":
                process.communicate()
                errors.seek(0)
                raise SystemExit(errors.read().decode(errors="replace").strip() or "Cannot prepare ref update.")
            yield process
        finally:
            if process.poll() is None:
                process.communicate(b"abort\0")


def commit_refs(process: subprocess.Popen[bytes]) -> None:
    reply, _ = process.communicate(b"commit\0")
    if process.returncode or reply.strip() != b"commit: ok":
        raise RuntimeError(f"Git did not confirm the commit (exit {process.returncode})")


def remove_owned_file(path: Path, identity: os.stat_result) -> None:
    try:
        if os.path.samestat(identity, path.lstat()):
            path.unlink()
    except FileNotFoundError:
        pass


def lock_index(directory: Path, locks: ExitStack) -> None:
    # git switch updates the index and files before locking HEAD. Reserve the
    # index first so a competing checkout cannot leave a half-switched tree.
    if (directory / "index").is_symlink():
        raise SystemExit("Cannot safely lock a symlinked worktree index.")
    path = directory / "index.lock"
    try:
        with path.open("xb") as lock:
            locks.callback(remove_owned_file, path, os.fstat(lock.fileno()))
    except FileExistsError:
        raise SystemExit(f"Worktree index already locked: {path}. Branches unchanged.") from None


def update_target_with_map(
    repo: Repository,
    source: Source,
    target_ref: str,
    old_target: str,
    new_tip: str,
    map_path: Path | None,
    rows: list[tuple[Commit, Commit]],
) -> Path:
    if map_path is None:
        mapping = tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", delete=False,
            prefix=f"rewrite-git-commit-times-{new_tip[:12]}-", suffix=".tsv",
        )
        map_path = Path(mapping.name)
    else:
        try:
            mapping = map_path.open("x", encoding="utf-8")
        except FileExistsError:
            raise SystemExit(f"Mapping already exists: {map_path}. Choose another --map path.") from None

    retain_on_error = False
    identity = os.fstat(mapping.fileno())
    try:
        with mapping:
            write_map(mapping, old_target, rows)
        heads = worktree_heads(repo, target_ref)
        transaction = f"update {target_ref}\0{new_tip}\0{old_target}\0"
        checks = {ref: source.oid for ref in source.refs if ref != "HEAD"}
        if source.refs == ("HEAD",) and repo.git_dir not in heads:
            checks["HEAD"] = source.oid  # detached HEAD in a bare repository
        for oid, refs in heads.values():
            for alias in refs[1:-1]:
                checks.setdefault(alias, oid)
        for ref, oid in checks.items():
            transaction += f"verify {ref}\0{oid}\0"
        with ExitStack() as locks:
            for directory in heads:
                lock_index(directory, locks)
            for directory, (oid, refs) in heads.items():
                verify = (f"verify HEAD\0{oid}\0" if oid.strip("0")
                          else f"symref-verify HEAD\0{refs[-1]}\0")
                if directory != repo.common_dir:
                    # Git rejects worktrees/<id>/HEAD in update-ref transactions.
                    locks.enter_context(prepared_refs(repo, directory, verify))
                elif len(refs) == 1 or refs[1] not in checks:
                    # Git already locks HEAD when verifying its referent.
                    transaction += verify
            pending = locks.enter_context(prepared_refs(repo, repo.common_dir, transaction))
            repo.check_identity()
            # An old-OID check alone accepts a new symbolic ref at the same commit.
            normalize_target(repo, target_ref)
            if Source.resolve(repo, source.name) != source or worktree_heads(repo, target_ref) != heads:
                raise SystemExit("Source or worktree changed. Review a new dry-run before applying.")
            retain_on_error = True
            commit_refs(pending)
    except BaseException as error:
        if retain_on_error:
            raise SystemExit(
                f"git update-ref outcome unknown ({error}). Check before retrying.\n"
                f"map={map_path.absolute()}\ntarget={target_ref}\n"
                f"previous_target={old_target}\nnew_tip={new_tip}"
            ) from error
        remove_owned_file(map_path, identity)
        raise
    return map_path


def self_test() -> None:
    from unittest.mock import patch

    rules = Rules(
        ZoneInfo("Asia/Shanghai"),
        frozenset({date(2026, 1, 1)}),
        frozenset({date(2026, 1, 4)}),
        (
            Window(parse_time("09:00"), parse_time("12:00")),
            Window(parse_time("14:00"), parse_time("18:00")),
        ),
        DateScope(date(2026, 1, 1), date(2026, 1, 31)),
        frozenset({"*"}),
        frozenset({2026}),
        "fixture",
    )
    assert rules.is_allowed(datetime.fromisoformat("2026-01-04T10:00:00+08:00"))
    assert not rules.is_allowed(datetime.fromisoformat("2026-01-01T10:00:00+08:00"))
    assert rules.move_forward(
        datetime.fromisoformat("2026-01-05T08:00:00+08:00")
    ) == datetime.fromisoformat("2026-01-05T09:00:00+08:00")
    assert rules.move_forward(
        datetime.fromisoformat("2026-01-05T12:30:00+08:00")
    ) == datetime.fromisoformat("2026-01-05T14:00:00+08:00")
    assert rules.move_forward(
        datetime.fromisoformat("2026-01-05T18:00:00+08:00")
    ) == datetime.fromisoformat("2026-01-06T09:00:00+08:00")

    with tempfile.TemporaryDirectory(prefix="commit-times-test-") as tmp:
        repo = Path(tmp)
        env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        env |= {"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                "TMPDIR": tmp, "TEMP": tmp, "TMP": tmp}

        def git(*args: str, input_bytes: bytes | None = None) -> bytes:
            return subprocess.run(
                ["git", *args], cwd=repo, env=env, input=input_bytes,
                capture_output=True, check=True,
            ).stdout.strip()

        git("init", "-q", "--initial-branch=main", "--template=")
        tree = git("mktree", input_bytes=b"").decode()
        header = (
            f"tree {tree}\n"
            "author Test <test@example.invalid> 1767571200 +0800\n"
            "committer Test <test@example.invalid> 1767571200 +0800\n"
        ).encode()
        raw = header + b"\nfixture\n"
        oid = git("hash-object", "-t", "commit", "-w", "--stdin", input_bytes=raw).decode()
        for branch in ("main", "source", "result"):
            git("update-ref", f"refs/heads/{branch}", oid)
        git("symbolic-ref", "refs/heads/alias", "refs/heads/source")
        rules_path = repo / "rules.json"
        rules_payload = {
            "timezone": "Asia/Shanghai", "date_scope": "all", "author_emails": ["*"],
            "work_windows": [{"start": "09:00", "end": "18:00"}],
            "calendar_years": [2026],
        }
        rules_path.write_text(json.dumps(rules_payload))
        command = [sys.executable, str(Path(__file__).resolve()), "--repo", str(repo),
                   "--rules", str(rules_path)]
        preview_command = [*command, "--source", "source", "--target", "result"]

        def reviewed(cmd: list[str]) -> list[str]:
            preview = json.loads(subprocess.check_output(cmd, env=env))
            return [*cmd, "--apply", preview["preview_id"]]

        def apply(*args: str) -> dict:
            result = subprocess.run([*reviewed(preview_command), *args], env=env, capture_output=True, text=True)
            assert result.returncode == 0, result.stderr
            return json.loads(result.stdout)

        for source, target in (("source", "source"), ("alias", "source"), ("source", "alias")):
            result = subprocess.run(
                [*command, "--source", source, "--target", target, "--apply", "invalid"],
                env=env, capture_output=True, text=True,
            )
            assert result.returncode != 0 and "source and target" in result.stderr
            assert git("rev-parse", "source").decode() == oid

        def expect_refusal(cmd: list[str], reason: str) -> None:
            path = repo / "refused.tsv"
            refs, objects = git("show-ref"), git("count-objects", "-v")
            result = subprocess.run([*cmd, "--map", str(path)], env=env, capture_output=True, text=True)
            assert result.returncode and reason in result.stderr, result.stderr
            assert git("show-ref") == refs and git("count-objects", "-v") == objects
            assert not path.exists()

        competing_tip = git("hash-object", "-t", "commit", "-w", "--stdin",
                            input_bytes=header + b"\nconcurrent update\n").decode()
        git("update-ref", "refs/heads/result", competing_tip, oid)
        expect_refusal(reviewed(preview_command), "--allow-target-overwrite")
        git("update-ref", "refs/heads/result", oid, competing_tip)
        git("update-ref", "refs/tags/source", competing_tip)
        expect_refusal(preview_command, "ambiguous")
        git("update-ref", "-d", "refs/tags/source", competing_tip)

        signed = git("hash-object", "-t", "commit", "-w", "--stdin",
                     input_bytes=header + b"gpgsig fixture\n continuation\n\nsigned\n").decode()
        git("update-ref", "refs/heads/signed", signed)
        signed_cmd = [*command, "--source", "signed", "--target", "result"]
        expect_refusal(reviewed(signed_cmd), "--allow-signature-loss")

        first = apply()
        first_map = Path(first["map"])
        original_map = first_map.read_bytes()
        new_tip = first["new_tip"]
        assert git("rev-parse", "result").decode() == new_tip != oid
        second = apply()
        second_map = Path(second["map"])
        assert first["target_update"] == "rebuild" and second["target_update"] == "unchanged"
        assert first["proposed_tip"] == second["proposed_tip"] == new_tip
        assert second["new_tip"] == new_tip == git("rev-parse", "result").decode()
        assert not first_map.samefile(second_map)
        assert first_map.parent.samefile(repo) and second_map.parent.samefile(repo)
        assert first_map.read_bytes() == original_map
        assert original_map.splitlines()[0] == f"# previous_target={oid}".encode()
        assert second_map.read_bytes().splitlines()[0] == f"# previous_target={new_tip}".encode()
        before = "2026-01-05T08:00:00+08:00"
        after = "2026-01-05T09:00:00+08:00"
        assert original_map.decode().splitlines()[2].split("\t") == [oid, new_tip, before, after, before, after]
        assert second_map.read_bytes().splitlines()[1:] == original_map.splitlines()[1:]
        assert git("rev-parse", "source").decode() == oid
        assert git("rev-parse", "main").decode() == oid
        assert git("show", "-s", "--format=%aI %cI", "result") == (
            b"2026-01-05T09:00:00+08:00 2026-01-05T09:00:00+08:00"
        )
        rewritten = git("cat-file", "commit", "result")
        assert rewritten != raw.strip()
        assert [line for line in rewritten.splitlines() if not line.startswith((b"author ", b"committer "))] == [
            line for line in raw.strip().splitlines() if not line.startswith((b"author ", b"committer "))
        ]

        git("update-ref", "refs/heads/result", oid)
        result = subprocess.run([*reviewed(preview_command), "--map", str(first_map)],
                                env=env, capture_output=True, text=True)
        assert result.returncode != 0 and str(first_map) in result.stderr
        assert first_map.read_bytes() == original_map and git("rev-parse", "result").decode() == oid

        expect_refusal([*preview_command, "--apply"], "preview_id")
        saved = reviewed(preview_command)
        for branch in ("source", "result"):
            git("update-ref", f"refs/heads/{branch}", competing_tip, oid)
            expect_refusal([*saved, "--allow-target-overwrite"], "Preview mismatch")
            git("update-ref", f"refs/heads/{branch}", oid, competing_tip)
        rules_path.write_text(json.dumps(rules_payload | {"holidays": ["2026-12-25"]}))
        expect_refusal(saved, "Preview mismatch")
        rules_path.write_text(json.dumps(rules_payload | {"work_windows": [{"start": "08:00", "end": "18:00"}]}))
        git("update-ref", "refs/heads/result", competing_tip, oid)
        preview = json.loads(subprocess.check_output(preview_command, env=env))
        assert preview["changed_commits"] == 0 and preview["target_update"] == "move-to-source"
        assert preview["target_only_commits"] == 1 and preview["requires_target_overwrite"]
        expect_refusal([*preview_command, "--apply", preview["preview_id"]], "--allow-target-overwrite")
        git("update-ref", "refs/heads/result", oid, competing_tip)
        rules_path.write_text(json.dumps(rules_payload))

        def apply_with_fault(map_path: Path, fault: str) -> str:
            prepare, commit = prepared_refs, commit_refs

            def prepare_with_fault(*args):
                if fault in ("source", "result"):
                    git("update-ref", f"refs/heads/{fault}", competing_tip)
                return prepare(*args)

            def commit_with_fault(process):
                commit(process)
                if fault == "lost reply":
                    raise InterruptedError("lost update-ref reply after Git applied the update")

            argv = [*reviewed(preview_command)[1:], "--map", str(map_path)]
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(sys, "argv", argv),
                patch(f"{__name__}.prepared_refs", prepare_with_fault),
                patch(f"{__name__}.commit_refs", commit_with_fault),
            ):
                try:
                    main()
                except SystemExit as error:
                    assert error.code
                    return str(error)
            raise AssertionError(f"expected apply failure: {fault}")

        archive = repo / "archive.tsv"
        diagnostic = apply_with_fault(archive, "source")
        assert competing_tip in diagnostic and oid in diagnostic, diagnostic
        assert git("rev-parse", "result").decode() == oid and not archive.exists()
        git("update-ref", "refs/heads/source", oid, competing_tip)
        diagnostic = apply_with_fault(archive, "result")
        assert competing_tip in diagnostic and oid in diagnostic, diagnostic
        assert git("rev-parse", "result").decode() == competing_tip and not archive.exists()
        assert Path(apply("--allow-target-overwrite", "--map", str(archive))["map"]) == archive
        assert archive.read_text().splitlines()[0] == f"# previous_target={competing_tip}"
        assert git("rev-parse", "result").decode() == new_tip

        archive = repo / "uncertain.tsv"
        git("update-ref", "refs/heads/result", oid)
        diagnostic = apply_with_fault(archive, "lost reply")
        for field in ("outcome unknown", f"map={archive}", "target=refs/heads/result",
                      f"previous_target={oid}", f"new_tip={new_tip}"):
            assert field in diagnostic, diagnostic
        assert git("rev-parse", "result").decode() == new_tip and archive.read_bytes() == original_map
        result = subprocess.run([*reviewed(preview_command), "--map", str(archive)],
                                env=env, capture_output=True, text=True)
        assert result.returncode != 0 and str(archive) in result.stderr and archive.read_bytes() == original_map

        for extra in (b"x-review-marker keep-me\n", b"encoding ISO-8859-1\n"):
            custom = git("hash-object", "-t", "commit", "-w", "--stdin",
                         input_bytes=header + extra + b"\nfixture\n").decode()
            git("update-ref", "refs/heads/custom", custom)
            before = git("rev-parse", "result")
            objects_before = git("count-objects", "-v")
            for mode in ([], ["--apply", "invalid"]):
                result = subprocess.run(
                    [*command, "--source", "custom", "--target", "result", *mode],
                    env=env, capture_output=True, text=True,
                )
                assert result.returncode != 0 and "unsupported commit headers" in result.stderr
                assert git("rev-parse", "result") == before
                assert git("count-objects", "-v") == objects_before

        today = datetime.now(rules.timezone).date()
        yesterday = (today - timedelta(days=1)).isoformat()
        invalid_payloads = [
            {key: value for key, value in rules_payload.items() if key != "calendar_years"},
            rules_payload | {"calendar_years": None, "date_scope": {"start": yesterday, "end": yesterday}},
        ]
        invalid_payloads.extend(
            rules_payload | {"calendar_years": years}
            for years in (None, [], "2026", [True], [0], [10000], ["2026"], [2026.0])
        )
        for payload in invalid_payloads:
            rules_path.write_text(json.dumps(payload))
            try:
                load_rules(rules_path)
            except ValueError as error:
                assert "calendar_years" in str(error), error
            else:
                raise AssertionError(f"invalid calendar coverage accepted: {payload}")

        implicit_today = {
            key: value for key, value in rules_payload.items()
            if key not in {"date_scope", "calendar_years"}
        }
        for payload in (
            implicit_today,
            implicit_today | {
                "date_scope": {"start": today.isoformat(), "end": today.isoformat()},
                "calendar_years": None,
            },
        ):
            rules_path.write_text(json.dumps(payload))
            loaded = load_rules(rules_path)
            assert loaded.scope == DateScope(today, today)
            assert loaded.calendar_years is None

        # Synthetic calendars exercise author and committer coverage independently.
        for author_time, committer_time, missing_year, expected_dates in (
            ("2026-12-31T18:30:00+08:00", "2026-12-31T10:00:00+08:00", 2027,
             b"2027-01-04T09:00:00+08:00 2026-12-31T10:00:00+08:00"),
            ("2026-12-31T10:00:00+08:00", "2026-12-31T18:30:00+08:00", 2027,
             b"2026-12-31T10:00:00+08:00 2027-01-04T09:00:00+08:00"),
            ("2025-12-31T10:00:00+08:00", "2026-12-31T10:00:00+08:00", 2025,
             b"2025-12-31T10:00:00+08:00 2026-12-31T10:00:00+08:00"),
        ):
            author_stamp = int(datetime.fromisoformat(author_time).timestamp())
            committer_stamp = int(datetime.fromisoformat(committer_time).timestamp())
            calendar_raw = (
                f"tree {tree}\n"
                f"author Test <test@example.invalid> {author_stamp} +0800\n"
                f"committer Test <test@example.invalid> {committer_stamp} +0800\n"
                "\ncalendar fixture\n"
            ).encode()
            calendar_oid = git("hash-object", "-t", "commit", "-w", "--stdin",
                               input_bytes=calendar_raw).decode()
            git("update-ref", "refs/heads/calendar", calendar_oid)
            calendar_command = [*command, "--source", "calendar", "--target", "result"]
            rules_path.write_text(json.dumps(rules_payload))
            refs_before = git("show-ref")
            objects_before = git("count-objects", "-v")
            existing_map = ["--map", str(first_map)]
            for mode in ([], ["--apply", "invalid"]):
                result = subprocess.run(calendar_command + existing_map + mode, env=env, capture_output=True, text=True)
                assert result.returncode != 0, result.stdout
                assert f"holiday calendar missing for year {missing_year}" in result.stderr, result.stderr
                assert git("show-ref") == refs_before
                assert git("count-objects", "-v") == objects_before
                assert first_map.read_bytes() == original_map

            rules_path.write_text(json.dumps(rules_payload | {
                "calendar_years": [2025, 2026, 2027], "holidays": ["2027-01-01"],
            }))
            preview = json.loads(subprocess.check_output(calendar_command + existing_map, env=env))
            assert preview["calendar_years"] == [2025, 2026, 2027]
            assert git("show-ref") == refs_before
            assert git("count-objects", "-v") == objects_before
            assert first_map.read_bytes() == original_map
            result = subprocess.run(
                [*calendar_command, "--apply", preview["preview_id"], "--allow-target-overwrite"],
                env=env, capture_output=True, text=True,
            )
            assert result.returncode == 0, result.stderr
            assert json.loads(result.stdout)["calendar_years"] == [2025, 2026, 2027]
            assert git("show", "-s", "--format=%aI %cI", "result") == expected_dates
            assert git("rev-parse", "calendar").decode() == calendar_oid

        child_raw = header.replace(
            f"tree {tree}\n".encode(), f"tree {tree}\nparent {oid}\n".encode(), 1
        ) + b"\nshallow fixture\n"
        child = git("hash-object", "-t", "commit", "-w", "--stdin", input_bytes=child_raw).decode()
        git("update-ref", "refs/heads/history", child)
        git("update-ref", "refs/heads/result", new_tip)
        result = subprocess.run(
            reviewed([*command, "--source", "history", "--target", "result"]),
            env=env, capture_output=True, text=True,
        )
        assert result.returncode == 0, result.stderr
        assert git("rev-parse", "result^").decode() == new_tip
        assert git("rev-list", "--count", "result") == b"2"
        assert git("rev-parse", "history").decode() == child
        shallow = repo / "shallow"
        git("clone", "--quiet", "--depth=1", "--branch=history", repo.as_uri(), str(shallow))
        assert git("-C", str(shallow), "rev-parse", "--is-shallow-repository") == b"true"
        assert b"parent " in git("-C", str(shallow), "cat-file", "commit", "history")
        git("-C", str(shallow), "branch", "result")
        shallow_map = repo / "shallow-map.tsv"
        shallow_command = [sys.executable, str(Path(__file__).resolve()),
                           "--repo", str(shallow), "--source", "history", "--target", "result",
                           "--rules", str(rules_path), "--map", str(shallow_map)]
        refs_before = git("-C", str(shallow), "show-ref")
        objects_before = git("-C", str(shallow), "count-objects", "-v")
        for mode in ([], ["--apply", "invalid"]):
            result = subprocess.run(shallow_command + mode, env=env, capture_output=True, text=True)
            assert result.returncode != 0 and "shallow repository" in result.stderr, result.stderr
            assert git("-C", str(shallow), "show-ref") == refs_before
            assert git("-C", str(shallow), "count-objects", "-v") == objects_before
            assert not shallow_map.exists()
    print("self-test passed")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path)
    parser.add_argument("--source")
    parser.add_argument("--target")
    parser.add_argument("--rules", type=Path)
    parser.add_argument("--map", dest="map_path", type=Path, help="new TSV path (default: unique temporary file)")
    parser.add_argument("--apply", metavar="PREVIEW_ID", nargs="?", const="",
                        help="apply only the reviewed dry-run preview_id")
    parser.add_argument("--allow-target-overwrite", action="store_true",
                        help="approve replacing commits unique to the target")
    parser.add_argument("--allow-signature-loss", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        self_test()
        return
    if not all((args.repo, args.source, args.target, args.rules)):
        parser.error("--repo, --source, --target, and --rules are required")
    if args.apply == "":
        parser.error("--apply requires the preview_id from a reviewed dry-run. Run without --apply first.")

    repo = Repository.discover(args.repo.resolve())
    target_ref = normalize_target(repo, args.target)
    origin = Source.resolve(repo, args.source)
    if target_ref in origin.refs:
        raise SystemExit(
            "source and target resolve to the same ref; branches unchanged. "
            "Choose a separate target branch."
        )
    source_tip = run_git(repo, ["rev-parse", "--verify", f"{origin.oid}^{{commit}}"]).decode().strip()
    old_target = run_git(repo, ["rev-parse", "--verify", target_ref]).decode().strip()
    commits = load_commits(repo, source_tip)
    rules = load_rules(args.rules)
    schedule, counts = calculate_schedule(commits, rules)
    target_only = int(run_git(repo, ["rev-list", "--count", old_target, "--not", source_tip]))
    new_tip, objects = prepare_commits(repo, commits, schedule, counts["rebuilt_commits"])
    if not counts["selected_commits"]:
        new_tip = old_target
        target_update = "no-match"
    elif old_target == new_tip:
        target_update = "unchanged"
    else:
        target_update = "rebuild" if objects else "move-to-source"
    # A previous rewrite may already be a prefix of the proposed chain.
    requires_overwrite = old_target != new_tip and target_only > 0 and old_target not in objects

    summary = {
        "source": args.source,
        "source_tip": source_tip,
        "target": target_ref,
        "target_tip": old_target,
        "proposed_tip": new_tip,
        "target_only_commits": target_only,
        "target_update": target_update,
        "requires_target_overwrite": requires_overwrite,
        "commits": len(commits),
        **counts,
        "date_scope": rules.describe_scope(),
        "calendar_years": (
            sorted(rules.calendar_years) if rules.calendar_years is not None else None
        ),
        "first_result": format_git_date(schedule[0][1]) if counts["selected_commits"] else None,
        "last_result": format_git_date(schedule[-1][1]) if counts["selected_commits"] else None,
    }
    # The proposed tip binds the entire scheduled chain, including parent-only rebuilds.
    snapshot = [vars(repo), origin.refs, origin.oid, rules.file_digest, summary]
    preview_id = hashlib.sha256(json.dumps(snapshot, default=str).encode()).hexdigest()
    summary["preview_id"] = preview_id
    summary["mode"] = "dry-run" if args.apply is None else "apply"
    if args.apply is None:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return
    if args.apply != preview_id:
        raise SystemExit("Preview mismatch: repository, source, target, rules or schedule changed. "
                         "Branches unchanged. Review a new dry-run before applying.")
    if not counts["selected_commits"]:
        raise SystemExit("no commits match date_scope and author_emails. Branches unchanged.")
    repo.check_identity()
    worktree_heads(repo, target_ref)
    if counts["signatures_invalidated"] and not args.allow_signature_loss:
        raise ValueError(
            f"{counts['signatures_invalidated']} signed commit(s) would lose signatures; "
            "re-run with --allow-signature-loss after explicit approval"
        )

    if requires_overwrite and not args.allow_target_overwrite:
        raise SystemExit(f"{target_only} commit(s) unique to the target relative to the source. "
                         "Branch unchanged. Pass --allow-target-overwrite only after explicit approval.")
    for oid, data in objects.items():
        written = run_git(repo, ["hash-object", "-w", "-t", "commit", "--stdin"], input_bytes=data)
        if written.decode().strip() != oid:
            raise RuntimeError("rewritten commit differs from preview")
    rebuilt = load_commits(repo, new_tip)
    if len(rebuilt) != len(commits):
        raise RuntimeError("rewritten commit count differs from source")
    rows = list(zip(commits, rebuilt, strict=True))
    for (source, rewritten), (author, committer) in zip(rows, schedule, strict=True):
        if metadata_digest(source) != metadata_digest(rewritten):
            raise RuntimeError(
                f"non-time metadata changed: {source.oid} -> {rewritten.oid}"
            )
        if (
            format_git_date(rewritten.author_date) != format_git_date(author)
            or format_git_date(rewritten.committer_date) != format_git_date(committer)
        ):
            raise RuntimeError(f"rewritten time mismatch: {rewritten.oid}")
        if rules.selects(source) and (
            not rules.is_allowed(rewritten.author_date)
            or not rules.is_allowed(rewritten.committer_date)
        ):
            raise RuntimeError(f"time remains outside work windows: {rewritten.oid}")

    missing = [
        line
        for line in run_git(repo, ["rev-list", "--objects", "--missing=print", new_tip])
        .decode()
        .splitlines()
        if line.startswith("?")
    ]
    if missing:
        raise RuntimeError(f"rewritten history has missing objects: {missing}")

    map_path = update_target_with_map(
        repo, origin, target_ref, old_target, new_tip, args.map_path, rows
    )
    summary |= {"new_tip": new_tip, "map": str(map_path)}
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    # Unwind the same lock and mapping cleanup as Ctrl+C on cancellation.
    def interrupted(signum, _frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, interrupted)
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, interrupted)
    main()
