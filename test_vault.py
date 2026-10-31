import os
import re
import shutil
import subprocess
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

os.environ['DAILY_DRIVER_SKIP_DOTENV'] = '1'
os.environ['PROFILES_FILE'] = ''

import app as app_module
from vault import Conflict, NotFound, NotesSync, Vault, VaultError

TEMPLATE = """---
id: {{date}}
tags:
  - Daily
date: {{date}}
---

# {{date}}

## 1. The one thing worth remembering

<!-- One sentence. Not bullets. -->

## 2. What I learned

- **DSA:** <!-- the pattern that clicked -->

## 3. Habits

- [ ] ✉️ Email - 0 inbox
- [ ] ⌨️ Leetcode
- [ ] 🦉 Duolingo

## Related

- [[habits]]
"""

TASKS = """---
title: Tasks
---
# Tasks

- [ ] Boot.Dev

## Now (max 5)

- [ ] Logging in Database [[smart-reporting]]

## Next

- [ ] Record a video

## Later

## Completed (this week)

- [ ]
"""

# The real tasks.md has trailing spaces on some lines, which edits must keep.
TASKS = TASKS.replace('[[smart-reporting]]\n', '[[smart-reporting]] \n').replace('- [ ]\n', '- [ ] \n')

INBOX = """# Inbox

> Capture only.

- [ ]

## Flow

1. Dump anything here.
"""

# A note from before the emoji template, under the old heading.
OLD_DAILY = """# 2026-09-15

## Daily Routine

- [x] Apply to 1 job
- [x] Leetcode
- [ ] Duolingo
"""


def make_vault(root):
    files = {
        '90-templates/daily.md': TEMPLATE,
        'tasks.md': TASKS,
        '00-Inbox/00-Inbox.md': INBOX,
        'Home.md': '# Home\n\nSee [[tasks]] and [[smart-reporting|the project]].\n',
        '01-projects/smart-reporting.md': '# Smart reporting\n\n- [ ] ship it\n',
        '10-daily/2026-09-15.md': OLD_DAILY,
        '.obsidian/daily-notes.json': '{"folder": "10-daily", "template": "90-templates/daily"}',
    }
    for rel, text in files.items():
        path = Path(root) / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')
    return Vault(root)


class VaultTestCase(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.vault = make_vault(self.root)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def read(self, rel):
        return (Path(self.root) / rel).read_text(encoding='utf-8')


class PathSafetyTests(VaultTestCase):
    def test_paths_outside_the_vault_are_refused(self):
        for bad in ('../secret.md', '/etc/passwd', 'a/../../x.md', '.obsidian/workspace.md', '.git/config', 'notes.txt', ''):
            with self.subTest(path=bad):
                with self.assertRaises(VaultError):
                    self.vault.resolve(bad)

    def test_a_symlink_out_of_the_vault_is_refused(self):
        outside = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, outside, True)
        Path(outside, 'x.md').write_text('secret')
        os.symlink(outside, Path(self.root) / 'linked')
        with self.assertRaises(VaultError):
            self.vault.resolve('linked/x.md')

    def test_missing_note_is_not_found(self):
        with self.assertRaises(NotFound):
            self.vault.read_note('nope.md')


class ObsidianSettingsTests(VaultTestCase):
    def test_daily_folder_and_template_come_from_obsidian(self):
        self.assertEqual(self.vault.daily_dir, '10-daily')
        self.assertEqual(self.vault.daily_template, '90-templates/daily.md')


class DailyNoteTests(VaultTestCase):
    def test_created_note_has_its_own_date_not_todays(self):
        # Obsidian's {{date}} is the day the note is made, which is how a note
        # made the evening before ends up headed with the wrong date.
        self.vault.create_daily(date(2026, 11, 2))
        text = self.read('10-daily/2026-11-02.md')
        self.assertIn('# 2026-11-02', text)
        self.assertIn('date: 2026-11-02', text)
        self.assertNotIn('{{date}}', text)

    def test_creating_twice_keeps_what_was_written(self):
        self.vault.create_daily(date(2026, 11, 2))
        path = Path(self.root, '10-daily/2026-11-02.md')
        path.write_text(path.read_text() + '\nwritten\n')
        self.vault.create_daily(date(2026, 11, 2))
        self.assertIn('written', path.read_text())

    def test_habits_come_from_the_template(self):
        keys = [h['key'] for h in self.vault.habit_definitions()]
        self.assertEqual(keys, ['✉️', '⌨️', '🦉'])

    def test_setting_a_section_touches_only_that_section(self):
        self.vault.create_daily(date(2026, 11, 2))
        rel = '10-daily/2026-11-02.md'
        before = self.read(rel)
        daily = self.vault.daily(date(2026, 11, 2))
        section = next(s for s in daily['sections'] if 'remember' in s['title'])
        self.vault.set_section(rel, section['title'], 'Shipped the dashboard.', section['body'])
        after = self.read(rel)
        self.assertIn('## 1. The one thing worth remembering\n\nShipped the dashboard.\n\n## 2. What I learned', after)
        self.assertEqual(before.split('## 2.')[1], after.split('## 2.')[1])

    def test_section_save_against_stale_text_is_a_conflict(self):
        self.vault.create_daily(date(2026, 11, 2))
        rel = '10-daily/2026-11-02.md'
        title = '1. The one thing worth remembering'
        self.vault.set_section(rel, title, 'From Obsidian', None)
        with self.assertRaises(Conflict):
            self.vault.set_section(rel, title, 'From the dashboard', '<!-- One sentence. Not bullets. -->')
        self.assertIn('From Obsidian', self.read(rel))

    def test_ticking_a_habit_elsewhere_does_not_block_a_section_save(self):
        self.vault.create_daily(date(2026, 11, 2))
        rel = '10-daily/2026-11-02.md'
        daily = self.vault.daily(date(2026, 11, 2))
        habit = daily['habits'][0]
        section = next(s for s in daily['sections'] if 'remember' in s['title'])
        self.vault.toggle(rel, habit['line'], habit['raw'], True)
        self.vault.set_section(rel, section['title'], 'Still saves', section['body'])
        self.assertIn('- [x] ✉️ Email - 0 inbox', self.read(rel))
        self.assertIn('Still saves', self.read(rel))


class HabitBoardTests(VaultTestCase):
    def tick(self, day, keys):
        self.vault.create_daily(day)
        daily = self.vault.daily(day)
        for habit in daily['habits']:
            if habit['key'] in keys:
                self.vault.toggle(daily['path'], habit['line'], habit['raw'], True)

    def test_streak_counts_from_yesterday_until_today_is_ticked(self):
        self.tick(date(2026, 11, 1), {'⌨️'})
        self.tick(date(2026, 11, 2), {'⌨️'})
        self.vault.create_daily(date(2026, 11, 3))
        board = self.vault.habit_board(date(2026, 11, 3), days=7)
        leetcode = next(h for h in board['habits'] if h['key'] == '⌨️')
        self.assertEqual(leetcode['streak'], 2)
        self.assertEqual(leetcode['cells'][-3:], [True, True, False])

    def test_a_day_without_a_note_is_not_a_miss(self):
        self.tick(date(2026, 11, 3), {'⌨️'})
        board = self.vault.habit_board(date(2026, 11, 3), days=7)
        leetcode = next(h for h in board['habits'] if h['key'] == '⌨️')
        self.assertIsNone(leetcode['cells'][-2])
        self.assertEqual(board['notes'], ['2026-11-03'])

    def test_old_routine_notes_match_by_label(self):
        board = self.vault.habit_board(date(2026, 9, 15), days=7)
        by_key = {h['key']: h for h in board['habits']}
        self.assertTrue(by_key['⌨️']['cells'][-1])
        self.assertFalse(by_key['🦉']['cells'][-1])
        # Email was not a habit back then, and the note has no line for it.
        self.assertFalse(by_key['✉️']['cells'][-1])


class TaskEditTests(VaultTestCase):
    def lists(self):
        return {l['title']: l for l in self.vault.tasks()['lists']}

    def test_tasks_are_read_per_heading(self):
        lists = self.lists()
        self.assertEqual([t['text'] for t in lists['Now (max 5)']['tasks']], ['Logging in Database [[smart-reporting]]'])
        self.assertIn('Later', lists)            # empty buckets are still listed
        self.assertNotIn('Completed (this week)', lists)  # an empty placeholder is not a task

    def test_add_keeps_the_rest_of_the_file_byte_for_byte(self):
        before = self.read('tasks.md')
        self.vault.add_task('tasks', 'Next', 'Write the README')
        after = self.read('tasks.md')
        self.assertEqual(after.replace('- [ ] Write the README\n', '', 1), before)
        self.assertIn('- [ ] Record a video\n- [ ] Write the README\n', after)

    def test_add_to_an_empty_section_keeps_its_blank_line(self):
        self.vault.add_task('tasks', 'Later', 'Organize files')
        self.assertIn('## Later\n\n- [ ] Organize files\n', self.read('tasks.md'))

    def test_capture_lands_above_the_inbox_placeholder(self):
        self.vault.capture('call the bank')
        self.assertIn('> Capture only.\n\n- [ ] call the bank\n- [ ]\n\n## Flow', self.read('00-Inbox/00-Inbox.md'))

    def test_move_between_files(self):
        self.vault.capture('call the bank')
        task = self.vault.tasks()['inbox'][0]['tasks'][0]
        self.vault.move_task('inbox', task['line'], task['raw'], 'tasks', 'Now (max 5)')
        self.assertNotIn('call the bank', self.read('00-Inbox/00-Inbox.md'))
        self.assertIn('[[smart-reporting]] \n- [ ] call the bank\n', self.read('tasks.md'))

    def test_toggle_finds_a_line_that_moved(self):
        task = self.lists()['Next']['tasks'][0]
        # Something added a line above it since the page loaded.
        path = Path(self.root, 'tasks.md')
        path.write_text(path.read_text().replace('# Tasks\n', '# Tasks\n\nA new intro line.\n'))
        self.vault.toggle('tasks.md', task['line'], task['raw'], True)
        self.assertIn('- [x] Record a video', self.read('tasks.md'))

    def test_toggle_of_a_changed_line_is_a_conflict(self):
        task = self.lists()['Next']['tasks'][0]
        path = Path(self.root, 'tasks.md')
        path.write_text(path.read_text().replace('Record a video', 'Record two videos'))
        with self.assertRaises(Conflict):
            self.vault.toggle('tasks.md', task['line'], task['raw'], True)

    def test_ambiguous_line_is_a_conflict_not_a_guess(self):
        self.vault.add_task('tasks', 'Later', 'Boot.Dev')
        task = self.lists()['Tasks']['tasks'][0]
        with self.assertRaises(Conflict):
            self.vault.toggle('tasks.md', 999, task['raw'], True)

    def test_delete_takes_indented_children(self):
        path = Path(self.root, 'tasks.md')
        path.write_text(path.read_text().replace('- [ ] Record a video\n', '- [ ] Record a video\n  - [ ] pick a lab\n'))
        task = self.lists()['Next']['tasks'][0]
        self.vault.delete_task('tasks', task['line'], task['raw'])
        self.assertNotIn('pick a lab', self.read('tasks.md'))
        self.assertNotIn('Record a video', self.read('tasks.md'))


class NoteTests(VaultTestCase):
    def test_save_against_an_old_version_is_refused(self):
        note = self.vault.read_note('Home.md')
        Path(self.root, 'Home.md').write_text('# Home\n\nedited in Obsidian\n')
        with self.assertRaises(Conflict):
            self.vault.save_note('Home.md', 'mine', note['version'])
        self.assertIn('edited in Obsidian', self.read('Home.md'))

    def test_backlinks_resolve_by_name_and_alias(self):
        links = self.vault.read_note('01-projects/smart-reporting.md')['backlinks']
        self.assertEqual(sorted(b['path'] for b in links), ['Home.md', 'tasks.md'])

    def test_create_from_template_fills_the_title(self):
        Path(self.root, '90-templates/topic.md').write_text('# {{title}}\n\n## Summary\n')
        self.vault.create_note('03-resources/tries.md', template='90-templates/topic.md')
        self.assertEqual(self.read('03-resources/tries.md'), '# tries\n\n## Summary\n')

    def test_create_never_overwrites(self):
        with self.assertRaises(Conflict):
            self.vault.create_note('Home.md', content='gone')

    def test_search_finds_body_text(self):
        results = self.vault.search('ship it')
        self.assertEqual(results[0]['path'], '01-projects/smart-reporting.md')


def git(*args, cwd=None):
    return subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', *args], cwd=cwd,
                          check=True, capture_output=True, text=True).stdout


class GitSyncTests(unittest.TestCase):
    """Against a bare repository on disk, standing in for GitHub."""

    def setUp(self):
        self.base = tempfile.mkdtemp()
        self.remote = os.path.join(self.base, 'remote.git')
        seed = os.path.join(self.base, 'seed')
        git('init', '--bare', '--initial-branch=main', self.remote)
        make_vault(seed)
        git('init', '--initial-branch=main', cwd=seed)
        git('add', '-A', cwd=seed)
        git('commit', '-m', 'seed', cwd=seed)
        git('remote', 'add', 'origin', self.remote, cwd=seed)
        git('push', 'origin', 'main', cwd=seed)
        self.clone = os.path.join(self.base, 'data', 'notes')

    def tearDown(self):
        shutil.rmtree(self.base, ignore_errors=True)

    def vault(self):
        vault = Vault.from_env({
            'NOTES_DIR': self.clone, 'NOTES_REPO': self.remote,
            'NOTES_GIT_NAME': 'Daily Driver', 'NOTES_GIT_EMAIL': 'dd@example.com',
        })
        vault.sync.note_changed = lambda rel: vault.sync._pending.add(rel)  # no timer in tests
        return vault

    def test_clones_then_pushes_edits_as_one_sync_commit(self):
        vault = self.vault()
        self.assertTrue(Path(self.clone, 'tasks.md').exists())
        vault.capture('first')
        vault.capture('second')
        vault.sync.flush()
        self.assertIsNone(vault.sync.error)
        log = git('log', '--format=%s|%an', 'main', cwd=self.remote).splitlines()
        self.assertRegex(log[0], r'^Sync: \d{1,2} [A-Z][a-z]+, \d{4}\|Daily Driver$')
        self.assertEqual(len(log), 2)
        inbox = git('show', 'main:00-Inbox/00-Inbox.md', cwd=self.remote)
        self.assertIn('- [ ] first\n- [ ] second', inbox)

    def test_pulls_edits_made_elsewhere(self):
        vault = self.vault()
        other = os.path.join(self.base, 'laptop')
        git('clone', self.remote, other)
        Path(other, 'Home.md').write_text('# Home\n\nfrom the laptop\n')
        git('commit', '-am', 'Sync: from Obsidian', cwd=other)
        git('push', cwd=other)
        vault.sync.maybe_pull(force=True)
        self.assertIn('from the laptop', vault.read_note('Home.md')['content'])

    def test_status_never_shows_a_token(self):
        sync = NotesSync(self.clone, repo='https://x-access-token:ghp_secret@github.com/me/notes.git')
        self.assertEqual(sync.status()['repo'], 'https://github.com/me/notes.git')
        self.assertNotIn('ghp_secret', sync._scrub(RuntimeError('fatal: could not read https://x-access-token:ghp_secret@github.com/me/notes.git')))

    def test_a_non_empty_folder_is_never_overwritten(self):
        Path(self.clone).mkdir(parents=True)
        Path(self.clone, 'mine.md').write_text('keep me')
        sync = NotesSync(self.clone, repo=self.remote)
        sync.ensure_ready()
        self.assertIn('not empty', sync.error)
        self.assertEqual(Path(self.clone, 'mine.md').read_text(), 'keep me')


class VaultRouteTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        app_module.app.config['TESTING'] = True
        app_module._VAULTS['default'] = make_vault(self.root)
        self.client = app_module.app.test_client()

    def tearDown(self):
        app_module._VAULTS.clear()
        shutil.rmtree(self.root, ignore_errors=True)

    def token(self):
        body = self.client.get('/').get_data(as_text=True)
        return re.search(r'window\.POMODORO_CSRF = "([^"]+)"', body).group(1)

    def test_writes_need_the_page_token(self):
        response = self.client.post('/api/tasks', json={'action': 'capture', 'text': 'x'})
        self.assertEqual(response.status_code, 400)
        self.assertIn('expired', response.get_json()['error'])
        self.assertNotIn('- [ ] x', Path(self.root, '00-Inbox/00-Inbox.md').read_text())

    def test_capture_through_the_api(self):
        response = self.client.post('/api/tasks', json={'action': 'capture', 'text': 'buy milk'},
                                    headers={'X-CSRF-Token': self.token()})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()['inbox'][0]['tasks'][0]['text'], 'buy milk')

    def test_traversal_is_a_client_error(self):
        response = self.client.get('/api/note?path=../../etc/passwd.md')
        self.assertEqual(response.status_code, 400)

    def test_conflict_is_409(self):
        token = self.token()
        version = self.client.get('/api/note?path=Home.md').get_json()['version']
        Path(self.root, 'Home.md').write_text('changed')
        response = self.client.put('/api/note', json={'path': 'Home.md', 'content': 'mine', 'version': version},
                                   headers={'X-CSRF-Token': token})
        self.assertEqual(response.status_code, 409)

    def test_today_uses_the_date_the_browser_sends(self):
        payload = self.client.get('/api/today?date=2026-09-15').get_json()
        self.assertEqual(payload['date'], '2026-09-15')
        self.assertTrue(payload['daily']['exists'])

    def test_unconfigured_vault_says_how_to_fix_it(self):
        app_module._VAULTS['default'] = None
        response = self.client.get('/api/tasks')
        self.assertEqual(response.status_code, 404)
        self.assertIn('NOTES_DIR', response.get_json()['error'])
        self.assertFalse(self.client.get('/api/vault').get_json()['configured'])


class LoginTests(unittest.TestCase):
    def setUp(self):
        app_module.app.config['TESTING'] = True
        self.client = app_module.app.test_client()
        patcher = mock.patch.dict('os.environ', {'DASHBOARD_PASSWORD': 'correct horse'})
        patcher.start()
        self.addCleanup(patcher.stop)

    def login_token(self):
        body = self.client.get('/login').get_data(as_text=True)
        return re.search(r'name="csrf_token" value="([^"]+)"', body).group(1)

    def test_pages_redirect_and_apis_refuse(self):
        self.assertEqual(self.client.get('/').status_code, 302)
        self.assertEqual(self.client.get('/api/tasks').status_code, 401)
        self.assertEqual(self.client.get('/healthz').status_code, 200)

    def test_wrong_password_stays_out(self):
        with mock.patch.object(app_module.time, 'sleep'):
            response = self.client.post('/login', data={'csrf_token': self.login_token(), 'password': 'nope'})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.client.get('/').status_code, 302)

    def test_right_password_gets_in_and_follows_next(self):
        response = self.client.post('/login', data={'csrf_token': self.login_token(), 'password': 'correct horse', 'next': '/#/tasks'})
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response.headers['Location'], '/#/tasks')
        self.assertEqual(self.client.get('/').status_code, 200)

    def test_next_never_leaves_the_site(self):
        response = self.client.post('/login', data={'csrf_token': self.login_token(), 'password': 'correct horse', 'next': '//evil.example'})
        self.assertEqual(response.headers['Location'], '/')

    def test_login_needs_the_form_token(self):
        response = self.client.post('/login', data={'password': 'correct horse'})
        self.assertEqual(response.status_code, 400)


if __name__ == '__main__':
    unittest.main()
