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
    member = test_server.CRMTest.member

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

    def test_lead_notifications_and_recipient_changes(self):
        self.app.config['FCM_PROJECT_ID'] = 'test-project'
        worker, worker_id = test_server.CRMTest.ready_member(self)
        for client, token in ((self.owner, 'sample-owner-token-123456'), (worker, 'sample-worker-token-123456')):
            self.assertEqual(self.post(client, '/api/push/device', {'token': token}, 'PUT').status_code, 200)
        transport = Mock()
        transport.post.return_value.ok = True
        now = int(time.time())
        guest = self.app.test_client()
        origin = {'Origin': 'https://ksg-logistics.ru'}
        form = dict(name='Скрытый клиент', phone='79991234567', email='private@example.org',
                    **{'from': 'Казань', 'to': 'Серпухов'})

        def submit(number):
            identifier = f'01234567-aaaa-bbbb-cccc-{number:012d}'
            payload = dict(form, requestId=identifier)
            self.assertEqual(guest.post('/api/lead', json=payload, headers=origin).status_code, 201)
            self.assertEqual(guest.post('/api/lead', json=payload, headers=origin).status_code, 200)
            return identifier

        first = submit(1)
        self.assertEqual(worker.get('/api/leads/counts').json['counts']['queue'], 1)
        self.assertNotIn('phone', worker.get('/api/leads/' + first).json['lead'])
        for _ in range(2):
            dispatch(self.app.crm_db, transport, 'https://example.test', now)
        transport.post.assert_called_once()
        message = transport.post.call_args.kwargs['json']['message']
        self.assertEqual(message['data'], {'leadId': first})
        self.assertEqual(message['notification']['body'], 'Казань → Серпухов')
        self.assertNotIn(form['email'], repr(message))

        self.assertTrue(self.post(worker, '/api/leads/notifications', {'enabled': True}, 'PUT').json['enabled'])
        second = submit(2)
        dispatch(self.app.crm_db, transport, 'https://example.test', now)
        self.assertEqual(transport.post.call_count, 4)
        self.assertEqual(transport.post.call_args.kwargs['json']['message']['data']['leadId'], second)

        self.assertEqual(self.post(self.owner, '/api/leads/' + first,
                         {'action': 'assign', 'assignee': worker_id, 'version': 0}, 'PATCH').status_code, 200)
        dispatch(self.app.crm_db, transport, 'https://example.test', now)
        self.assertEqual(transport.post.call_count, 5)
        message = transport.post.call_args.kwargs['json']['message']
        self.assertEqual(message['token'], 'sample-worker-token-123456')
        self.assertEqual(message['notification']['title'], 'Назначена заявка')
        self.assertEqual(worker.get('/api/leads/counts').json['counts']['queue'], 1)
        self.assertEqual(worker.get('/api/leads/' + first).json['lead']['phone'], form['phone'])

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
