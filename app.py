import hashlib
import os
import secrets
import sys
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode, urlparse

import requests
from flask import Flask, has_request_context, jsonify, redirect, render_template, render_template_string, request, session, url_for

from github_integration import GitHubIntegration
from leetcode_integration import LeetCodeIntegration
from pomodoro import Pomodoro, clean_settings, settings_from_env
from profiles import DEFAULT_ID, ProfileError, hash_password, legacy_profile, load_profiles
from sites_integration import SiteStatus
from vault import Vault, VaultError, parse_day

WEAK_SECRET_KEYS = {"change_me", "my-daily-driver-dev-secret", "secret", ""}
MIN_SECRET_KEY_LENGTH = 32


def load_env_file(path=None):
    """
    Read ``KEY=VALUE`` pairs from a .env file into ``os.environ``.

    Real environment variables always win, so ``GITHUB_TOKEN=... python app.py``
    still overrides the file. Parsed inline instead of pulling in python-dotenv:
    the dashboard is a single local process and this avoids an extra dependency
    for one file format.

    Set ``DAILY_DRIVER_SKIP_DOTENV=1`` to ignore the file entirely. Worth doing
    when the environment is already authoritative, such as under a container
    orchestrator, and it is what keeps the test suite from picking up whatever
    is in the developer's own .env.
    """
    if os.environ.get("DAILY_DRIVER_SKIP_DOTENV", "").strip() in ("1", "true", "yes"):
        return False

    path = path or os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    if not os.path.isfile(path):
        return False

    with open(path, "r", encoding="utf-8") as handle:
        for raw_line in handle:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            if line.startswith("export "):
                line = line[len("export "):].strip()
            key, _, value = line.partition("=")
            key = key.strip()
            if key and key not in os.environ:
                os.environ[key] = value.strip().strip('"').strip("'")
    return True


load_env_file()


def resolve_secret_key():
    """
    Pick a session signing key, replacing one that could be guessed.

    The key signs the session cookie that names the server-side credential store,
    so a known or short value lets anyone mint a cookie for an arbitrary session
    id. A placeholder or short key is replaced with a random one and reported,
    which costs a re-login but is better than a guessable key.
    """
    configured = (os.environ.get("SECRET_KEY") or "").strip()
    if configured and configured not in WEAK_SECRET_KEYS and len(configured) >= MIN_SECRET_KEY_LENGTH:
        return configured, None

    reason = (
        "still set to the placeholder from .env.example"
        if configured in WEAK_SECRET_KEYS and configured
        else "too short"
        if configured
        else "not set"
    )
    warning = (
        "SECRET_KEY is %s, so it was replaced with a random key for this run. "
        "Set a random value in .env to keep sessions across restarts: "
        'python -c "import secrets; print(secrets.token_hex(32))"' % reason
    )
    return secrets.token_hex(32), warning


app = Flask(__name__)
app.secret_key, _secret_key_warning = resolve_secret_key()

# Defence in depth for the session cookie: it now carries only a store id, but
# it is still worth being explicit about the flags.
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_NAME="my_daily_driver",
    PERMANENT_SESSION_LIFETIME=timedelta(days=30),
)

if _secret_key_warning:
    print("[warning] %s" % _secret_key_warning, file=sys.stderr)

GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
OAUTH_STATE_KEY = "github_oauth_state"
CSRF_SESSION_KEY = "form_csrf_token"
SID_SESSION_KEY = "sid"

# Everything the integration classes raise for a bad credential, a dead endpoint
# or a changed upstream schema. A provider that fails this way is reported as
# disconnected instead of taking the whole dashboard down with it.
INTEGRATION_ERRORS = (ValueError, RuntimeError, requests.RequestException)

# Authenticated integrations are reused across requests so the payload cache in
# each integration class (CACHE_TTL_SECONDS) can actually do its job.
_INTEGRATIONS = {}
MAX_INTEGRATION_INSTANCES = 8

# Why the most recent authenticate() call failed, per profile and provider, so
# the dashboard can say what went wrong instead of just reporting "not
# connected", and nobody sees the error for someone else's token.
_LAST_ERROR = {}

# Access tokens are held here rather than in the session cookie, which is signed
# but not encrypted and therefore readable by anything that can see the cookie.
# The cookie carries only a random store id, matching the design note that the
# tokens are kept in the backend server. This is in-process, so restarting the
# server disconnects every browser until it reconnects.
_CREDENTIAL_STORE = {}
CREDENTIAL_TTL_SECONDS = 60 * 60 * 24 * 30
MAX_CREDENTIAL_SESSIONS = 32

# Site checks are network bound and outlive a page load, so the result is cached
# and serialised: several open tabs polling at once should trigger one round of
# checks rather than one each.
_SITES_CACHE = {"payload": None, "at": 0.0}
_SITES_LOCK = threading.Lock()
SITE_CACHE_TTL_SECONDS = 60

# The pomodoro timer keeps its own state per browser, for the same reason tokens
# do not sit in the cookie: the client is not the source of truth. Holding the
# timer here means a reload, a closed tab or a second tab all agree on how much
# of the round is left. Every entry carries a timer, which is already internally
# locked, and touches are bounded by the cap.
_POMODORO_STORE = {}
_POMODORO_LOCK = threading.Lock()
MAX_POMODORO_SESSIONS = 32

AUTH_ERROR_TEMPLATE = """
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{{ heading }}</title>
    <style>
      :root { --panel-border: rgba(148, 163, 184, 0.18); --text: #e5eefb; --muted: #9aa8bd; --amber: #fbbf24; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100%; padding: 48px 18px; display: flex; justify-content: center; background: radial-gradient(circle at top, #111a2e 0%, #0a1020 35%, #050b14 100%); color: var(--text); font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
      .card { width: min(620px, 100%); background: rgba(15, 23, 42, 0.82); border: 1px solid var(--panel-border); border-radius: 24px; padding: 28px; box-shadow: 0 18px 40px rgba(15, 23, 42, 0.45); }
      h1 { margin: 0 0 6px; font-size: 1.6rem; letter-spacing: -0.04em; }
      p { line-height: 1.55; }
      .muted { color: var(--muted); }
      .banner { background: rgba(251, 191, 36, 0.1); border: 1px solid rgba(251, 191, 36, 0.34); border-radius: 14px; padding: 12px 14px; color: #ffe7a8; }
      .detail { background: rgba(15, 23, 42, 0.9); border: 1px solid var(--panel-border); border-radius: 12px; padding: 12px 14px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.84rem; color: var(--muted); overflow-wrap: anywhere; }
      h3 { margin: 24px 0 0; font-size: 0.78rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }
      ol { padding-left: 20px; color: var(--muted); }
      li { margin-top: 10px; line-height: 1.5; }
      code { background: #0b1020; border-radius: 6px; padding: 2px 6px; }
      .cta { display: inline-flex; margin-top: 22px; padding: 12px 20px; background: rgba(56,189,248,0.14); border: 1px solid rgba(125,211,252,0.34); border-radius: 12px; color: var(--text); text-decoration: none; font-weight: 600; }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>{{ heading }}</h1>
      <p class="muted">{{ message }}</p>
      {% if detail %}<p class="detail">{{ detail }}</p>{% endif %}
      {% if hint %}<p class="banner">{{ hint }}</p>{% endif %}
      {% if steps %}
      <h3>What to check</h3>
      <ol>{% for step in steps %}<li>{{ step }}</li>{% endfor %}</ol>
      {% endif %}
      <a class="cta" href="/">Back to the dashboard</a>
    </main>
  </body>
</html>
"""


def render_auth_error(heading, message, detail=None, hint=None, steps=None, status=400):
    return (
        render_template_string(
            AUTH_ERROR_TEMPLATE,
            heading=heading,
            message=message,
            detail=detail,
            hint=hint,
            steps=steps or [],
        ),
        status,
    )


def github_state_hint():
    """
    Explain the most common reason the state cookie is missing on the callback.

    The state lives in a session cookie, so it only survives if the callback
    returns to the same host the login started on. GitHub sends the browser to
    the exact URL registered on the OAuth app, so a dashboard opened on
    127.0.0.1 while the app is registered for localhost loses the cookie.
    """
    configured = os.environ.get("GITHUB_REDIRECT_URI")
    if not configured or not request.host:
        return ""
    registered = urlparse(configured)
    if not registered.netloc or registered.netloc == request.host:
        return ""
    return (
        "This callback arrived without its session cookie, which happens when the "
        "dashboard is opened on a different host than the one registered on the "
        "GitHub OAuth app. You are on %s, but GitHub is configured to return to "
        "%s. Open the dashboard at %s and try again."
        % (request.host, registered.netloc, registered.scheme + "://" + registered.netloc)
    )


LEETCODE_LOGIN_TEMPLATE = """
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Connect LeetCode</title>
    <style>
      :root { --bg-soft: #141b2d; --panel-border: rgba(148, 163, 184, 0.18); --text: #e5eefb; --muted: #9aa8bd; --green: #34d399; --red: #fb7185; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100%; padding: 48px 18px; display: flex; justify-content: center; background: radial-gradient(circle at top, #111a2e 0%, #0a1020 35%, #050b14 100%); color: var(--text); font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
      .card { width: min(560px, 100%); background: rgba(15, 23, 42, 0.82); border: 1px solid var(--panel-border); border-radius: 24px; padding: 28px; box-shadow: 0 18px 40px rgba(15, 23, 42, 0.45); }
      h1 { margin: 0 0 6px; font-size: 1.7rem; letter-spacing: -0.04em; }
      p { line-height: 1.55; }
      .muted { color: var(--muted); }
      .note { background: rgba(56,189,248,0.1); border: 1px solid rgba(125,211,252,0.28); border-radius: 14px; padding: 12px 14px; font-size: 0.86rem; color: var(--muted); }
      .error { background: rgba(251,113,133,0.1); border: 1px solid rgba(251,113,133,0.34); border-radius: 14px; padding: 12px 14px; color: #ffcad4; }
      label { display: block; margin-top: 16px; font-size: 0.8rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
      input { width: 100%; margin-top: 8px; padding: 12px 14px; background: #0b1020; color: var(--text); border: 1px solid var(--panel-border); border-radius: 12px; font-family: inherit; font-size: 0.95rem; }
      input:focus { outline: 2px solid rgba(125,211,252,0.5); outline-offset: 1px; }
      .actions { display: flex; gap: 12px; align-items: center; margin-top: 24px; }
      .cta { display: inline-flex; align-items: center; justify-content: center; padding: 12px 20px; background: rgba(52, 211, 153, 0.14); border: 1px solid rgba(52, 211, 153, 0.34); border-radius: 12px; color: var(--text); text-decoration: none; font-weight: 600; cursor: pointer; font-family: inherit; font-size: 1rem; }
      .ghost { background: none; border-color: var(--panel-border); color: var(--muted); font-weight: 500; }
      code { background: #0b1020; border-radius: 6px; padding: 2px 6px; }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>Connect LeetCode</h1>
      <p class="muted">LeetCode does not offer an OAuth app for third-party dashboards, so
      the dashboard authenticates with the same <code>LEETCODE_SESSION</code> cookie your
      browser already uses.</p>

      {% if error %}<p class="error">{{ error }}</p>{% endif %}

      <p class="note">
        Sign in at <strong>leetcode.com</strong>, open DevTools &rarr; Application (or Storage) &rarr;
        Cookies, then copy the value of <code>LEETCODE_SESSION</code>. The optional
        <code>csrftoken</code> cookie is only needed for write requests. Both expire
        every few weeks, so you will reconnect occasionally.
      </p>

      <form method="post" action="{{ url_for('leetcode_auth') }}">
        <input type="hidden" name="csrf_token" value="{{ csrf }}" />
        <label for="session_token">LEETCODE_SESSION cookie</label>
        <input id="session_token" name="session_token" value="{{ session_token or '' }}" autocomplete="off" spellcheck="false" required />

        <label for="csrftoken">csrftoken cookie (optional)</label>
        <input id="csrftoken" name="csrftoken" value="{{ csrftoken or '' }}" autocomplete="off" spellcheck="false" />

        <label for="username">Username (optional)</label>
        <input id="username" name="username" value="{{ username or '' }}" placeholder="Detected automatically when you are signed in" autocomplete="off" spellcheck="false" />

        <div class="actions">
          <button class="cta" type="submit">Connect LeetCode</button>
          <a class="cta ghost" href="/">Cancel</a>
        </div>
      </form>
    </main>
  </body>
</html>
"""


def get_greeting():
    hour = datetime.now().hour
    if hour < 12:
        return "Good morning"
    if hour < 18:
        return "Good afternoon"
    return "Good evening"


def session_id():
    """Random id naming this browser session's entry in the credential store."""
    sid = session.get(SID_SESSION_KEY)
    if not sid:
        sid = secrets.token_urlsafe(24)
        session[SID_SESSION_KEY] = sid
    return sid


# ---------- profiles ----------

# Who is signed in. Each profile has its own vault, git remote and accounts; see
# profiles.py. Without PROFILES_FILE there is a single profile read from .env.
PROFILE_SESSION_KEY = "profile"
_PROFILES = {"all": None}
_PROFILES_LOCK = threading.Lock()


def profiles_path():
    raw = (os.environ.get("PROFILES_FILE") or "").strip()
    if not raw:
        return None
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = Path(os.path.dirname(os.path.abspath(__file__))) / path
    return path


def all_profiles():
    with _PROFILES_LOCK:
        if _PROFILES["all"] is None:
            path = profiles_path()
            _PROFILES["all"] = load_profiles(path) if path else {DEFAULT_ID: legacy_profile()}
        return _PROFILES["all"]


def reload_profiles():
    """Forget the loaded profiles and their vaults, so the next request rereads them."""
    with _PROFILES_LOCK:
        _PROFILES["all"] = None
    with _VAULT_LOCK:
        _VAULTS.clear()


def multiple_profiles():
    return len(all_profiles()) > 1


def current_profile():
    """
    The profile this browser is signed in as, or None.

    A lone profile with no password needs no sign-in at all, which is the
    loopback-only local run the dashboard has always supported.
    """
    if not has_request_context():
        return None  # a background thread is nobody in particular
    profiles = all_profiles()
    chosen = profiles.get(session.get(PROFILE_SESSION_KEY) or "")
    if chosen is not None:
        return chosen
    if len(profiles) == 1:
        only = next(iter(profiles.values()))
        if not only.needs_password():
            return only
    return None


def profile_setting(key, default=None):
    """A personal setting (a token, a username) for whoever is signed in."""
    profile = current_profile()
    return profile.get(key, default) if profile is not None else default


def error_key(provider):
    profile = current_profile()
    return (profile.id if profile is not None else None, provider)


def credential_entry(create=False):
    """This session's store entry, marked as just used."""
    sid = session_id()
    entry = _CREDENTIAL_STORE.get(sid)
    if entry is None and create:
        entry = {"touched": datetime.now(timezone.utc), "providers": {}}
        _CREDENTIAL_STORE[sid] = entry
    if entry is not None:
        entry["touched"] = datetime.now(timezone.utc)
    return entry


def stored_credentials(provider):
    """Credentials held server side for the current session, if any."""
    entry = credential_entry()
    return dict((entry or {}).get("providers", {}).get(provider) or {})


def store_credentials(provider, values):
    """Remember credentials for this session and refresh its expiry."""
    entry = credential_entry(create=True)
    entry["providers"][provider] = {**(entry["providers"].get(provider) or {}), **values}
    prune_credential_store()
    return entry["providers"][provider]


def forget_credentials(provider=None):
    """
    Drop stored credentials for this session.

    Called on logout and whenever a provider reconnects, so a rotated token never
    lingers behind the one that replaced it.
    """
    sid = session_id()
    entry = _CREDENTIAL_STORE.get(sid)
    if entry is None:
        return
    if provider is None:
        _CREDENTIAL_STORE.pop(sid, None)
        return

    entry["providers"].pop(provider, None)
    if not entry["providers"]:
        _CREDENTIAL_STORE.pop(sid, None)


def prune_credential_store():
    """
    Evict sessions that have gone quiet, and cap how many are held.

    Without this the store would keep every token ever issued for the lifetime of
    the process. Least recently used goes first.
    """
    now = datetime.now(timezone.utc)
    for sid, entry in list(_CREDENTIAL_STORE.items()):
        if (now - entry["touched"]).total_seconds() > CREDENTIAL_TTL_SECONDS:
            _CREDENTIAL_STORE.pop(sid, None)

    overflow = len(_CREDENTIAL_STORE) - MAX_CREDENTIAL_SESSIONS
    if overflow > 0:
        least_recent = sorted(_CREDENTIAL_STORE.items(), key=lambda item: item[1]["touched"])
        for sid, _ in least_recent[:overflow]:
            _CREDENTIAL_STORE.pop(sid, None)


def prune_integrations():
    """
    Keep the instance cache from growing for the life of the process.

    Entries are only ever added when a credential changes, which is rare, but a
    long-running process should not be the thing that decides when a token is
    forgotten. Least recently used goes first.
    """
    overflow = len(_INTEGRATIONS) - MAX_INTEGRATION_INSTANCES
    if overflow <= 0:
        return
    for key, _ in list(_INTEGRATIONS.items())[:overflow]:
        _INTEGRATIONS.pop(key, None)


def auth_disabled(provider):
    """
    Whether this browser session explicitly disconnected a provider.

    Credentials in .env apply to every session, which would make the logout
    button look broken: the next request would silently reconnect. Remembering
    the choice keeps the disconnect honest until the user connects again.
    """
    return provider in (session.get("auth_disabled") or [])


def set_auth_disabled(provider, disabled):
    providers = [name for name in (session.get("auth_disabled") or []) if name != provider]
    if disabled:
        providers.append(provider)
    session["auth_disabled"] = providers


def github_integration():
    """
    Return an authenticated GitHubIntegration, or None when GitHub is unavailable.
    """
    if auth_disabled("github"):
        return None
    stored = stored_credentials("github")
    token = stored.get("token") or profile_setting("GITHUB_TOKEN")
    if not token:
        return None
    username = stored.get("username") or profile_setting("GITHUB_USERNAME")
    return _integration_for(
        "github",
        GitHubIntegration,
        token,
        settings={"username": username} if username else None,
    )


def leetcode_integration():
    """
    Return an authenticated LeetCodeIntegration, or None when it is unavailable.
    """
    if auth_disabled("leetcode"):
        return None
    stored = stored_credentials("leetcode")
    token = stored.get("token") or profile_setting("LEETCODE_SESSION")
    if not token:
        return None
    credentials = {
        "session_token": token,
        "csrftoken": stored.get("csrftoken") or profile_setting("LEETCODE_CSRF_TOKEN"),
    }
    username = stored.get("username") or profile_setting("LEETCODE_USERNAME")
    if username:
        credentials["username"] = username
    return _integration_for("leetcode", LeetCodeIntegration, token, credentials)


def _integration_for(provider, factory, token, credentials=None, settings=None):
    """
    Build and cache one integration instance per credential.

    The classes only cache their API payload per instance, so a fresh instance
    per request would refetch everything on every page load. A rejected token is
    evicted instead of cached, so a reconnected account is picked up immediately.

    ``settings`` (such as a username) is kept apart from ``credentials`` on
    purpose. A credentials mapping without a token reads as an OAuth code
    exchange to GitHubIntegration, so the token must never be left out of it.
    """
    key = (factory, hashlib.sha256(token.encode("utf-8")).hexdigest())
    integration = _INTEGRATIONS.get(key)
    if integration is not None and integration.is_authenticated:
        _LAST_ERROR.pop(error_key(provider), None)
        return integration

    integration = factory(settings=settings)
    try:
        integration.authenticate(credentials if credentials is not None else token)
    except INTEGRATION_ERRORS as exc:
        _INTEGRATIONS.pop(key, None)
        log_provider_failure(provider, exc, "authenticate")
        _LAST_ERROR[error_key(provider)] = describe_error(exc)
        return None

    _LAST_ERROR.pop(error_key(provider), None)
    _INTEGRATIONS[key] = integration
    prune_integrations()
    return integration


def provider_status():
    return {
        "github_connected": github_integration() is not None,
        "leetcode_connected": leetcode_integration() is not None,
    }


def github_disconnected(reason=None):
    return {
        "connected": False,
        "username": "Not connected",
        "name": None,
        "avatar": None,
        "url": None,
        "activity_count": 0,
        "commit_today": False,
        "today_commit_count": 0,
        "current_streak": 0,
        "longest_streak": 0,
        "days": [],
        "top_repo": "N/A",
        "public_repos": 0,
        "reason": reason,
    }


def leetcode_disconnected(username=None, reason=None):
    return {
        "connected": False,
        "username": username or "Not connected",
        "name": None,
        "avatar": None,
        "today_solved_count": 0,
        "solved_today": False,
        "current_streak": 0,
        "acceptance_rate": 0,
        "total_solved": 0,
        "easy": 0,
        "medium": 0,
        "hard": 0,
        "ranking": None,
        "reason": reason,
    }


def no_credential_reason(provider):
    if auth_disabled(provider):
        return "Disconnected in this browser. Use Connect %s to reconnect." % provider.capitalize()

    last_error = _LAST_ERROR.get(error_key(provider))
    if last_error:
        return "Connected but the token was rejected: %s" % last_error

    if provider == "github":
        if profile_setting("GITHUB_TOKEN"):
            return "The GITHUB_TOKEN in .env was rejected"
        return "No GitHub token. Use Connect GitHub, or set GITHUB_TOKEN in .env"
    if profile_setting("LEETCODE_SESSION"):
        return "The LEETCODE_SESSION cookie in .env was rejected or has expired"
    return "No LeetCode session. Use Connect LeetCode, or set LEETCODE_SESSION in .env"


def no_github_credential_reason():
    return no_credential_reason("github")


def describe_error(exc):
    """A short, human-readable reason a provider could not be used."""
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status == 401:
        return "GitHub rejected the token as invalid or expired"
    if status == 403:
        return (
            "GitHub refused the request. This is usually the API rate limit, or "
            "SAML SSO enforcement on the account or organization"
        )
    if status == 404:
        return "GitHub returned 404. Check the username"
    if status == 429:
        return "GitHub rate limit hit; wait a few minutes and reload"
    if isinstance(exc, requests.RequestException):
        return "Could not reach the provider: %s" % exc
    return str(exc)


def log_provider_failure(provider, exc, where=""):
    """
    Record a provider failure in the server log.

    Silently degrading to "not connected" is what made an authentication problem
    indistinguishable from a quiet account, so every failure is reported here.
    """
    status = getattr(getattr(exc, "response", None), "status_code", None)
    app.logger.warning(
        "%s%s failed: %s: %s",
        provider,
        " %s" % where if where else "",
        describe_error(exc),
        exc,
    )
    return status


def last_day_count(series):
    """Count for the most recent day of a ``[{"count": ...}, ...]`` series."""
    days = (series or {}).get("days") or []
    return days[-1].get("count", 0) if days else 0


def fetch_github_data():
    integration = github_integration()
    if integration is None:
        return github_disconnected(reason=no_github_credential_reason())

    try:
        payload = integration.core_functionality()
    except INTEGRATION_ERRORS as exc:
        log_provider_failure("github", exc, "dashboard")
        return github_disconnected(reason=describe_error(exc))

    user = payload.get("user") or {}
    contributions = payload.get("contributions") or {}
    repositories = payload.get("repositories") or []
    today_count = last_day_count(contributions)

    return {
        "connected": True,
        "username": user.get("login"),
        "name": user.get("name"),
        "avatar": user.get("avatar_url"),
        "url": user.get("html_url"),
        "activity_count": contributions.get("total", 0),
        "commit_today": today_count > 0,
        "today_commit_count": today_count,
        "current_streak": contributions.get("current_streak", 0),
        "longest_streak": contributions.get("longest_streak", 0),
        "days": contributions.get("days", []),
        "top_repo": repositories[0].get("name") if repositories else "No public repos yet",
        "public_repos": user.get("public_repos", 0),
    }


def fetch_leetcode_data():
    fallback_username = stored_credentials("leetcode").get("username") or profile_setting("LEETCODE_USERNAME")
    integration = leetcode_integration()
    if integration is None:
        return leetcode_disconnected(fallback_username, reason=no_credential_reason("leetcode"))

    try:
        payload = integration.core_functionality()
    except INTEGRATION_ERRORS as exc:
        log_provider_failure("leetcode", exc, "dashboard")
        return leetcode_disconnected(fallback_username, reason=describe_error(exc))

    user = payload.get("user") or {}
    streak = payload.get("streak") or {}
    today_count = last_day_count(streak) if streak.get("available") else 0
    if not streak.get("available"):
        # The heatmap endpoint is bot protected, so fall back to the timestamped
        # submission list before reporting an empty day.
        today = datetime.now(timezone.utc).date()
        for solution in payload.get("recent_solutions") or []:
            if is_today(solution.get("solved_at"), today):
                today_count += 1

    solved = user.get("solved") or {}
    return {
        "connected": True,
        "username": user.get("username") or fallback_username,
        "name": user.get("name"),
        "avatar": user.get("avatar"),
        "today_solved_count": today_count,
        "solved_today": today_count > 0,
        "current_streak": streak.get("current_streak", 0) if streak.get("available") else 0,
        "acceptance_rate": user.get("acceptance_rate", 0),
        "total_solved": solved.get("all", 0),
        "easy": solved.get("easy", 0),
        "medium": solved.get("medium", 0),
        "hard": solved.get("hard", 0),
        "ranking": user.get("ranking"),
    }


def is_today(epoch_seconds, today=None):
    """Whether a LeetCode submission timestamp falls on the current UTC day."""
    if not epoch_seconds:
        return False
    try:
        stamp = datetime.fromtimestamp(float(epoch_seconds), tz=timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return False
    return stamp.date() == (today or datetime.now(timezone.utc).date())


def build_dashboard_payload():
    github = fetch_github_data()
    leetcode = fetch_leetcode_data()

    commit_today = bool(github.get("commit_today"))
    solved_today = bool(leetcode.get("solved_today"))
    if commit_today and solved_today:
        status = "You shipped code and solved a problem today."
    elif commit_today:
        status = "You pushed code today. Keep the streak alive."
    elif solved_today:
        status = "You solved a problem today. Strong momentum."
    else:
        status = "No commit or LeetCode solve yet today."

    payload = {
        "greeting": get_greeting(),
        "time": datetime.now().isoformat(),
        "github": {
            **github,
            "activity_count": github.get("activity_count", 0),
            "connected": github.get("connected", False),
        },
        "leetcode": {
            **leetcode,
            "connected": leetcode.get("connected", False),
        },
        "daily_summary": {
            "commit_today": commit_today,
            "solved_today": solved_today,
            "status": status,
            "summary": status,
        },
    }
    return payload


@app.route("/")
def index():
    # The timer posts back to this app, so the page carries the same per-session
    # token the login form uses.
    profile = current_profile()
    return render_template(
        "index.html",
        csrf=csrf_token(),
        profile=profile.public(),
        profiles=[p.public() for p in all_profiles().values()],
    )


@app.route("/api/dashboard")
def dashboard_api():
    payload = build_dashboard_payload()
    return jsonify(payload)


@app.route("/api/sites")
def sites_api():
    return jsonify(sites_payload(force=request.args.get("refresh") == "1"))


def sites_payload(force=False):
    """
    Status of the configured self-hosted sites, cached briefly.

    Kept out of the dashboard payload on purpose. A site that hangs would
    otherwise hold the whole dashboard open for the length of its timeout, and
    the widget refreshes on its own schedule anyway.
    """
    checker = SiteStatus()
    with _SITES_LOCK:
        cached = _SITES_CACHE.get("payload")
        fresh = cached is not None and not force and (
            time.monotonic() - _SITES_CACHE["at"] < SITE_CACHE_TTL_SECONDS
        )
        if fresh:
            return cached

        sites = checker.check_all(checker.parse())
        payload = {
            "configured": len(sites),
            "up": sum(1 for site in sites if site["up"]),
            "down": sum(1 for site in sites if not site["up"]),
            "checked_at": datetime.now(timezone.utc).isoformat(),
            "sites": sites,
        }
        _SITES_CACHE["payload"] = payload
        _SITES_CACHE["at"] = time.monotonic()
        return payload


@app.route("/api/auth/status")
def auth_status():
    return jsonify(provider_status())


# ---------- pomodoro ----------

# What the widget is allowed to ask for. Anything else is a 400 rather than a
# silent no-op, so a typo in the frontend shows up as a bug instead of a button
# that quietly does nothing.
POMODORO_ACTIONS = ("start", "pause", "reset", "skip", "settings", "clear_today")


def pomodoro_timer(create=False):
    """
    This session's pomodoro timer, made from the defaults on first use.

    The store is per browser, so two windows keep their own count. An idle session
    is evicted once there are more than the cap, and since every timer here has a
    running round to lose, the least recently used one is dropped rather than a
    random one.
    """
    sid = session_id()
    with _POMODORO_LOCK:
        timer = _POMODORO_STORE.get(sid)
        if timer is None and create:
            _prune_pomodoro_store()
            timer = Pomodoro(settings=settings_from_env())
            _POMODORO_STORE[sid] = timer
        if timer is not None:
            _POMODORO_STORE[sid] = timer  # reinsert, so the eviction takes the oldest
    return timer


def _prune_pomodoro_store():
    """Drop the oldest timers until there is room for one more."""
    while len(_POMODORO_STORE) >= MAX_POMODORO_SESSIONS:
        del _POMODORO_STORE[next(iter(_POMODORO_STORE))]


def _pomodoro_settings(body, timer):
    """
    The durations and goal from a settings update, on top of what is in effect.

    The widget sends the whole form, but a partial body is merged rather than
    rejected, so a client that only knows about one field cannot reset the rest
    to defaults.
    """
    settings = dict(timer.settings)
    for name, current in settings.items():
        submitted = body.get(name, current)
        settings[name] = current if submitted in (None, "") else submitted
    return clean_settings(settings)


@app.route("/api/pomodoro", methods=["GET", "POST"])
def pomodoro_api():
    if request.method == "GET":
        return jsonify(pomodoro_timer(create=True).snapshot())

    if not request.is_json:
        return jsonify({"error": "Send this as JSON."}), 415

    # The same token as the login form. A round is not as sensitive as a
    # credential, but the cookie authorizes the request, so a cross-site form
    # should not be able to start and stop someone's focus time.
    body = request.get_json(silent=True) or {}
    if not csrf_valid(body.get("csrf_token")):
        return jsonify({"error": "This page expired. Reload and try again."}), 400

    action = body.get("action")
    if action not in POMODORO_ACTIONS:
        return jsonify({
            "error": "Unknown action %r. Use one of: %s."
            % (action, ", ".join(POMODORO_ACTIONS))
        }), 400

    timer = pomodoro_timer(create=True)
    if action == "start":
        return jsonify(timer.start())
    if action == "pause":
        return jsonify(timer.pause())
    if action == "reset":
        return jsonify(timer.reset())
    if action == "skip":
        return jsonify(timer.skip())
    if action == "clear_today":
        return jsonify(timer.clear_today())
    return jsonify(timer.update_settings(_pomodoro_settings(body, timer)))


def github_redirect_uri():
    """
    The callback URL registered on the GitHub OAuth app.

    Falls back to the current request so a fresh checkout works without
    configuring it; set GITHUB_REDIRECT_URI when the app is reached on another
    hostname or port.
    """
    return os.environ.get("GITHUB_REDIRECT_URI") or url_for("github_callback", _external=True)


def issue_oauth_state():
    """Store a CSRF nonce for the GitHub authorize round trip."""
    state = secrets.token_urlsafe(24)
    session[OAUTH_STATE_KEY] = state
    return state


def consume_oauth_state(received):
    """
    Verify and clear the CSRF nonce.

    GitHub echoes the state it was given, so a mismatch means the callback did
    not come from the authorize request this browser session started.
    """
    expected = session.pop(OAUTH_STATE_KEY, None)
    if not expected or not received:
        return False
    return secrets.compare_digest(expected, received)


@app.route("/auth/github")
def github_auth():
    client_id = os.environ.get("GITHUB_CLIENT_ID")
    client_secret = os.environ.get("GITHUB_CLIENT_SECRET")
    if not client_id or not client_secret:
        return jsonify({
            "error": "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and "
            "GITHUB_CLIENT_SECRET in .env, or provide GITHUB_TOKEN for a "
            "personal access token."
        }), 400

    params = {
        "client_id": client_id,
        "redirect_uri": github_redirect_uri(),
        "scope": "read:user",
        "state": issue_oauth_state(),
    }
    return redirect(GITHUB_AUTHORIZE_URL + "?" + urlencode(params))


GITHUB_REDIRECT_STEPS = [
    "The callback URL on your GitHub OAuth app must match GITHUB_REDIRECT_URI "
    "exactly, including the port. GitHub only allows one callback URL per app, "
    "and anything else fails with <code>redirect_uri_mismatch</code>.",
    "Open the dashboard on the same host that is registered. A login started on "
    "<code>127.0.0.1:5000</code> and returned to <code>localhost:5000</code> loses "
    "the session cookie that carries the login state.",
    "If the app belongs to an organisation, it may be restricted or pending "
    "approval, which blocks the consent step.",
    "Check the <code>GITHUB_CLIENT_ID</code> and <code>GITHUB_CLIENT_SECRET</code> in "
    ".env belong to the same OAuth app.",
]


@app.route("/oauth/github/callback")
def github_callback():
    if request.args.get("error"):
        return render_auth_error(
            "GitHub declined the request",
            "The authorization was not completed.",
            detail="%s: %s" % (
                request.args.get("error"),
                request.args.get("error_description") or "no description",
            ),
            steps=GITHUB_REDIRECT_STEPS,
        )

    if not consume_oauth_state(request.args.get("state")):
        return render_auth_error(
            "Login could not be verified",
            "The one-time login state was missing or had already been used, so the "
            "callback was not accepted. This is a security check against forged "
            "callbacks, and it is not something to work around.",
            hint=github_state_hint(),
            steps=GITHUB_REDIRECT_STEPS,
        )

    code = request.args.get("code")
    if not code:
        return render_auth_error(
            "GitHub sent no authorization code",
            "The callback arrived without the code needed to exchange it for a token.",
            steps=GITHUB_REDIRECT_STEPS,
        )

    integration = GitHubIntegration()
    try:
        user = integration.authenticate({
            "client_id": os.environ.get("GITHUB_CLIENT_ID"),
            "client_secret": os.environ.get("GITHUB_CLIENT_SECRET"),
            "code": code,
            "redirect_uri": github_redirect_uri(),
        })
    except INTEGRATION_ERRORS as exc:
        return render_auth_error(
            "GitHub rejected the login",
            "The authorization code could not be exchanged for a token.",
            detail=str(exc),
            steps=GITHUB_REDIRECT_STEPS,
        )

    store_credentials("github", {"token": integration.get_access_token(), "username": user.get("login")})
    _INTEGRATIONS.clear()
    set_auth_disabled("github", False)
    return redirect("/")


def csrf_token():
    """Stable per-session token embedded in the LeetCode form."""
    token = session.get(CSRF_SESSION_KEY)
    if not token:
        token = secrets.token_urlsafe(24)
        session[CSRF_SESSION_KEY] = token
    return token


def csrf_valid(submitted):
    """
    Check a submitted form token.

    The form writes a credential into the session, so without this a third party
    could point someone's dashboard at their own account. The token is kept in
    the session rather than consumed, so a rejected submission can be retried.
    """
    expected = session.get(CSRF_SESSION_KEY)
    if not expected or not submitted:
        return False
    return secrets.compare_digest(expected, submitted)


def render_leetcode_login(error=None, status=200, **values):
    values.setdefault("csrf", csrf_token())
    return render_template_string(
        LEETCODE_LOGIN_TEMPLATE, error=error, **values
    ), status


@app.route("/auth/leetcode", methods=["GET", "POST"])
def leetcode_auth():
    """
    Connect LeetCode with the session cookie from a signed-in browser.

    LeetCode publishes no OAuth app for third parties, so the authorize and token
    endpoints are not available to this dashboard. The private GraphQL endpoint
    the website itself uses only checks the LEETCODE_SESSION cookie.
    """
    if request.method == "GET":
        stored = stored_credentials("leetcode")
        return render_leetcode_login(
            session_token=stored.get("token", ""),
            csrftoken=stored.get("csrftoken", ""),
            username=stored.get("username", ""),
            csrf=csrf_token(),
        )

    submitted_token = (request.form.get("session_token") or "").strip()
    if not csrf_valid(request.form.get("csrf_token")):
        return render_leetcode_login(
            error="This form expired. Reload the page and try again.", status=400
        )

    session_token = submitted_token
    csrftoken = (request.form.get("csrftoken") or "").strip()
    username = (request.form.get("username") or "").strip()
    values = {
        "session_token": session_token,
        "csrftoken": csrftoken,
        "username": username,
    }

    if not session_token:
        return render_leetcode_login(
            error="Paste the LEETCODE_SESSION cookie value from leetcode.com.", status=400, **values
        )

    integration = LeetCodeIntegration()
    credentials = {"session_token": session_token, "csrftoken": csrftoken}
    if username:
        credentials["username"] = username
    try:
        authenticated_user = integration.authenticate(credentials)
    except requests.RequestException as exc:
        return render_leetcode_login(
            error="Could not reach leetcode.com: %s" % exc, status=502, **values
        )
    except (ValueError, RuntimeError) as exc:
        # ValueError is a rejected cookie, RuntimeError is a GraphQL failure such
        # as LeetCode changing the shape of the query.
        return render_leetcode_login(error=str(exc), status=400, **values)

    store_credentials("leetcode", {
        "token": session_token,
        "csrftoken": csrftoken,
        "username": authenticated_user or username,
    })
    _INTEGRATIONS.clear()
    set_auth_disabled("leetcode", False)
    return redirect("/")


def forget_pomodoro(sid=None):
    """Throw away a session's timer, which signing out should do."""
    sid = sid if sid is not None else session.get(SID_SESSION_KEY)
    if not sid:
        return
    with _POMODORO_LOCK:
        _POMODORO_STORE.pop(sid, None)


@app.route("/logout", methods=["GET", "POST"])
def logout():
    forget_pomodoro()
    forget_credentials()
    session.clear()
    _INTEGRATIONS.clear()
    # The .env credentials would otherwise reconnect both providers on the very
    # next request, so the disconnect is recorded instead of silently undone.
    set_auth_disabled("github", True)
    set_auth_disabled("leetcode", True)
    # Switching person is signing out and picking someone else on the way back.
    switch_to = request.values.get("profile")
    if switch_to in all_profiles():
        return redirect(url_for("login", profile=switch_to))
    return redirect("/")


# ---------- dashboard login ----------

# The dashboard serves the whole notes vault, journal included, so anything
# beyond loopback should sit behind a password. A single profile without one is
# open, which is what a local run and the test suite want. With several
# profiles, a browser always picks who it is first.
OPEN_PATHS = ("/login", "/healthz")


def safe_next(target):
    """Only follow a redirect back into this app, never to another host."""
    if target and target.startswith("/") and not target.startswith("//"):
        return target
    return "/"


@app.before_request
def require_login():
    if request.path in OPEN_PATHS or request.path.startswith("/static/"):
        return None
    if current_profile() is not None:
        return None
    if request.path.startswith("/api/"):
        return jsonify({"error": "Sign in to the dashboard first."}), 401
    return redirect(url_for("login", next=request.full_path.rstrip("?")))


def render_login(target, chosen=None, error=None, status=200):
    profiles = all_profiles()
    return render_template(
        "login.html",
        csrf=csrf_token(),
        next=target,
        error=error,
        chosen=chosen.public() if chosen is not None else None,
        profiles=[p.public() for p in profiles.values()],
        multiple=len(profiles) > 1,
    ), status


@app.route("/login", methods=["GET", "POST"])
def login():
    target = safe_next(request.values.get("next"))
    profiles = all_profiles()
    signed_in = session.get(PROFILE_SESSION_KEY) in profiles
    if signed_in or (current_profile() is not None and not multiple_profiles()):
        return redirect(target)

    # One person means no picker: it is always them.
    chosen = profiles.get(request.values.get("profile") or "")
    if chosen is None and len(profiles) == 1:
        chosen = next(iter(profiles.values()))

    if request.method == "GET":
        return render_login(target, chosen)

    if not csrf_valid(request.form.get("csrf_token")):
        return render_login(target, chosen, "This form expired. Try again.", 400)
    if chosen is None:
        return render_login(target, None, "Pick who you are first.", 400)
    if not chosen.check_password(request.form.get("password")):
        # A second per wrong guess is nothing to a person and a lot to a script.
        time.sleep(1)
        return render_login(target, chosen, "That password is not right.", 401)

    # A fresh session per sign-in: nothing from whoever used this browser
    # before (their disconnects, their timer, their store id) carries over.
    forget_pomodoro()
    forget_credentials()
    session.clear()
    session[PROFILE_SESSION_KEY] = chosen.id
    session.permanent = True
    return redirect(target)


@app.route("/healthz")
def healthz():
    return jsonify({"ok": True})


# ---------- notes vault ----------

# One vault per profile, each with its own folder, remote and commit author.
# Built on first use rather than at import, so a missing NOTES_DIR or a slow
# first clone does not stop the rest of the dashboard from starting. A profile
# with no vault is stored as None, so it is not retried on every request.
_VAULTS = {}
_VAULT_LOCK = threading.Lock()


def notes_vault():
    profile = current_profile()
    if profile is None:
        return None
    with _VAULT_LOCK:
        if profile.id not in _VAULTS:
            _VAULTS[profile.id] = Vault.from_env(profile.environ())
        return _VAULTS[profile.id]


class VaultMissing(VaultError):
    status = 404


def require_vault():
    vault = notes_vault()
    if vault is None:
        raise VaultMissing("No notes vault is configured. Set NOTES_DIR in .env to your Obsidian vault and restart.")
    if not vault.root.is_dir():
        raise VaultMissing("NOTES_DIR points at %s, which does not exist." % vault.root)
    return vault


@app.errorhandler(VaultError)
def vault_error(exc):
    return jsonify({"error": str(exc), "configured": not isinstance(exc, VaultMissing)}), exc.status


def vault_body():
    """The JSON body of a vault write, after checking it came from this page."""
    if not request.is_json:
        raise VaultError("Send this as JSON.")
    body = request.get_json(silent=True) or {}
    if not csrf_valid(request.headers.get("X-CSRF-Token") or body.get("csrf_token")):
        raise VaultError("This page expired. Reload and try again.")
    return body


def request_day(value=None):
    """
    The day the browser is asking about.

    The page sends its own local date, so "today" follows the person rather
    than whatever timezone the server or its container happens to run in.
    """
    raw = value if value is not None else request.args.get("date")
    return parse_day(raw) if raw else date.today()


def line_number(body):
    try:
        return int(body.get("line"))
    except (TypeError, ValueError):
        return None


@app.route("/api/vault")
def vault_status():
    vault = notes_vault()
    if vault is None:
        return jsonify({"configured": False})
    return jsonify({
        "configured": vault.root.is_dir(),
        "name": vault.root.name,
        "daily_dir": vault.daily_dir,
        "daily_template": vault.daily_template,
        "tasks_file": vault.tasks_file,
        "inbox_file": vault.inbox_file,
        "templates": vault.templates() if vault.root.is_dir() else [],
        "missing": vault.missing_starters() if vault.root.is_dir() else [],
        "sync": vault.sync_status(),
    })


@app.route("/api/vault/scaffold", methods=["POST"])
def vault_scaffold():
    """Write the starter files a fresh vault is missing, for someone starting from nothing."""
    vault = require_vault()
    vault_body()
    created = vault.scaffold()
    return jsonify({"created": created, "missing": vault.missing_starters()})


@app.route("/api/vault/sync", methods=["POST"])
def vault_sync():
    vault = require_vault()
    vault_body()
    if vault.sync is None:
        raise VaultError("Git sync is off. Set NOTES_REPO or NOTES_GIT_SYNC=1 to turn it on.")
    vault.sync.flush()
    vault.sync.maybe_pull(force=True)
    return jsonify(vault.sync_status())


@app.route("/api/today")
def today_api():
    vault = require_vault()
    day = request_day()
    tasks = vault.tasks()
    now = [l for l in tasks["lists"] if l["title"].lower().startswith("now")]
    return jsonify({
        "date": day.isoformat(),
        "daily": vault.daily(day),
        "habits": vault.habit_board(day, days=14),
        "now": now[0] if now else None,
        "inbox": sum(len(l["tasks"]) for l in tasks["inbox"]),
        "sync": vault.sync_status(),
    })


@app.route("/api/daily/<day>", methods=["GET", "POST"])
def daily_api(day):
    vault = require_vault()
    when = request_day(day)
    if request.method == "GET":
        return jsonify(vault.daily(when))
    vault_body()
    return jsonify(vault.create_daily(when))


@app.route("/api/daily/<day>/section", methods=["POST"])
def daily_section_api(day):
    vault = require_vault()
    body = vault_body()
    when = request_day(day)
    result = vault.set_section(vault.daily_rel(when), str(body.get("title") or ""),
                               body.get("body"), body.get("base"))
    return jsonify(result)


@app.route("/api/journal")
def journal_api():
    return jsonify(require_vault().journal())


@app.route("/api/habits")
def habits_api():
    vault = require_vault()
    try:
        days = int(request.args.get("days") or 30)
    except ValueError:
        days = 30
    return jsonify(vault.habit_board(request_day(), days=days))


TASK_ACTIONS = ("add", "toggle", "edit", "delete", "move", "capture")


@app.route("/api/tasks", methods=["GET", "POST"])
def tasks_api():
    vault = require_vault()
    if request.method == "GET":
        return jsonify(vault.tasks())

    body = vault_body()
    action = body.get("action")
    source = body.get("source") or "tasks"
    line = line_number(body)
    expected = body.get("raw")
    if action == "capture":
        vault.capture(body.get("text"))
    elif action == "add":
        vault.add_task(source, str(body.get("list") or ""), body.get("text"))
    elif action == "toggle":
        vault.toggle(vault.file_for(source), line, expected, bool(body.get("done")))
    elif action == "edit":
        vault.edit_task(source, line, expected, body.get("text"))
    elif action == "delete":
        vault.delete_task(source, line, expected)
    elif action == "move":
        vault.move_task(source, line, expected, body.get("target_source") or "tasks",
                        str(body.get("list") or ""))
    else:
        raise VaultError("Unknown action %r. Use one of: %s." % (action, ", ".join(TASK_ACTIONS)))
    return jsonify(vault.tasks())


@app.route("/api/notes")
def notes_api():
    return jsonify({"notes": require_vault().tree()})


@app.route("/api/notes/search")
def notes_search_api():
    return jsonify({"results": require_vault().search(request.args.get("q"))})


@app.route("/api/note", methods=["GET", "PUT", "POST"])
def note_api():
    vault = require_vault()
    if request.method == "GET":
        return jsonify(vault.read_note(request.args.get("path")))
    body = vault_body()
    if request.method == "PUT":
        return jsonify(vault.save_note(body.get("path"), str(body.get("content") or ""), body.get("version")))
    content = body.get("content")
    return jsonify(vault.create_note(body.get("path"), None if content is None else str(content),
                                     body.get("template") or None)), 201


@app.route("/api/note/toggle", methods=["POST"])
def note_toggle_api():
    """Tick any checkbox in any note: a habit, or a task in a rendered note."""
    vault = require_vault()
    body = vault_body()
    return jsonify(vault.toggle(body.get("path"), line_number(body), body.get("raw"), bool(body.get("done"))))


# A broken profiles file stops the app at start-up, with the reason, rather than
# on the first request or, worse, with a vault pointed at the wrong person.
try:
    all_profiles()
except ProfileError as _profile_error:
    print("[error] %s" % _profile_error, file=sys.stderr)
    raise SystemExit(1)


def env_flag(name, default=False):
    """Read a boolean from the environment, so 1/true/yes/on all mean true."""
    raw = (os.environ.get(name) or "").strip().lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


def main():
    """
    Run the development server.

    The Werkzeug debugger that comes with debug mode is a remote shell for anyone
    who can reach it, so the debugger is off unless asked for and the server binds
    to loopback unless asked otherwise.
    """
    host = os.environ.get("HOST") or "127.0.0.1"
    # An empty or non-numeric PORT is an easy mistake to make in .env, and
    # int("") would otherwise crash with a bare ValueError.
    try:
        port = int(os.environ.get("PORT") or 5000)
    except ValueError:
        print(
            "[warning] PORT=%r is not a number, falling back to 5000"
            % os.environ.get("PORT"),
            file=sys.stderr,
        )
        port = 5000
    debug = env_flag("FLASK_DEBUG", default=env_flag("DEBUG"))

    if debug and host not in ("127.0.0.1", "localhost", "::1"):
        print(
            "[warning] FLASK_DEBUG is on while binding to %s, which exposes the "
            "Werkzeug debugger to the network. Set HOST=127.0.0.1 to keep it local."
            % host,
            file=sys.stderr,
        )

    open_profiles = [p.name for p in all_profiles().values() if not p.needs_password()]
    if host not in ("127.0.0.1", "localhost", "::1") and open_profiles:
        print(
            "[warning] Serving on %s while %s has no password (DASHBOARD_PASSWORD, "
            "or password_hash in the profiles file). Anyone who can reach this port "
            "can read and edit those notes." % (host, ", ".join(open_profiles)),
            file=sys.stderr,
        )

    app.run(host=host, port=port, debug=debug)


def print_password_hash():
    """`python app.py hash-password`: a password_hash for the profiles file."""
    import getpass

    first = getpass.getpass("Password: ")
    if not first or first != getpass.getpass("Again: "):
        print("The two did not match, or were empty.", file=sys.stderr)
        sys.exit(1)
    print(hash_password(first))


if __name__ == "__main__":
    if sys.argv[1:] == ["hash-password"]:
        print_password_hash()
    else:
        main()
