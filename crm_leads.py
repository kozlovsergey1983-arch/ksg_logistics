"""Website enquiries and the authenticated assignment queue."""
import hashlib
import hmac
import json
import re
import time
import uuid

from flask import abort, g, jsonify, request

from crm_deal_reminders import touch_deal
from crm_access import action_allowed, require_action, require_section

LEAD_PATH = '/api/lead'
SITE_ORIGINS = {'https://ksg-logistics.ru', 'https://www.ksg-logistics.ru'}
LEAD_ID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
LEAD_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS website_leads (
        id TEXT PRIMARY KEY, created BIGINT NOT NULL, payload TEXT NOT NULL,
        assignee TEXT REFERENCES users(id), deal_id TEXT UNIQUE,
        version INTEGER NOT NULL DEFAULT 0)""",
    """CREATE TABLE IF NOT EXISTS lead_push_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    )""",
    """CREATE TABLE IF NOT EXISTS lead_push_events (
        lead_id TEXT NOT NULL REFERENCES website_leads(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, created BIGINT NOT NULL, recipient TEXT,
        PRIMARY KEY (lead_id,version)
    )""",
    'CREATE INDEX IF NOT EXISTS lead_push_recent ON lead_push_events(created)',
    'CREATE INDEX IF NOT EXISTS website_leads_queue ON website_leads(assignee, created)',
    """CREATE TABLE IF NOT EXISTS website_lead_limits (
        bucket BIGINT NOT NULL, client TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(bucket, client))""",
]


def register_leads(app, db, audit):
    @app.after_request
    def lead_cors(response):
        if request.path == LEAD_PATH:
            origin = request.headers.get('Origin')
            if origin in SITE_ORIGINS:
                response.headers['Access-Control-Allow-Origin'] = origin
                response.headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS'
                response.headers['Access-Control-Allow-Headers'] = 'Content-Type'
            response.vary.add('Origin')
        return response

    @app.route(LEAD_PATH, methods=['OPTIONS', 'POST'])
    def receive_lead():
        if request.headers.get('Origin') not in SITE_ORIGINS:
            abort(403)
        if request.method == 'OPTIONS':
            return '', 204
        if request.content_length is None or request.content_length > 4096:
            abort(413)
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            abort(400, 'Проверь данные заявки')
        fields = {}
        for key, limit in {'name': 120, 'phone': 40, 'email': 254, 'from': 250, 'to': 250, 'cargo': 600}.items():
            value = body.get(key, '')
            if not isinstance(value, str) or len(value) > limit:
                abort(400, 'Проверь длину полей заявки')
            fields[key] = value.strip()
        if not all(fields[key] for key in ('name', 'from', 'to')):
            abort(400, 'Укажите имя, пункт отправления и пункт назначения')
        phone = re.sub(r'[\s()-]', '', fields['phone'])
        if not re.fullmatch(r'(?:\+?7|8)9[0-9]{9}', phone):
            abort(400, 'Введите полный номер телефона в формате +7 (9XX) XXX-XX-XX')
        if fields['email'] and not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', fields['email']):
            abort(400, 'Проверь адрес электронной почты')
        identifier = body.get('requestId')
        if not isinstance(identifier, str) or not re.fullmatch(LEAD_ID, identifier):
            abort(400, 'Обнови страницу и отправь заявку снова')
        now = int(time.time())
        bucket = now // 600
        address = request.remote_addr or ''
        client = hmac.new(str(app.config['SECRET_KEY']).encode(), address.encode(), hashlib.sha256).hexdigest()
        payload = json.dumps(fields, ensure_ascii=False)
        with db() as q:
            if not q("""INSERT INTO website_lead_limits VALUES (?,?,1)
                ON CONFLICT(bucket,client) DO UPDATE SET count=website_lead_limits.count+1
                WHERE website_lead_limits.count < 60""", (bucket, client)).rowcount:
                abort(429, 'Слишком много заявок. Повтори отправку позже')
            q('DELETE FROM website_lead_limits WHERE bucket < ?', (bucket - 144,))
            inserted = q("""INSERT INTO website_leads (id,created,payload)
                VALUES (?,?,?) ON CONFLICT(id) DO NOTHING""", (identifier, now, payload)).rowcount
            if inserted:
                q('DELETE FROM lead_push_events WHERE created < ?', (now - 86400,))
                q('INSERT INTO lead_push_events VALUES (?,?,?,?)', (identifier, 0, now, None))
            else:
                old = q('SELECT payload FROM website_leads WHERE id=?', (identifier,)).fetchone()
                if old['payload'] != payload:
                    abort(409, 'Обнови страницу и отправь заявку снова')
        return jsonify(ok=True), 201 if inserted else 200

    def present_lead(row):
        payload = json.loads(row['payload'])
        if not action_allowed('leads.view_all') and row['assignee'] != g.user['id']:
            for key in ('name', 'phone', 'email'):
                payload.pop(key, None)
        return {**payload, 'id': row['id'], 'created': row['created'], 'assignee': row['assignee'],
                'responsible': row['responsible'], 'dealId': row['deal_id'], 'version': row['version']}

    @app.get('/api/leads/counts')
    def lead_counts():
        with db() as q:
            counts = q("""SELECT COUNT(CASE WHEN assignee IS NULL AND deal_id IS NULL THEN 1 END) AS queue,
                COUNT(CASE WHEN assignee=? AND deal_id IS NULL THEN 1 END) AS mine FROM website_leads""",
                       (g.user['id'],)).fetchone()
        return jsonify(counts=dict(counts))

    @app.route('/api/leads/notifications', methods=['GET', 'PUT'])
    def lead_notifications():
        with db() as q:
            if request.method == 'PUT':
                enabled = request.json.get('enabled')
                if type(enabled) is not bool:
                    abort(400, 'Укажите, нужны ли уведомления')
                if enabled:
                    q('INSERT INTO lead_push_preferences VALUES (?) ON CONFLICT DO NOTHING', (g.user['id'],))
                else:
                    q('DELETE FROM lead_push_preferences WHERE user_id=?', (g.user['id'],))
            return jsonify(enabled=bool(q('SELECT 1 FROM lead_push_preferences WHERE user_id=?',
                                          (g.user['id'],)).fetchone()))

    @app.get('/api/leads/<identifier>')
    def get_lead(identifier):
        if not re.fullmatch(LEAD_ID, identifier):
            abort(404)
        with db() as q:
            row = q("""SELECT l.*,u.name AS responsible FROM website_leads l
                LEFT JOIN users u ON u.id=l.assignee WHERE l.id=?""", (identifier,)).fetchone()
        if not row:
            abort(404, 'Заявка не найдена')
        if not action_allowed('leads.view_all') and row['assignee'] not in (None, g.user['id']):
            return jsonify(assigned=True, responsible=row['responsible'])
        return jsonify(lead=present_lead(row))

    @app.get('/api/leads')
    def list_leads():
        admin = action_allowed('leads.view_all')
        view = request.args.get('view', 'queue')
        if view not in ('queue', 'mine', 'all'):
            abort(400)
        if view == 'all' and not admin:
            abort(403)
        clause, args = {
            'queue': ('l.assignee IS NULL AND l.deal_id IS NULL', ()),
            'mine': ('l.assignee=?', (g.user['id'],)),
            'all': ('1=1', ()),
        }[view]
        with db() as q:
            counts = q("""SELECT COUNT(CASE WHEN assignee IS NULL AND deal_id IS NULL THEN 1 END) AS queue,
                COUNT(CASE WHEN assignee=? AND deal_id IS NULL THEN 1 END) AS mine FROM website_leads""",
                       (g.user['id'],)).fetchone()
            rows = q(f"""SELECT l.*,u.name AS responsible FROM website_leads l
                LEFT JOIN users u ON u.id=l.assignee WHERE {clause}
                ORDER BY CASE WHEN l.deal_id IS NULL THEN 0 ELSE 1 END, l.created DESC, l.id DESC LIMIT 100""",
                     args).fetchall()
        return jsonify(leads=[present_lead(row) for row in rows], counts=dict(counts))

    @app.patch('/api/leads/<identifier>')
    def change_lead(identifier):
        body = request.json
        action, version = body.get('action'), body.get('version')
        actor = g.user['id']
        admin = g.user['role'] != 'member'
        if type(version) is not int or action not in ('claim', 'assign', 'convert'):
            abort(400)
        if action == 'assign':
            require_action('leads.assign')
        with db() as q:
            lead = q('SELECT * FROM website_leads WHERE id=?', (identifier,)).fetchone()
            if not lead or (action != 'assign' and not admin and lead['assignee'] not in (None, actor)):
                abort(409, 'Заявка уже недоступна. Обнови очередь')
            if action == 'convert':
                require_section('deals')
            if action == 'convert' and lead['deal_id']:
                return jsonify(dealId=lead['deal_id'])
            if lead['deal_id'] or lead['version'] != version:
                abort(409, 'Заявка уже изменилась. Обнови очередь')
            if action == 'convert':
                if not lead['assignee']:
                    abort(409, 'Сначала назначь ответственного')
                deal_id = str(uuid.uuid4())
                if not q("""UPDATE website_leads SET deal_id=?,version=version+1
                    WHERE id=? AND version=?""", (deal_id, identifier, version)).rowcount:
                    abort(409, 'Заявка уже изменилась')
                row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
                workspace = json.loads(row['data'])
                if len(workspace['deals']) >= 10000:
                    abort(409, 'Достигнут лимит сделок')
                data = json.loads(lead['payload'])
                route = ' → '.join(filter(None, (data['from'], data['to'])))
                workspace['deals'].append(dict(id=deal_id, name=route or data['name'], status='Новая',
                    loadingAddress=data['from'], unloadingAddress=data['to'], cargo=data['cargo'],
                    assigneeId=lead['assignee'], details='\n'.join(filter(None, (data['name'], data['phone'], data['email'])))))
                if not q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                         (json.dumps(workspace, ensure_ascii=False), row['revision'])).rowcount:
                    abort(409, 'Общая база изменилась. Повтори действие')
                touch_deal(q, deal_id)
                audit(q, g.user['login'], 'Создание сделки из заявки', identifier)
                return jsonify(dealId=deal_id), 201
            assignee = actor if action == 'claim' else body.get('assignee')
            if assignee is not None and (not isinstance(assignee, str) or not q(
                    'SELECT id FROM users WHERE id=? AND active=1', (assignee,)).fetchone()):
                abort(400, 'Выбери активного сотрудника')
            if action == 'claim' and lead['assignee'] is not None:
                abort(409, 'Заявку уже взяли в работу')
            if not q('UPDATE website_leads SET assignee=?,version=version+1 WHERE id=? AND version=?',
                     (assignee, identifier, version)).rowcount:
                abort(409, 'Заявка уже изменилась')
            if action == 'assign' and assignee and assignee != lead['assignee']:
                q('INSERT INTO lead_push_events VALUES (?,?,?,?)',
                  (identifier, version + 1, int(time.time()), assignee))
            audit(q, g.user['login'], 'Назначение заявки', f'{identifier} · {assignee or "очередь"}')
        return jsonify(ok=True)
