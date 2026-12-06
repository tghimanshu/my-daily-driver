# Daily Driver

One screen for the day: your journal, habits, tasks and notes, next to a focus
timer and the signals you keep an eye on (GitHub, LeetCode, your self-hosted
sites). It is a front end for the Obsidian vault you already keep, not a
second place to keep things: every tick, task and sentence lands in the same
markdown files Obsidian opens, and git keeps a remote copy in step.

## Pages

| Page | What it is | Where it lives in the vault |
|---|---|---|
| **Today** | The day's journal entry, habit checkboxes with streaks, the *Now* list, focus, and a tile row of the day's numbers | `10-daily/<today>.md`, `tasks.md` |
| **Tasks** | *Inbox / Now / Next / Later* as a board. Drag between lists, tick, edit, delete | `tasks.md`, `00-Inbox/00-Inbox.md` |
| **Journal** | Every daily note, a year-long consistency heatmap, any day open for writing | `10-daily/` |
| **Habits** | The streak board, 14 / 30 / 90 days, built from the daily checkboxes | the `Habits` (or older `Daily Routine`) heading of each daily note |
| **Notes** | Browse, search and edit the whole vault. Wikilinks work, checkboxes tick, backlinks are listed | everything else |
| **Focus** | Pomodoro that survives reloads and closed tabs | in memory |
| **Coding** | GitHub activity and LeetCode progress | the APIs |
| **Servers** | Uptime of your self-hosted sites | `SELF_HOSTED_SITES` |

<kbd>⌘K</kbd> opens the command palette: jump to a page or any note, search
note text, start the timer, or type `> call the bank` to add a task to *Now*
and `+ idea` to drop something in the inbox. <kbd>?</kbd> lists every
shortcut (`g t` Today, `g k` Tasks, `n` new task, `i` capture, `e` edit the
open note, <kbd>⌘S</kbd> save). Light and dark follow the system, and `t`
flips them. `[` (or the button beside the logo) collapses the sidebar to an
icon rail, which each browser remembers. Your name at the bottom of the sidebar
opens the account menu: switch profile, or sign out.

Several people can share one dashboard, each with their own notes, GitHub repo
and accounts. See [Profiles](#profiles-one-dashboard-several-people).

## Your notes vault

Set `NOTES_DIR` to the vault and that is the whole setup. The daily-note
folder and template are read from the vault's own
`.obsidian/daily-notes.json`, and the habits are whatever checkboxes sit under
the template's *Habits* heading. Add a `- [ ] 🏃 Run` line there and it is
tracked from the next daily note on. The emoji is the join key, as on the
vault's own `habits.md`; notes from before the emoji template are matched by
label instead, so their streaks still count.

Nothing is parsed into a model and written back. An edit changes only the line
or section it is about and the rest of the file comes back byte for byte,
trailing spaces included, so Obsidian and the dashboard can work on the same
file. Each edit says which line it was made against and what that line said.
If the file has moved underneath it, the line is found again by its text, and
if that is ambiguous or the text changed, the edit is refused with a 409
rather than landing on the wrong task. A whole-note save is checked against
the version that was opened, and a journal section against the text the
editor started from, so ticking a habit does not block saving the entry.

Creating a daily note fills `{{date}}` with that note's date, not today's, so
a note made the evening before is headed with the right day.

### Remote deployment and git

On a server, give the dashboard the repo instead of a folder:

```sh
NOTES_DIR=/data/notes
NOTES_REPO=https://x-access-token:<token>@github.com/you/notes.git
```

An empty `NOTES_DIR` is cloned on first start. The remote is pulled every
minute, and edits are committed as `Sync: 30 October, 2026` (the same message
the Obsidian git plugin writes) and pushed once they have been quiet for 20
seconds, so typing does not make a commit per keystroke. A pull that conflicts
is aborted rather than left half-rebased, and the failure shows in the sidebar.
Click the sync status there to sync on demand. The token never appears in the
API or the UI.

Use a fine-grained token limited to the notes repo with *Contents: read and
write*, or an ssh remote with a deploy key in `NOTES_SSH_KEY`. The key is copied
to a private 0600 file before ssh sees it, so a mounted key with the host's
owner and mode still works.

Leave sync off on the laptop where Obsidian's git plugin already syncs the
same folder (`NOTES_REPO` unset, which is the default), so the two never race.

### Signing in

`DASHBOARD_PASSWORD` puts the whole dashboard behind a login, which you want
anywhere other than loopback because it serves your journal. Pages redirect to
`/login`, the API answers 401, and `/healthz` stays open for health checks.
Sessions last 30 days. Unset, the dashboard is open, and the dev server warns
if it is also listening beyond loopback. With a profiles file (below), each
person's own password replaces `DASHBOARD_PASSWORD`, which is then ignored.

### Profiles: one dashboard, several people

Set `PROFILES_FILE` to a JSON file (start from `profiles.example.json`) and the
login page becomes a "who's driving?" picker. Each person gets their own:

- **password** (`password_hash`, from `make hash-password`; leave it out only
  for a profile on a loopback-only run, since the server warns otherwise)
- **notes vault** (`NOTES_DIR`), which must be a different folder per person
- **git remote** (`NOTES_REPO`) and **commit author** (`NOTES_GIT_NAME`,
  `NOTES_GIT_EMAIL`)
- **GitHub and LeetCode accounts** (`GITHUB_TOKEN`, `GITHUB_USERNAME`,
  `LEETCODE_*`, or "Connect GitHub" while signed in as them)

The keys under `env` are the same names as `.env`. Personal ones never fall
back to `.env`, so your `GITHUB_TOKEN` or `NOTES_REPO` can never become your
sister's. Shared ones (the GitHub OAuth app, pull interval, sites to watch)
still come from `.env`. A value like `"$SISTER_NOTES_REPO"` reads that variable
from `.env`, so tokens can stay out of the profiles file. Your own profile can
point at what you already have, `"NOTES_REPO": "$NOTES_REPO"`, which is what
`profiles.example.json` does.

Setting it up:

```sh
cp profiles.example.json profiles.json   # gitignored
make hash-password                       # once per person, paste into password_hash
echo 'PROFILES_FILE=profiles.json' >> .env
```

Then restart: the file is read once at start-up, and a mistake in it (two
people sharing a notes folder, a password that is not a hash, broken JSON) stops
the app with a message saying which profile is wrong, rather than starting with
one person's vault pointed at another's notes. Under Docker, see
[the profiles notes there](#profiles-under-docker).

**How each person's notes reach their own GitHub.** Every profile has its own
clone of its own repo, so the sync described above runs once per person:

1. They create a private `notes` repo on *their* GitHub account. It can be empty.
2. They make a fine-grained token at github.com/settings/personal-access-tokens:
   *Only select repositories* → that notes repo, *Contents: Read and write*.
3. That goes in their profile as
   `NOTES_REPO=https://x-access-token:<their token>@github.com/<them>/notes.git`
   (or `$THEIR_NOTES_REPO` pointing into `.env`).
4. `NOTES_GIT_EMAIL` set to an email verified on their GitHub account makes the
   `Sync: <date>` commits show as theirs, and count on their contribution graph.

On first sign-in their empty repo is cloned, and a banner offers to create a
starter `tasks.md`, inbox and daily template. After that, everything they do is
committed and pushed to their repo with their token, and nobody else's. If they
also use Obsidian, they clone the same repo with the Obsidian git plugin and the
two stay in step. Without a profiles file, nothing changes: one profile, read
from `.env` (set `PROFILE_NAME` and `PROFILE_EMOJI` there to be greeted by name).

Things that stay shared or per browser: the Servers page is everyone's, the
focus timer belongs to the browser rather than the person, and signing in as
someone else in the same browser signs the previous person out first.

## Monitoring your own sites

List what you host in `.env` as comma separated `name=url` pairs. The name is
what the widget shows, and a bare url works too if the host is a good enough
label:

```sh
SELF_HOSTED_SITES=blog=https://blog.example.com,immich=http://10.0.0.4:2283,vault=https://vault.example.com|healthy
```

To check one address but link to another, write `check>open`. Under the home
server stack that means checking a container by name and linking to its Caddy
name, so the Servers page doubles as the start page for the whole homelab:

```sh
SELF_HOSTED_SITES=tools=http://it-tools>https://tools.home,bookmarks=http://karakeep:3000>https://bookmarks.home
```

Any 2xx or 3xx counts as up. Append `|keyword` to also require a string in the
response body, which catches a service that answers `200` while actually
broken, such as a reverse proxy serving its own error page. Checks run
concurrently with a timeout, so an unreachable host never holds up the healthy
ones, and results are cached for a minute. The widget has its own *Check now*
button and refreshes independently of the rest of the dashboard, because a site
that hangs should not delay anything else.

Failures are reported with the reason rather than a bare red dot:
`connection refused`, `host not found`, `timed out after 8.0s`, `HTTP 502`, or
`responded without 'healthy'`. TLS certificates are verified, so a self-signed
certificate is reported as a TLS problem instead of being silently accepted.

## Focus timer

The pomodoro widget counts focus rounds and the breaks between them, and puts the
day's total up in the pulse row next to your commits and solves. The lengths are
yours to set, in the widget or in `.env`:

```sh
POMODORO_WORK_MINUTES=25
POMODORO_SHORT_BREAK_MINUTES=5
POMODORO_LONG_BREAK_MINUTES=15
POMODORO_ROUNDS=4        # focus rounds before a long break
POMODORO_GOAL=8          # focus rounds a day is aiming for
```

`.env` sets the default for a browser that has not touched the settings yet.
Saving in the widget overrides it for that browser only, because how long your
rounds are is a personal preference rather than a deployment setting. A blank or
mistyped value falls back to the built-in default instead of stopping the timer,
and anything past the sensible range is clamped, so a stray zero cannot leave you
with a focus round of no length at all.

The timer runs on the server rather than in the page, which is what lets it
survive a reload, a closed tab or a second tab: the remaining time is recomputed
from the clock on every read, so a laptop that slept through a round does not lose
it. The browser only ticks the display and rings a short chime when a round ends,
then asks the server what comes next. That request is also where an unattended
round is credited, and only one round advances per read, so coming back after the
afternoon does not hand you a queue of breaks.

A round in progress is never rescaled under you: changing a length stops the
current round so the next one starts at the new length. *Skip* ends a round early
and counts it, *Reset* puts the current one back to the start, and *Clear today*
zeroes the day's numbers without touching the cycle. Focus time is credited when
a round ends, not while it runs, so the total is made of rounds you finished.

The counters are in memory, like the credentials, so restarting the server starts
a new day. The week strip under the ring is the same: it fills in as days pass
rather than being read from anywhere.

## Running it

```sh
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # then fill it in
python app.py          # http://127.0.0.1:5000
```

The backend serves both the API and the frontend from the same port, and reads
`.env` on startup. Real environment variables override the file, so
`GITHUB_TOKEN=... python app.py` works without editing it.

By default the server binds to `127.0.0.1` with the debugger off, because the
Werkzeug debugger is a remote shell for anyone who can reach it. `HOST` and
`FLASK_DEBUG` in `.env` change that, and setting `FLASK_DEBUG=1` alongside a
non-loopback `HOST` prints a warning.

`make test` (or `python -m unittest test_dashboard test_vault test_profiles`)
runs the test suite, including git sync against a throwaway bare repository.
`make check` compiles the Python and syntax-checks every script.

## Running it with Docker

Two compose files, for two jobs. `docker-compose.home-server.yml` is the one you
actually want; `docker-compose.yml` is for running the dashboard on its own,
outside the stack.

### As part of the home server stack

The home server compose file pulls in
`docker-compose.home-server.yml` with an `include`, so the dashboard is a
service of that project rather than a stack of its own. One command runs the
whole thing:

```sh
cd ../home-server
docker compose up -d --build daily-driver   # https://dashboard.home
docker compose logs -f daily-driver
docker compose up -d --build daily-driver   # after changing the app
```

Compose resolves relative paths inside an included file against that file's own
directory, so the build context and the `.env` it reads are both this folder.
Nothing needs copying between the two repos, and the two compose files never
have to agree on anything.

What the include buys you, beyond convenience:

- **One network, no published port.** The service joins the home server
  project's default network, which is the one Caddy is on, so Caddy proxies to
  `daily-driver:5000` directly. Nothing binds a port on the LAN, so the
  dashboard is only reachable over Caddy's certificate, like every other app in
  the stack. For the same reason `SELF_HOSTED_SITES` can address the other
  containers by name (`http://it-tools`) and skip a hop through the host.
- **One `docker compose ps`.** Stopping the stack stops the dashboard with it,
  rather than leaving an orphan pointing at a network that is gone.

The GitHub OAuth app needs its callback URL registered as
`https://dashboard.home/oauth/github/callback`, which the compose file sets in
`GITHUB_REDIRECT_URI`. It is set explicitly rather than left to Flask's
`url_for` because nothing in the app trusts Caddy's `X-Forwarded-Proto`, so a
generated URL would come out as `http`.

Do not run `docker compose -f docker-compose.home-server.yml up` on its own.
There is no Caddy to serve it and no network to sit on; it is a fragment.

### On its own

```sh
docker compose up -d --build     # http://localhost:5000
docker compose logs -f
docker compose down
docker compose run --rm tests    # test suite against the working tree
```

Same `.env`, same port, same URLs, so nothing about the browser setup changes.
Two things are worth knowing about this one.

**Start the other stack first.** This file attaches to the home server stack's
network, `home-server_default`, so `SELF_HOSTED_SITES` can address those
containers by name. Compose needs that network to exist, so bring up the other
stack first, or create it once by hand with
`docker network create home-server_default`. The other stack adopts an existing
network of that name without complaint, so this does not lock it out. For
anything not on that network, `host.docker.internal:<port>` reaches a published
port.

**It is on loopback only.** The port is published as `127.0.0.1:5000`, so the
dashboard is not reachable from your LAN, even though the container listens on
`0.0.0.0` — that binding is required, as Docker's published port connects to
the container's own interface and never its loopback.

### Either way

**Do not raise the worker count.** Credentials live in an in-process store, so
a second gunicorn worker would not see the session that just finished an OAuth
login and the dashboard would report "not connected" straight after a
successful sign-in. The compose files run one worker with threads; that is a
correctness requirement, not a default. The same applies to `docker compose up
--scale daily-driver=2`, which will look like it works and then fail login.

**It is locked down, because it holds tokens.** Non-root, `cap_drop: ALL`,
`no-new-privileges`, and a read-only root filesystem. The only writable places
are `/tmp` and the notes volume.

**The notes live in a volume.** The home server compose file keeps the vault's
clone in the `daily-driver-notes` volume, so a rebuild does not re-clone it.
The standalone compose file instead mounts your vault from this Mac
(`NOTES_HOST_DIR`, default `~/personal/notes`) with git sync off, since
Obsidian's git plugin already syncs that folder.

A container restart still drops browser logins, exactly like restarting the
server locally, because the credential store is in memory.

### Profiles under Docker

The container's root filesystem is read-only, so the profiles file is mounted
in and every person's notes have to live somewhere writable.

**Home server stack.** Everyone's clone goes in the `daily-driver-notes` volume:

1. Fill in `profiles.json` here. Keep your own `NOTES_DIR` as `/data/notes` so
   your existing clone is reused, and give everyone else their own folder under
   `/data` (`/data/notes-sister`, `/data/notes-bestie`).
2. Put their `NOTES_REPO` URLs (with their tokens) in `.env`, referenced from
   the profiles file as `"$SISTER_NOTES_REPO"`.
3. Set `PROFILES_FILE=/run/secrets/profiles.json` in `.env`, and uncomment the
   `profiles.json` mount in `docker-compose.home-server.yml`. Create the file
   before uncommenting, or Docker mounts an empty folder in its place.
4. `docker compose up -d --build daily-driver`. Each person's repo is cloned
   the first time they sign in.

**On its own.** `docker-compose.yml` mounts only your vault, from this Mac.
Profiles work there too, with the commented `profiles.json` mount and
`daily-driver-people` volume in that file uncommented. Two differences from the
home server:

- Sync is a personal setting, so the file's `NOTES_GIT_SYNC: "0"` does not
  reach profiles. In your own profile set `"NOTES_GIT_SYNC": "0"` and leave
  `NOTES_REPO` out, because Obsidian's git plugin already syncs that folder and
  the two would race.
- Everyone else's `NOTES_DIR` goes under `/data/people` (`/data/people/sister`),
  the only other writable place in the container.

### About your credentials

`SECRET_KEY` must be at least 32 characters. A shorter or placeholder value is
replaced with a random key for that run, which signs you out on restart:

```sh
python -c "import secrets; print(secrets.token_hex(32))"
```

Access tokens are never sent to the browser. The session cookie holds nothing
but a random id that points at an in-process store, so a token is not readable
by anything that can see the cookie. The tradeoff is that the store is not
persisted: restarting the server disconnects every browser, and accounts
connected with the buttons have to be reconnected once. Tokens in `.env` or in
a profile survive restarts. Stale sessions are evicted after 30 days.

## Connecting an account

Both providers can also be configured in `.env` alone, which is handy for a
headless setup. Otherwise use the buttons in the dashboard.

**GitHub** uses a real OAuth app: register one under
[GitHub developer settings](https://github.com/settings/developers) with
`http://localhost:5000/oauth/github/callback` as the callback URL when running
on its own, or `https://dashboard.home/oauth/github/callback` when it runs in
the home server stack, which is what the compose file sets for you. Then set
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` and press *Connect GitHub*. The
dashboard only requests the `read:user` scope, which is enough for the profile,
public repositories, and the public activity feed it reads. Set `GITHUB_TOKEN`
to a personal access token instead if you would rather skip the browser; it
also raises the rate limit from 60 to 5000 requests an hour.

**LeetCode** has no OAuth app that a third-party dashboard can register, so
there is nothing to create. Its API is the private GraphQL endpoint the website
itself uses, and that endpoint only checks the `LEETCODE_SESSION` cookie set at
login. Sign in at leetcode.com, copy that cookie value from DevTools, and paste
it into *Connect LeetCode*. The cookie expires every few weeks, so expect to
reconnect now and then. `LEETCODE_SESSION` in `.env` does the same thing
without a browser.

With profiles, everyone connects their own accounts while signed in as
themselves. The GitHub OAuth app is shared (one `GITHUB_CLIENT_ID` for the whole
dashboard), but each person authorizes it with their own GitHub login, so the
token belongs to them. Tokens set in a profile apply only to that person.

*Sign out* in the account menu clears both. Credentials in `.env` apply to every
session, so a disconnect is remembered per browser rather than being undone on
the next page load.
