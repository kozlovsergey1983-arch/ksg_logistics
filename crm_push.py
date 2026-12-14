"""Authenticated Android device registration and FCM delivery worker."""
import hashlib
import json
import os
import re
import time
from datetime import datetime

import click
from flask import abort, g, jsonify, request, session

from crm_deal_reminders import idle_deals
from crm_push_hours import delivery_cutoff, seconds_until_delivery
from crm_workspace import in_call_queue

PUSH_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS push_devices (
        token TEXT PRIMARY KEY, session_hash TEXT NOT NULL, registered BIGINT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS push_deal_devices (
        token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_hash TEXT NOT NULL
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
            if request.json.get('dealReminders') is True:
                q("""INSERT INTO push_deal_devices VALUES (?,?,?) ON CONFLICT(token) DO UPDATE
                     SET user_id=excluded.user_id,session_hash=excluded.session_hash""",
                  (token, g.user['id'], session_hash))
            else:
                q('DELETE FROM push_deal_devices WHERE token=?', (token,))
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
            now = int(time.time())
            pause = seconds_until_delivery(now)
            if pause:
                time.sleep(min(pause, 60))
                continue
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
        if (task.get('done') or task.get('workStatus') == 'cancelled' or task.get('deletionRequested') or not task.get('assigneeId')
                or reminder not in ('0', '15', '60', '1440') or not in_call_queue(task, archived)):
            continue
        try:
            instant = datetime.fromisoformat(
                f"{task['date']}T{task.get('time') or '00:00'}:00+03:00").timestamp()
        except (ValueError, KeyError):
            continue
        trigger = instant - int(reminder) * 60
        deferred = delivery_cutoff(now) <= trigger <= now and seconds_until_delivery(int(trigger))
        if trigger <= now <= instant + 15 * 60 or deferred:
            yield task['assigneeId'], f"task:{task['id']}:{instant}:{reminder}"


def send_notification(client, endpoint, token, title, body, event, data=None):
    message = {
        'token': token, 'notification': {'title': title, 'body': body},
        'android': {'priority': 'high', 'ttl': '300s', 'notification': {
            'channel_id': 'crm_updates', 'tag': event,
        }},
    }
    if data:
        message['data'] = data
    return client.post(endpoint, timeout=10, json={'message': message})


def unregistered(response):
    return response.status_code == 404 and any(
        detail.get('errorCode') == 'UNREGISTERED'
        for detail in response.json().get('error', {}).get('details', []))


def dispatch_deal_reminders(db, client, endpoint, now):
    with db() as q:
        devices = q("""SELECT d.*,u.role FROM push_deal_devices d JOIN users u ON u.id=d.user_id
            WHERE u.active=1 AND u.must_change=0""").fetchall()
        if not devices:
            return
        workspace = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
        deals = idle_deals(q, workspace['deals'], now)
    for device in devices:
        token, user = device['token'], device['user_id']
        for deal, cycle in deals:
            if device['role'] == 'member' and deal.get('assigneeId') != user:
                continue
            with db() as q:
                current = q("""SELECT u.role,a.data FROM push_deal_devices d JOIN users u ON u.id=d.user_id
                    LEFT JOIN staff_access a ON a.user_id=u.id
                    WHERE d.token=? AND d.user_id=? AND d.session_hash=? AND u.active=1 AND u.must_change=0
                    AND EXISTS (SELECT 1 FROM deal_activity WHERE deal_id=? AND cycle=?)
                    AND NOT EXISTS (SELECT 1 FROM deal_reminder_deliveries
                         WHERE deal_id=? AND cycle=? AND user_id=?)""",
                            (token, user, device['session_hash'], deal['id'], cycle, deal['id'], cycle, user)).fetchone()
            if not current:
                continue
            if current['role'] == 'member' and (deal.get('assigneeId') != user or (
                    current['data'] and 'deals' not in json.loads(current['data'])['sections'])):
                continue
            body = f"{' '.join(deal['name'].split())[:120]} · {deal['status']}"
            response = send_notification(client, endpoint, token, 'Сделка без действий 3 дня', body,
                                         f"deal:{deal['id']}:{cycle}", {'dealId': deal['id']})
            with db() as q:
                if response.ok:
                    q("""INSERT INTO deal_reminder_deliveries (deal_id,cycle,user_id)
                         SELECT deal_id,cycle,? FROM deal_activity WHERE deal_id=? AND cycle=?
                         ON CONFLICT DO NOTHING""", (user, deal['id'], cycle))
                elif unregistered(response):
                    q('DELETE FROM push_deal_devices WHERE token=? AND session_hash=?',
                      (token, device['session_hash']))
                    q('DELETE FROM push_devices WHERE token=? AND session_hash=?',
                      (token, device['session_hash']))
                    break
                else:
                    click.echo(f'FCM refused a deal reminder (HTTP {response.status_code}). Will retry.', err=True)
                    return


def dispatch(db, client, endpoint, now):
    if seconds_until_delivery(now):
        return
    cutoff = delivery_cutoff(now)
    dispatch_deal_reminders(db, client, endpoint, now)
    with db() as q:
        q("""DELETE FROM push_devices WHERE session_hash NOT IN (SELECT token FROM sessions WHERE expires>?)
              AND NOT EXISTS (SELECT 1 FROM push_deal_devices dd
                  WHERE dd.token=push_devices.token AND dd.session_hash=push_devices.session_hash)""", (now,))
        q('DELETE FROM push_deliveries WHERE sent<?', (now - 172800,))
        devices = q("""SELECT d.*,u.id AS user_id,u.role,a.data AS access FROM push_devices d
                    LEFT JOIN sessions s ON s.token=d.session_hash AND s.expires>?
                    LEFT JOIN push_deal_devices dd ON dd.token=d.token AND dd.session_hash=d.session_hash
                    JOIN users u ON u.id=COALESCE(s.user_id, dd.user_id)
                    LEFT JOIN staff_access a ON a.user_id=u.id
                    WHERE u.active=1 AND u.must_change=0""", (now,)).fetchall()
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
                ORDER BY m.created""", (max(device['registered'], cutoff * 1000 - 1), user, user, user)).fetchall()
            leads = q("""SELECT e.*,l.payload FROM lead_push_events e
                JOIN website_leads l ON l.id=e.lead_id AND l.version=e.version
                WHERE e.created>=? AND l.deal_id IS NULL AND
                (e.recipient=? OR (e.recipient IS NULL AND l.assignee IS NULL AND
                  (? IN ('owner','admin') OR EXISTS (
                    SELECT 1 FROM lead_push_preferences WHERE user_id=?))))
                ORDER BY e.created""",
                      (max(device['registered'] // 1000, cutoff), user, device['role'], user)).fetchall()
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
                    LEFT JOIN sessions s ON s.token=d.session_hash AND s.expires>?
                    LEFT JOIN push_deal_devices dd ON dd.token=d.token AND dd.session_hash=d.session_hash
                    JOIN users u ON u.id=COALESCE(s.user_id, dd.user_id)
                    WHERE d.token=? AND d.session_hash=? AND u.id=? AND u.active=1
                    AND u.must_change=0
                    AND NOT EXISTS (SELECT 1 FROM push_deliveries WHERE token=d.token AND event=?)""",
                            (now, token, device['session_hash'], user, event)).fetchone()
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
            response = send_notification(client, endpoint, token, title, body, event, extra.get('data'))
            with db() as q:
                if response.ok:
                    q('INSERT INTO push_deliveries VALUES (?,?,?) ON CONFLICT DO NOTHING', (token, event, now))
                elif unregistered(response):
                    q('DELETE FROM push_deal_devices WHERE token=? AND session_hash=?',
                      (token, device['session_hash']))
                    q('DELETE FROM push_devices WHERE token=? AND session_hash=?',
                      (token, device['session_hash']))
                    break
                else:
                    click.echo(f'FCM refused a request (HTTP {response.status_code}). Will retry.', err=True)
                    return
