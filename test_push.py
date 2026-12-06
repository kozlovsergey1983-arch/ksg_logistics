import time
from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import Mock

import test_server
from crm_push import dispatch, task_events


class PushTest(TestCase):
    setUp = test_server.CRMTest.setUp
    tearDown = test_server.CRMTest.tearDown
    post = test_server.CRMTest.post
    login = test_server.CRMTest.login

    def test_device_registration_and_delivery(self):
        token = 'sample-firebase-token-123456'
        self.app.config['FCM_PROJECT_ID'] = 'test-project'
        path = '/api/push/device'
        self.assertEqual(self.owner.put(path, json={'token': token}).status_code, 403)
        self.assertEqual(self.post(self.owner, path, {'token': token}, 'PUT').status_code, 200)
        with self.app.crm_db() as q:
            device = q('SELECT * FROM push_devices').fetchone()
            actor = q('SELECT user_id FROM sessions WHERE token=?', (device['session_hash'],)).fetchone()
            q('INSERT INTO chat_messages VALUES (?,?,?,?,?,?)',
              ('target', 'sender', 'Sender', actor['user_id'], 'Private message', device['registered'] + 1))
            q('INSERT INTO chat_messages VALUES (?,?,?,?,?,?)',
              ('other', 'sender', 'Sender', 'someone-else', 'Private message', device['registered'] + 1))

        transport = Mock()
        transport.post.return_value.ok = True
        now = int(time.time())
        for _ in range(2):
            dispatch(self.app.crm_db, transport, 'https://example.test', now)
        transport.post.assert_called_once()
        self.assertNotIn('Private message', repr(transport.post.call_args))
        self.post(self.owner, '/api/logout', {})
        with self.app.crm_db() as q:
            q('DELETE FROM push_deliveries')
        dispatch(self.app.crm_db, transport, 'https://example.test', now)
        transport.post.assert_called_once()

    def test_task_event_for_assignee_in_moscow_time(self):
        moment = datetime(2026, 12, 6, 14, tzinfo=timezone(timedelta(hours=3)))
        task = {'id': 'meeting', 'assigneeId': 'worker', 'date': '2026-12-06', 'time': '14:00',
                'reminder': '15', 'taskType': 'Встреча'}
        data = {'partners': [], 'calls': [task]}
        due = int(moment.timestamp()) - 900
        self.assertEqual(list(task_events(data, due - 1)), [])
        self.assertEqual([actor for actor, _ in task_events(data, due)], ['worker'])
        task['done'] = True
        self.assertEqual(list(task_events(data, due)), [])
