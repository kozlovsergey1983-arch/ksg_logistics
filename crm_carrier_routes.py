"""Directional carrier directory backed by existing partner cards."""
import json
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

from flask import abort, g, jsonify, request
from itsdangerous import BadData, URLSafeTimedSerializer

from crm_access import require_action, require_section
from crm_cold_calls import new_task
from crm_workspace import MOSCOW

CARRIER_ROUTE_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS carrier_routes (
        id TEXT PRIMARY KEY, partner_id TEXT NOT NULL, origin_key TEXT NOT NULL,
        destination_key TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL,
        UNIQUE(partner_id,origin_key,destination_key)
    )""",
    """CREATE TABLE IF NOT EXISTS carrier_route_rates (
        id TEXT PRIMARY KEY, route_id TEXT NOT NULL REFERENCES carrier_routes(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, created TEXT NOT NULL, actor TEXT NOT NULL, data TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS carrier_route_calls (
        id TEXT PRIMARY KEY, route_id TEXT NOT NULL REFERENCES carrier_routes(id) ON DELETE CASCADE,
        partner_id TEXT NOT NULL, created TEXT NOT NULL, actor TEXT NOT NULL, data TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS carrier_calls_route ON carrier_route_calls(route_id,created)",
    "CREATE INDEX IF NOT EXISTS carrier_calls_partner ON carrier_route_calls(partner_id,created)",
    "CREATE INDEX IF NOT EXISTS carrier_rates_route ON carrier_route_rates(route_id,revision)",
]
STARTER_ROUTES = [('Москва', city) for city in ('Екатеринбург','Казань','Санкт-Петербург','Краснодар','Нижний Новгород')]
BODIES = ('Тент','Изотерм','Рефрижератор')
RATE_KINDS = ('preliminary','confirmed')
CALL_RESULTS = ('reached','no_answer','callback','declined')
CARRIER_STAGES = ('candidate','contact_confirmed','documents_checked','proven')


def legal_carriers(q):
    state = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
    return {p['id']:p for p in state['partners'] if p.get('role') in ('Перевозчик','Оба')
            and not p.get('archived') and not p.get('deletionRequested')}


def location_key(value):
    return ' '.join(value.casefold().replace('ё','е').split())


def read_route(q, rid, carriers):
    row = q('SELECT * FROM carrier_routes WHERE id=?',(rid,)).fetchone()
    if not row or row['partner_id'] not in carriers:
        abort(404,'Направление недоступно')
    return row


def route_record(row, carriers, today):
    data = json.loads(row['data'])
    partner = carriers[row['partner_id']]
    return {**data, 'id':row['id'], 'revision':row['revision'], 'partnerId':row['partner_id'],
            'company':{key:partner.get(key,'') for key in ('name','inn','contact','phone')},
            'needsReview':bool(data['reviewOn'] and data['reviewOn']<=today)}


def text(value, label, limit=250, required=False):
    if not isinstance(value,str) or len(value.strip())>limit or (required and not value.strip()):
        abort(400,f'Проверь поле «{label}»')
    return value.strip()


def date_value(value, label):
    value = text(value,label,10)
    if value:
        try:
            if date.fromisoformat(value).isoformat()!=value:
                raise ValueError
        except ValueError:
            abort(400,f'Проверь дату «{label}»')
    return value


def decimal_value(value, label, limit):
    value = text(value,label,20)
    if not value:
        return ''
    try:
        number = Decimal(value.replace(',','.'))
        if not number.is_finite() or not 0 < number <= limit or number.quantize(Decimal('.01')) != number:
            raise InvalidOperation
        return format(number.quantize(Decimal('.01')),'f')
    except InvalidOperation:
        abort(400,f'Проверь число «{label}»')


def parse_route(payload):
    data = {}
    for key,label in [('origin','Откуда'),('destination','Куда')]:
        data[key] = ' '.join(text(payload.get(key,''),label,150,True).split())
    if location_key(data['origin']) == location_key(data['destination']):
        abort(400,'Укажи разные пункты отправления и назначения')
    for key,label in [('availableFrom','Свободен с'),('availableUntil','Свободен по'),
                      ('checkedOn','Дата актуализации'),('reviewOn','Напомнить')]:
        data[key] = date_value(payload.get(key,''),label)
    if bool(data['availableFrom']) != bool(data['availableUntil']) or (
            data['availableUntil'] and data['availableUntil'] < data['availableFrom']):
        abort(400,'Укажи корректный период доступности транспорта')
    data['body'] = text(payload.get('body',''),'Кузов',30,True)
    data['fleet'] = text(payload.get('fleet',''),'Транспорт',30)
    data['reliability'] = text(payload.get('reliability',''),'Надёжность',30)
    if (data['body'] not in BODIES or data['fleet'] not in ('','own','hired','mixed')
            or data['reliability'] not in ('','new','verified','attention')):
        abort(400,'Проверь тип кузова, транспорт и надёжность')
    for key,label,limit in [('vehicles','Машин в парке',100000),('freeVehicles','Свободных машин',100000),
                            ('paymentDays','Отсрочка',365)]:
        value = text(payload.get(key,''),label,6)
        if value and (not value.isascii() or not value.isdigit() or int(value)>limit):
            abort(400,f'Проверь число «{label}»')
        data[key] = int(value) if value else None
    if data['freeVehicles'] is not None and not data['availableFrom']:
        abort(400,'Укажи даты, на которые известны свободные машины')
    if data['vehicles'] is not None and data['freeVehicles'] is not None and data['freeVehicles'] > data['vehicles']:
        abort(400,'Свободных машин больше, чем в парке')
    data['capacity'] = decimal_value(payload.get('capacity',''),'Грузоподъёмность',1000)
    data['payment'] = text(payload.get('payment',''),'Условия оплаты')
    data['cooperation'] = text(payload.get('cooperation',''),'История сотрудничества',4000)
    amount = decimal_value(payload.get('rate',''),'Ставка',1000000000)
    quote = None
    if amount:
        kind = payload.get('rateKind')
        vat = payload.get('vat')
        if kind not in RATE_KINDS or vat not in ('included','excluded','unknown'):
            abort(400,'Укажи тип ставки и условие по НДС')
        quote = dict(amount=amount,kind=kind,vat=vat,payment=data['payment'],paymentDays=data['paymentDays'])
    return data, quote


def comparable_rates(routes, kind, vat, payment, payment_days, today):
    """Compare fresh quotes for one direction, body type, payload and payment terms."""
    profiles = {(location_key(r['origin']), location_key(r['destination']),
                 r['body'], r['capacity']) for r in routes}
    if len(profiles) != 1 or not next(iter(profiles))[3] or kind not in RATE_KINDS:
        return None
    cutoff = (date.fromisoformat(today) - timedelta(days=30)).isoformat()
    amounts = []
    for route in routes:
        quote = route['rates'].get(kind)
        if (quote and cutoff <= quote.get('quotedOn', '') <= today
                and quote['vat'] == vat and quote['paymentDays'] == payment_days
                and location_key(quote['payment']) == payment):
            amounts.append(Decimal(quote['amount']))
    if not amounts:
        return None
    return dict(count=len(amounts), minimum=str(min(amounts)), maximum=str(max(amounts)),
                average=str((sum(amounts) / len(amounts)).quantize(Decimal('.01'))))


def matching_carrier(partners, inn):
    matches = [partner for partner in partners
               if re.sub(r'\s+', '', str(partner.get('inn') or '')) == inn]
    if len(matches) > 1:
        abort(409,'В базе есть несколько карточек с этим ИНН. Проверь их в контрагентах')
    if not matches:
        return None
    partner = matches[0]
    if partner.get('archived') or partner.get('deletionRequested'):
        abort(409,'Карточка с этим ИНН в архиве или помечена на удаление')
    if partner.get('role') not in ('Перевозчик','Оба'):
        abort(409,'ИНН уже есть в базе. Укажи тип «Оба» в существующей карточке контрагента')
    return partner


def valid_carrier_inn(inn):
    if not re.fullmatch(r'[0-9]{10}|[0-9]{12}', inn):
        return False
    digits = list(map(int, inn))
    checks = [(9,[2,4,10,3,5,9,4,6,8])] if len(digits)==10 else [
        (10,[7,2,4,10,3,5,9,4,6,8]), (11,[3,7,2,4,10,3,5,9,4,6,8])]
    return all(sum(n*w for n,w in zip(digits,weights)) % 11 % 10 == digits[index]
               for index,weights in checks)


def register_carrier_routes(app, db, audit, validate, lookup_company):
    lookup_token = URLSafeTimedSerializer(app.secret_key, salt='carrier-inn-v1')

    @app.post('/api/carrier-routes/lookup')
    def lookup_carrier():
        require_section('partners')
        require_action('partners.carriers_edit')
        inn = re.sub(r'\s+', '', text((request.get_json() or {}).get('inn',''),'ИНН',24,True))
        if not valid_carrier_inn(inn):
            abort(400,'Введи корректный ИНН из 10 или 12 цифр')
        with db() as q:
            state = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
            partner = matching_carrier(state['partners'],inn)
        company = next((row for row in lookup_company(inn) if row['inn']==inn),None)
        if not company:
            abort(404,'Компания с этим ИНН не найдена в DaData')
        checked = datetime.now(timezone.utc).isoformat()
        token = lookup_token.dumps(dict(user=g.user['id'], company=company, checked=checked))
        return jsonify(company=company, partnerId=partner['id'] if partner else '', token=token)


    @app.get('/api/carrier-routes')
    def list_carrier_routes():
        require_section('partners')
        today = datetime.now(MOSCOW).date().isoformat()
        origin = location_key(request.args.get('origin',''))
        destination = location_key(request.args.get('destination',''))
        search = location_key(request.args.get('q',''))
        available = date_value(request.args.get('available',''),'Доступен на')
        body = request.args.get('body','')
        rate_kind = request.args.get('rateKind','')
        capacity = decimal_value(request.args.get('capacity',''),'Тоннаж',1000)
        vat = request.args.get('compareVat','')
        payment = location_key(request.args.get('comparePayment',''))
        payment_days = request.args.get('compareDays',type=int)
        reminders = request.args.get('due') == '1'
        with db() as q:
            carriers = legal_carriers(q)
            rows = q('SELECT * FROM carrier_routes ORDER BY origin_key,destination_key,id').fetchall()
        result = []
        for row in rows:
            if row['partner_id'] not in carriers:
                continue
            if (origin and origin not in row['origin_key']) or (destination and destination not in row['destination_key']):
                continue
            record = route_record(row,carriers,today)
            if capacity and (not record['capacity'] or Decimal(record['capacity'])<Decimal(capacity)):
                continue
            if body and record['body']!=body or reminders and not record['needsReview']:
                continue
            if available and not (record['availableFrom']<=available<=record['availableUntil']
                                  and (record['freeVehicles'] or 0)>0):
                continue
            if rate_kind and rate_kind not in record['rates']:
                continue
            if search and search not in location_key(' '.join(str(v or '') for v in record['company'].values())):
                continue
            result.append(record)
        if rate_kind in RATE_KINDS:
            result.sort(key=lambda row: (Decimal(row['rates'][rate_kind]['amount']),row['company']['name'].casefold()))
        targets = []
        for start,end in STARTER_ROUTES:
            count = len({row['partner_id'] for row in rows
                        if row['partner_id'] in carriers and row['origin_key']==location_key(start)
                        and row['destination_key']==location_key(end)
                        and json.loads(row['data']).get('reliability')=='verified'
                        and carriers[row['partner_id']].get('phone')})
            targets.append(dict(origin=start,destination=end,verified=count,target=20))
        page = max(1,min(request.args.get('page',1,type=int),max(1,(len(result)+39)//40)))
        analytics = (comparable_rates(result, rate_kind, vat, payment, payment_days, today)
                     if origin and destination and vat in ('included','excluded') and payment
                     and payment_days is not None and 0 <= payment_days <= 365 else None)
        return jsonify(routes=result[(page-1)*40:page*40],total=len(result),page=page,
                       targets=targets,analytics=analytics)

    @app.get('/api/carrier-routes/partners')
    def list_route_partners():
        require_section('partners')
        require_action('partners.carriers_edit')
        with db() as q:
            carriers = legal_carriers(q)
        return jsonify(partners=[dict(id=pid,name=p['name'],inn=p.get('inn','')) for pid,p in
                                 sorted(carriers.items(), key=lambda item:item[1]['name'].casefold())])

    @app.get('/api/carrier-routes/<rid>')
    def get_carrier_route(rid):
        require_section('partners')
        with db() as q:
            carriers = legal_carriers(q)
            row = read_route(q,rid,carriers)
            rates = q('SELECT created,actor,data FROM carrier_route_rates WHERE route_id=? ORDER BY revision DESC',
                      (rid,)).fetchall()
            calls = q('SELECT created,actor,data FROM carrier_route_calls WHERE route_id=? '
                      'ORDER BY created DESC,id DESC LIMIT 50', (rid,)).fetchall()
            stage = 'candidate'
            for entry in q('SELECT data FROM carrier_route_calls WHERE partner_id=? ORDER BY created DESC,id DESC',
                           (row['partner_id'],)):
                recorded = json.loads(entry['data']).get('stage')
                if recorded:
                    stage = recorded
                    break
        return jsonify(route=route_record(row,carriers,datetime.now(MOSCOW).date().isoformat()),
                       history=[dict(created=r['created'],actor=r['actor'],**json.loads(r['data'])) for r in rates],
                       calls=[dict(created=r['created'],actor=r['actor'],**json.loads(r['data'])) for r in calls],
                       stage=stage)

    @app.post('/api/carrier-routes/<rid>/calls')
    def save_carrier_call(rid):
        require_section('partners')
        require_action('partners.carriers_call')
        payload = request.json
        if not isinstance(payload, dict):
            abort(400,'Проверь данные звонка')
        call_id = text(payload.get('id',''),'Идентификатор',36,True)
        if not re.fullmatch(r'[a-f0-9]{32}', call_id):
            abort(400,'Проверь идентификатор звонка')
        result = payload.get('result')
        stage = payload.get('stage','')
        if result not in CALL_RESULTS or (stage and stage not in CARRIER_STAGES):
            abort(400,'Проверь результат и статус перевозчика')
        today = datetime.now(MOSCOW).date().isoformat()
        next_on = date_value(payload.get('nextOn',''),'Следующий контакт')
        if (result == 'callback' and not next_on) or (next_on and next_on < today):
            abort(400,'Укажи дату следующего контакта не раньше сегодняшнего дня')
        next_time = text(payload.get('nextTime',''),'Время звонка',5) or '10:00'
        if not re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]',next_time):
            abort(400,'Укажи время звонка')
        if next_on:
            require_section('tasks')
        entry = dict(result=result, stage=stage, nextOn=next_on, nextTime=next_time if next_on else '',
                     source=text(payload.get('source',''),'Источник'),
                     frequency=text(payload.get('frequency',''),'Частота рейсов'),
                     leadTime=text(payload.get('leadTime',''),'Срок согласования'),
                     notes=text(payload.get('notes',''),'Договорённости',4000))
        with db() as q:
            carriers = legal_carriers(q)
            row = read_route(q,rid,carriers)
            partner_id = row['partner_id']
            created = datetime.now(timezone.utc).isoformat()
            inserted = q('INSERT INTO carrier_route_calls VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
                         (call_id,rid,partner_id,created,g.user['name'],json.dumps(entry,ensure_ascii=False)))
            if not inserted.rowcount:
                if q('SELECT id FROM carrier_route_calls WHERE id=? AND route_id=?',(call_id,rid)).fetchone():
                    return jsonify(id=call_id)
                abort(409,'Не удалось сохранить звонок. Открой форму заново')
            if next_on:
                workspace = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
                state = json.loads(workspace['data'])
                partner = carriers[partner_id]
                route = json.loads(row['data'])
                task = new_task(g.user,g.user['id'],next_on,next_time,
                                f"Перезвонить перевозчику {partner['name']}"[:200],
                                partnerId=partner_id, phone=partner.get('phone',''), reminder='0',
                                topic=f"{route['origin']} → {route['destination']}"[:250])
                task['taskType'] = 'Звонок'
                state['calls'].append(task)
                if not q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                         (json.dumps(state,ensure_ascii=False),workspace['revision'])).rowcount:
                    abort(409,'Общая база изменилась. Повтори сохранение')
            audit(q,g.user['login'],'Результат звонка перевозчику',rid)
        return jsonify(id=call_id)

    @app.post('/api/carrier-routes')
    @app.put('/api/carrier-routes/<rid>')
    def save_carrier_route(rid=None):
        require_section('partners')
        require_action('partners.carriers_edit')
        payload = request.json
        token = text(payload.get('companyToken',''),'Проверка по ИНН',8000)
        partner = text(payload.get('partnerId',''),'Перевозчик',100,not token)
        verified = None
        if token:
            try:
                verified = lookup_token.loads(token,max_age=1800)
            except BadData:
                abort(400,'Срок проверки истёк или данные изменились. Проверь ИНН ещё раз')
            if rid or verified['user'] != g.user['id']:
                abort(400,'Проверь ИНН повторно в форме нового направления')
        data, quote = parse_route(payload)
        keys = (location_key(data['origin']),location_key(data['destination']))
        with db() as q:
            carriers = legal_carriers(q)
            if verified:
                workspace = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
                state = json.loads(workspace['data'])
                company = verified['company']
                target = matching_carrier(state['partners'],company['inn'])
                if partner and (not target or target['id'] != partner):
                    abort(409,'Выбранная карточка изменилась. Проверь ИНН ещё раз')
                if not target:
                    target = dict(id=uuid.uuid4().hex,role='Перевозчик',name=company['name'],inn=company['inn'])
                    state['partners'].append(target)
                    audit(q,g.user['login'],'Добавил перевозчика по ИНН',target['id'])
                for field in ('kpp','ogrn','address'):
                    if company[field] and not target.get(field):
                        target[field] = company[field]
                if company['registryStatus'] and verified['checked'] >= (target.get('registryCheckedAt') or ''):
                    target.update(registryStatus=company['registryStatus'],registryCheckedAt=verified['checked'])
                validate(state)
                if not q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                         (json.dumps(state,ensure_ascii=False),workspace['revision'])).rowcount:
                    abort(409,'Общая база изменилась. Повтори сохранение')
                partner = target['id']
            elif partner not in carriers:
                abort(400,'Выбери действующую карточку перевозчика')
            expected = 0
            previous = {}
            if rid:
                old = read_route(q,rid,carriers)
                expected = payload.get('revision')
                if type(expected) is not int or old['revision']!=expected:
                    abort(409,'Направление изменилось. Открой его заново')
                if partner!=old['partner_id']:
                    abort(400,'У сохранённого направления перевозчик фиксирован')
                previous = json.loads(old['data'])
                if keys!=(old['origin_key'],old['destination_key']):
                    abort(400,'Для другой пары городов создай отдельное направление')
            data['rates'] = dict(previous.get('rates',{}))
            if quote:
                quote['quotedOn'] = datetime.now(MOSCOW).date().isoformat()
                if data['rates'].get(quote['kind']) == quote:
                    quote = None
            if quote:
                data['rates'][quote['kind']] = quote
            encoded = json.dumps(data,ensure_ascii=False)
            if rid:
                result = q('UPDATE carrier_routes SET data=?,revision=revision+1 WHERE id=? AND revision=?',
                           (encoded,rid,expected))
            else:
                rid = uuid.uuid4().hex
                result = q('''INSERT INTO carrier_routes VALUES (?,?,?,?,1,?)
                              ON CONFLICT(partner_id,origin_key,destination_key) DO NOTHING''',
                           (rid,partner,*keys,encoded))
            if not result.rowcount:
                abort(409,'Направление уже есть или было изменено другим сотрудником')
            if quote:
                q('INSERT INTO carrier_route_rates VALUES (?,?,?,?,?,?)',
                  (uuid.uuid4().hex,rid,expected+1,datetime.now(timezone.utc).isoformat(),
                   g.user['name'],json.dumps(quote,ensure_ascii=False)))
            audit(q,g.user['login'],'Направление перевозчика',rid)
        return jsonify(id=rid,revision=expected+1)
