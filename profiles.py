"""
Who is using the dashboard.

Without a profiles file there is exactly one profile, and it reads everything
from the environment the way the dashboard always has: one person, one vault,
one set of accounts, DASHBOARD_PASSWORD at the door.

A profiles file (PROFILES_FILE) adds people. Each one gets their own password,
their own notes vault and the git remote it syncs to, their own commit author,
and their own GitHub and LeetCode accounts. Their settings use the same names as
.env (NOTES_DIR, NOTES_REPO, GITHUB_TOKEN, ...), so everything .env.example says
about a setting holds for a profile too.

The personal settings never fall back to the environment. Otherwise a
GITHUB_TOKEN or NOTES_REPO in .env would quietly become everyone's, and one
person's edits would be pushed to another person's notes. Shared settings, like
the GitHub OAuth app or how often to pull, still come from the environment.
"""

import json
import os
import re
import secrets
import sys
from pathlib import Path

from werkzeug.security import check_password_hash, generate_password_hash

# Settings that belong to one person. A profile that does not set one of these
# simply does not have it.
PERSONAL_KEYS = frozenset({
    "NOTES_DIR",
    "NOTES_REPO",
    "NOTES_SSH_KEY",
    "NOTES_BRANCH",
    "NOTES_GIT_SYNC",
    "NOTES_GIT_NAME",
    "NOTES_GIT_EMAIL",
    "NOTES_DAILY_DIR",
    "NOTES_DAILY_TEMPLATE",
    "NOTES_TASKS_FILE",
    "NOTES_INBOX_FILE",
    "GITHUB_TOKEN",
    "GITHUB_USERNAME",
    "LEETCODE_SESSION",
    "LEETCODE_CSRF_TOKEN",
    "LEETCODE_USERNAME",
})

ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
# "$NAME" in a profile reads that environment variable, so tokens can stay in
# .env (or a secret store) and the profiles file holds only references.
ENV_REF_RE = re.compile(r"^\$([A-Za-z_][A-Za-z0-9_]*)$")
DEFAULT_COLORS = ("#2a78d6", "#c2410c", "#7c3aed", "#0f766e", "#be185d", "#4d7c0f")
DEFAULT_ID = "default"


class ProfileError(ValueError):
    pass


def resolve(value):
    """A profile value, with "$NAME" read from the environment."""
    if not isinstance(value, str):
        return value
    match = ENV_REF_RE.match(value.strip())
    if match:
        return os.environ.get(match.group(1), "")
    return value


class Profile:
    def __init__(self, id, name, emoji="", color=None, password=None, password_hash=None, env=None,
                 greet=True):
        self.id = id
        self.name = name
        # Whether the name is a real one to say hello with, rather than a stand-in.
        self.greet = greet
        self.emoji = emoji
        self.color = color or DEFAULT_COLORS[0]
        self._password = password
        self._password_hash = password_hash
        # None means "this is the environment's own profile": read os.environ
        # live, so a change to the environment applies without a reload.
        self._env = env

    @property
    def legacy(self):
        return self._env is None

    def password(self):
        if self.legacy:
            return os.environ.get("DASHBOARD_PASSWORD") or ""
        return resolve(self._password) or ""

    def needs_password(self):
        return bool(self._password_hash or self.password())

    def check_password(self, submitted):
        submitted = submitted or ""
        if self._password_hash:
            return check_password_hash(self._password_hash, submitted)
        expected = self.password()
        if not expected:
            return True
        return secrets.compare_digest(submitted.encode("utf-8"), expected.encode("utf-8"))

    def get(self, key, default=None):
        if self.legacy:
            return os.environ.get(key, default)
        if key in self._env:
            value = resolve(self._env[key])
            return default if value in (None, "") else str(value)
        if key in PERSONAL_KEYS:
            return default
        return os.environ.get(key, default)

    def environ(self):
        """The settings as an environment-style mapping, for Vault.from_env."""
        if self.legacy:
            return os.environ
        merged = {k: v for k, v in os.environ.items() if k not in PERSONAL_KEYS}
        for key, value in self._env.items():
            value = resolve(value)
            if value not in (None, ""):
                merged[key] = str(value)
        return merged

    @property
    def initial(self):
        return (self.name[:1] or "?").upper()

    def public(self):
        """What the page is allowed to know: never a token or a password."""
        return {
            "id": self.id,
            "name": self.name,
            "emoji": self.emoji,
            "initial": self.initial,
            "color": self.color,
            "locked": self.needs_password(),
            "greet": self.greet,
        }


def legacy_profile():
    name = (os.environ.get("PROFILE_NAME") or "").strip()
    return Profile(DEFAULT_ID, name or "Me", emoji=(os.environ.get("PROFILE_EMOJI") or "").strip(),
                   greet=bool(name))


def load_profiles(path):
    """
    Read and check a profiles file. Every mistake is reported with the profile
    it is in, and a broken file stops the app rather than letting it start with
    someone's vault pointed at someone else's notes.
    """
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except OSError as exc:
        raise ProfileError("Could not read PROFILES_FILE %s: %s" % (path, exc))
    except ValueError as exc:
        raise ProfileError("PROFILES_FILE %s is not valid JSON: %s" % (path, exc))

    entries = data.get("profiles") if isinstance(data, dict) else data
    if not isinstance(entries, list) or not entries:
        raise ProfileError('PROFILES_FILE %s needs a "profiles" list with at least one person.' % path)

    profiles = {}
    vaults = {}
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ProfileError("Profile #%d in %s is not an object." % (index + 1, path))
        pid = str(entry.get("id") or "").strip().lower()
        label = pid or "#%d" % (index + 1)
        if not ID_RE.match(pid):
            raise ProfileError("Profile %s needs an id of lowercase letters, digits, - or _." % label)
        if pid in profiles:
            raise ProfileError("Two profiles use the id %r." % pid)
        env = entry.get("env")
        env = {} if env is None else env
        if not isinstance(env, dict):
            raise ProfileError('Profile %s: "env" must be an object of settings.' % label)
        env = {str(k).strip().upper(): v for k, v in env.items()}
        # A typo in a "$NAME" reference would otherwise read as "not set" and,
        # for NOTES_REPO, quietly leave someone's notes unsynced.
        for key, value in env.items():
            match = ENV_REF_RE.match(value.strip()) if isinstance(value, str) else None
            if match and not os.environ.get(match.group(1)):
                print("[warning] profile %s: %s refers to $%s, which is not set."
                      % (label, key, match.group(1)), file=sys.stderr)

        notes = resolve(env.get("NOTES_DIR"))
        if notes:
            where = str(Path(notes).expanduser().resolve())
            if where in vaults:
                raise ProfileError(
                    "Profiles %s and %s share the notes folder %s. Each person needs their own, "
                    "or their edits would be pushed to each other's repo." % (vaults[where], pid, notes)
                )
            vaults[where] = pid

        password_hash = str(entry.get("password_hash") or "").strip()
        if password_hash and not re.match(r"^(scrypt|pbkdf2)[:$]", password_hash):
            raise ProfileError(
                "Profile %s: password_hash is not a hash. Run `make hash-password` and paste "
                "what it prints." % label
            )

        color = str(entry.get("color") or "").strip()
        profiles[pid] = Profile(
            pid,
            str(entry.get("name") or pid.capitalize()).strip(),
            emoji=str(entry.get("emoji") or "").strip()[:4],
            color=color if COLOR_RE.match(color) else DEFAULT_COLORS[index % len(DEFAULT_COLORS)],
            password=entry.get("password"),
            password_hash=password_hash or None,
            env=env,
        )
    return profiles


def hash_password(password):
    return generate_password_hash(password)
