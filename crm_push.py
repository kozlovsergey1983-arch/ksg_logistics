"""Authenticated Android device registration and FCM delivery worker."""
import hashlib
import json
import os
import re
import time
from datetime import datetime

import click
from flask import abort, jsonify, request, session

from crm_workspace import in_call_queue

PUSH_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS push_devices (
        token TEXT PRIMARY KEY, session_hash TEXT NOT NULL, registered BIGINT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS push_deliveries (
        token TEXT NOT NULL, event TEXT NOT NULL, sent BIGINT NOT NULL,
        PRIMARY KEY (token,event)
    )""",
]
TITLES = {
    'chat': ('Сообщения КСГ', 'Новое сообщение в мессенджере'),
    'task': ('Напоминание КСГ', 'Запланированная задача или встреча'),
}


def register_push(app, db):
    @app.put('/api/push/device')
    def push_device():
        if not app.config['FCM_PROJECT_ID']:
            abort(503, 'Отправка push пока не настроена')
        token = request.json.get('token')
        if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9_:\-]{20,4096}', token):
            abort(400, 'Неверный токен устройства')
        session_hash = hashlib.sha256(session['token'].encode()).hexdigest()
        with db() as q:
            q("""INSERT INTO push_devices VALUES (?,?,?)
                ON CONFLICT(token) DO UPDATE SET session_hash=excluded.session_hash,
                registered=CASE WHEN push_devices.session_hash=excluded.session_hash
                    THEN push_devices.registered ELSE excluded.registered END""",
              (token, session_hash, int(time.time() * 1000)))
        return jsonify(ok=True)

    @app.cli.command('push-worker')
    def push_worker():
        from google.auth.transport.requests import AuthorizedSession
        from google.oauth2.service_account import Credentials
        from requests.exceptions import RequestException

        project = app.config['FCM_PROJECT_ID']
        if not re.fullmatch(r'[a-z][a-z0-9-]{4,29}', project):
            raise click.ClickException('Укажи FCM_PROJECT_ID.')
        try:
            account = json.loads(os.environ['FCM_SERVICE_ACCOUNT_JSON'])
            if not isinstance(account, dict) or account.get('project_id') != project:
                raise ValueError('Project mismatch')
            credentials = Credentials.from_service_account_info(
                account, scopes=['https://www.googleapis.com/auth/firebase.messaging'])
        except (KeyError, TypeError, ValueError):
            raise click.ClickException('Проверь FCM_SERVICE_ACCOUNT_JSON и FCM_PROJECT_ID.') from None
        client = AuthorizedSession(credentials)
        endpoint = f'https://fcm.googleapis.com/v1/projects/{project}/messages:send'
        while True:
            try:
                if app.config['DATABASE_URL']:
                    with db() as lock:
                        if lock('SELECT pg_try_advisory_xact_lock(724200) AS acquired').fetchone()['acquired']:
                            dispatch(db, client, endpoint, int(time.time()))
                else:
                    dispatch(db, client, endpoint, int(time.time()))
            except RequestException:
                app.logger.warning('FCM connection failed. Will retry.')
            time.sleep(10)


def task_events(data, now):
    archived = {partner['id'] for partner in data['partners'] if partner.get('archived')}
    for task in data['calls']:
        reminder = str(task.get('reminder', ''))
        if (task.get('done') or task.get('deletionRequested') or not task.get('assigneeId')
                or reminder not in ('0', '15', '60', '1440') or not in_call_queue(task, archived)):
            continue
        try:
            instant = datetime.fromisoformat(
                f"{task['date']}T{task.get('time') or '00:00'}:00+03:00").timestamp()
        except (ValueError, KeyError):
            continue
        if instant - int(reminder) * 60 <= now <= instant + 15 * 60:
            yield task['assigneeId'], f"task:{task['id']}:{instant}:{reminder}"


def dispatch(db, client, endpoint, now):
    with db() as q:
        q('DELETE FROM push_devices WHERE session_hash NOT IN (SELECT token FROM sessions WHERE expires>?)',
          (now,))
        q('DELETE FROM push_deliveries WHERE sent<?', (now - 172800,))
        devices = q("""SELECT d.*,s.user_id,u.role,a.data AS access FROM push_devices d
                    JOIN sessions s ON s.token=d.session_hash JOIN users u ON u.id=s.user_id
                    LEFT JOIN staff_access a ON a.user_id=u.id
                    WHERE s.expires>? AND u.active=1 AND u.must_change=0""", (now,)).fetchall()
        if not devices:
            return
        data = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
        tasks = list(task_events(data, now))

    for device in devices:
        token, user = device['token'], device['user_id']
        with db() as q:
            messages = q("""SELECT m.id FROM chat_messages m
                WHERE m.created>? AND m.recipient IN ('',?) AND m.sender<>?
                AND NOT EXISTS (SELECT 1 FROM chat_reads r WHERE r.message_id=m.id AND r.user_id=?)
                ORDER BY m.created""", (max(device['registered'], (now - 900) * 1000), user, user, user)).fetchall()
            leads = q("""SELECT e.*,l.payload FROM lead_push_events e
                JOIN website_leads l ON l.id=e.lead_id AND l.version=e.version
                WHERE e.created>=? AND l.deal_id IS NULL AND
                (e.recipient=? OR (e.recipient IS NULL AND l.assignee IS NULL AND
                  (? IN ('owner','admin') OR EXISTS (
                    SELECT 1 FROM lead_push_preferences WHERE user_id=?))))
                ORDER BY e.created""",
                      (max(device['registered'] // 1000, now - 900), user, device['role'], user)).fetchall()
        sections = json.loads(device['access'])['sections'] if device['role'] == 'member' and device['access'] else None
        events = []
        if sections is None or 'chat' in sections:
            events.extend(('chat', 'chat:' + message['id'], None) for message in messages)
        if sections is None or {'tasks', 'calendar'}.intersection(sections):
            events.extend(('task', event, None) for assignee, event in tasks if user == assignee)
        if sections is None or 'leads' in sections:
            events.extend(('lead', f"lead:{row['lead_id']}:{row['version']}", row) for row in leads)
        for kind, event, lead in events:
            with db() as q:
                current = q("""SELECT 1 FROM push_devices d
                    JOIN sessions s ON s.token=d.session_hash JOIN users u ON u.id=s.user_id
                    WHERE d.token=? AND d.session_hash=? AND s.expires>? AND u.active=1
                    AND u.must_change=0
                    AND NOT EXISTS (SELECT 1 FROM push_deliveries WHERE token=d.token AND event=?)""",
                            (token, device['session_hash'], int(time.time()), event)).fetchone()
            if not current:
                continue
            if lead:
                payload = json.loads(lead['payload'])
                title = 'Назначена заявка' if lead['recipient'] else 'Новая заявка'
                body = ' → '.join(' '.join(payload.get(key, '').split())[:100]
                                  for key in ('from', 'to') if payload.get(key)) or 'Откройте CRM'
                extra = {'data': {'leadId': lead['lead_id']}}
            else:
                title, body = TITLES[kind]
                extra = {}
            response = client.post(endpoint, timeout=10, json={'message': {
                'token': token, 'notification': {'title': title, 'body': body}, **extra,
                'android': {'priority': 'high', 'ttl': '300s', 'notification': {
                    'channel_id': 'crm_updates', 'tag': event,
                }},
            }})
            with db() as q:
                if response.ok:
                    q('INSERT INTO push_deliveries VALUES (?,?,?) ON CONFLICT DO NOTHING', (token, event, now))
                elif response.status_code == 404 and any(
                        detail.get('errorCode') == 'UNREGISTERED'
                        for detail in response.json().get('error', {}).get('details', [])):
                    q('DELETE FROM push_devices WHERE token=? AND session_hash=?',
                      (token, device['session_hash']))
                    break
                else:
                    click.echo(f'FCM refused a request (HTTP {response.status_code}). Will retry.', err=True)
                    return
