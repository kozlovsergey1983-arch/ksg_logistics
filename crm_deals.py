"""Deal ownership, close dates and period reporting."""
import io
import json
import re
import time
import uuid
from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from flask import abort, g, jsonify, request, send_file
from openpyxl import Workbook

from crm_access import action_allowed, require_action, require_section, section_allowed

FINAL_STAGES = ('Выполнена', 'Не состоялась', 'Закрыта')
COMPLETED = ('Выполнена', 'Закрыта')
MOSCOW = ZoneInfo('Europe/Moscow')


def visible_deals(rows, user):
    if not section_allowed('deals'):
        return []
    if user['role'] != 'member' or action_allowed('deals.view_all'):
        return rows
    return [row for row in rows if row.get('assigneeId') == user['id']]


def parse_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        abort(400, 'Проверь дату завершения сделки')
    try:
        return date.fromisoformat(value)
    except ValueError:
        abort(400, 'Проверь дату завершения сделки')


def update_deals(rows, previous, user, active_users):
    old_rows = {row['id']: row for row in previous}
    visible = {row['id'] for row in visible_deals(previous, user)}
    member = user['role'] == 'member'
    result = []
    moscow_today = datetime.now(MOSCOW).date()
    for row in rows:
        old = old_rows.get(row['id'])
        if member and old is not None and row['id'] not in visible:
            abort(403, 'Можно менять только свои сделки')
        if member and old and old.get('assigneeId') != user['id'] and not action_allowed('deals.edit_all'):
            if row == old:
                result.append(old)
                continue
            if not action_allowed('deals.assign') or {**row, 'assigneeId': old.get('assigneeId')} != {**old, 'assigneeId': old.get('assigneeId')}:
                abort(403, 'Можно редактировать только свои сделки')
        if member and not action_allowed('deals.assign'):
            assignee = old.get('assigneeId') if old else user['id']
            if row.get('assigneeId', assignee) != assignee:
                abort(403, 'Нет права менять ответственного')
            if not old:
                row['assigneeId'] = assignee
        else:
            assignee = row.get('assigneeId', old.get('assigneeId', '') if old else user['id'])
            if not isinstance(assignee, str) or (assignee and assignee not in active_users
                    and (not old or assignee != old.get('assigneeId'))):
                abort(400, 'Выбери ответственного сотрудника')
            row['assigneeId'] = assignee
        stage = row['status']
        if stage in FINAL_STAGES:
            same_stage = old and (old['status'] == stage or (old['status'] in COMPLETED and stage in COMPLETED))
            closed = row.get('closedDate') or (old.get('closedDate') if same_stage else None)
            if not closed and not same_stage:
                closed = moscow_today.isoformat()
            if closed and parse_date(closed) > moscow_today:
                abort(400, 'Дата завершения не может быть в будущем')
            if closed:
                row['closedDate'] = closed
        else:
            row.pop('closedDate', None)
        if stage == 'Не состоялась':
            reason = row.get('cancelReason', '')
            if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 500:
                abort(400, 'Укажи причину несостоявшейся сделки')
            row['cancelReason'] = reason.strip()
        else:
            row.pop('cancelReason', None)
        result.append(row)
    if member:
        if visible - {row['id'] for row in rows}:
            abort(403, 'Удалять сделки может только администратор')
        result.extend(row for row in previous if row['id'] not in visible)
    return result


def publish_search_cargo(data, previous, user):
    old_deals = {row['id']: row for row in previous['deals']}
    items = {item['id']: item for item in data['items']}
    for deal in data['deals']:
        old = old_deals.get(deal['id'], {})
        if deal['status'] != 'Поиск машины' or old.get('status') == 'Поиск машины':
            continue

        cargo_id = uuid.uuid5(uuid.NAMESPACE_URL, f"ksg:deal-search-cargo:{deal['id']}").hex
        for item_id in (deal.get('routeItem'), old.get('routeItem'), cargo_id):
            item = items.get(item_id) if isinstance(item_id, str) else None
            if item and item['kind'] == 'cargo' and not item.get('deletionRequested'):
                deal['routeItem'] = item['id']
                break
        else:
            require_section('cargo')
            addresses = [deal.get(field) for field in ('loadingAddress', 'unloadingAddress')]
            if any(not isinstance(value, str) or not value.strip() for value in addresses):
                abort(400, 'Укажи адреса погрузки и выгрузки для поиска машины')
            if cargo_id in items:
                abort(400, 'Подбери действующую заявку для поиска машины')
            item = {
                'id': cargo_id, 'kind': 'cargo', 'name': deal['name'],
                'from': addresses[0].strip(), 'to': addresses[1].strip(),
                'fromLocation': deal.get('loadingLocation', ''),
                'toLocation': deal.get('unloadingLocation', ''),
                'cargo': deal.get('cargo', ''), 'weight': deal.get('weight', ''),
                'volume': deal.get('volume', ''), 'distanceKm': deal.get('distanceKm', ''),
                'partner': deal.get('partner', ''), 'partnerInn': deal.get('partnerInn', ''),
                'createdBy': user['name'], 'createdById': user['id'],
                'createdByLogin': user['login'], 'createdAt': int(time.time()),
            }
            data['items'].append(item)
            items[cargo_id] = item
            deal['routeItem'] = cargo_id


def deal_amount(row, field):
    value = row.get(field) or 0
    return Decimal(int(value) if isinstance(value, bool) else str(value))


def totals(rows):
    customer = sum((deal_amount(row, 'client') for row in rows), Decimal(0))
    carrier = sum((deal_amount(row, 'carrier') for row in rows), Decimal(0))
    return {'count': len(rows), 'client': str(customer), 'carrier': str(carrier),
            'spread': str(customer - carrier)}


def register_deal_reports(app, db):
    @app.get('/api/deals/report')
    @app.get('/api/deals/report.xlsx')
    def deal_report():
        if request.path.endswith('.xlsx'):
            require_action('deals.export')
        all_deals = action_allowed('deals.view_all')
        current = datetime.now(MOSCOW).date()
        mode = request.args.get('mode', 'month')
        period = request.args.get('period', current.isoformat()[:7] if mode == 'month' else str(current.year))
        assignee = request.args.get('assignee', '')
        if mode not in ('month', 'year') or not re.fullmatch(
                r'\d{4}-(?:0[1-9]|1[0-2])' if mode == 'month' else r'\d{4}', period):
            abort(400, 'Проверь период отчёта')
        if not all_deals and assignee and assignee != g.user['id']:
            abort(403)
        with db() as q:
            workspace = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
            people = ({u['id']: u['name'] for u in q('SELECT id,name FROM users').fetchall()}
                      if all_deals else {g.user['id']: g.user['name']})
        completed = [row for row in visible_deals(workspace['deals'], g.user)
                     if row['status'] in COMPLETED and (not assignee or row.get('assigneeId') == assignee)]
        groups = defaultdict(list)
        selected = []
        undated = 0
        for row in completed:
            closed = row.get('closedDate')
            if not closed:
                undated += 1
                continue
            groups[closed[:len(period)]].append(row)
            if closed.startswith(period):
                selected.append(row)
        summary = totals(selected)
        if not request.path.endswith('.xlsx'):
            return jsonify(summary=summary, periods=[{'period': key, **totals(groups[key])}
                                                     for key in sorted(groups)[-12:]],
                           staff=[{'id': key, 'name': name} for key, name in people.items()], undated=undated)
        book = Workbook()
        sheet = book.active
        sheet.title = 'Выполненные сделки'
        sheet.append(['Дата завершения', 'Маршрут', 'Ответственный', 'Заказчик', 'Перевозчик',
                      'Ставка заказчика', 'Ставка перевозчика', 'Разница ставок'])
        for row in sorted(selected, key=lambda deal: deal['closedDate'], reverse=True):
            client, carrier = deal_amount(row, 'client'), deal_amount(row, 'carrier')
            sheet.append([row['closedDate'], row['name'], people.get(row.get('assigneeId'), ''),
                          row.get('partner', ''), row.get('carrierCompany', ''), client, carrier, client-carrier])
            for cell in sheet[sheet.max_row][:5]:
                cell.data_type = 's'
        sheet.append(['Итого', '', '', '', '', Decimal(summary['client']),
                      Decimal(summary['carrier']), Decimal(summary['spread'])])
        sheet.freeze_panes = 'A2'
        out = io.BytesIO()
        book.save(out)
        out.seek(0)
        return send_file(out, as_attachment=True, download_name=f'deals-{period}.xlsx',
                         mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
