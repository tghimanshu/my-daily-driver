"""
The Obsidian vault the dashboard reads and writes.

The vault is the source of truth, not a copy of it: tasks, habits, the journal
and notes all live in plain markdown that Obsidian keeps editing in parallel.
So nothing here parses a file into a model and writes the model back. Every
change touches only the lines it is about, and the rest of the file comes back
byte for byte, which is what lets the two editors share a file without one
quietly reformatting the other's work.

Edits name the line they were made against and what it said. If a pull or an
edit in Obsidian has moved things since the page loaded, the line is found by
its text instead, and if that is ambiguous the edit is refused rather than
landing on the wrong task.
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import shutil
import tempfile
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

TASK_RE = re.compile(r"^(\s*)[-*+] \[([ xX/-])\](?:[ \t]+(.*))?$")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FENCE_RE = re.compile(r"^\s*(```|~~~)")
COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
DAILY_NAME_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.md$")
# Habit checkboxes sit under a "Habits" heading now and sat under "Daily
# Routine" before that; both count, so old notes keep their streaks.
HABIT_SECTION_RE = re.compile(r"habit|routine", re.I)
WIKILINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]")

# Big enough for any note anyone types, small enough that a stray paste of a
# binary cannot fill the disk through the API.
MAX_NOTE_BYTES = 2 * 1024 * 1024
SEARCH_LIMIT = 50


# What a brand new vault starts with, for someone whose notes repo is empty.
# Written only where nothing exists yet, never over a file.
STARTER_TEMPLATE = """---
date: {{date}}
tags:
  - daily
---

# {{date}}

## The one thing worth remembering

<!-- One sentence. -->

## What I did

## Habits

- [ ] 💧 Water
- [ ] 🚶 Walk
- [ ] 📖 Read

## Notes
"""

STARTER_TASKS = """# Tasks

## Now

## Next

## Later
"""

STARTER_INBOX = """# Inbox

> Capture only. Sort it into tasks later.

- [ ]
"""


class VaultError(Exception):
    status = 400


class NotFound(VaultError):
    status = 404


class Conflict(VaultError):
    status = 409


def version_of(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def strip_comments(text):
    return COMMENT_RE.sub("", text).strip()


def parse_day(value):
    try:
        return date.fromisoformat(str(value))
    except (TypeError, ValueError):
        raise VaultError("%r is not a date like 2026-10-30." % (value,))


def sections_of(lines):
    """
    Headings and the lines under each, up to the next heading of any level.

    Any level rather than same-or-higher, because a list like tasks.md keeps its
    own items under "# Tasks" and then opens "## Now" below them: the tasks
    belong to whichever heading they sit directly under.
    """
    found = []
    in_fence = False
    start = frontmatter_end(lines)
    for index in range(start, len(lines)):
        line = lines[index]
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = HEADING_RE.match(line)
        if match:
            if found:
                found[-1]["end"] = index
            found.append({
                "level": len(match.group(1)),
                "title": match.group(2),
                "start": index,
                "end": len(lines),
            })
    return found


def frontmatter_end(lines):
    """Index of the first line after YAML front matter, or 0 if there is none."""
    if lines and lines[0].strip() == "---":
        for index in range(1, len(lines)):
            if lines[index].strip() in ("---", "..."):
                return index + 1
    return 0


def frontmatter_tags(lines):
    end = frontmatter_end(lines)
    tags = []
    collecting = False
    for line in lines[1:max(end - 1, 1)]:
        if re.match(r"^tags\s*:", line):
            inline = line.split(":", 1)[1].strip()
            if inline.startswith("["):
                tags.extend(t.strip(" '\"") for t in inline.strip("[]").split(",") if t.strip())
                collecting = False
            elif inline:
                tags.append(inline.strip("'\""))
            else:
                collecting = True
            continue
        if collecting:
            item = re.match(r"^\s*-\s+(.*)$", line)
            if item:
                tags.append(item.group(1).strip("'\""))
            else:
                collecting = False
    return [t for t in tags if t]


def tasks_in(lines, start, end):
    """Checkbox lines between two indices, skipping fenced code."""
    found = []
    in_fence = False
    for index in range(start, end):
        line = lines[index]
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = TASK_RE.match(line)
        if match:
            found.append({
                "line": index,
                "raw": line,
                "indent": len(match.group(1).expandtabs(4)),
                "done": match.group(2) in "xX",
                "text": (match.group(3) or "").strip(),
            })
    return found


def locate(lines, index, expected):
    """
    Find the line an edit was made against.

    The index is a hint and the text is the authority: a pull or an edit in
    Obsidian may have shifted the file since the page read it.
    """
    if isinstance(index, int) and 0 <= index < len(lines) and lines[index] == expected:
        return index
    matches = [i for i, line in enumerate(lines) if line == expected]
    if len(matches) == 1:
        return matches[0]
    if not matches:
        raise Conflict("That line changed since the page loaded. Reload to see the current note.")
    raise Conflict("That line appears more than once now, so it is not clear which one to change. Reload and try again.")


def insertion_point(lines, section):
    """
    Where a new item goes in a section: after its last real task.

    Empty `- [ ]` placeholders, like the one the inbox keeps for typing into in
    Obsidian, stay at the bottom so they remain the next thing to fill.
    """
    tasks = tasks_in(lines, section["start"] + 1, section["end"])
    real = [t for t in tasks if t["text"]]
    if real:
        last = real[-1]["line"]
        # Keep a task's indented children with it.
        while last + 1 < section["end"]:
            child = TASK_RE.match(lines[last + 1]) or re.match(r"^\s+[-*+] ", lines[last + 1])
            if child and len(lines[last + 1]) - len(lines[last + 1].lstrip()) > real[-1]["indent"]:
                last += 1
            else:
                break
        return last + 1
    if tasks:
        return tasks[0]["line"]
    last = section["start"]
    for index in range(section["start"] + 1, section["end"]):
        if lines[index].strip():
            last = index
    # Leave the blank line under a heading (or under its intro text) in place,
    # the way the notes are written by hand.
    if last + 1 < section["end"] and not lines[last + 1].strip():
        return last + 2
    return last + 1


def block_end(lines, index):
    """The line after a task and any lines indented beneath it."""
    base = len(lines[index]) - len(lines[index].lstrip())
    end = index + 1
    while end < len(lines) and lines[end].strip() and len(lines[end]) - len(lines[end].lstrip()) > base:
        end += 1
    return end


def habit_parts(text):
    """
    Split a habit line into its emoji key, its label and a name to match on.

    The emoji is the join key when there is one, as on the vault's own habits
    page. Lines from before the emoji template have none, so the label is
    matched as well, ignoring anything after " - " ("Learning DSA - tries").
    """
    first, _, rest = text.partition(" ")
    if first and not any(c.isalnum() for c in first):
        key, label = first, rest.strip()
    else:
        key, label = "", text.strip()
    name = label.split(" - ")[0].strip().lower()
    return key, label or key, name


def clean_task_text(text):
    text = " ".join(str(text or "").split())
    if not text:
        raise VaultError("A task needs some text.")
    if len(text) > 500:
        raise VaultError("Keep a task under 500 characters; put the detail in a note.")
    return text


class Vault:
    def __init__(self, root, daily_dir=None, daily_template=None, tasks_file="tasks.md",
                 inbox_file="00-Inbox/00-Inbox.md", sync=None):
        self.root = Path(root).expanduser().resolve()
        obsidian = self._obsidian_daily_settings()
        self.daily_dir = (daily_dir or obsidian.get("folder") or "10-daily").strip("/")
        template = daily_template or obsidian.get("template") or "90-templates/daily.md"
        self.daily_template = template if template.endswith(".md") else template + ".md"
        self.tasks_file = tasks_file
        self.inbox_file = inbox_file
        self.sync = sync
        # One lock for every write and every git operation, so a pull never
        # lands halfway through an edit.
        self.lock = threading.RLock()
        self._cache = {}

    @classmethod
    def from_env(cls, environ=None):
        env = environ if environ is not None else os.environ
        root = (env.get("NOTES_DIR") or "").strip()
        if not root:
            return None
        sync = NotesSync.from_env(Path(root).expanduser(), env)
        if sync is not None:
            sync.ensure_ready()
        vault = cls(
            root,
            daily_dir=env.get("NOTES_DAILY_DIR") or None,
            daily_template=env.get("NOTES_DAILY_TEMPLATE") or None,
            tasks_file=env.get("NOTES_TASKS_FILE") or "tasks.md",
            inbox_file=env.get("NOTES_INBOX_FILE") or "00-Inbox/00-Inbox.md",
            sync=sync,
        )
        if sync is not None:
            sync.lock = vault.lock
        return vault

    def _obsidian_daily_settings(self):
        """Obsidian's own daily-note settings, so the folder is not configured twice."""
        try:
            with open(self.root / ".obsidian" / "daily-notes.json", encoding="utf-8") as handle:
                data = json.load(handle)
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    # ---------- files ----------

    def resolve(self, rel, must_exist=True):
        rel = str(rel or "").strip().replace("\\", "/").lstrip("/")
        if not rel:
            raise VaultError("No note path given.")
        parts = rel.split("/")
        if any(part in ("", ".", "..") or part.startswith(".") for part in parts):
            raise VaultError("%r is not a note path inside the vault." % rel)
        if not rel.lower().endswith(".md"):
            raise VaultError("Only markdown notes can be opened here.")
        path = (self.root / rel).resolve()
        if path != self.root and self.root not in path.parents:
            raise VaultError("%r is outside the vault." % rel)
        if must_exist and not path.is_file():
            raise NotFound("There is no note at %s." % rel)
        return path

    def rel(self, path):
        return path.relative_to(self.root).as_posix()

    def _read_lines(self, rel):
        path = self.resolve(rel)
        text = path.read_text(encoding="utf-8")
        return text.split("\n")

    def _write_lines(self, rel, lines):
        self.write_text(rel, "\n".join(lines))

    def write_text(self, rel, text, create=False):
        if len(text.encode("utf-8")) > MAX_NOTE_BYTES:
            raise VaultError("That note is over 2 MB, which is more than this editor will save.")
        path = self.resolve(rel, must_exist=not create)
        path.parent.mkdir(parents=True, exist_ok=True)
        # Written beside the target and renamed over it, so Obsidian or a pull
        # never reads a half-written file.
        fd, temp = tempfile.mkstemp(dir=str(path.parent), prefix=".dd-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                handle.write(text)
            os.replace(temp, path)
        except BaseException:
            try:
                os.unlink(temp)
            except OSError:
                pass
            raise
        self._cache.pop(str(path), None)
        if self.sync is not None:
            self.sync.note_changed(self.rel(path))

    def read_note(self, rel):
        self.pull()
        path = self.resolve(rel)
        text = path.read_text(encoding="utf-8")
        lines = text.split("\n")
        return {
            "path": self.rel(path),
            "title": path.stem,
            "content": text,
            "version": version_of(text),
            "modified": path.stat().st_mtime,
            "tags": frontmatter_tags(lines),
            "backlinks": self.backlinks(self.rel(path)),
        }

    def save_note(self, rel, content, version):
        with self.lock:
            path = self.resolve(rel)
            current = path.read_text(encoding="utf-8")
            if version and version != version_of(current):
                raise Conflict("This note changed somewhere else since you opened it. Copy your edit, reload, and apply it again.")
            if content != current:
                self.write_text(rel, content)
            return {"path": self.rel(path), "version": version_of(content)}

    def create_note(self, rel, content=None, template=None):
        with self.lock:
            path = self.resolve(rel, must_exist=False)
            if path.exists():
                raise Conflict("%s already exists." % self.rel(path))
            if content is None:
                content = self.render_template(template, title=path.stem) if template else "# %s\n\n" % path.stem
            self.write_text(self.rel(path), content, create=True)
            return {"path": self.rel(path), "version": version_of(content)}

    def templates(self):
        folder = Path(self.daily_template).parent.as_posix()
        base = self.root / folder
        if folder in ("", ".") or not base.is_dir():
            return []
        return sorted(self.rel(p) for p in base.glob("*.md"))

    def render_template(self, template, title="", day=None):
        path = self.resolve(template)
        day = day or date.today()
        text = path.read_text(encoding="utf-8")
        return (
            text.replace("{{date}}", day.isoformat())
            .replace("{{title}}", title)
            .replace("{{time}}", datetime.now().strftime("%H:%M"))
        )

    def tree(self):
        self.pull()
        notes = []
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for name in sorted(filenames):
                if name.startswith(".") or not name.lower().endswith(".md"):
                    continue
                path = Path(dirpath) / name
                rel = self.rel(path)
                stat = path.stat()
                notes.append({
                    "path": rel,
                    "title": path.stem,
                    "folder": Path(rel).parent.as_posix() if "/" in rel else "",
                    "modified": stat.st_mtime,
                    "size": stat.st_size,
                })
        return notes

    def _all_texts(self):
        # Search and backlinks walk the vault on every call; the walk is cheap
        # and the file reads are cached by mtime, so no index has to be kept in
        # step with Obsidian.
        for dirpath, dirnames, filenames in os.walk(self.root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for name in filenames:
                if not name.lower().endswith(".md") or name.startswith("."):
                    continue
                path = Path(dirpath) / name
                try:
                    text = self._cached_text(path)
                except OSError:
                    continue
                yield {"path": self.rel(path), "title": path.stem}, text

    def _cached_text(self, path):
        key = str(path)
        mtime = path.stat().st_mtime_ns
        hit = self._cache.get(key)
        if hit and hit[0] == mtime:
            return hit[1]
        text = path.read_text(encoding="utf-8", errors="replace")
        self._cache[key] = (mtime, text)
        return text

    def search(self, query):
        terms = [t for t in str(query or "").lower().split() if t]
        if not terms:
            return []
        results = []
        for note, text in self._all_texts():
            title = note["title"].lower()
            haystack = text.lower()
            if not all(t in haystack or t in title or t in note["path"].lower() for t in terms):
                continue
            score = sum(3 for t in terms if t in title) + sum(haystack.count(t) > 0 for t in terms)
            at = haystack.find(terms[0])
            snippet = ""
            if at >= 0:
                start = max(0, at - 60)
                snippet = " ".join(text[start:at + 100].split())
                if start > 0:
                    snippet = "…" + snippet
            results.append({**note, "score": score, "snippet": snippet})
        results.sort(key=lambda r: (-r["score"], r["path"]))
        return results[:SEARCH_LIMIT]

    def backlinks(self, rel):
        target = rel[:-3].lower()
        stem = Path(target).name
        found = []
        for note, text in self._all_texts():
            if note["path"] == rel:
                continue
            for match in WIKILINK_RE.finditer(text):
                link = match.group(1).strip().lower()
                if link.endswith(".md"):
                    link = link[:-3]
                if link == target or link == stem:
                    found.append({"path": note["path"], "title": note["title"]})
                    break
        return found

    def toggle(self, rel, line, expected, done):
        with self.lock:
            lines = self._read_lines(rel)
            index = locate(lines, line, expected)
            match = TASK_RE.match(lines[index])
            if not match:
                raise VaultError("That line is not a checkbox.")
            mark = "x" if done else " "
            updated = re.sub(r"\[[ xX/-]\]", "[%s]" % mark, lines[index], count=1)
            lines[index] = updated
            self._write_lines(rel, lines)
            return {"line": index, "raw": updated, "done": bool(done)}

    # ---------- daily notes ----------

    def daily_rel(self, day):
        return "%s/%s.md" % (self.daily_dir, day.isoformat()) if self.daily_dir else "%s.md" % day.isoformat()

    def habit_definitions(self):
        """
        The habits, read from the daily template.

        The template is the one place a habit is added or dropped, since it is
        what every new daily note is made from. The emoji is the join key, the
        same rule the vault's own habits page uses.
        """
        try:
            lines = self._read_lines(self.daily_template)
        except VaultError:
            return []
        habits = []
        for section in sections_of(lines):
            if not HABIT_SECTION_RE.search(section["title"]):
                continue
            for task in tasks_in(lines, section["start"] + 1, section["end"]):
                key, label, name = habit_parts(task["text"])
                if label:
                    habits.append({"key": key or label, "label": label, "name": name})
        return habits

    def _parse_daily(self, day):
        rel = self.daily_rel(day)
        path = self.root / rel
        if not path.is_file():
            return None
        text = self._cached_text(path)
        lines = text.split("\n")
        sections = []
        habits = []
        for section in sections_of(lines):
            body = "\n".join(lines[section["start"] + 1:section["end"]])
            title = section["title"]
            sections.append({"title": title, "level": section["level"], "body": body.strip("\n"), "text": strip_comments(body)})
            if HABIT_SECTION_RE.search(title):
                for task in tasks_in(lines, section["start"] + 1, section["end"]):
                    if not task["text"]:
                        continue
                    key, label, name = habit_parts(task["text"])
                    habits.append({**task, "key": key or label, "label": label, "name": name})
        return {
            "date": day.isoformat(),
            "path": rel,
            "content": text,
            "version": version_of(text),
            "sections": sections,
            "habits": habits,
        }

    def _section_text(self, parsed, word):
        for section in parsed["sections"]:
            if word in section["title"].lower():
                return section["text"]
        return ""

    def daily(self, day):
        self.pull()
        parsed = self._parse_daily(day)
        if parsed is None:
            return {"date": day.isoformat(), "path": self.daily_rel(day), "exists": False}
        return {**parsed, "exists": True}

    def create_daily(self, day):
        with self.lock:
            rel = self.daily_rel(day)
            if (self.root / rel).exists():
                return self.daily(day)
            try:
                content = self.render_template(self.daily_template, title=day.isoformat(), day=day)
            except VaultError:
                content = "# %s\n\n" % day.isoformat()
            self.write_text(rel, content, create=True)
            return self.daily(day)

    def set_section(self, rel, title, body, base):
        """
        Replace what is under one heading.

        Checked against the text the editor started from rather than the whole
        file, so ticking a habit in the same note does not make the next save
        of the journal entry look like a conflict.
        """
        with self.lock:
            lines = self._read_lines(rel)
            for section in sections_of(lines):
                if section["title"] != title:
                    continue
                current = "\n".join(lines[section["start"] + 1:section["end"]]).strip("\n")
                if base is not None and current.strip() != str(base).strip():
                    raise Conflict("This part of the note changed somewhere else. Reload to see it before saving.")
                new = str(body or "").strip("\n")
                replacement = [""] + (new.split("\n") if new else []) + [""]
                lines[section["start"] + 1:section["end"]] = replacement
                self._write_lines(rel, lines)
                return {"title": title, "body": new}
            raise NotFound("There is no %r heading in %s." % (title, rel))

    def journal(self):
        self.pull()
        base = self.root / self.daily_dir
        entries = []
        total = len(self.habit_definitions())
        if not base.is_dir():
            return {"entries": [], "habit_count": total}
        for path in sorted(base.iterdir(), reverse=True):
            match = DAILY_NAME_RE.match(path.name)
            if not match:
                continue
            try:
                day = date.fromisoformat(match.group(1))
            except ValueError:
                continue
            parsed = self._parse_daily(day)
            if parsed is None:
                continue
            remember = self._section_text(parsed, "remember")
            words = len(strip_comments(parsed["content"]).split())
            entries.append({
                "date": parsed["date"],
                "path": parsed["path"],
                "remember": remember[:220],
                "habits_done": sum(1 for h in parsed["habits"] if h["done"]),
                "habits_total": len(parsed["habits"]),
                "words": words,
            })
        return {"entries": entries, "habit_count": total}

    def habit_board(self, today, days=30):
        days = max(7, min(int(days), 366))
        self.pull()
        definitions = self.habit_definitions()
        window = [today - timedelta(days=days - 1 - i) for i in range(days)]
        done = {}

        def done_on(day):
            key = day.isoformat()
            if key not in done:
                parsed = self._parse_daily(day)
                done[key] = None
                if parsed:
                    done[key] = set()
                    for h in parsed["habits"]:
                        if h["done"]:
                            done[key].update((h["key"], "name:" + h["name"]))
            return done[key]

        habits = []
        for habit in definitions:
            ids = {habit["key"], "name:" + habit["name"]}
            cells = []
            for day in window:
                marks = done_on(day)
                cells.append(None if marks is None else bool(marks & ids))
            # Count from yesterday when today is not ticked yet, so a streak does
            # not read zero every morning (the vault's habits page does the same).
            cursor = today if (done_on(today) or set()) & ids else today - timedelta(days=1)
            streak = 0
            while streak < 1000:
                marks = done_on(cursor)
                if not marks or not marks & ids:
                    break
                streak += 1
                cursor -= timedelta(days=1)
            ticked = [c for c in cells if c]
            written = [c for c in cells if c is not None]
            habits.append({
                **habit,
                "streak": streak,
                "last7": sum(1 for c in cells[-7:] if c),
                "rate": round(len(ticked) / len(written), 3) if written else 0,
                "cells": cells,
            })
        return {
            "today": today.isoformat(),
            "days": [d.isoformat() for d in window],
            "habits": habits,
            "notes": sorted(d.isoformat() for d in window if done_on(d) is not None),
        }

    # ---------- tasks ----------

    def _task_lists(self, rel, source):
        try:
            lines = self._read_lines(rel)
        except NotFound:
            return []
        lists = []
        for section in sections_of(lines):
            tasks = [t for t in tasks_in(lines, section["start"] + 1, section["end"]) if t["text"]]
            lists.append({
                "id": "%s#%s" % (source, section["title"]),
                "source": source,
                "file": rel,
                "title": section["title"],
                "level": section["level"],
                "tasks": tasks,
            })
        return lists

    def tasks(self):
        self.pull()
        lists = self._task_lists(self.tasks_file, "tasks")
        inbox = self._task_lists(self.inbox_file, "inbox")
        return {
            "tasks_file": self.tasks_file,
            "inbox_file": self.inbox_file,
            "lists": [l for l in lists if l["tasks"] or self._is_bucket(l["title"])],
            "inbox": [l for l in inbox if l["tasks"] or l["level"] == 1],
        }

    @staticmethod
    def _is_bucket(title):
        return bool(re.match(r"^(now|next|later)\b", title.strip().lower()))

    def file_for(self, source):
        if source == "inbox":
            return self.inbox_file
        if source == "tasks":
            return self.tasks_file
        raise VaultError("Unknown task list %r." % source)

    def _section(self, lines, title, rel):
        for section in sections_of(lines):
            if section["title"] == title:
                return section
        raise NotFound("There is no %r heading in %s." % (title, rel))

    def add_task(self, source, title, text):
        text = clean_task_text(text)
        with self.lock:
            rel = self.file_for(source)
            lines = self._read_lines(rel)
            section = self._section(lines, title, rel)
            at = insertion_point(lines, section)
            lines.insert(at, "- [ ] %s" % text)
            self._write_lines(rel, lines)
            return {"line": at}

    def capture(self, text):
        """Drop a line in the inbox, under its first heading."""
        text = clean_task_text(text)
        with self.lock:
            lines = self._read_lines(self.inbox_file)
            sections = sections_of(lines)
            if sections:
                at = insertion_point(lines, sections[0])
            else:
                at = len(lines)
            lines.insert(at, "- [ ] %s" % text)
            self._write_lines(self.inbox_file, lines)
            return {"line": at}

    def edit_task(self, source, line, expected, text):
        text = clean_task_text(text)
        with self.lock:
            rel = self.file_for(source)
            lines = self._read_lines(rel)
            index = locate(lines, line, expected)
            match = TASK_RE.match(lines[index])
            if not match:
                raise VaultError("That line is not a task.")
            lines[index] = "%s- [%s] %s" % (match.group(1), match.group(2), text)
            self._write_lines(rel, lines)
            return {"line": index}

    def delete_task(self, source, line, expected):
        with self.lock:
            rel = self.file_for(source)
            lines = self._read_lines(rel)
            index = locate(lines, line, expected)
            del lines[index:block_end(lines, index)]
            self._write_lines(rel, lines)
            return {"ok": True}

    def move_task(self, source, line, expected, target_source, target_title):
        """Move a task, with anything indented under it, to another heading."""
        with self.lock:
            src = self.file_for(source)
            dst = self.file_for(target_source)
            src_lines = self._read_lines(src)
            index = locate(src_lines, line, expected)
            end = block_end(src_lines, index)
            block = src_lines[index:end]
            # Moved items land at the top level of their new list.
            indent = len(block[0]) - len(block[0].lstrip())
            block = [b[indent:] if b[:indent].strip() == "" else b for b in block]
            del src_lines[index:end]
            dst_lines = src_lines if src == dst else self._read_lines(dst)
            section = self._section(dst_lines, target_title, dst)
            at = insertion_point(dst_lines, section)
            dst_lines[at:at] = block
            if src != dst:
                self._write_lines(src, src_lines)
            self._write_lines(dst, dst_lines)
            return {"line": at}

    # ---------- starter files ----------

    def _starters(self):
        return {
            self.daily_template: STARTER_TEMPLATE,
            self.tasks_file: STARTER_TASKS,
            self.inbox_file: STARTER_INBOX,
        }

    def missing_starters(self):
        """The files the dashboard leans on that this vault does not have."""
        return [rel for rel in self._starters() if not (self.root / rel).exists()]

    def scaffold(self):
        """Create whichever starter files are missing, and say which ones."""
        created = []
        with self.lock:
            for rel, text in self._starters().items():
                if (self.root / rel).exists():
                    continue
                self.write_text(rel, text, create=True)
                created.append(rel)
        return created

    # ---------- sync ----------

    def pull(self):
        if self.sync is not None:
            self.sync.maybe_pull()

    def sync_status(self):
        if self.sync is None:
            return {"enabled": False}
        return self.sync.status()


def redact(url):
    """A repo URL without the token an https remote may carry."""
    if not url or "://" not in url:
        return url
    parts = urlsplit(url)
    host = parts.hostname or ""
    if parts.port:
        host += ":%d" % parts.port
    return urlunsplit((parts.scheme, host, parts.path, "", ""))


class NotesSync:
    """
    Keep the vault in step with its git remote, for a deployment that is not the
    laptop Obsidian runs on.

    Edits are committed in batches rather than one commit per keystroke: a save
    starts a short timer, every save inside it joins the same commit, and the
    commit is made, rebased onto the remote and pushed once things go quiet.
    The commit message matches the one the Obsidian git plugin writes, so the
    history reads the same whichever side made the change.
    """

    def __init__(self, root, repo=None, branch=None, pull_interval=60, push_delay=20,
                 author_name=None, author_email=None, ssh_key=None):
        self.root = Path(root).expanduser()
        self.repo = repo
        self.branch = branch
        self.pull_interval = pull_interval
        self.push_delay = push_delay
        self.author_name = author_name
        self.author_email = author_email
        self.ssh_key = ssh_key
        self._key_copy = None
        self.lock = threading.RLock()
        self._pending = set()
        self._timer = None
        self._last_pull = 0.0
        self.last_pull_at = None
        self.last_push_at = None
        self.error = None

    @classmethod
    def from_env(cls, root, env):
        repo = (env.get("NOTES_REPO") or "").strip() or None
        flag = (env.get("NOTES_GIT_SYNC") or "").strip().lower()
        enabled = flag in ("1", "true", "yes", "on") if flag else bool(repo)
        if not enabled:
            return None

        def number(name, default):
            try:
                return max(5, int(env.get(name) or default))
            except ValueError:
                return default

        return cls(
            root,
            repo=repo,
            branch=(env.get("NOTES_BRANCH") or "").strip() or None,
            pull_interval=number("NOTES_PULL_SECONDS", 60),
            push_delay=number("NOTES_PUSH_DELAY_SECONDS", 20),
            author_name=(env.get("NOTES_GIT_NAME") or "").strip() or None,
            author_email=(env.get("NOTES_GIT_EMAIL") or "").strip() or None,
            ssh_key=(env.get("NOTES_SSH_KEY") or "").strip() or None,
        )

    def _key_file(self):
        """
        A private copy of the deploy key.

        A key mounted into a container keeps the host's owner and mode, which
        ssh refuses as "bad permissions" for a different user. A 0600 copy
        owned by whoever runs this always passes.
        """
        if self._key_copy is None:
            fd, path = tempfile.mkstemp(prefix="notes-key-")
            with os.fdopen(fd, "wb") as handle, open(self.ssh_key, "rb") as source:
                shutil.copyfileobj(source, handle)
            os.chmod(path, 0o600)
            self._key_copy = path
        return self._key_copy

    def _env(self):
        env = dict(os.environ)
        env["GIT_TERMINAL_PROMPT"] = "0"
        if self.ssh_key:
            known_hosts = self.root.parent / ".known_hosts"
            env["GIT_SSH_COMMAND"] = (
                "ssh -i %s -o IdentitiesOnly=yes -o UserKnownHostsFile=%s "
                "-o StrictHostKeyChecking=accept-new" % (self._key_file(), known_hosts)
            )
        return env

    def _git(self, *args, cwd=True, timeout=60):
        command = ["git"]
        if self.author_name:
            command += ["-c", "user.name=%s" % self.author_name]
        if self.author_email:
            command += ["-c", "user.email=%s" % self.author_email]
        if cwd:
            command += ["-C", str(self.root)]
        command += list(args)
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout, env=self._env())
        if result.returncode != 0:
            raise RuntimeError((result.stderr or result.stdout or "git %s failed" % args[0]).strip())
        return result.stdout

    def ensure_ready(self):
        """Clone the vault on first start, when a repo is configured and nothing is there yet."""
        if (self.root / ".git").exists() or not self.repo:
            return
        if self.root.exists() and any(self.root.iterdir()):
            self.error = "%s is not empty and not a git clone, so it was not overwritten." % self.root
            print("[warning] notes sync: %s" % self.error, file=sys.stderr)
            return
        self.root.parent.mkdir(parents=True, exist_ok=True)
        args = ["clone", "--quiet"]
        if self.branch:
            args += ["--branch", self.branch]
        try:
            self._git(*args, self.repo, str(self.root), cwd=False, timeout=300)
            self._last_pull = time.monotonic()
            self.last_pull_at = time.time()
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
            self.error = "Clone failed: %s" % self._scrub(exc)
            print("[warning] notes sync: %s" % self.error, file=sys.stderr)

    def maybe_pull(self, force=False):
        if not (self.root / ".git").exists():
            return
        if not force and time.monotonic() - self._last_pull < self.pull_interval:
            return
        with self.lock:
            # Local edits waiting to be committed are rebased by flush() before it
            # pushes, so pulling under them here would only race it.
            if self._pending and not force:
                return
            self._last_pull = time.monotonic()
            try:
                self._git("pull", "--rebase", "--autostash", "--quiet")
                self.last_pull_at = time.time()
                self.error = None
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                self._abort_rebase()
                self.error = "Pull failed: %s" % self._scrub(exc)

    def note_changed(self, rel):
        with self.lock:
            self._pending.add(rel)
            if self._timer is not None:
                self._timer.cancel()
            self._timer = threading.Timer(self.push_delay, self.flush)
            self._timer.daemon = True
            self._timer.start()

    def flush(self):
        with self.lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            pending = sorted(self._pending)
            if not pending:
                return
            try:
                self._git("add", "--all", "--", *pending)
                staged = self._git("diff", "--cached", "--name-only").strip()
                if staged:
                    today = date.today()
                    self._git("commit", "--quiet", "-m", "Sync: %d %s, %d" % (today.day, today.strftime("%B"), today.year))
                self._git("pull", "--rebase", "--autostash", "--quiet")
                self._git("push", "--quiet")
                self._pending.clear()
                self._last_pull = time.monotonic()
                self.last_pull_at = self.last_push_at = time.time()
                self.error = None
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                self._abort_rebase()
                self.error = "Push failed: %s" % self._scrub(exc)
                print("[warning] notes sync: %s" % self.error, file=sys.stderr)

    def _scrub(self, exc):
        text = str(exc)
        if self.repo and self.repo != redact(self.repo):
            text = text.replace(self.repo, redact(self.repo))
        return text

    def _abort_rebase(self):
        if (self.root / ".git" / "rebase-merge").exists() or (self.root / ".git" / "rebase-apply").exists():
            try:
                self._git("rebase", "--abort")
            except (RuntimeError, OSError, subprocess.TimeoutExpired):
                pass

    def status(self):
        return {
            "enabled": True,
            "repo": redact(self.repo),
            "pending": len(self._pending),
            "last_pull_at": self.last_pull_at,
            "last_push_at": self.last_push_at,
            "error": self.error,
        }
