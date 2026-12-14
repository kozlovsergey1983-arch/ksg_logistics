import time
from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import Mock, patch

import test_server
from crm_push import dispatch, task_events


class PushTest(TestCase):
    setUp = test_server.CRMTest.setUp
    tearDown = test_server.CRMTest.tearDown
    post = test_server.CRMTest.post
    login = test_server.CRMTest.login
    member = test_server.CRMTest.member

    @patch('crm_push.seconds_until_delivery', return_value=0)
    def test_device_registration_and_delivery(self, _):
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

    @patch('crm_push.seconds_until_delivery', return_value=0)
    def test_lead_notifications_and_recipient_changes(self, _):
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

    @patch('crm_push.seconds_until_delivery', return_value=0)
    def test_deal_reminders_reset_and_send_once_to_each_recipient(self, _):
        from crm_deal_reminders import IDLE_SECONDS

        self.app.config['FCM_PROJECT_ID'] = 'test-project'
        worker, worker_id = test_server.CRMTest.ready_member(self)
        owner_id = self.owner.get('/api/session').json['user']['id']
        for client, token in ((self.owner, 'sample-owner-token-123456'),
                              (self.owner, 'sample-owner-other-device-123456'),
                              (worker, 'sample-worker-token-123456')):
            result = self.post(client, '/api/push/device', dict(token=token, dealReminders=True), 'PUT')
            self.assertEqual(result.status_code, 200, result.json)
        state = self.owner.get('/api/state').json
        state['data']['deals'] = [
            dict(id='worker', name='Москва → Казань', status='Новая', assigneeId=worker_id),
            dict(id='owner', name='Москва → Клин', status='Документы', assigneeId=owner_id),
            dict(id='free', name='Тула → Москва', status='Согласование', assigneeId=''),
            dict(id='transit', name='В пути', status='В пути', assigneeId=worker_id),
            dict(id='finished', name='Готово', status='Выполнена', assigneeId=worker_id),
        ]
        self.assertEqual(self.post(self.owner, '/api/state', state, 'PUT').status_code, 200)
        now = int(time.time())
        transport = Mock()
        transport.post.return_value.ok = True
        with self.app.crm_db() as q:
            q('UPDATE deal_activity SET touched=?', (now - IDLE_SECONDS,))
        dispatch(self.app.crm_db, transport, 'https://example.test', now - 1)
        transport.post.assert_not_called()
        self.assertEqual(set(self.owner.get('/api/deals/reminders').json['dealIds']), {'worker', 'owner', 'free'})
        self.assertEqual(worker.get('/api/deals/reminders').json['dealIds'], ['worker'])
        unchanged = self.owner.get('/api/state').json
        self.assertEqual(self.post(self.owner, '/api/state', unchanged, 'PUT').status_code, 200)
        dispatch(self.app.crm_db, transport, 'https://example.test', now)
        dispatch(self.app.crm_db, transport, 'https://example.test', now + 4 * 86400)
        transport_messages = [call.kwargs['json']['message'] for call in transport.post.call_args_list]
        self.assertEqual(len(transport_messages), 4)
        self.assertEqual([msg['data']['dealId'] for msg in transport_messages
                          if msg['token'] == 'sample-worker-token-123456'], ['worker'])
        state = self.owner.get('/api/state').json
        state['data']['deals'][0]['activityNote'] = 'Заказчик подтвердил погрузку'
        state['data']['deals'][3]['status'] = 'Документы'
        self.assertEqual(self.post(self.owner, '/api/state', state, 'PUT').status_code, 200)
        self.assertEqual(worker.get('/api/deals/reminders').json['dealIds'], [])
        with self.app.crm_db() as q:
            q("UPDATE deal_activity SET touched=? WHERE deal_id IN ('worker','transit')", (now - IDLE_SECONDS,))
        dispatch(self.app.crm_db, transport, 'https://example.test', now)
        self.assertEqual(transport.post.call_count, 8)
        self.assertEqual(self.post(worker, '/api/logout', {}).status_code, 200)
        with self.app.crm_db() as q:
            self.assertIsNone(q('SELECT token FROM push_deal_devices WHERE user_id=?', (worker_id,)).fetchone())

    def test_night_notifications_wait_until_morning(self):
        from datetime import date
        from crm_push_hours import MOSCOW

        self.app.config['FCM_PROJECT_ID'] = 'test-project'
        token = 'sample-owner-night-token-123456'
        self.assertEqual(self.post(self.owner, '/api/push/device',
                                  dict(token=token, dealReminders=True), 'PUT').status_code, 200)
        day = date.today()
        night = int(datetime(day.year, day.month, day.day, 21, tzinfo=MOSCOW).timestamp())
        morning = night + 11 * 3600
        with self.app.crm_db() as q:
            q('UPDATE push_devices SET registered=?', ((night - 3600) * 1000,))
            q('UPDATE sessions SET expires=?', (night + 1800,))
            q('INSERT INTO chat_messages VALUES (?,?,?,?,?,?)',
              ('night-chat', 'sender', 'Sender', '', 'Update', night * 1000))
        guest = self.app.test_client()
        with patch('crm_leads.time.time', return_value=night):
            response = guest.post('/api/lead', headers={'Origin': 'https://ksg-logistics.ru'},
                                  json=dict(name='Клиент', phone='79991234567', requestId='01234567-aaaa-bbbb-cccc-123456789012',
                                            **{'from': 'Москва', 'to': 'Казань'}))
        self.assertEqual(response.status_code, 201)
        transport = Mock()
        transport.post.return_value.ok = True
        dispatch(lambda: self.fail('Background dispatcher opened the database at night'),
                 transport, 'https://example.test', night)
        transport.post.assert_not_called()
        for _ in range(2):
            dispatch(self.app.crm_db, transport, 'https://example.test', morning)
        self.assertEqual(transport.post.call_count, 2)
        self.assertIn('leadId', transport.post.call_args.kwargs['json']['message']['data'])
        self.assertEqual(self.owner.get('/healthz').status_code, 200)
        self.assertEqual(self.owner.get('/readyz').status_code, 200)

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
