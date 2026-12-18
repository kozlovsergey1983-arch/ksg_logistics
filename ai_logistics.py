"""Manual freight analyses and traceable market observations."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_DOWN, ROUND_HALF_UP
import json
import re
import uuid
from urllib.error import HTTPError
from urllib.parse import urlsplit
from xml.etree.ElementTree import ParseError

import logistics_web

from flask import abort, g, jsonify, request, session

BODIES = ('Тент', 'Изотерм', 'Рефрижератор', 'Открытый', 'Контейнер', 'Другой')
KINDS = ('published', 'offer', 'completed')
VAT_MODES = ('none', 'included', 'excluded')
PAYMENT_MODES = ('prepaid', 'on_delivery', 'deferred')
MONEY = Decimal('0.01')
MSK = timezone(timedelta(hours=3))
from crm_access import action_allowed, require_section

AI_SCHEMA = [
    'CREATE TABLE IF NOT EXISTS logistics_search_locks (fingerprint TEXT PRIMARY KEY, attempt TEXT NOT NULL, started BIGINT NOT NULL)',
    '''CREATE TABLE IF NOT EXISTS logistics_search_history (
        id TEXT PRIMARY KEY, route TEXT NOT NULL, fingerprint TEXT NOT NULL,
        started BIGINT NOT NULL, terms TEXT NOT NULL, result TEXT, error TEXT)''',
    """CREATE TABLE IF NOT EXISTS logistics_search_briefs (
        search_id TEXT NOT NULL REFERENCES logistics_search_history(id),
        actor TEXT NOT NULL REFERENCES users(id), conditions TEXT NOT NULL,
        market TEXT NOT NULL, PRIMARY KEY (search_id, actor, conditions))""",
    'CREATE INDEX IF NOT EXISTS logistics_search_history_route ON logistics_search_history(route, started)',

    'CREATE TABLE IF NOT EXISTS logistics_web_days (day TEXT PRIMARY KEY, requests INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS logistics_web_trials (id INTEGER PRIMARY KEY, created TEXT NOT NULL)',
    """CREATE TABLE IF NOT EXISTS logistics_analyses (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL REFERENCES users(id),
        created TEXT NOT NULL, payload TEXT NOT NULL, calculation TEXT NOT NULL,
        deal_id TEXT UNIQUE
    )""",
    'CREATE INDEX IF NOT EXISTS logistics_analyses_actor_time ON logistics_analyses(actor,created,id)',
    """CREATE TABLE IF NOT EXISTS logistics_observations (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL REFERENCES users(id),
        lane TEXT NOT NULL, body TEXT NOT NULL, tonnage TEXT NOT NULL,
        vat_mode TEXT NOT NULL, vat_rate TEXT NOT NULL,
        payment_mode TEXT NOT NULL, payment_days INTEGER NOT NULL,
        kind TEXT NOT NULL, origin TEXT NOT NULL, reference TEXT NOT NULL,
        observation_date TEXT NOT NULL, amount_minor BIGINT NOT NULL,
        UNIQUE(actor,kind,origin,reference)
    )""",
    """CREATE INDEX IF NOT EXISTS logistics_observations_match ON logistics_observations
        (actor,lane,body,tonnage,vat_mode,vat_rate,payment_mode,payment_days,observation_date)""",
]


def today():
    return datetime.now(MSK).date()


def text(data, key, label, limit=200, required=True):
    value = data.get(key, '')
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        abort(400, f'Проверь поле «{label}»')
    return ' '.join(value.split())


def choice(data, key, allowed):
    value = data.get(key)
    if value not in allowed:
        abort(400, f'Недопустимое значение поля {key}')
    return value


def number(data, key, label, maximum=1000000000, minimum=0):
    raw = data.get(key, '0')
    if isinstance(raw, bool) or not isinstance(raw, (str, int, float)):
        abort(400, f'Проверь поле «{label}»')
    raw = str(raw).replace(',', '.')
    if not re.fullmatch(r'\d{1,10}(?:\.\d{1,2})?', raw):
        abort(400, f'Проверь поле «{label}»')
    try:
        value = Decimal(raw)
    except InvalidOperation:
        abort(400, f'Проверь поле «{label}»')
    if not minimum <= value <= maximum:
        abort(400, f'Проверь поле «{label}»')
    return value.quantize(MONEY)


def date_field(data, key, label):
    try:
        return date.fromisoformat(text(data, key, label, 10)).isoformat()
    except ValueError:
        abort(400, f'Проверь поле «{label}»')


def vat_terms(data, prefix):
    mode = choice(data, prefix + 'VatMode', VAT_MODES)
    rate = number(data, prefix + 'VatRate', 'Ставка НДС, %', 100)
    if mode == 'none':
        rate = Decimal('0.00')
    elif rate == 0:
        abort(400, 'Для суммы с НДС укажи процент')
    return mode, str(rate)


def route_terms(data):
    carrier_vat, carrier_rate = vat_terms(data, 'carrier')
    payment_mode = choice(data, 'paymentMode', PAYMENT_MODES)
    days = number(data, 'paymentDays', 'Отсрочка перевозчику', 365)
    if payment_mode == 'deferred' and (days < 1 or days != int(days)):
        abort(400, 'Укажи отсрочку целым числом дней')
    return {
        'from': text(data, 'from', 'Откуда'), 'to': text(data, 'to', 'Куда'),
        'weight': str(number(data, 'weight', 'Тоннаж', 200, Decimal('0.01'))),
        'body': choice(data, 'body', BODIES),
        'loadingDate': date_field(data, 'loadingDate', 'Дата загрузки'),
        'carrierVatMode': carrier_vat, 'carrierVatRate': carrier_rate,
        'paymentMode': payment_mode, 'paymentDays': int(days) if payment_mode == 'deferred' else 0,
    }


def entered(data):
    customer_vat, customer_rate = vat_terms(data, 'client')
    return {
        **route_terms(data),
        'client': str(number(data, 'client', 'Ставка заказчика', minimum=Decimal('0.01'))),
        'carrier': str(number(data, 'carrier', 'Ставка перевозчика', minimum=Decimal('0.01'))),
        'extras': str(number(data, 'extras', 'Дополнительные расходы')),
        'clientVatMode': customer_vat, 'clientVatRate': customer_rate,
        'payment': text(data, 'payment', 'Условия оплаты', 500, required=False),
    }


def rounded(value):
    return value.quantize(MONEY, rounding=ROUND_HALF_UP)


def gross(amount, mode, rate):
    return rounded(amount * (1 + Decimal(rate) / 100)) if mode == 'excluded' else amount


def calculate(data):
    revenue = Decimal(data['client'])
    if data['clientVatMode'] == 'included':
        revenue = rounded(revenue / (1 + Decimal(data['clientVatRate']) / 100))
    carrier = gross(Decimal(data['carrier']), data['carrierVatMode'], data['carrierVatRate'])
    extras = Decimal(data['extras'])
    margin = revenue - carrier
    base = margin - extras
    ordinary = rounded(max(Decimal(0), base) * Decimal('0.20'))
    minimum = rounded(revenue * Decimal('0.03'))
    tax = max(ordinary, minimum)
    return {key: str(value) for key, value in {
        'revenue': revenue, 'carrierCost': carrier, 'extras': extras, 'margin': margin,
        'beforeTax': base, 'tax20': ordinary, 'minimumTax': minimum, 'tax': tax,
        'profit': base - tax, 'marginPercent': rounded(margin / revenue * 100) if revenue else '0.00',
    }.items()}


def carrier_budget(payload, route):
    if payload.get('client') in (None, ''):
        return None
    mode, rate = vat_terms(payload, 'client')
    result = calculate({**route, 'client': str(number(payload, 'client', 'Ставка заказчика')),
                        'clientVatMode': mode, 'clientVatRate': rate, 'carrier': '0',
                        'extras': str(number(payload, 'extras', 'Дополнительные расходы'))})
    base = Decimal(result['beforeTax'])
    minimum_tax = Decimal(result['minimumTax'])
    target = rounded(Decimal(result['revenue']) * Decimal('0.10'))
    required = max(target + minimum_tax, target / Decimal('0.80'))
    return {
        'ceiling': str(max(Decimal(0), base - minimum_tax)),
        'target': str(max(Decimal(0), base - required).quantize(MONEY, rounding=ROUND_DOWN)),
    }


def checked_tariffs(data):
    tariffs = logistics_web.provider_tariffs(data)
    if logistics_web.matches_pilot_route(data):
        known_urls = {row['url'] for row in tariffs}
        tariffs.extend(row for row in logistics_web.public_tariffs() if row['url'] not in known_urls)
    return sorted(tariffs, key=lambda row: row['amount'])


def distinct_tariffs(*groups):
    by_source = {}
    for group in groups:
        for row in group:
            source = urlsplit(row['url']).hostname.removeprefix('www.')
            by_source.setdefault(source, row)
    return sorted(by_source.values(), key=lambda row: row['amount'])


def lane(data):
    return json.dumps([' '.join((data.get(key) or '').split()).casefold() for key in ('from', 'to')],
                      ensure_ascii=False)


def read_analysis(q, identifier):
    row = q('SELECT * FROM logistics_analyses WHERE id=? AND actor=?',
            (identifier, g.user['id'])).fetchone()
    if not row:
        abort(404, 'Анализ не найден')
    return {'id': row['id'], 'created': row['created'], 'dealId': row['deal_id'],
            'data': json.loads(row['payload']), 'result': json.loads(row['calculation'])}


def market(q, data):
    cutoff = (today() - timedelta(days=30)).isoformat()
    rows = q("""SELECT kind,origin,reference,observation_date,amount_minor
        FROM logistics_observations WHERE actor=? AND lane=? AND body=? AND tonnage=?
        AND vat_mode=? AND vat_rate=? AND payment_mode=? AND payment_days=? AND observation_date>=?
        ORDER BY observation_date DESC,id DESC""",
             (g.user['id'], lane(data), data['body'], data['weight'], data['carrierVatMode'],
              data['carrierVatRate'], data['paymentMode'], data['paymentDays'], cutoff)).fetchall()
    result = {}
    for kind in KINDS:
        matches = [dict(row) for row in rows if row['kind'] == kind]
        origins = {row['origin'] for row in matches}
        amounts = sorted(row['amount_minor'] for row in matches)
        count = len(amounts)
        enough = count >= 3 and len(origins) >= 2
        # Central 50% using the nearest rank, computed only within each price category.
        band = [amounts[(count - 1) // 4], amounts[(3 * count - 1) // 4]] if enough else []
        result[kind] = {'observations': matches[:20], 'count': count, 'sources': len(origins),
                        'latest': matches[0]['observation_date'] if count else None,
                        'rangeMinor': band, 'confidence': 'предварительная' if enough else 'недостаточно данных'}
    return result


def crm_offers(q, data):
    # Legacy truck listings have no verified payment terms or exact VAT rate.
    # Return only listings explicitly priced without VAT and keep them outside the market band.
    if data['carrierVatMode'] != 'none':
        return []
    row = q('SELECT data FROM workspace WHERE id=1').fetchone()
    offers = []
    for item in json.loads(row['data'])['items']:
        if (item.get('kind') != 'truck' or item.get('body') != data['body']
                or item.get('vat') != 'Без НДС' or item.get('deletionRequested')
                or item.get('date') != data['loadingDate']
                or lane(item) != lane(data)):
            continue
        try:
            weight = Decimal(str(item.get('weight')))
            rate = Decimal(str(item.get('rate')))
            if not weight.is_finite() or not rate.is_finite():
                continue
            if weight < Decimal(data['weight']) or not 0 < rate <= 1000000000:
                continue
        except InvalidOperation:
            continue
        offers.append({'amount_minor': int(rounded(rate) * 100), 'date': item['date'],
                       'name': item.get('name') or 'Машина из CRM', 'capacity': str(weight)})
    return sorted(offers, key=lambda offer: offer['amount_minor'])[:10]


def save_observation(q, data, payload):
    kind = choice(payload, 'kind', KINDS)
    origin = text(payload, 'origin', 'Первоисточник').casefold()
    reference = text(payload, 'reference', 'Номер или ссылка на запись', 400)
    observed = date_field(payload, 'date', 'Дата ставки')
    if observed > today().isoformat():
        abort(400, 'Дата наблюдения не может быть в будущем')
    amount = number(payload, 'amount', 'Ставка', minimum=Decimal('0.01'))
    if not q("""INSERT INTO logistics_observations
                (id,actor,lane,body,tonnage,vat_mode,vat_rate,payment_mode,payment_days,
                 kind,origin,reference,observation_date,amount_minor)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(actor,kind,origin,reference) DO NOTHING""",
             (str(uuid.uuid4()), g.user['id'], lane(data), data['body'], data['weight'],
              data['carrierVatMode'], data['carrierVatRate'], data['paymentMode'], data['paymentDays'],
              kind, origin, reference, observed, int(amount * 100))).rowcount:
        abort(409, 'Эта запись первоисточника уже добавлена')


def register_ai_logistics(app, db, audit):
    @app.before_request
    def ai_access():
        if not request.path.startswith('/api/ai-logistics/'):
            return
        if not app.config['AI_LOGISTICS_ENABLED']:
            abort(404)
        if session.get('mobile_member'):
            abort(403)

    @app.get('/api/ai-logistics/history')
    def ai_history():
        with db() as q:
            rows = q("""SELECT id,created,payload,calculation,deal_id FROM logistics_analyses
                WHERE actor=? ORDER BY created DESC,id DESC LIMIT 50""", (g.user['id'],)).fetchall()
        return jsonify(history=[{'id': r['id'], 'created': r['created'], 'dealId': r['deal_id'],
                                 'data': json.loads(r['payload']), 'result': json.loads(r['calculation'])}
                                for r in rows])

    @app.post('/api/ai-logistics/analysis')
    def ai_save():
        data = entered(request.json)
        result = calculate(data)
        identifier = str(uuid.uuid4())
        with db() as q:
            q('INSERT INTO logistics_analyses VALUES (?,?,?,?,?,NULL)',
              (identifier, g.user['id'], datetime.now(MSK).isoformat(),
               json.dumps(data, ensure_ascii=False), json.dumps(result)))
            analysis = read_analysis(q, identifier)
            rates = market(q, data)
        return jsonify(analysis=analysis, market=rates), 201

    @app.get('/api/ai-logistics/analysis/<identifier>')
    def ai_read(identifier):
        with db() as q:
            analysis = read_analysis(q, identifier)
            return jsonify(analysis=analysis, market=market(q, analysis['data']))

    @app.post('/api/ai-logistics/suggest')
    def ai_suggest():
        data = route_terms(request.json)
        with db() as q:
            return jsonify(market=market(q, data), crm=crm_offers(q, data))

    @app.post('/api/ai-logistics/public-tariffs')
    def ai_public_tariffs():
        data = route_terms(request.json)
        budget = carrier_budget(request.json, data)
        tariffs = checked_tariffs(data)
        with db() as q:
            return jsonify(tariffs=tariffs, links=[], carrierBudget=budget, briefMarket=market(q, data))

    def paid_remaining(q):
        row = q('SELECT requests FROM logistics_web_days WHERE day=?', (today().isoformat(),)).fetchone()
        return 100 - row['requests'] if row else 100

    @app.get('/api/ai-logistics/web-search/quota')
    def ai_web_quota():
        if app.config['APP_ENV'] != 'production' or not action_allowed('calculation.paid_search'):
            abort(403)
        with db() as q:
            return jsonify(remaining=paid_remaining(q))

    def brief_conditions(data):
        return json.dumps([data[key] for key in ('carrierVatMode', 'carrierVatRate', 'paymentMode', 'paymentDays')])

    def brief_market(q, search_id, data):
        params = (search_id, g.user['id'], brief_conditions(data))
        query = 'SELECT market FROM logistics_search_briefs WHERE search_id=? AND actor=? AND conditions=?'
        saved = q(query, params).fetchone()
        if not saved:
            observations = market(q, data)
            snapshot = {key: observations[key] for key in ('offer', 'completed')}
            q('INSERT INTO logistics_search_briefs VALUES (?,?,?,?) ON CONFLICT DO NOTHING',
              (*params, json.dumps(snapshot)))
            saved = q(query, params).fetchone()
        return json.loads(saved['market'])

    def search_history(q, route, current, data):
        rows = q("""SELECT h.id,h.started,h.terms,h.result,b.market FROM logistics_search_history h
            LEFT JOIN logistics_search_briefs b ON b.search_id=h.id AND b.actor=? AND b.conditions=?
            WHERE h.route=? AND h.id<>? AND h.result IS NOT NULL ORDER BY h.started DESC,h.id DESC""",
                 (g.user['id'], brief_conditions(data), route, current)).fetchall()
        return [{'at': datetime.fromtimestamp(row['started'], MSK).isoformat(),
                 'terms': json.loads(row['terms']),
                 'briefMarket': json.loads(row['market']) if row['market'] else None,
                 **json.loads(row['result'])} for row in rows]

    @app.post('/api/ai-logistics/web-search')
    def ai_web_search():
        production = app.config['APP_ENV'] == 'production'
        if app.config['APP_ENV'] not in ('test', 'production') or not action_allowed('calculation.paid_search'):
            abort(403)
        if not production and request.json.get('confirmed') is not True:
            abort(400, 'Подтверди запуск поиска')
        data = route_terms(request.json)
        route_matches = logistics_web.matches_pilot_route(data)
        budget = carrier_budget(request.json, data)
        folder = app.config['KSG_YANDEX_SEARCH_FOLDER']
        key = app.config['KSG_YANDEX_SEARCH_KEY']
        if production:
            if 'trialKey' in request.json or request.json.get('replay') is True:
                abort(400, 'Для рабочего поиска используется ключ сервера')
            if not (folder and key):
                abort(503, 'На рабочем сервере не настроен Yandex Search API')
        elif 'trialKey' in request.json:
            key = request.json['trialKey']
            if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{20,300}', key):
                abort(400, 'Вставь секретную часть API-ключа без пробелов')
            if not folder:
                abort(503, 'На тестовом сервере не указан каталог Яндекса')
        sample = app.config['KSG_YANDEX_SEARCH_SAMPLE']
        replay = request.json.get('replay') is True or not (folder and key)
        if replay and (not sample or not route_matches):
            abort(503, 'Для поиска по этому маршруту нужен ключ Yandex Search API на тестовом сервере')
        attempt = str(uuid.uuid4())
        tariffs = checked_tariffs(data)
        if production:
            now = datetime.now(MSK)
            started = int(now.timestamp())
            normalized = {key: logistics_web.city(data[key]) or ' '.join(data[key].casefold().split())
                          for key in ('from', 'to')}
            route = lane(normalized)
            fingerprint = json.dumps([route, data['weight'], data['body']], ensure_ascii=False)
            terms = {key: data[key] for key in ('from', 'to', 'weight', 'body')}
            with db() as q:
                reserved = q("""INSERT INTO logistics_search_locks (fingerprint, attempt, started) VALUES (?, ?, ?)
                    ON CONFLICT(fingerprint) DO UPDATE SET attempt=excluded.attempt, started=excluded.started
                    WHERE logistics_search_locks.started <= ?""",
                    (fingerprint, attempt, started, started - 86400)).rowcount
                if not reserved:
                    previous = q("""SELECT h.id,h.result,h.error,h.started FROM logistics_search_history h
                        JOIN logistics_search_locks l ON l.attempt=h.id WHERE l.fingerprint=?""",
                                 (fingerprint,)).fetchone()
                    remaining = paid_remaining(q)
                    if previous['result'] is None and (not previous['error'] or not tariffs):
                        return jsonify(error=previous['error'] or 'Поиск по этому маршруту уже выполняется',
                                       remaining=remaining), 409
                    saved = json.loads(previous['result']) if previous['result'] else {'links': [], 'tariffs': []}
                    if len(saved['tariffs']) < 2:
                        merged = distinct_tariffs(saved['tariffs'],
                                                 [{**row, 'checkedAt': now.isoformat()} for row in tariffs])
                        if len(merged) > len(saved['tariffs']):
                            saved['tariffs'] = merged
                            q('UPDATE logistics_search_history SET result=? WHERE id=?', (json.dumps(saved), previous['id']))
                    return jsonify(**saved, cached=True, remaining=remaining,
                                   searchedAt=datetime.fromtimestamp(previous['started'], MSK).isoformat(),
                                   history=search_history(q, route, previous['id'], data), carrierBudget=budget,
                                   briefMarket=brief_market(q, previous['id'], data))
                direct = len(tariffs) >= 2
                if not direct and not q("""INSERT INTO logistics_web_days (day, requests) VALUES (?, 1)
                         ON CONFLICT (day) DO UPDATE SET requests=logistics_web_days.requests + 1
                         WHERE logistics_web_days.requests < 100""",
                         (now.date().isoformat(),)).rowcount:
                    abort(429, 'Суточный лимит поиска в Яндексе исчерпан (100 запросов по Москве)')
                q("""INSERT INTO logistics_search_history (id,route,fingerprint,started,terms)
                     VALUES (?,?,?,?,?)""", (attempt, route, fingerprint, started, json.dumps(terms)))
                if direct:
                    result = {'links': [], 'tariffs': tariffs, 'direct': True}
                    q('UPDATE logistics_search_history SET result=? WHERE id=?', (json.dumps(result), attempt))
                    return jsonify(**result, carrierBudget=budget, searchedAt=now.isoformat(),
                                   history=search_history(q, route, attempt, data), remaining=paid_remaining(q),
                                   briefMarket=brief_market(q, attempt, data))
        elif not replay:
            with db() as q:
                if not q("""INSERT INTO logistics_web_trials
                         SELECT slot,? FROM (SELECT 1 AS slot UNION ALL SELECT 2) AS slots
                         WHERE NOT EXISTS (SELECT 1 FROM logistics_web_trials WHERE id=slot)
                         ORDER BY slot LIMIT 1 ON CONFLICT DO NOTHING""",
                         (datetime.now(MSK).isoformat(),)).rowcount:
                    abort(409, 'Два оплачиваемых запроса теста уже израсходованы')
        try:
            if replay:
                with open(sample, 'rb') as fixture:
                    links = logistics_web.parse_results(fixture.read(logistics_web.LIMIT + 1))
            else:
                weight = format(Decimal(data['weight']).normalize(), 'f')
                cities = normalized if production else data
                query = (f"{cities['from']} {cities['to']} грузоперевозки {data['body']} {weight} тонн "
                         "выделенная машина цена за рейс -сборный -догруз -такси")
                links = logistics_web.search(query, folder, key)
        except (OSError, ValueError, KeyError, ParseError) as error:
            message = (f'Yandex Search API вернул HTTP {error.code}.' if isinstance(error, HTTPError)
                       else 'Не удалось прочитать ответ поиска.')
            if production:
                with db() as q:
                    q('UPDATE logistics_search_history SET error=? WHERE id=?', (message, attempt))
                    return jsonify(error=message + ' Повторный платный поиск доступен через 24 часа.',
                                   remaining=paid_remaining(q)), 502
            abort(502, message + ' Автоповтора нет.')
        tariffs = distinct_tariffs(tariffs, logistics_web.search_tariffs(data, links))
        metadata = {}
        gpt_status = ''
        if not replay and links and app.config['OPENAI_API_KEY']:
            try:
                metadata = logistics_web.classify_freight_sources(links, app.config['OPENAI_API_KEY'])
                gpt_status = 'ready'
            except (OSError, ValueError, KeyError, TypeError, IndexError):
                gpt_status = 'unavailable'
        result = {'links': [{'url': link['url'], 'title': link['title']} for link in links],
                  'tariffs': tariffs, 'sourceMetadata': metadata, 'gptStatus': gpt_status}
        if production:
            with db() as q:
                q('UPDATE logistics_search_history SET result=? WHERE id=?', (json.dumps(result), attempt))
                return jsonify(**result, carrierBudget=budget, searchedAt=now.isoformat(),
                               history=search_history(q, route, attempt, data), remaining=paid_remaining(q),
                                   briefMarket=brief_market(q, attempt, data))
        return jsonify(**result, replay=replay, carrierBudget=budget)

    @app.post('/api/ai-logistics/observations')
    def ai_add_observation():
        payload = request.json
        data = route_terms(payload.get('route') if isinstance(payload.get('route'), dict) else {})
        observation = payload.get('observation')
        if not isinstance(observation, dict):
            abort(400, 'Укажи данные наблюдения')
        with db() as q:
            save_observation(q, data, observation)
            return jsonify(market=market(q, data), crm=crm_offers(q, data)), 201

    @app.post('/api/ai-logistics/analysis/<identifier>/observations')
    def ai_observation(identifier):
        with db() as q:
            data = read_analysis(q, identifier)['data']
            save_observation(q, data, request.json)
            return jsonify(market=market(q, data)), 201

    @app.post('/api/ai-logistics/analysis/<identifier>/deal')
    def ai_transfer(identifier):
        require_section('deals')
        if request.json.get('confirmed') is not True:
            abort(400, 'Подтверди создание сделки')
        with db() as q:
            analysis = read_analysis(q, identifier)
            if analysis['dealId']:
                return jsonify(dealId=analysis['dealId'])
            deal_id = str(uuid.uuid4())
            if not q('UPDATE logistics_analyses SET deal_id=? WHERE id=? AND actor=? AND deal_id IS NULL',
                     (deal_id, identifier, g.user['id'])).rowcount:
                return jsonify(dealId=read_analysis(q, identifier)['dealId'])
            row = q('SELECT revision,data FROM workspace WHERE id=1').fetchone()
            workspace = json.loads(row['data'])
            if len(workspace['deals']) >= 10000:
                abort(409, 'Достигнут лимит сделок в рабочей базе')
            data = analysis['data']
            name = data['from'] + ' → ' + data['to']
            def vat_description(prefix):
                mode = data[prefix + 'VatMode']
                label = {'none': 'без НДС', 'included': 'включая НДС', 'excluded': 'плюс НДС'}[mode]
                return label if mode == 'none' else f"{label} {data[prefix + 'VatRate']}%"
            terms = {'prepaid': 'предоплата', 'on_delivery': 'по факту', 'deferred': 'с отсрочкой'}
            details = (f"Загрузка {data['loadingDate']}; {data['weight']} т; {data['body']}. "
                       f"Заказчик: {vat_description('client')}. Перевозчик: {vat_description('carrier')}, "
                       f"{terms[data['paymentMode']]} ({data['paymentDays']} дн.). {data['payment']}")
            workspace['deals'].append({
                'id': deal_id, 'name': name, 'loadingAddress': data['from'], 'unloadingAddress': data['to'],
                'client': data['client'], 'carrier': data['carrier'], 'status': 'Новая', 'details': details,
                'assigneeId': g.user['id'],
            })
            if not q('UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?',
                     (json.dumps(workspace, ensure_ascii=False), row['revision'])).rowcount:
                abort(409, 'Общая база изменилась. Повтори перенос.')
            audit(q, g.user['login'], 'Создание сделки из анализа', deal_id)
        return jsonify(dealId=deal_id), 201
