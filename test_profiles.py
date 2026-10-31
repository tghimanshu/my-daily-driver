import json
import os
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

os.environ['DAILY_DRIVER_SKIP_DOTENV'] = '1'
os.environ['PROFILES_FILE'] = ''

import app as app_module
from profiles import PERSONAL_KEYS, ProfileError, hash_password, load_profiles
from test_vault import make_vault


def write_profiles(folder, profiles):
    path = Path(folder) / 'profiles.json'
    path.write_text(json.dumps({'profiles': profiles}), encoding='utf-8')
    return path


class LoadProfilesTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)

    def load(self, profiles):
        return load_profiles(write_profiles(self.dir, profiles))

    def test_personal_settings_never_fall_back_to_the_environment(self):
        profiles = self.load([{'id': 'sis', 'name': 'Sis', 'env': {'NOTES_DIR': '/tmp/sis'}}])
        with mock.patch.dict(os.environ, {'GITHUB_TOKEN': 'my-token', 'NOTES_REPO': 'mine.git',
                                          'NOTES_PULL_SECONDS': '90'}):
            sis = profiles['sis']
            self.assertIsNone(sis.get('GITHUB_TOKEN'))
            self.assertNotIn('NOTES_REPO', sis.environ())
            self.assertNotIn('GITHUB_TOKEN', sis.environ())
            # Shared settings still come from the environment.
            self.assertEqual(sis.get('NOTES_PULL_SECONDS'), '90')
            self.assertEqual(sis.environ()['NOTES_DIR'], '/tmp/sis')

    def test_dollar_values_read_the_environment(self):
        profiles = self.load([{'id': 'sis', 'env': {'GITHUB_TOKEN': '$SIS_TOKEN'}}])
        with mock.patch.dict(os.environ, {'SIS_TOKEN': 'abc'}):
            self.assertEqual(profiles['sis'].get('GITHUB_TOKEN'), 'abc')

    def test_two_people_cannot_share_a_notes_folder(self):
        with self.assertRaises(ProfileError) as caught:
            self.load([{'id': 'a', 'env': {'NOTES_DIR': '/tmp/x'}}, {'id': 'b', 'env': {'NOTES_DIR': '/tmp/x/'}}])
        self.assertIn('share the notes folder', str(caught.exception))

    def test_bad_files_are_refused(self):
        for bad in ([], [{'id': 'Bad Id'}], [{'id': 'a'}, {'id': 'a'}], [{'id': 'a', 'env': []}],
                    [{'id': 'a', 'password_hash': 'hunter2'}]):
            with self.subTest(bad=bad), self.assertRaises(ProfileError):
                self.load(bad)
        path = Path(self.dir) / 'broken.json'
        path.write_text('{nope')
        with self.assertRaises(ProfileError):
            load_profiles(path)

    def test_passwords(self):
        profiles = self.load([
            {'id': 'hashed', 'password_hash': hash_password('s3cret')},
            {'id': 'plain', 'password': 'pw'},
            {'id': 'open'},
        ])
        self.assertTrue(profiles['hashed'].check_password('s3cret'))
        self.assertFalse(profiles['hashed'].check_password('nope'))
        self.assertTrue(profiles['plain'].check_password('pw'))
        self.assertFalse(profiles['plain'].check_password(''))
        self.assertFalse(profiles['open'].needs_password())

    def test_public_view_holds_no_secrets(self):
        profiles = self.load([{'id': 'a', 'password': 'pw', 'env': {'GITHUB_TOKEN': 'tok'}}])
        public = json.dumps(profiles['a'].public())
        self.assertNotIn('pw', public)
        self.assertNotIn('tok', public)

    def test_github_and_leetcode_accounts_are_personal(self):
        for key in ('GITHUB_TOKEN', 'GITHUB_USERNAME', 'LEETCODE_SESSION', 'NOTES_REPO', 'NOTES_GIT_EMAIL'):
            self.assertIn(key, PERSONAL_KEYS)


class ProfileAppTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.mine = Path(self.dir, 'mine')
        self.hers = Path(self.dir, 'hers')
        make_vault(self.mine)
        self.hers.mkdir()
        path = write_profiles(self.dir, [
            {'id': 'himanshu', 'name': 'Himanshu', 'password': 'mine',
             'env': {'NOTES_DIR': str(self.mine), 'GITHUB_TOKEN': 'his-token'}},
            {'id': 'sis', 'name': 'Sis', 'emoji': '🌸', 'env': {'NOTES_DIR': str(self.hers)}},
        ])
        patcher = mock.patch.dict(os.environ, {'PROFILES_FILE': str(path), 'GITHUB_TOKEN': 'env-token'})
        patcher.start()
        self.addCleanup(patcher.stop)
        app_module.reload_profiles()
        self.addCleanup(app_module.reload_profiles)
        app_module.app.config['TESTING'] = True
        self.client = app_module.app.test_client()

    def sign_in(self, profile, password=None):
        body = self.client.get('/login?profile=' + profile).get_data(as_text=True)
        token = re.search(r'name="csrf_token" value="([^"]+)"', body).group(1)
        data = {'csrf_token': token, 'profile': profile}
        if password is not None:
            data['password'] = password
        with mock.patch.object(app_module.time, 'sleep'):
            return self.client.post('/login', data=data)

    def page_token(self):
        body = self.client.get('/').get_data(as_text=True)
        return re.search(r'window\.POMODORO_CSRF = "([^"]+)"', body).group(1)

    def test_nobody_is_signed_in_until_they_pick(self):
        self.assertEqual(self.client.get('/').status_code, 302)
        self.assertEqual(self.client.get('/api/tasks').status_code, 401)
        picker = self.client.get('/login').get_data(as_text=True)
        self.assertIn('Himanshu', picker)
        self.assertIn('Sis', picker)

    def test_each_profile_needs_its_own_password(self):
        self.assertEqual(self.sign_in('himanshu', 'wrong').status_code, 401)
        self.assertEqual(self.client.get('/').status_code, 302)
        self.assertEqual(self.sign_in('himanshu', 'mine').status_code, 302)
        self.assertEqual(self.client.get('/').status_code, 200)

    def test_a_profile_without_a_password_still_has_to_be_picked(self):
        self.assertEqual(self.sign_in('sis').status_code, 302)
        self.assertIn('"name": "Sis"', self.client.get('/').get_data(as_text=True))

    def test_vaults_are_separate(self):
        self.sign_in('sis')
        token = self.page_token()
        missing = self.client.get('/api/vault').get_json()['missing']
        self.assertIn('tasks.md', missing)
        created = self.client.post('/api/vault/scaffold', json={}, headers={'X-CSRF-Token': token}).get_json()
        self.assertEqual(created['missing'], [])
        self.client.post('/api/tasks', json={'action': 'capture', 'text': 'her idea'}, headers={'X-CSRF-Token': token})
        self.assertIn('her idea', (self.hers / '00-Inbox/00-Inbox.md').read_text())
        self.assertNotIn('her idea', (self.mine / '00-Inbox/00-Inbox.md').read_text())

        self.client.get('/logout')
        self.sign_in('himanshu', 'mine')
        inbox = self.client.get('/api/tasks').get_json()['inbox']
        self.assertNotIn('her idea', json.dumps(inbox))

    def test_nobody_borrows_the_environment_github_token(self):
        self.sign_in('sis')
        with self.client.application.test_request_context():
            from flask import session
            session[app_module.PROFILE_SESSION_KEY] = 'sis'
            self.assertIsNone(app_module.profile_setting('GITHUB_TOKEN'))
            session[app_module.PROFILE_SESSION_KEY] = 'himanshu'
            self.assertEqual(app_module.profile_setting('GITHUB_TOKEN'), 'his-token')

    def test_switching_goes_through_sign_out(self):
        self.sign_in('sis')
        response = self.client.get('/logout?profile=himanshu')
        self.assertIn('/login?profile=himanshu', response.headers['Location'])
        self.assertEqual(self.client.get('/').status_code, 302)

    def test_starter_files_never_overwrite(self):
        self.sign_in('himanshu', 'mine')
        before = (self.mine / 'tasks.md').read_text()
        self.assertEqual(self.client.get('/api/vault').get_json()['missing'], [])
        self.client.post('/api/vault/scaffold', json={}, headers={'X-CSRF-Token': self.page_token()})
        self.assertEqual((self.mine / 'tasks.md').read_text(), before)


if __name__ == '__main__':
    unittest.main()
