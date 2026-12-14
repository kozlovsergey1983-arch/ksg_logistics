"""Cold-call assignments and company outcomes."""
import csv
import hashlib
import io
import json
import re
import uuid
import time
from datetime import datetime, timezone

from flask import abort, g, jsonify, request, Response
from werkzeug.exceptions import BadRequest

from crm_access import action_allowed, employee_access, require_action, require_section, section_allowed
from crm_deal_reminders import track_deal_changes
from crm_deals import update_deals
from crm_workspace import MOSCOW
from crm_partner_links import partner_links, public_links
from excel_import import read_contacts

COLD_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS cold_lock (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)""",
    "INSERT INTO cold_lock VALUES (1,0) ON CONFLICT DO NOTHING",
    """CREATE TABLE IF NOT EXISTS cold_companies (
        id TEXT PRIMARY KEY, data TEXT NOT NULL, assignee TEXT NOT NULL, status TEXT NOT NULL,
        next_at TEXT NOT NULL, version INTEGER NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS cold_batch_items (
        batch_id TEXT NOT NULL, company_id TEXT NOT NULL REFERENCES cold_companies(id),
        state TEXT NOT NULL, PRIMARY KEY (batch_id,company_id)
    )""",
    """CREATE TABLE IF NOT EXISTS cold_notes (
        id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES cold_companies(id),
        created TEXT NOT NULL, text TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS cold_notes_company ON cold_notes(company_id,created)",
    "CREATE INDEX IF NOT EXISTS cold_items_company ON cold_batch_items(company_id,state)",
]
STATUS = {
    'new': 'Не звонили', 'callback': 'Перезвонить', 'interest': 'Есть интерес',
    'unreachable': 'Не дозвонились', 'no_contact': 'Не вышли на ответственного',
    'contacted': 'Контакт установлен', 'refused': 'Отказ', 'do_not_call': 'Не звонить',
}
PAGE_SIZE = 40


def encode(data):
    return json.dumps(data, ensure_ascii=False)


def identifier():
    return uuid.uuid4().hex


def phone_key(value):
    digits = re.sub(r'[^0-9]', '', value)
    return '7' + digits[1:] if len(digits) == 11 and digits[0] == '8' else digits


def short_text(value, label, limit, required=False):
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        abort(400, 'Проверь поле «' + label + '»')
    return value.strip()


def scheduled(value):
    day = short_text(value.get('date', ''), 'Дата', 10, True)
    hour = short_text(value.get('time', ''), 'Время', 5, True)
    try:
        when = datetime.strptime(day + ' ' + hour, '%Y-%m-%d %H:%M').replace(tzinfo=MOSCOW)
    except ValueError:
        abort(400, 'Проверь дату и время')
    if when.strftime('%Y-%m-%d %H:%M') != day + ' ' + hour or when <= datetime.now(MOSCOW):
        abort(400, 'Укажи будущие дату и время по Москве')
    return day, hour


def company_input(value, *, phone_required=True):
    name = short_text(value.get('name', ''), 'Компания', 250, True)
    phone = short_text(value.get('phone', ''), 'Телефон', 40, phone_required)
    if phone and (not re.fullmatch(r'\+?[0-9 ()\-–—]+', phone) or not 7 <= len(phone_key(phone)) <= 15):
        abort(400, 'Укажи полный номер телефона')
    inn = re.sub(r'\s+', '', short_text(value.get('inn', ''), 'ИНН', 20))
    if inn and not re.fullmatch(r'[0-9]{10}|[0-9]{12}', inn):
        abort(400, 'ИНН должен состоять из 10 или 12 цифр')
    role = value.get('role', 'Грузоотправитель')
    if role not in ('Грузоотправитель', 'Перевозчик', 'Оба'):
        abort(400, 'Проверь тип компании')
    return dict(name=name, phone=phone, inn=inn, role=role,
                city=short_text(value.get('city', ''), 'Город', 150),
                industry=short_text(value.get('industry', ''), 'Сфера деятельности', 250),
                contact=short_text(value.get('contact', ''), 'Контактное лицо', 150))


def can_see(row):
    return (row['assignee'] == g.user['id'] or action_allowed('cold.view_all')
            or (not row['assignee'] and action_allowed('cold.view_queue')))


def require_company(q, cid):
    row = q("SELECT * FROM cold_companies WHERE id=? AND status<>'removed'", (cid,)).fetchone()
    if not row or not can_see(row):
        abort(404, 'Компания недоступна')
    return row


def workspace(q):
    row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
    return row['revision'], json.loads(row['data'])


def store_workspace(q, revision, data, validate):
    validate(data)
    if not q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
             (encode(data), revision)).rowcount:
        abort(409, 'Общая база изменилась. Повтори действие')


def lock(q):
    q('UPDATE cold_lock SET version=version+1 WHERE id=1')


REGISTRY_LABELS = {
    'ACTIVE': 'Действующая', 'LIQUIDATING': 'В процессе ликвидации',
    'LIQUIDATED': 'Ликвидирована', 'REORGANIZING': 'В процессе реорганизации',
    'BANKRUPT': 'Банкротство', 'NOT_FOUND': 'Нет подтверждения в реестре',
}
REGISTRY_TTL = 24 * 60 * 60


def registry_state(data):
    inn = re.sub(r'\s+', '', data.get('inn') or '')
    saved = data.get('coldRegistry')
    if not isinstance(saved, str) or data.get('coldRegistryInn') != inn:
        return '', 0, False
    checked = data.get('coldRegistryAt')
    if type(checked) is not int:
        return '', 0, False
    return saved, checked, saved == 'ACTIVE' and 0 <= time.time()-checked < REGISTRY_TTL


def as_company(row):
    data = json.loads(row['data'])
    status, checked, verified = registry_state(data)
    callable_company = verified and row['status'] not in ('do_not_call','promoted','removed') and bool(data.get('phone'))
    return {key: data.get(key, '') for key in ('name','phone','inn','role','city','contact','industry')} | {
        'id': row['id'], 'assignee': row['assignee'], 'status': row['status'],
        'nextAt': row['next_at'], 'version': row['version'],
        'registryStatus': REGISTRY_LABELS.get(status, ''), 'registryCheckedAt': checked,
        'verified': verified, 'canCall': callable_company,
    }


def list_companies(q, args):
    search = str(args.get('q', '')).strip().casefold()[:250]
    status = args.get('status', '')
    assignment = args.get('assignment', '')
    rows = q("SELECT * FROM cold_companies WHERE status NOT IN ('promoted','removed')").fetchall()
    result = []
    for row in rows:
        if not can_see(row) or (status and row['status'] != status):
            continue
        if assignment == 'queue' and row['assignee'] or assignment == 'mine' and row['assignee'] != g.user['id']:
            continue
        company = as_company(row)
        if search and search not in ' '.join(company[key] or '' for key in ('name','inn','phone','contact','city','industry')).casefold() and not (
                search.isdigit() and search in phone_key(company['phone'] or '')):
            continue
        result.append(company)
    return sorted(result, key=lambda company: (company['name'].casefold(), company['id']))


def selection_key(rows):
    return hashlib.sha256(encode([(row['id'], row['version']) for row in rows]).encode()).hexdigest()


def contact_keys(data):
    keys = set()
    if data.get('inn'):
        keys.add(('inn', re.sub(r'\s+', '', data['inn'])))
    if data.get('phone'):
        keys.add(('phone', phone_key(data['phone'])))
    return keys


def duplicate_keys(q, partners, exclude=''):
    keys = set()
    for partner in partners:
        if partner['id'] != exclude:
            keys.update(contact_keys(partner))
    for row in q("SELECT id,data FROM cold_companies WHERE status NOT IN ('promoted','removed')").fetchall():
        if row['id'] != exclude:
            keys.update(contact_keys(json.loads(row['data'])))
    return keys


def note(data, cid, text):
    data['notes'].insert(0, dict(id=identifier(), partner=cid,
        date=datetime.now(timezone.utc).isoformat(), text=text))


def finish_batch_items(q, data, cid, state):
    rows = q("SELECT batch_id FROM cold_batch_items WHERE company_id=? AND state='pending'", (cid,)).fetchall()
    for row in rows:
        bid = row['batch_id']
        q("UPDATE cold_batch_items SET state=? WHERE batch_id=? AND company_id=?", (state, bid, cid))
        if not q("SELECT 1 FROM cold_batch_items WHERE batch_id=? AND state='pending'", (bid,)).fetchone():
            for task in data['calls']:
                if task.get('coldBatchId') == bid:
                    task['done'] = True


def new_task(actor, assignee, day, hour, name, **details):
    return dict(id=identifier(), name=name, taskType='Прочее', date=day, time=hour,
                assigneeId=assignee, createdBy=actor['id'], createdByName=actor['name'],
                done=False, workStatus='open', **details)


def register_cold_calls(app, db, audit, validate, lookup_registry):
    @app.get('/api/cold/companies')
    def cold_list():
        with db() as q:
            rows = list_companies(q, request.args)
            page = request.args.get('page', 1, type=int)
            page = max(1, min(page, (len(rows)+PAGE_SIZE-1)//PAGE_SIZE))
            start = (page-1)*PAGE_SIZE
            people = ({u['id']: u['name'] for u in q('SELECT id,name FROM users').fetchall()}
                      if action_allowed('cold.view_all') else {g.user['id']: g.user['name']})
        return jsonify(companies=rows[start:start+PAGE_SIZE], total=len(rows), page=page, people=people,
                       selection=selection_key([row for row in rows if row['canCall']]),
                       assignable=sum(row['canCall'] for row in rows))

    @app.post('/api/cold/companies')
    @app.patch('/api/cold/companies/<cid>')
    def cold_save(cid=None):
        require_action('cold.edit')
        with db() as q:
            lock(q)
            _, data = workspace(q)
            existing = require_company(q, cid) if cid else None
            previous = json.loads(existing['data']) if existing else {}
            if existing and existing['status'] in ('promoted','removed'):
                abort(409, 'Компания уже перенесена')
            if existing and existing['version'] != request.json.get('version'):
                abort(409, 'Карточка изменилась. Обнови список')
            company = company_input({**previous, **request.json}, phone_required=not existing or bool(previous.get('phone')))
            if contact_keys(company) & duplicate_keys(q, data['partners'], cid or ''):
                abort(409, 'Компания с таким ИНН или телефоном уже есть в базе')
            if existing:
                company = {**previous, **company}
                q('UPDATE cold_companies SET data=?,version=version+1 WHERE id=?', (encode(company), cid))
            else:
                cid = identifier()
                company['id'] = cid
                q('INSERT INTO cold_companies VALUES (?,?,?,?,?,0)', (cid, encode(company), '', 'new', ''))
            audit(q, g.user['login'], 'Карточка базы обзвона', cid)
        return jsonify(id=cid)

    @app.get('/api/cold/company/<cid>')
    def cold_company(cid):
        with db() as q:
            row = require_company(q, cid)
            history = [dict(date=n['created'],text=n['text']) for n in q(
                'SELECT created,text FROM cold_notes WHERE company_id=? ORDER BY created DESC,id DESC LIMIT 100',
                (cid,)).fetchall()]
        return jsonify(company=as_company(row), history=history[:100])

    @app.post('/api/cold/company/<cid>/verify')
    def cold_verify(cid):
        if not action_allowed('cold.edit'):
            require_action('cold.result')
        with db() as q:
            row = require_company(q, cid)
            if row['status'] == 'promoted':
                abort(409, 'Компания уже переведена в контрагенты')
            company = as_company(row)
        inn = re.sub(r'\s+', '', company.get('inn') or '')
        if not re.fullmatch(r'[0-9]{10}|[0-9]{12}', inn):
            abort(400, 'Укажи ИНН из 10 или 12 цифр в карточке')
        records = lookup_registry(inn)
        statuses = set()
        for item in records:
            data = item.get('data') if isinstance(item,dict) else None
            if isinstance(data,dict) and data.get('inn')==inn:
                state = data.get('state')
                status = state.get('status') if isinstance(state,dict) else None
                if isinstance(status,str):
                    statuses.add(status)
        status = next((value for value in ('BANKRUPT','LIQUIDATED','LIQUIDATING','REORGANIZING')
                       if value in statuses), 'ACTIVE' if statuses=={'ACTIVE'} else 'NOT_FOUND')
        with db() as q:
            lock(q)
            row = require_company(q, cid)
            if row['version'] != company['version'] or row['status'] == 'promoted':
                abort(409, 'Карточка изменилась во время проверки. Повтори проверку')
            data = json.loads(row['data'])
            data.update(coldRegistry=status,coldRegistryInn=inn,coldRegistryAt=int(time.time()))
            if status not in ('ACTIVE','NOT_FOUND'):
                revision, workspace_data = workspace(q)
                finish_batch_items(q, workspace_data, cid, 'blocked')
                for task in workspace_data['calls']:
                    if task.get('coldCompanyId') == cid and not task.get('done'):
                        task['workStatus'] = 'cancelled'
                store_workspace(q, revision, workspace_data, validate)
            q('UPDATE cold_companies SET data=?,version=version+1 WHERE id=?',(encode(data),cid))
            audit(q,g.user['login'],'Проверка ИНН в базе обзвона',cid+' · '+status)
        return jsonify(status=REGISTRY_LABELS[status])

    @app.post('/api/cold/company/<cid>/dial')
    def cold_dial(cid):
        require_action('cold.result')
        with db() as q:
            row = require_company(q,cid)
            company = as_company(row)
        if not company['canCall']:
            abort(409, 'Перед звонком подтверди, что компания действующая')
        if row['assignee'] and row['assignee'] != g.user['id']:
            abort(403, 'Звонок начинает ответственный сотрудник')
        number = re.sub(r'[^+0-9]', '', company['phone'])
        if not re.fullmatch(r'\+?[0-9]{3,15}',number):
            abort(400, 'Проверь номер телефона')
        return jsonify(number=number)

    @app.get('/api/cold/assignees')
    def cold_assignees():
        require_action('cold.assign')
        def eligible(q, user):
            if user['role'] != 'member':
                return True
            policy, _ = employee_access(q, user['id'])
            return {'cold','tasks'}.issubset(policy['sections']) and 'cold.result' in policy['actions']
        with db() as q:
            users = q('SELECT id,name,role FROM users WHERE active=1 ORDER BY name').fetchall()
            return jsonify(users=[dict(id=u['id'], name=u['name']) for u in users if eligible(q, u)])

    @app.post('/api/cold/batches')
    def cold_assign():
        require_action('cold.assign')
        require_section('tasks')
        value = request.json
        day, hour = scheduled(value)
        assignee = short_text(value.get('assignee', ''), 'Исполнитель', 100, True)
        topic = short_text(value.get('topic', ''), 'Поручение', 1000)
        count = value.get('count')
        ids = value.get('ids', [])
        filters = value.get('filters')
        if not isinstance(ids, list) or any(not isinstance(cid, str) for cid in ids):
            abort(400, 'Проверь список компаний')
        if filters is not None and (not isinstance(filters, dict)
                                    or any(not isinstance(value, str) for value in filters.values())):
            abort(400, 'Проверь фильтры')
        if count is not None and (type(count) is not int or not 1 <= count <= 1000 or filters is None):
            abort(400, 'Укажи размер партии от 1 до 1000')
        with db() as q:
            lock(q)
            user = q('SELECT id,role FROM users WHERE id=? AND active=1', (assignee,)).fetchone()
            if not user:
                abort(400, 'Выбери активного сотрудника')
            if user['role'] == 'member':
                policy, _ = employee_access(q, assignee)
                if not {'cold','tasks'}.issubset(policy['sections']) or 'cold.result' not in policy['actions']:
                    abort(400, 'У сотрудника нет доступа к обзвону и задачам')
            if filters is not None:
                rows = [row for row in list_companies(q, filters) if row['canCall']]
                if count is None and selection_key(rows) != value.get('selection'):
                    abort(409, 'Список изменился. Обнови фильтр и проверь выбор')
                if count is not None:
                    rows = [row for row in rows if not row['assignee']][:count]
                ids = [row['id'] for row in rows]
            ids = list(dict.fromkeys(ids))
            if not 1 <= len(ids) <= 1000:
                abort(400, 'Выбери от 1 до 1000 компаний')
            revision, data = workspace(q)
            bid = identifier()
            for cid in ids:
                row = require_company(q, cid)
                if row['status'] in ('promoted','removed','do_not_call') or (row['assignee'] and value.get('reassign') is not True):
                    abort(409, 'Часть компаний уже назначена или перенесена. Обнови список')
                if not as_company(row)['canCall']:
                    abort(409, 'Проверь ИНН и телефон каждой компании перед назначением')
                if row['assignee']:
                    require_action('cold.reassign')
                    if row['assignee'] == assignee:
                        abort(409, 'Компания уже назначена этому сотруднику')
                    finish_batch_items(q, data, cid, 'released')
                    for task in data['calls']:
                        if task.get('coldCompanyId') == cid and not task.get('done'):
                            task['assigneeId'] = assignee
                q('UPDATE cold_companies SET assignee=?,version=version+1 WHERE id=?', (assignee, cid))
                q("INSERT INTO cold_batch_items VALUES (?,?,'pending')", (bid,cid))
            task = new_task(g.user, assignee, day, hour, f'Холодный обзвон · {len(ids)} компаний', topic=topic, coldBatchId=bid)
            data['calls'].append(task)
            store_workspace(q, revision, data, validate)
            audit(q, g.user['login'], 'Назначена партия обзвона', bid)
        return jsonify(batchId=bid, count=len(ids), taskId=task['id'])

    @app.get('/api/cold/batches/<bid>')
    def cold_batch(bid):
        require_section('tasks')
        with db() as q:
            _, data = workspace(q)
            task = next((task for task in data['calls'] if task.get('coldBatchId') == bid), None)
            if not task or (task.get('assigneeId') != g.user['id'] and not action_allowed('cold.view_all')):
                abort(404, 'Поручение недоступно')
            rows = q("""SELECT c.*, i.state FROM cold_batch_items i JOIN cold_companies c ON c.id=i.company_id
                        WHERE i.batch_id=? ORDER BY CASE WHEN i.state='pending' THEN 0 ELSE 1 END,c.id""", (bid,)).fetchall()
        return jsonify(total=len(rows), done=sum(row['state'] == 'done' for row in rows),
                       released=sum(row['state'] == 'released' for row in rows),
                       blocked=sum(row['state'] == 'blocked' for row in rows),
                       companies=[as_company(row) | {'batchState': row['state']} for row in rows if can_see(row)])

    @app.post('/api/cold/company/<cid>/result')
    def cold_result(cid):
        require_action('cold.result')
        value = request.json
        status = value.get('status')
        if not isinstance(status, str) or status not in STATUS or status == 'new':
            abort(400, 'Укажи результат звонка')
        comment = short_text(value.get('comment', ''), 'Комментарий', 1000)
        day, hour = scheduled(value) if status == 'callback' else ('','')
        with db() as q:
            lock(q)
            row = require_company(q, cid)
            actor = g.user['id']
            if row['version'] != value.get('version') or row['status'] in ('promoted','do_not_call'):
                abort(409, 'Карточка изменилась. Открой результат звонка заново')
            if row['assignee'] and row['assignee'] != actor:
                abort(403, 'Результат записывает ответственный сотрудник')
            revision, data = workspace(q)
            for task in data['calls']:
                if task.get('coldCompanyId') == cid and not task.get('done'):
                    if status == 'do_not_call':
                        task['workStatus'] = 'cancelled'
                    else:
                        task['done'] = True
            if status == 'callback':
                if not as_company(row)['canCall']:
                    abort(409, 'Перед повторным звонком проверь ИНН компании')
                require_section('tasks')
                data['calls'].append(new_task(g.user, actor, day, hour, 'Повторный звонок · база обзвона',
                                             coldCompanyId=cid, reminder='0'))
            next_at = f'{day}T{hour}' if day else ''
            details = f"{STATUS[status]}" + (f' · {day} {hour} МСК' if day else '')
            q('INSERT INTO cold_notes VALUES (?,?,?,?)', (identifier(),cid,datetime.now(timezone.utc).isoformat(),
                f"{g.user['name']} · {details}" + ('\n'+comment if comment else '')))
            finish_batch_items(q, data, cid, 'done')
            q('UPDATE cold_companies SET status=?,assignee=?,next_at=?,version=version+1 WHERE id=?',
              (status, actor, next_at, cid))
            store_workspace(q, revision, data, validate)
            audit(q, g.user['login'], 'Результат обзвона', cid)
        return jsonify(status=status)

    @app.post('/api/cold/company/<cid>/promote')
    def cold_promote(cid):
        value = request.json
        create = value.get('createDeal') is True
        require_section('partners')
        if create:
            require_section('deals')
            require_action('cold.result')
            origin = short_text(value.get('origin',''), 'Откуда', 500, True)
            destination = short_text(value.get('destination',''), 'Куда', 500, True)
        else:
            require_action('cold.promote')
        with db() as q:
            lock(q)
            row = require_company(q, cid)
            revision, data = workspace(q)
            if row['status'] == 'promoted':
                abort(409, 'Компания уже переведена в работу')
            if create and g.user['role'] == 'member' and row['assignee'] != g.user['id']:
                abort(403, 'Создать первую сделку может ответственный сотрудник')
            company = json.loads(row['data'])
            if contact_keys(company) & duplicate_keys(q, data['partners'], cid) or any(p['id'] == cid for p in data['partners']):
                abort(409, 'В базе уже есть совпадающий контрагент')
            if row['assignee']:
                assignee = q('SELECT name FROM users WHERE id=? AND active=1', (row['assignee'],)).fetchone()
                if assignee:
                    company.update(workById=row['assignee'],workBy=assignee['name'],
                                   workAt=str(int(datetime.now(timezone.utc).timestamp())))
            if row['status'] == 'do_not_call':
                company['doNotCall'] = True
            for key in ('coldRegistry','coldRegistryInn','coldRegistryAt'):
                company.pop(key,None)
            data['partners'].append(company)
            old_deals = list(data['deals'])
            deal_id = None
            if create:
                deal_id = identifier()
                carrier = company.get('role') == 'Перевозчик'
                party = dict(carrierCompanyId=cid, carrierCompany=company['name']) if carrier else dict(partnerId=cid, partner=company['name'])
                deal = dict(id=deal_id, name=f'{origin} → {destination}', status='Новая',
                            loadingAddress=origin, unloadingAddress=destination, **party)
                data['deals'].extend(update_deals([deal], [], g.user, {g.user['id']}))
            finish_batch_items(q, data, cid, 'done')
            for task in data['calls']:
                if task.get('coldCompanyId') == cid and not task.get('done'):
                    if row['status'] == 'do_not_call':
                        task['workStatus'] = 'cancelled'
                    else:
                        task['done'] = True
            q("UPDATE cold_companies SET status='promoted',next_at='',version=version+1 WHERE id=?", (cid,))
            for entry in q('SELECT id,created,text FROM cold_notes WHERE company_id=? ORDER BY created,id', (cid,)).fetchall():
                data['notes'].insert(0, dict(id=entry['id'], partner=cid,date=entry['created'],text=entry['text']))
            q('DELETE FROM cold_notes WHERE company_id=?', (cid,))
            note(data, cid, f"{g.user['name']} · Компания переведена в работу")
            store_workspace(q, revision, data, validate)
            if create:
                track_deal_changes(q, old_deals, data['deals'], int(datetime.now(timezone.utc).timestamp()))
            audit(q, g.user['login'], 'Перевод компании в контрагенты', cid)
        return jsonify(partnerId=cid, dealId=deal_id)

    @app.post('/api/cold/move')
    def cold_move():
        require_action('cold.move')
        require_section('partners')
        ids = request.json.get('ids')
        if not isinstance(ids, list) or not 1 <= len(ids) <= 1000 or any(not isinstance(cid,str) for cid in ids):
            abort(400, 'Выбери от 1 до 1000 карточек')
        with db() as q:
            lock(q)
            revision, data = workspace(q)
            partners = {p['id']: p for p in data['partners']}
            linked = partner_links(q, data, ids)
            moved, skipped, details = [], [], []
            for cid in dict.fromkeys(ids):
                company = partners.get(cid)
                blockers = [record for record in linked[cid] if record['blocks']]
                reason = ('Карточка недоступна' if not company else
                          'Карточка в архиве' if company.get('archived') else
                          'Карточка помечена на удаление' if company.get('deletionRequested') else
                          'Есть связанные записи' if blockers else '')
                if reason:
                    skipped.append(cid)
                    details.append(dict(id=cid, name=company['name'] if company else '', reason=reason,
                        records=public_links(blockers), restricted=any(not row['visible'] for row in blockers)))
                    continue
                company = {key:value for key,value in company.items()
                           if key not in ('coldRegistry','coldRegistryInn','coldRegistryAt')}
                q("""INSERT INTO cold_companies VALUES (?,?,?,?,?,0)
                     ON CONFLICT(id) DO UPDATE SET data=excluded.data,assignee=excluded.assignee,
                     status=excluded.status,next_at='',version=cold_companies.version+1""",
                  (cid,encode(company),company.get('workById') or '',
                   'do_not_call' if company.get('doNotCall') else 'new',''))
                moved.append(cid)
            if moved:
                selected = set(moved)
                data['partners'] = [p for p in data['partners'] if p['id'] not in selected]
                for entry in data['notes']:
                    if entry.get('partner') in selected:
                        q('INSERT INTO cold_notes VALUES (?,?,?,?)',
                          (entry['id'],entry['partner'],entry['date'],entry['text']))
                data['notes'] = [entry for entry in data['notes'] if entry.get('partner') not in selected]
                store_workspace(q, revision, data, validate)
                audit(q, g.user['login'], 'Перенос карточек в базу обзвона', str(len(moved)))
        return jsonify(moved=moved, skipped=skipped, details=details)

    @app.delete('/api/cold/company/<cid>')
    def cold_remove(cid):
        require_action('cold.delete')
        with db() as q:
            lock(q)
            row = require_company(q, cid)
            if row['status'] == 'promoted' or row['version'] != request.json.get('version'):
                abort(409, 'Карточка изменилась')
            revision, data = workspace(q)
            q("UPDATE cold_companies SET status='removed',version=version+1 WHERE id=?", (cid,))
            finish_batch_items(q, data, cid, 'released')
            for task in data['calls']:
                if task.get('coldCompanyId') == cid and not task.get('done'):
                    task['workStatus'] = 'cancelled'
            store_workspace(q, revision, data, validate)
            audit(q, g.user['login'], 'Карточка исключена из обзвона', cid)
        return '', 204

    @app.post('/api/cold/import')
    def cold_import():
        require_action('cold.import')
        book = request.files.get('file')
        if not book:
            abort(400, 'Выбери файл Excel')
        try:
            rows = read_contacts(book.stream, allow_missing_name=True)
        except (ValueError, TypeError) as error:
            abort(400, str(error))
        commit = request.form.get('commit') == '1'
        added, errors, duplicates = [], [], []
        with db() as q:
            if commit:
                lock(q)
            _, data = workspace(q)
            keys = duplicate_keys(q, data['partners'])
            for index, row in enumerate(rows,1):
                name = row.get('Компания') or row.get('Название') or ''
                try:
                    c = company_input(dict(name=name, phone=row.get('Телефон',''), inn=row.get('ИНН',''),
                                           city=row.get('Город / район') or row.get('Город',''),
                                           contact=row.get('Контактное лицо',''),
                                           industry=row.get('Сфера деятельности') or row.get('Отрасль','')))
                except BadRequest as error:
                    errors.append(dict(row=index, name=name, reason=error.description))
                    continue
                key = contact_keys(c)
                if key & keys:
                    duplicates.append(dict(row=index, name=name))
                    continue
                keys.update(key)
                added.append(dict(row=index, name=name))
                if commit:
                    c['id'] = identifier()
                    q('INSERT INTO cold_companies VALUES (?,?,?,?,?,0)', (c['id'],encode(c),'','new',''))
            if commit:
                audit(q, g.user['login'], 'Импорт базы обзвона', str(len(added)))
        return jsonify(addedCount=len(added), errorCount=len(errors), duplicateCount=len(duplicates),
                       errors=errors[:20], duplicates=duplicates[:20])

    @app.get('/api/cold/export')
    def cold_export():
        require_action('cold.export')
        with db() as q:
            rows = list_companies(q, request.args)
        out = io.StringIO()
        writer = csv.writer(out, delimiter=';')
        writer.writerow(['Компания','Телефон','ИНН','Город','Сфера деятельности','Контактное лицо','Статус'])
        for row in rows:
            values = [row['name'],row['phone'],row['inn'],row['city'],row['industry'],row['contact'],STATUS[row['status']]]
            writer.writerow(["'"+value if str(value).lstrip().startswith(('=','+','-','@')) else value for value in values])
        return Response('\ufeff'+out.getvalue(), mimetype='text/csv',
                        headers={'Content-Disposition': 'attachment; filename=cold-calls.csv'})
