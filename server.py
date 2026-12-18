"""KSG CRM: authenticated shared workspace. PostgreSQL in production."""
import base64
import hashlib
import json
import math
import os
import re
import secrets
import sqlite3
import time
import uuid
import urllib.request
import urllib.error
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

from ai_logistics import AI_SCHEMA, register_ai_logistics
from crm_diadoc import DIADOC_SCHEMA, environment_settings, register_diadoc
from crm_access import (ACCESS_SCHEMA, ACTIONS, SECTIONS, action_allowed, employee_access,
                        require_action, require_section, restricted_collections, section_allowed, verify_route_access)
from crm_leads import LEAD_PATH, LEAD_SCHEMA, register_leads
from crm_sales_templates import SALES_TEMPLATE_SCHEMA, register_sales_templates, seed_sales_templates
from crm_carrier_routes import CARRIER_ROUTE_SCHEMA, register_carrier_routes
from crm_telephony import TELEPHONY_SCHEMA, register_telephony
from crm_partner_links import PARTNER_LINK_SCHEMA, register_partner_links
from crm_cold_calls import COLD_SCHEMA, register_cold_calls
from crm_deals import FINAL_STAGES, publish_search_cargo, register_deal_reports, update_deals, visible_deals
from crm_deal_reminders import DEAL_REMINDER_SCHEMA, idle_deals, start_deal_activity, track_deal_changes
from crm_contracts import CONTRACT_SCHEMA, register_contracts
from crm_chat import CHAT_SCHEMA, register_chat
from crm_push import PUSH_SCHEMA, register_push
from crm_task_deadlines import DEADLINE_SCHEMA, can_manage_deadline, deadline_history, pending_deadlines
from crm_workspace import MOSCOW, in_call_queue, normalize_partners, partner_transitions, repeat_task, task_transitions, validate_partner
from excel_import import read_contacts, merge_contacts

from documents import DOCUMENT_SCHEMA, register_documents

from route_service import ROUTE_SCHEMA, register_routes, validate_item_locations, location_token

from flask import Flask, Response, abort, g, jsonify, request, send_from_directory, session
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

ROOT = Path(__file__).parent
COLLECTIONS = ('items', 'partners', 'deals', 'calls', 'notes', 'templates')
SCHEMA = [
    'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1)',
    'CREATE TABLE IF NOT EXISTS workspace_menus (user_id TEXT PRIMARY KEY REFERENCES users(id), data TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS deleted_users (user_id TEXT PRIMARY KEY REFERENCES users(id))',
    'CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires BIGINT NOT NULL)',
    """CREATE TABLE IF NOT EXISTS staff_last_seen (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        seen BIGINT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS staff_live_sessions (
        session_hash TEXT PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE,
        seen BIGINT NOT NULL
    )""",
    'CREATE INDEX IF NOT EXISTS staff_live_seen ON staff_live_sessions(seen)',
    'CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, created BIGINT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS attempts (login TEXT PRIMARY KEY, count INTEGER NOT NULL, reset BIGINT NOT NULL)',
] + DOCUMENT_SCHEMA + PARTNER_LINK_SCHEMA + TELEPHONY_SCHEMA + CARRIER_ROUTE_SCHEMA + ROUTE_SCHEMA + CHAT_SCHEMA + PUSH_SCHEMA + CONTRACT_SCHEMA + DIADOC_SCHEMA + DEAL_REMINDER_SCHEMA + DEADLINE_SCHEMA


def create_app(config=None):
    app = Flask(__name__, static_folder=None)
    app.config.update(SECRET_KEY=os.getenv('SECRET_KEY'), DATABASE_URL=os.getenv('DATABASE_URL'),
                      APP_ENV=os.getenv('APP_ENV', 'production'), SQLITE_PATH=os.getenv('SQLITE_PATH', '/tmp/ksg-dev.sqlite'),
                      ADMIN_LOGIN=os.getenv('ADMIN_LOGIN', 'admin'), ADMIN_NAME=os.getenv('ADMIN_NAME', 'Сергей'),
                      ADMIN_PASSWORD=os.getenv('ADMIN_PASSWORD'), MAX_CONTENT_LENGTH=5 * 1024 * 1024,
                      SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE='Lax', SESSION_COOKIE_SECURE=True)
    app.config['CONTRACT_COMPANY'] = json.loads(os.getenv('CONTRACT_COMPANY_JSON', '{}'))
    app.config['DIADOC'] = environment_settings()
    app.config['FCM_PROJECT_ID'] = os.getenv('FCM_PROJECT_ID', '')
    app.config['AI_LOGISTICS_ENABLED'] = os.getenv('AI_LOGISTICS_ENABLED') == '1'
    for key in ('KSG_YANDEX_SEARCH_FOLDER', 'KSG_YANDEX_SEARCH_KEY', 'KSG_YANDEX_SEARCH_SAMPLE', 'OPENAI_API_KEY'):
        app.config[key] = os.getenv(key, '')

    if config:
        app.config.update(config)
    if not app.config['SECRET_KEY'] or len(app.config['SECRET_KEY']) < 32:
        raise RuntimeError('SECRET_KEY must contain at least 32 random characters')
    if app.config['APP_ENV'] == 'production' and not app.config['DATABASE_URL']:
        raise RuntimeError('DATABASE_URL (PostgreSQL) is required in production')
    if app.config['APP_ENV'] != 'production':
        app.config['SESSION_COOKIE_SECURE'] = False

    pool = None
    if app.config['DATABASE_URL']:
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool

        pool = ConnectionPool(
            app.config['DATABASE_URL'],
            kwargs={'row_factory': dict_row, 'connect_timeout': 10},
            min_size=0,
            max_size=4,
            max_idle=120,
            timeout=10,
            open=True,
        )

    @contextmanager
    def db():
        if pool is not None:
            with pool.connection() as conn:
                def run(sql, params=()):
                    return conn.execute(sql.replace('?', '%s'), params)
                yield run
            return

        conn = sqlite3.connect(app.config['SQLITE_PATH'], timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA foreign_keys=ON')
        try:
            with conn:
                yield conn.execute
        finally:
            conn.close()

    def audit(q, actor, action, target=''):
        q('INSERT INTO audit VALUES (?,?,?,?,?)', (str(uuid.uuid4()), int(time.time()), actor, action, target))

    def strong_password(p):
        if not isinstance(p, str) or not 12 <= len(p) <= 256:
            abort(400, 'Пароль должен содержать от 12 до 256 символов')
        return p

    def valid_login(v):
        if not isinstance(v, str) or not re.fullmatch(r'[a-zA-Z0-9_.@+-]{3,100}', v):
            abort(400, 'Логин: 3–100 латинских букв, цифр или символов _.@+-')
        return v.lower()

    def name(v):
        if not isinstance(v, str) or not 1 <= len(v.strip()) <= 100:
            abort(400, 'Укажи имя длиной до 100 символов')
        return v.strip()

    def public_user(u):
        return {k: u[k] for k in ('id', 'login', 'name', 'role', 'active', 'must_change')}

    def initialize():
        with db() as q:
            if app.config['DATABASE_URL']:
                q('SELECT pg_advisory_xact_lock(724199)')
            for sql in SCHEMA + LEAD_SCHEMA + ACCESS_SCHEMA + COLD_SCHEMA + SALES_TEMPLATE_SCHEMA + (AI_SCHEMA if app.config['AI_LOGISTICS_ENABLED'] else []):
                q(sql)
            if not q('SELECT id FROM users LIMIT 1').fetchone():
                password = app.config['ADMIN_PASSWORD']
                if not isinstance(password, str) or not 12 <= len(password) <= 256:
                    raise RuntimeError('For first start set ADMIN_PASSWORD (12–256 characters)')
                login = app.config['ADMIN_LOGIN'].lower()
                if not re.fullmatch(r'[a-zA-Z0-9_.@+-]{3,100}', login):
                    raise RuntimeError('Invalid ADMIN_LOGIN')
                q('INSERT INTO users VALUES (?,?,?,?,?,?,?)', (str(uuid.uuid4()), login, app.config['ADMIN_NAME'],
                  generate_password_hash(password), 'owner', 1, 1))
            if not q('SELECT id FROM workspace WHERE id=1').fetchone():
                seed = json.loads((ROOT / 'seed.json').read_text())
                q('INSERT INTO workspace VALUES (1,0,?)', (json.dumps(seed, ensure_ascii=False),))
                seed_sales_templates(q, seed, initial=True)
            lock = ' FOR UPDATE' if app.config['DATABASE_URL'] else ''
            workspace = json.loads(q('SELECT data FROM workspace WHERE id=1'+lock).fetchone()['data'])
            seed_sales_templates(q, workspace)
            known = {row['deal_id'] for row in q('SELECT deal_id FROM deal_activity').fetchall()}
            now = int(time.time())
            for deal in workspace['deals']:
                if deal['id'] not in known:
                    start_deal_activity(q, deal['id'], now)

    initialize()
    app.crm_db = db

    @app.errorhandler(HTTPException)
    def http_error(e):
        return jsonify(error=e.description), e.code

    @app.errorhandler(Exception)
    def unexpected(e):
        app.logger.exception('Request failed')
        return jsonify(error='Ошибка сервера. Изменение не подтверждено; повтори позже.'), 500

    @app.before_request
    def authentication():
        if not request.path.startswith('/api/') or request.path == LEAD_PATH:
            return
        if request.method not in ('GET', 'HEAD', 'OPTIONS'):
            csrf = request.headers.get('X-CSRF-Token', '')
            if not csrf or not secrets.compare_digest(csrf, session.get('csrf', '')):
                abort(403, 'Обнови страницу и повтори действие (CSRF)')
            if request.headers.get('Sec-Fetch-Site') == 'cross-site':
                abort(403)
            upload_paths = ('/api/cold/import', '/api/import/excel', '/api/documents', '/api/chat', '/api/contracts/templates')
            upload = request.path in upload_paths and request.mimetype == 'multipart/form-data'
            if not upload and not isinstance(request.get_json(silent=True), dict):
                abort(400, 'Ожидается JSON-объект')
        if request.path in ('/api/login', '/api/session'):
            return
        u = current_user()
        if not u:
            abort(401, 'Войди в систему')
        g.user = u
        if u['role'] == 'member':
            with db() as q:
                g.staff_access, _ = employee_access(q, u['id'])
        verify_route_access(request.path)
        if u['must_change'] and request.path not in ('/api/password', '/api/logout'):
            abort(403, 'Сначала смени временный пароль')

    def current_user():
        token = session.get('token')
        if not token:
            return None
        with db() as q:
            return q('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>? AND u.active=1',
                     (hashlib.sha256(token.encode()).hexdigest(), int(time.time()))).fetchone()

    @app.after_request
    def headers(response):
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['Referrer-Policy'] = 'same-origin'
        response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        if request.endpoint == 'documents_preview' and response.status_code == 200:
            response.headers['X-Frame-Options'] = 'SAMEORIGIN'
            response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'none'; object-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
        if app.config['APP_ENV'] == 'production':
            response.headers['Strict-Transport-Security'] = 'max-age=31536000'
        return response

    @app.get('/downloads/<filename>')
    def download_apk(filename):
        if filename not in ('KSG-Logistics-latest.apk', 'KSG-Logistics-0.3.5-beta.apk'):
            abort(404)
        artifact = 'KSG-Logistics-0.3.7-beta.apk'
        try:
            encoded = (ROOT / 'downloads' / (artifact + '.b64')).read_text(encoding='ascii')
            package = base64.b64decode(encoded, validate=True)
        except (OSError, ValueError):
            abort(503, 'Обновление пока недоступно')
        response = Response(package, mimetype='application/vnd.android.package-archive')
        response.headers['Content-Disposition'] = f'attachment; filename="{artifact}"'
        response.headers['Cache-Control'] = 'public, max-age=300'
        return response

    @app.get('/healthz')
    def health():
        return jsonify(status='ok')

    @app.get('/readyz')
    def readiness():
        with db() as q:
            q('SELECT 1')
        return jsonify(status='ok')

    @app.get('/')
    def index():
        return send_from_directory(ROOT / 'public', 'index.html')

    @app.get('/<filename>')
    def assets(filename):
        if filename not in ('carrier-routes.js', 'telephony.js', 'partner-links.js', 'sales-templates.js', 'cold-calls.js', 'forms.js', 'app.js', 'style.css', 'ksg-truck.svg', 'auth.js', 'documents.js', 'routes.js', 'crm.js', 'contracts.js', 'ai-logistics.js', 'ai-logistics.css', 'leads.js'):
            abort(404)
        response = send_from_directory(ROOT / 'public', filename)
        # Кэшируем статические файлы на 1 год для ускорения повторных загрузок
        response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
        return response

    @app.put('/api/menu')
    def save_menu():
        order = request.json.get('order')
        allowed = ['Обзор', 'Грузы и перевозчики', 'Сделки', 'Контрагенты', 'Задачи и звонки',
                   'Документы', 'Договоры', 'Проверка', 'Календарь', 'Шаблоны', 'Заметки', 'Мессенджер', 'База обзвона', 'Телефония', 'Перевозчики по направлениям']
        if g.user['role'] != 'member':
            allowed.append('Пользователи')
        if order is not None and (not isinstance(order, list) or len(order) > len(allowed)
                or any(not isinstance(item, str) or item not in allowed for item in order)
                or len(set(order)) != len(order)):
            abort(400, 'Проверь список разделов меню')
        with db() as q:
            if order is None:
                q('DELETE FROM workspace_menus WHERE user_id=?', (g.user['id'],))
            else:
                q("""INSERT INTO workspace_menus (user_id, data) VALUES (?, ?)
                     ON CONFLICT(user_id) DO UPDATE SET data=excluded.data""",
                  (g.user['id'], json.dumps(order)))
        return jsonify(menuOrder=order)

    @app.get('/api/session')
    def who():
        if 'csrf' not in session:
            session['csrf'] = secrets.token_urlsafe(32)
        u = current_user()
        menu, access = None, None
        if u:
            with db() as q:
                menu = q('SELECT data FROM workspace_menus WHERE user_id=?', (u['id'],)).fetchone()
                if u['role'] == 'member':
                    access, _ = employee_access(q, u['id'])
        return jsonify(user=public_user(u) if u else None, csrf=session['csrf'],
                       access=access, menuOrder=json.loads(menu['data']) if menu else None,
                       mobileMember=bool(u and session.get('mobile_member')),
                       aiLogistics=bool(u and app.config['AI_LOGISTICS_ENABLED'] and not session.get('mobile_member')),
                       aiWebSearch=bool(u and (u['role'] in ('owner', 'admin') or 'calculation.paid_search' in (access or {}).get('actions', ())) and app.config['APP_ENV'] == 'test'
                                        and app.config['AI_LOGISTICS_ENABLED'] and not session.get('mobile_member')),
                       aiPublicTariffs=bool(u and app.config['APP_ENV'] == 'production'
                                            and app.config['AI_LOGISTICS_ENABLED'] and not session.get('mobile_member')),
                       aiPaidSearch=bool(u and (u['role'] in ('owner', 'admin') or 'calculation.paid_search' in (access or {}).get('actions', ()))
                                         and app.config['APP_ENV'] == 'production'
                                         and app.config['AI_LOGISTICS_ENABLED'] and not session.get('mobile_member')
                                         and app.config['KSG_YANDEX_SEARCH_FOLDER'] and app.config['KSG_YANDEX_SEARCH_KEY']))

    @app.post('/api/login')
    def login():
        data = request.get_json() or {}
        raw_login = data.get('login')
        mobile = isinstance(raw_login, str) and raw_login.startswith('mobile:')
        login = valid_login(raw_login[7:] if mobile else raw_login)
        password = data.get('password', '')
        if not isinstance(password, str) or len(password) > 256:
            abort(400)
        now = int(time.time())
        limited = False
        with db() as q:
            q('INSERT INTO attempts VALUES (?,0,?) ON CONFLICT(login) DO NOTHING', (login, now+900))
            q('UPDATE attempts SET count=0,reset=? WHERE login=? AND reset<=?', (now+900, login, now))
            updated = q('UPDATE attempts SET count=count+1 WHERE login=? AND count<10', (login,))
            limited = updated.rowcount == 0
            u = q('SELECT * FROM users WHERE login=?', (login,)).fetchone()
        if limited:
            abort(429, 'Слишком много попыток. Повтори через 15 минут')
        # Equal-cost password verification also for unknown usernames.
        stored = u['password'] if u else DUMMY_HASH
        correct = check_password_hash(stored, password)
        if not u or not u['active'] or not correct:
            abort(401, 'Неверный логин или пароль')
        with db() as q:
            q('DELETE FROM attempts WHERE login=?', (login,))
            q('DELETE FROM sessions WHERE expires<=?', (now,))
            token = secrets.token_urlsafe(32)
            q('INSERT INTO sessions VALUES (?,?,?)', (hashlib.sha256(token.encode()).hexdigest(), u['id'], now+43200))
            audit(q, u['login'], 'Вход')
        session.clear()
        session.update(token=token, csrf=secrets.token_urlsafe(32))
        session['mobile_member'] = mobile and u['role'] == 'member'
        return jsonify(user=public_user(u), csrf=session['csrf'], member_tasks=True)

    @app.post('/api/logout')
    def logout():
        with db() as q:
            token = hashlib.sha256(session['token'].encode()).hexdigest()
            q('DELETE FROM push_deal_devices WHERE session_hash=?', (token,))
            q('DELETE FROM sessions WHERE token=?', (token,))
        session.clear()
        return jsonify(ok=True)

    @app.post('/api/password')
    def password():
        data = request.get_json() or {}
        old = data.get('old', '')
        if not isinstance(old, str) or not check_password_hash(g.user['password'], old):
            abort(400, 'Текущий пароль неверен')
        new = strong_password(data.get('password'))
        if new == old:
            abort(400, 'Новый пароль должен отличаться')
        with db() as q:
            q('UPDATE users SET password=?,must_change=0 WHERE id=?', (generate_password_hash(new), g.user['id']))
            q('DELETE FROM sessions WHERE user_id=?', (g.user['id'],))
            q('DELETE FROM push_deal_devices WHERE user_id=?', (g.user['id'],))
            audit(q, g.user['login'], 'Смена пароля')
        session.clear()
        return jsonify(ok=True)

    @app.post('/api/presence')
    def presence_ping():
        now = int(time.time())
        token = hashlib.sha256(session['token'].encode()).hexdigest()
        with db() as q:
            updated = q("""INSERT INTO staff_live_sessions(session_hash,seen)
                SELECT token,? FROM sessions WHERE token=? AND expires>?
                ON CONFLICT(session_hash) DO UPDATE SET seen=excluded.seen
                WHERE staff_live_sessions.seen<=excluded.seen-15""", (now, token, now)).rowcount
            if updated:
                q("""INSERT INTO staff_last_seen VALUES (?,?)
                    ON CONFLICT(user_id) DO UPDATE SET seen=excluded.seen
                    WHERE staff_last_seen.seen<excluded.seen""", (g.user['id'], now))
        return '', 204

    @app.get('/api/overview/presence')
    def overview_presence():
        admin()
        now = int(time.time())
        with db() as q:
            rows = q("""SELECT u.name, l.seen AS last_seen, CASE WHEN EXISTS (
                    SELECT 1 FROM sessions s JOIN staff_live_sessions p ON p.session_hash=s.token
                    WHERE s.user_id=u.id AND s.expires>? AND p.seen>=?
                ) THEN 1 ELSE 0 END AS online
                FROM users u LEFT JOIN staff_last_seen l ON l.user_id=u.id
                WHERE u.active=1 AND u.id<>?
                ORDER BY online DESC, CASE WHEN l.seen IS NULL THEN 1 ELSE 0 END,
                         l.seen DESC, u.name, u.id""", (now, now - 75, g.user['id'])).fetchall()
        return jsonify(staff=[dict(name=row['name'], lastSeen=row['last_seen'],
                                  online=bool(row['online'])) for row in rows])

    @app.get('/api/workspace-overview')
    def workspace_overview():
        require_section('overview')
        day = datetime.now(MOSCOW).date().isoformat()
        mobile = bool(session.get('mobile_member'))
        show_tasks = 'calls' not in restricted_collections()
        scope = hashlib.sha256(json.dumps([
            g.user['id'], g.user['role'], mobile, day, getattr(g, 'staff_access', None)
        ], sort_keys=True).encode()).hexdigest()
        with db() as q:
            revision = q('SELECT revision FROM workspace WHERE id=1').fetchone()['revision']
            snapshot = f'{scope}:{revision}'
            if request.args.get('snapshot') == snapshot:
                return jsonify(unchanged=True)
            calls, archived = [], set()
            if show_tasks:
                if pool is not None:
                    row = q("""SELECT revision, (data::jsonb->'calls')::text AS calls,
                               (SELECT jsonb_agg(jsonb_build_array(p->>'id', p->'archived'))
                                FROM jsonb_array_elements(data::jsonb->'partners') AS p
                                WHERE p->'archived' IS NOT NULL)::text AS archived
                               FROM workspace WHERE id=1""").fetchone()
                else:
                    row = q("""SELECT revision, json_extract(data, '$.calls') AS calls,
                               (SELECT json_group_array(json_array(json_extract(p.value, '$.id'),
                                        json(p.value -> '$.archived')))
                                FROM json_each(data, '$.partners') AS p
                                WHERE json_type(p.value, '$.archived') IS NOT NULL) AS archived
                               FROM workspace WHERE id=1""").fetchone()
                revision = row['revision']
                calls = json.loads(row['calls'] or '[]')
                archived = {partner_id for partner_id, value in json.loads(row['archived'] or '[]') if value}
        due, reminders = [], []
        for task in calls:
            own = task.get('assigneeId') == g.user['id']
            if (g.user['role'] == 'member' or mobile) and not own:
                continue
            if task.get('done') or task.get('workStatus') == 'cancelled' or not in_call_queue(task, archived):
                continue
            date = task.get('date')
            if date and date <= day:
                due.append(dict(name=task['name'], date=date, time=task.get('time') or ''))
            if own and date and task.get('reminder') and not task.get('deletionRequested'):
                reminders.append({key: task.get(key, '') for key in ('id', 'name', 'date', 'time', 'reminder')})
        due.sort(key=lambda task: (task['date'], task['time']))
        return jsonify(snapshot=f'{scope}:{revision}', revision=revision, taskCount=sum(task['date'] == day for task in due),
                       due=due[:5], reminders=reminders)

    @app.get('/api/state')
    def state():
        hidden = restricted_collections()
        scope = None
        known_revision = ''
        if 'snapshot' in request.args:
            access = getattr(g, 'staff_access', None)
            scope = hashlib.sha256(json.dumps([
                g.user['id'], g.user['role'], bool(session.get('mobile_member')), access
            ], sort_keys=True).encode()).hexdigest()
            known_scope, _, revision_hint = request.args['snapshot'].partition(':')
            if known_scope == scope and len(revision_hint) <= 20:
                known_revision = revision_hint
        with db() as q:
            if known_revision:
                row = q("""SELECT revision, CASE WHEN CAST(revision AS TEXT) = ?
                           THEN NULL ELSE data END AS data FROM workspace WHERE id=1""",
                        (known_revision,)).fetchone()
            else:
                row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
        if row['data'] is None:
            return jsonify(revision=row['revision'], unchanged=True)
        data = normalize_partners(json.loads(row['data']))
        if session.get('mobile_member'):
            archived = {p['id'] for p in data['partners'] if p.get('archived')}
            calls = [c for c in data['calls'] if c.get('assigneeId') == g.user['id'] and in_call_queue(c, archived)]
            deals = visible_deals(data['deals'], g.user)
            data = {k: calls if k == 'calls' else deals if k == 'deals' else [] for k in COLLECTIONS}
        elif g.user['role'] == 'member':
            data['calls'] = [c for c in data['calls'] if c.get('assigneeId') == g.user['id']]
            data['deals'] = visible_deals(data['deals'], g.user)
        for name in hidden:
            data[name] = []
        result = dict(revision=row['revision'], data=data)
        if scope is not None:
            result['snapshot'] = f"{scope}:{row['revision']}"
        return jsonify(result)

    @app.get('/api/calls/<task_id>/deadlines')
    def task_deadlines(task_id):
        require_section('tasks', 'calendar')
        with db() as q:
            workspace = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
            task = next((row for row in workspace['calls'] if row['id'] == task_id), None)
            if task is None or (g.user['role'] == 'member' and task.get('assigneeId') != g.user['id']):
                abort(404, 'Задача недоступна')
            return jsonify(**deadline_history(q, task), canManage=can_manage_deadline(task, g.user))

    @app.get('/api/calls/control')
    def task_control():
        require_section('tasks')
        admin()
        with db() as q:
            workspace = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
            names = {row['id']: row['name'] for row in q('SELECT id,name FROM users').fetchall()}
            pending = pending_deadlines(q)
        archived = {partner['id'] for partner in workspace['partners'] if partner.get('archived')}
        now = datetime.now(MOSCOW)
        week_end = now.date() + timedelta(days=6)
        requests, overdue, upcoming, reviews = [], [], [], []
        for task in workspace['calls']:
            if (task.get('done') or task.get('workStatus') == 'cancelled'
                    or task.get('deletionRequested') or not in_call_queue(task, archived)):
                continue
            date, time_value = task.get('date') or '', task.get('time') or ''
            owner_id = task.get('assigneeId') or ''
            item = dict(id=task['id'], name=task['name'], assigneeId=owner_id,
                        assignee=names.get(owner_id, 'Сотрудник недоступен') if owner_id else 'Без исполнителя',
                        deadline=[date, time_value])
            if task.get('reviewStatus') == 'pending':
                reviews.append(dict(item, result=task.get('result') or ''))
            if task['id'] in pending:
                requests.append(dict(item, request=pending[task['id']]))
            if not date:
                continue
            try:
                instant = datetime.fromisoformat(f"{date}T{time_value or '00:00'}:00").replace(tzinfo=MOSCOW)
            except ValueError:
                continue
            if instant < now:
                overdue.append(item)
            elif instant.date() <= week_end:
                upcoming.append(item)

        return jsonify(requests=sorted(requests, key=lambda item: item['request']['created']),
                       overdue=sorted(overdue, key=lambda item: item['deadline']),
                       upcoming=sorted(upcoming, key=lambda item: item['deadline']), reviews=reviews)

    @app.get('/api/deals/reminders')
    def deal_reminders():
        with db() as q:
            workspace = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
            deals = visible_deals(workspace['deals'], g.user)
            if g.user['role'] == 'member':
                deals = [deal for deal in deals if deal.get('assigneeId') == g.user['id']]
            return jsonify(dealIds=[deal['id'] for deal, _ in idle_deals(q, deals, int(time.time()))])

    def validate_state(data):
        if not isinstance(data, dict) or set(data) != set(COLLECTIONS):
            abort(400, 'Неверный формат рабочей базы')
        for key in COLLECTIONS:
            if not isinstance(data[key], list) or len(data[key]) > 10000:
                abort(400, 'Слишком много записей или неверный формат')
            ids = set()
            for row in data[key]:
                if not isinstance(row, dict) or not isinstance(row.get('id'), str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', row['id']) or row['id'] in ids:
                    abort(400, 'Неверный или повторяющийся идентификатор записи')
                ids.add(row['id'])
                for k,v in row.items():
                    if k == 'docs' and key == 'partners':
                        if not isinstance(v,list) or any(type(x) is not int or not 0 <= x < 7 for x in v): abort(400)
                    elif isinstance(v, float) and not math.isfinite(v):
                        abort(400, 'Неверное число')
                    elif type(v) not in (str,int,float,bool) and v is not None:
                        abort(400, 'Недопустимое значение записи')
                    elif isinstance(v,str) and len(v)>50000:
                        abort(400, 'Слишком длинный текст')
                text_fields = {'items':['name','from','to','body','cargo','date','vat'], 'partners':['name','inn','phone','contact'], 'deals':['name','status'], 'calls':['name','date','time','topic','phone'], 'notes':['text','date','partner'], 'templates':['name','text','type']}[key]
                for field in text_fields:
                    if not isinstance(row.get(field,''),str): abort(400, 'Текстовое поле имеет неверный формат')
                    row.setdefault(field, '')
                numeric_fields = {'items': ['weight','rate','volume','distanceKm'], 'deals': ['client','carrier','weight','volume','distanceKm']}.get(key, [])
                for field in numeric_fields:
                    try:
                        number = float(row.get(field) or 0)
                    except (ValueError, TypeError):
                        abort(400, 'Ставка, вес, объём и расстояние должны быть числами')
                    if not math.isfinite(number) or number < 0:
                        abort(400, 'Ставка, вес, объём и расстояние должны быть неотрицательными числами')
                if key == 'partners':
                    if row.get('role', 'Клиент') not in ('Клиент','Грузоотправитель','Перевозчик','Оба'):
                        abort(400, 'Неверный тип контрагента')
                    if type(row.get('archived', False)) is not bool:
                        abort(400, 'Неверный статус архива')
                    validate_partner(row)
                if key == 'notes' and not row.get('text'):
                    abort(400, 'Заметка не может быть пустой')
                if key in ('items','partners','deals','calls','templates') and not row.get('name'): abort(400, 'Запись без названия')
                if key == 'deals' and row.get('status') not in ('Новая','Поиск машины','Согласование','В пути','Документы') + FINAL_STAGES: abort(400)
                if key == 'items' and (row.get('kind') not in ('cargo','truck') or not row.get('from') or not row.get('to')): abort(400)
                if key == 'calls' and type(row.get('done',False)) is not bool: abort(400)
                if key == 'items':
                    try:
                        validate_item_locations(app, row)
                    except ValueError as exc:
                        abort(400, str(exc))

    @app.put('/api/state')
    def update_state():
        payload = request.get_json() or {}
        data, revision = payload.get('data'), payload.get('revision')
        hidden = restricted_collections()
        if session.get('mobile_member'):
            if 'calls' in hidden:
                abort(403, 'У вас нет доступа к задачам')
            if not isinstance(data, dict) or type(revision) is not int:
                abort(400)
            with db() as q:
                row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
                if revision != row['revision']:
                    abort(409, 'Обнови задачи')
                full = json.loads(row['data'])
                task = next((c for c in full['calls'] if c['id'] == (data or {}).get('taskId') and c.get('assigneeId') == g.user['id']), None)
                archived = {p['id'] for p in full['partners'] if p.get('archived')}
                if task is None or task.get('workStatus') == 'cancelled' or not in_call_queue(task, archived) or type(data.get('done')) is not bool:
                    abort(403, 'Можно менять статус только своей задачи')
                prior = dict(task)
                if task.get('coldBatchId') or task.get('coldCompanyId'):
                    abort(403, 'Запиши результат в базе обзвона')
                if task.get('reviewRequired') and data['done'] and not task.get('done'):
                    abort(403, 'Эту задачу нужно сдать на проверку')
                task['done'] = data['done']
                if not task['done'] and prior.get('done'):
                    for key in ('reviewStatus', 'reviewComment', 'reviewBy'):
                        task.pop(key, None)
                repeat_parents = {c.get('repeatParent') for c in full['calls']}
                following = repeat_task(task, prior, repeat_parents)
                if following and task.get('partner') not in archived and not task.get('deletionRequested'):
                    full['calls'].append(following)
                validate_state(full)
                if not q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?', (json.dumps(full, ensure_ascii=False), revision)).rowcount:
                    abort(409)
            return jsonify(revision=revision+1)
        validate_state(data)
        if type(revision) is not int:
            abort(400)
        with db() as q:
            previous = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
            if previous['revision'] != revision:
                abort(409, 'База изменена другим сотрудником. Обнови данные и повтори изменение')
            previous_data = json.loads(previous['data'])
            for name in hidden:
                if data[name]:
                    abort(403, 'У вас нет доступа к этому разделу')
                data[name] = previous_data[name]
            if data['templates'] != previous_data['templates']:
                require_action('templates.edit')
            old_items = {item['id']: item for item in previous_data['items']}
            if g.user['role'] == 'member' and old_items.keys() - {item['id'] for item in data['items']}:
                abort(403, 'Удалять заявки может только администратор')
            deletion_fields = ('deletionRequested', 'deletionBy', 'deletionReason', 'deletionAt')
            for item in data['items']:
                old = old_items.get(item['id'])
                if any(item.get(key) != (old or {}).get(key) for key in deletion_fields):
                    abort(403, 'Пометка на удаление изменяется отдельной кнопкой')
                if old is None:
                    item.update(createdBy=g.user['name'], createdById=g.user['id'],
                                createdByLogin=g.user['login'], createdAt=int(time.time()))
                else:
                    for field in ('createdBy', 'createdById', 'createdByLogin', 'createdAt'):
                        if field in old:
                            item[field] = old[field]
                        else:
                            item.pop(field, None)
            old_partners = {p['id']: p for p in previous_data['partners']}
            new_partners = {p['id']: p for p in data['partners']}
            if any(old_partners[pid].get('archived') for pid in old_partners.keys() - new_partners.keys()):
                abort(403, 'Архивные карточки нельзя удалять')
            if g.user['role'] == 'member' and old_partners.keys() - new_partners.keys():
                abort(403, 'Удалять контрагентов может только администратор. Поставь пометку на удаление')
            for pid, partner in new_partners.items():
                old = old_partners.get(pid, {})
                if bool(partner.get('doNotCall')) != bool(old.get('doNotCall')):
                    abort(403, 'Запрет звонка меняется в базе обзвона')
                if any(partner.get(k) != old.get(k) for k in deletion_fields):
                    abort(403, 'Пометка на удаление изменяется отдельной кнопкой')
                if bool(partner.get('archived')) != bool(old.get('archived')):
                    require_action('partners.archive')
                review_fields = ('result', 'checked', 'verificationSource')
                review = tuple(partner.get(field) or '' for field in review_fields)
                if review != tuple(old.get(field) or '' for field in review_fields):
                    if any(not isinstance(value, str) for value in review):
                        abort(400, 'Проверь данные ручной проверки')
                    if any(value.strip() for value in review):
                        partner['verificationBy'] = g.user['name']
                    else:
                        partner.pop('verificationBy', None)
                elif 'verificationBy' in old:
                    partner['verificationBy'] = old['verificationBy']
                else:
                    partner.pop('verificationBy', None)
            normalize_partners(data)
            partner_transitions(data, previous_data, g.user['name'])
            for collection, party_fields in (
                ('items', ('partnerId', 'carrierId')),
                ('deals', ('partnerId', 'carrierCompanyId')),
            ):
                old_records = {record['id']: record for record in previous_data[collection]}
                for record in data[collection]:
                    old = old_records.get(record['id'], {})
                    for field_name in party_fields:
                        party_id = record.get(field_name)
                        if not party_id or party_id == old.get(field_name):
                            continue
                        party = new_partners.get(party_id) if isinstance(party_id, str) else None
                        if not party or party.get('archived') or party.get('deletionRequested'):
                            abort(409, 'Выбери действующую карточку контрагента из базы')
            active_users = {u['id'] for u in q('SELECT id FROM users WHERE active=1').fetchall()}
            if 'deals' not in hidden:
                data['deals'] = update_deals(data['deals'], previous_data['deals'], g.user, active_users)
                publish_search_cargo(data, previous_data, g.user)
            if 'calls' not in hidden:
                task_transitions(q, data, previous_data, g.user, active_users,
                                 {deal['id'] for deal in visible_deals(data['deals'], g.user)})
            validate_state(data)
            result = q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                       (json.dumps(data, ensure_ascii=False, allow_nan=False), revision))
            if not result.rowcount:
                abort(409, 'База изменена другим сотрудником. Обнови данные и повтори изменение')
            track_deal_changes(q, previous_data['deals'], data['deals'], int(time.time()))
            audit(q, g.user['login'], 'Изменение базы', str(revision+1))
        if g.user['role'] == 'member':
            data['calls'] = [c for c in data['calls'] if c.get('assigneeId') == g.user['id']]
            data['deals'] = visible_deals(data['deals'], g.user)
        return jsonify(revision=revision+1, data={key: [] if key in hidden else value for key, value in data.items()})

    def admin():
        if g.user['role'] not in ('owner','admin'):
            abort(403, 'Доступно только администратору')

    @app.post('/api/calls/<record_id>/deletion', defaults={'collection': 'calls'})
    @app.post('/api/items/<record_id>/deletion', defaults={'collection': 'items'})
    def record_deletion(record_id, collection):
        is_task = collection == 'calls'
        if not is_task and session.get('mobile_member'):
            abort(403)
        label = 'задачи' if is_task else 'заявки'
        payload = request.get_json()
        action, expected = payload.get('action'), payload.get('revision')
        if action not in ('mark', 'cancel', 'delete') or type(expected) is not int:
            abort(400, 'Неверный запрос')
        reason = payload.get('reason', '')
        if not isinstance(reason, str) or len(reason) > 1000:
            abort(400, 'Причина: не больше 1000 символов')
        if action in ('cancel', 'delete'):
            admin()
        with db() as q:
            row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
            if row['revision'] != expected:
                abort(409, 'База изменилась. Обнови данные и повтори действие')
            data = json.loads(row['data'])
            record = next((record for record in data[collection] if record['id'] == record_id), None)
            if not record or (is_task and g.user['role'] == 'member' and record.get('assigneeId') != g.user['id']):
                abort(404, 'Задача не найдена' if is_task else 'Заявка не найдена')
            if is_task and (record.get('coldBatchId') or record.get('coldCompanyId')):
                abort(403, 'Поручение обзвона меняется из базы обзвона')
            if action == 'mark':
                if record.get('deletionRequested'):
                    abort(409, 'Запрос уже отправлен')
                record.update(deletionRequested=True, deletionBy=g.user['name'],
                            deletionReason=reason.strip(), deletionAt=str(int(time.time())))
                event = f'Запрос на удаление {label}'
            elif action == 'cancel':
                for key in ('deletionRequested', 'deletionBy', 'deletionReason', 'deletionAt'):
                    record.pop(key, None)
                event = f'Отмена пометки на удаление {label}'
            else:
                data[collection] = [row for row in data[collection] if row['id'] != record_id]
                event = f'Удаление {label}'
            validate_state(data)
            updated = q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                        (json.dumps(data, ensure_ascii=False, allow_nan=False), expected))
            if not updated.rowcount:
                abort(409, 'База изменилась. Обнови данные и повтори действие')
            audit(q, g.user['login'], event, record['name'] + ('; '+reason.strip() if action == 'mark' and reason.strip() else ''))
        return jsonify(revision=expected+1)

    @app.post('/api/partners/<pid>/work')
    def partner_work(pid):
        payload = request.get_json() or {}
        action, revision = payload.get('action'), payload.get('revision')
        if action not in ('take', 'release') or type(revision) is not int:
            abort(400, 'Неверный запрос')
        with db() as q:
            row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
            if row['revision'] != revision:
                abort(409, 'База изменилась. Обнови данные и повтори действие')
            data = json.loads(row['data'])
            partner = next((p for p in data['partners'] if p['id'] == pid), None)
            if not partner:
                abort(404, 'Контрагент не найден')
            if partner.get('archived'):
                abort(409, 'Контрагент находится в архиве')
            if partner.get('deletionRequested'):
                abort(409, 'Контрагент помечен на удаление')
            if action == 'take':
                if partner.get('workById'):
                    abort(409, f"Контрагент уже в работе у {partner.get('workBy', 'сотрудника')}")
                partner.update(workById=g.user['id'], workBy=g.user['name'],
                               workAt=str(int(time.time())))
                event = 'Взял контрагента в работу'
            else:
                if not partner.get('workById'):
                    abort(409, 'Контрагент уже свободен')
                if g.user['role'] not in ('owner', 'admin') and partner.get('workById') != g.user['id']:
                    abort(403, 'Снять контрагента с работы может назначенный сотрудник или администратор')
                for key in ('workById', 'workBy', 'workAt'):
                    partner.pop(key, None)
                event = 'Снял контрагента с работы'
            result = q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                       (json.dumps(data, ensure_ascii=False, allow_nan=False), revision))
            if not result.rowcount:
                abort(409, 'База изменилась. Обнови данные и повтори действие')
            audit(q, g.user['login'], event, partner['name'])
        return jsonify(revision=revision+1, partner=partner)

    @app.post('/api/partners/<pid>/deletion')
    def partner_deletion(pid):
        payload = request.get_json()
        action, revision = payload.get('action'), payload.get('revision')
        if action not in ('mark', 'cancel', 'delete') or type(revision) is not int:
            abort(400, 'Неверный запрос')
        if action in ('cancel', 'delete'):
            admin()
        reason = payload.get('reason', '')
        if not isinstance(reason, str) or len(reason) > 1000:
            abort(400, 'Причина: не больше 1000 символов')
        with db() as q:
            row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
            if row['revision'] != revision:
                abort(409, 'База изменилась. Обнови данные и повтори действие')
            data = json.loads(row['data'])
            partner = next((p for p in data['partners'] if p['id'] == pid), None)
            if not partner:
                abort(404, 'Контрагент не найден')
            if action == 'mark':
                if partner.get('deletionRequested'):
                    abort(409, 'Пометка уже поставлена. Обнови данные')
                partner.update(deletionRequested=True, deletionBy=g.user['name'],
                               deletionReason=reason.strip(), deletionAt=str(int(time.time())))
                event = 'Пометка контрагента на удаление'
            elif action == 'cancel':
                for key in ('deletionRequested', 'deletionBy', 'deletionReason', 'deletionAt'):
                    partner.pop(key, None)
                event = 'Отмена пометки на удаление'
            else:
                if partner.get('archived'):
                    abort(403, 'Архивные карточки нельзя удалять')
                data['partners'] = [p for p in data['partners'] if p['id'] != pid]
                # Preserve history and reminders, removing the reference to a deleted card.
                for collection in ('notes', 'calls'):
                    for item in data[collection]:
                        if item.get('partner') == pid:
                            item['partner'] = ''
                            if collection == 'notes':
                                item['text'] = f"Контрагент: {partner['name']} (удалён)\n" + item['text']
                event = 'Удаление контрагента'
            validate_state(data)
            result = q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                       (json.dumps(data, ensure_ascii=False, allow_nan=False), revision))
            if not result.rowcount:
                abort(409, 'База изменилась. Обнови данные и повтори действие')
            audit(q, g.user['login'], event, partner['name'] + ('; ' + reason.strip() if action == 'mark' and reason.strip() else ''))
        return jsonify(revision=revision+1)

    @app.post('/api/import/excel')
    def import_excel():
        require_action('partners.import')
        upload = request.files.get('file')
        if not upload or not upload.filename.lower().endswith('.xlsx'):
            abort(400, 'Выбери файл Excel в формате .xlsx (до 5 МБ)')
        mode = request.form.get('mode', 'preview')
        if mode not in ('preview', 'commit'):
            abort(400, 'Неизвестный режим импорта')
        try:
            rows = read_contacts(upload.stream)
        except Exception as exc:
            abort(400, str(exc) if isinstance(exc, ValueError) else 'Не удалось прочитать Excel-файл')
        addresses = {}
        if mode == 'commit' and request.form.get('addresses'):
            try:
                addresses = json.loads(request.form['addresses'])
                if not isinstance(addresses, dict) or len(addresses) > 20000:
                    raise ValueError
                for source, value in addresses.items():
                    if not 3 <= len(source) <= 500 or not isinstance(value, dict):
                        raise ValueError
                    label, city = value.get('label'), value.get('city')
                    if not isinstance(label, str) or not 1 <= len(label) <= 500 or not isinstance(city, str) or len(city) > 500:
                        raise ValueError
            except (ValueError, TypeError):
                abort(400, 'Не удалось прочитать результаты проверки адресов')
        with db() as q:
            row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
            if mode == 'commit' and request.form.get('revision') != str(row['revision']):
                abort(409, 'База изменилась. Повтори предварительный просмотр импорта')
            data = normalize_partners(json.loads(row['data']))
            try:
                result = merge_contacts(data, rows, addresses)
            except ValueError as exc:
                abort(400, str(exc))
            validate_state(data)
            revision = row['revision']
            if mode == 'commit' and result['added']:
                updated = q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                            (json.dumps(data, ensure_ascii=False, allow_nan=False), revision))
                if not updated.rowcount:
                    abort(409, 'База изменилась. Повтори предварительный просмотр импорта')
                revision += 1
                audit(q, g.user['login'], 'Импорт Excel',
                      f"Добавлено: {result['added']}; пропущено: {result['skipped']}")
        return jsonify(**result, revision=revision)

    register_cold_calls(app, db, audit, validate_state,
                        lambda inn: dadata_suggestions(inn, 'findById/party', 'cold_registry_at'))
    register_partner_links(app, db, audit)
    register_telephony(app, db, admin, audit)
    register_carrier_routes(app, db, audit, validate_state, lambda inn: company_suggestions(inn, exact=True))
    register_sales_templates(app, db, audit)
    register_chat(app, db)
    register_ai_logistics(app, db, audit)
    register_push(app, db)
    register_deal_reports(app, db)
    register_contracts(app, db, admin, audit)
    register_diadoc(app, db, admin, audit)
    register_routes(app, db)
    register_documents(app, db, audit, admin)

    @app.get('/api/task-assignees')
    def task_assignees():
        if not (action_allowed('leads.assign') or action_allowed('deals.assign')):
            admin()
        with db() as q:
            rows = q('SELECT id,name FROM users WHERE active=1 ORDER BY name').fetchall()
        return jsonify(users=[dict(row) for row in rows])

    def require_owner():
        if g.user['role'] != 'owner':
            abort(403, 'Доступно только главному администратору')

    @app.route('/api/users/<uid>/access', methods=['GET', 'PUT'])
    def staff_permissions(uid):
        require_owner()
        with db() as q:
            target = q("SELECT name FROM users WHERE id=? AND role='member' AND id NOT IN (SELECT user_id FROM deleted_users)", (uid,)).fetchone()
            if not target:
                abort(404, 'Сотрудник не найден')
            access, version = employee_access(q, uid)
            if request.method == 'PUT':
                body = request.json
                if type(body.get('revision')) is not int or body['revision'] != version:
                    abort(409, 'Права уже изменены. Открой настройки заново')
                for key, options in (('sections', SECTIONS), ('actions', ACTIONS)):
                    values = body.get(key)
                    if not isinstance(values, list) or len(values) > len(options) or any(
                            not isinstance(value, str) or value not in options for value in values):
                        abort(400, 'Неизвестный раздел или право')
                    access[key] = [value for value in options if value in values]
                if any(ACTIONS[action][0] not in access['sections'] for action in access['actions']):
                    abort(400, 'Для дополнительного права открой соответствующий раздел')
                if 'deals.edit_all' in access['actions'] and 'deals.view_all' not in access['actions']:
                    abort(400, 'Сначала разреши просмотр сделок всей команды')
                encoded = json.dumps(access, ensure_ascii=False)
                if version:
                    changed = q('UPDATE staff_access SET data=?,revision=revision+1 WHERE user_id=? AND revision=?',
                                (encoded, uid, version)).rowcount
                else:
                    changed = q('INSERT INTO staff_access VALUES (?,?,1) ON CONFLICT DO NOTHING', (uid, encoded)).rowcount
                if not changed:
                    abort(409, 'Права уже изменены. Открой настройки заново')
                version += 1
                q("DELETE FROM sessions WHERE user_id=?", (uid,))
                audit(q, g.user['login'], 'Изменение прав сотрудника',
                      f"{target['name']} · {uid} · {encoded}")
        return jsonify(access=access, revision=version, sections=SECTIONS, actions=ACTIONS)

    @app.get('/api/users')
    def users():
        require_owner()
        with db() as q:
            rows = q('SELECT * FROM users WHERE id NOT IN (SELECT user_id FROM deleted_users) ORDER BY login').fetchall()
        return jsonify(users=[public_user(u) for u in rows])

    @app.post('/api/users')
    def add_user():
        require_owner()
        data = request.get_json() or {}
        login, display = valid_login(data.get('login')), name(data.get('name'))
        role = data.get('role','member')
        if role not in ('admin','member') or (role=='admin' and g.user['role']!='owner'):
            abort(403, 'Только главный администратор назначает администраторов')
        password = strong_password(data.get('password'))
        with db() as q:
            # Serialize account management operations.
            q('UPDATE users SET active=active WHERE id=?', (g.user['id'],))
            if q('SELECT id FROM users WHERE login=?',(login,)).fetchone():
                abort(409, 'Логин уже занят')
            q('INSERT INTO users VALUES (?,?,?,?,?,?,?)', (str(uuid.uuid4()),login,display,generate_password_hash(password),role,1,1))
            audit(q,g.user['login'],'Создание пользователя',login)
        return jsonify(ok=True),201

    @app.patch('/api/users/<uid>')
    def edit_user(uid):
        require_owner()
        data = request.get_json() or {}
        with db() as q:
            q('UPDATE users SET active=active WHERE id=?', (g.user['id'],))
            target = q('SELECT * FROM users WHERE id=? AND id NOT IN (SELECT user_id FROM deleted_users)',(uid,)).fetchone()
            if not target:
                abort(404)
            if target['role']=='owner' or target['id']==g.user['id']:
                abort(403, 'Главного администратора нельзя отключить или изменить здесь')
            if g.user['role']!='owner' and (target['role']!='member' or 'role' in data):
                abort(403)
            role = data.get('role',target['role'])
            if role not in ('admin','member'):
                abort(400)
            active = data.get('active',bool(target['active']))
            if type(active) is not bool:
                abort(400)
            login = valid_login(data.get('login', target['login']))
            display = name(data.get('name', target['name']))
            if q('SELECT id FROM users WHERE login=? AND id<>?', (login, uid)).fetchone():
                abort(409, 'Логин уже занят')
            password = target['password']
            must_change = target['must_change']
            if data.get('password'):
                password = generate_password_hash(strong_password(data['password']))
                must_change = 1
            q('UPDATE users SET login=?,name=?,role=?,active=?,password=?,must_change=? WHERE id=?',
              (login,display,role,int(active),password,must_change,uid))
            q('DELETE FROM sessions WHERE user_id=?',(uid,))
            q('DELETE FROM push_deal_devices WHERE user_id=?', (uid,))
            audit(q,g.user['login'],'Изменение пользователя',target['login'] + ' → ' + login)
        return jsonify(ok=True)

    @app.delete('/api/users/<uid>')
    def delete_user(uid):
        require_owner()
        with db() as q:
            q('UPDATE users SET active=active WHERE id=?', (g.user['id'],))
            target = q('SELECT * FROM users WHERE id=? AND id NOT IN (SELECT user_id FROM deleted_users)', (uid,)).fetchone()
            if not target:
                abort(404)
            if target['role'] == 'owner' or target['id'] == g.user['id']:
                abort(403, 'Нельзя удалить главного администратора или свой аккаунт')
            if g.user['role'] != 'owner' and target['role'] != 'member':
                abort(403)
            q('DELETE FROM sessions WHERE user_id=?', (uid,))
            q('DELETE FROM push_deal_devices WHERE user_id=?', (uid,))
            # Keep the identity referenced by uploaded documents and historical records.
            q('UPDATE users SET login=?,password=?,active=0 WHERE id=?',
              ('deleted-' + uid, generate_password_hash(secrets.token_urlsafe(32)), uid))
            q('INSERT INTO deleted_users VALUES (?)', (uid,))
            audit(q, g.user['login'], 'Удаление пользователя', target['login'])
        return jsonify(ok=True)

    @app.get('/api/audit')
    def log():
        admin()
        with db() as q:
            rows=q('SELECT * FROM audit WHERE (?=1 OR action<>?) ORDER BY created DESC LIMIT 200',
                   (int(g.user['role'] == 'owner'), 'Изменение прав сотрудника')).fetchall()
        return jsonify(events=[dict(r) for r in rows])

    def dadata_suggestions(query, path, rate_key):
        token = os.getenv('DADATA_API_KEY', '').strip()
        if not token:
            abort(503, 'Поиск реквизитов ещё не подключён. Используй «Открыть интернет-поиск».')
        last = session.get(rate_key, 0)
        if time.time() - last < 1:
            abort(429, 'Повтори поиск через секунду')
        session[rate_key] = time.time()
        payload = json.dumps({'query': query, 'count': 10}).encode('utf-8')
        req = urllib.request.Request('https://suggestions.dadata.ru/suggestions/api/4_1/rs/' + path, data=payload,
                                     headers={'Authorization': 'Token ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=10) as response:
                raw = response.read(2 * 1024 * 1024 + 1)
            if len(raw) > 2 * 1024 * 1024:
                raise ValueError('large response')
            suggestions = json.loads(raw).get('suggestions', [])
            if not isinstance(suggestions, list):
                raise ValueError('invalid response')
            return suggestions
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                abort(503, 'Сервис реквизитов отклонил ключ или исчерпан лимит. Используй интернет-поиск.')
            abort(502, 'Сервис реквизитов временно недоступен. Повтори позже.')
        except (OSError, ValueError, TypeError, AttributeError):
            abort(502, 'Не удалось получить реквизиты. Используй интернет-поиск.')

    @app.post('/api/address-lookup')
    def address_lookup():
        query = request.json.get('query', '')
        if not isinstance(query, str) or not 3 <= len(query.strip()) <= 500:
            abort(400, 'Введи адрес длиной от 3 до 500 символов')
        suggestions = dadata_suggestions(query.strip(), 'suggest/address', 'address_lookup_at')
        addresses = []
        for item in suggestions:
            data = item.get('data') if isinstance(item, dict) else None
            if not isinstance(data, dict):
                continue
            label = item.get('unrestricted_value') or item.get('value')
            if not isinstance(label, str) or not 1 <= len(label) <= 500:
                continue
            locality = data.get('settlement_with_type') or data.get('city_with_type') or data.get('area_with_type')
            address = dict(label=label, city=locality if isinstance(locality, str) else '',
                           house=bool(data.get('house')), token='')
            try:
                quality = str(data.get('qc_geo'))
                if quality in ('0', '1', '2') or (quality in ('3', '4') and not data.get('street') and not data.get('house')):
                    address['token'] = location_token(app, dict(label=label,
                        lat=float(data['geo_lat']), lon=float(data['geo_lon'])))
            except (KeyError, ValueError, TypeError):
                pass
            addresses.append(address)
        return jsonify(suggestions=addresses)

    @app.post('/api/company-lookup')
    def company_lookup():
        query = (request.get_json() or {}).get('query', '')
        if not isinstance(query, str) or not 3 <= len(query.strip()) <= 300:
            abort(400, 'Введи название или ИНН (3–300 символов)')
        query = query.strip()
        if query.isdigit() and len(query) not in (10, 12):
            abort(400, 'Для поиска по ИНН укажи 10 или 12 цифр')
        return jsonify(companies=company_suggestions(query))

    def company_suggestions(query, *, exact=False):
        method = 'findById' if query.isdigit() else 'suggest'
        suggestions = dadata_suggestions(query, method + '/party', 'company_lookup_at')
        if exact:
            suggestions = sorted(suggestions, key=lambda item: not (
                isinstance(item, dict) and isinstance(item.get('data'), dict)
                and item['data'].get('branch_type') == 'MAIN'))
        companies = []
        for item in suggestions[:10]:
            if not isinstance(item, dict) or not isinstance(item.get('data'), dict):
                continue
            data = item.get('data') or {}
            name_data = data.get('name') or {}
            address = data.get('address') or {}
            if not isinstance(name_data, dict) or not isinstance(address, dict):
                abort(502, 'Не удалось получить реквизиты. Используй интернет-поиск.')
            company = {'name': name_data.get('short_with_opf') or item.get('value') or '',
                       'inn': data.get('inn') or '', 'kpp': data.get('kpp') or '',
                       'ogrn': data.get('ogrn') or '', 'address': address.get('value') or ''}
            if all(isinstance(v, str) for v in company.values()) and company['name'] and company['inn']:
                state = data.get('state')
                status = state.get('status') if isinstance(state, dict) else None
                company['registryStatus'] = {
                    'ACTIVE': 'Действующая', 'LIQUIDATING': 'В процессе ликвидации',
                    'LIQUIDATED': 'Ликвидирована', 'REORGANIZING': 'В процессе реорганизации',
                    'BANKRUPT': 'Банкротство',
                }.get(status, '') if isinstance(status, str) else ''
                companies.append(company)
        return companies

    @app.post('/api/bank-lookup')
    def bank_lookup():
        bik = request.get_json().get('bik', '')
        if not isinstance(bik, str) or not re.fullmatch(r'[0-9]{9}', bik):
            abort(400, 'Укажи БИК из 9 цифр')
        suggestions = dadata_suggestions(bik, 'findById/bank', 'bank_lookup_at')
        for item in suggestions:
            data = item.get('data') if isinstance(item, dict) else None
            if not isinstance(data, dict) or data.get('bic') != bik:
                continue
            name = item.get('value')
            account = data.get('correspondent_account')
            if isinstance(name, str) and name.strip():
                return jsonify(bank=name, correspondentAccount=account if isinstance(account, str) else '')
        return jsonify(bank='', correspondentAccount='')

    register_leads(app, db, audit)

    return app

DUMMY_HASH = generate_password_hash(secrets.token_urlsafe(32))

if __name__ == '__main__':
    create_app().run(host='0.0.0.0', port=int(os.getenv('PORT','8080')))
