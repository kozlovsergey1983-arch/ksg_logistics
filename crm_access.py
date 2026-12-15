"""Per-employee section restrictions and delegated actions."""
import json

from flask import abort, g

ACCESS_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS staff_access (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        data TEXT NOT NULL, revision INTEGER NOT NULL
    )""",
]
SECTIONS = {
    'overview': 'Обзор', 'cargo': 'Грузы и перевозчики', 'leads': 'Входящие заявки',
    'calculation': 'Расчёт рейса', 'deals': 'Сделки', 'partners': 'Контрагенты',
    'verification': 'Проверка по ИНН', 'tasks': 'Задачи и звонки', 'calendar': 'Календарь',
    'documents': 'Документы', 'contracts': 'Договоры', 'chat': 'Мессенджер',
    'cold': 'База обзвона',
    'notes': 'Заметки', 'templates': 'Шаблоны',
}
ACTIONS = {
    'partners.carriers_call': ('partners', 'Записывать результаты звонков перевозчикам'),
    'partners.carriers_edit': ('partners', 'Редактировать направления и ставки перевозчиков'),
    'templates.edit': ('templates', 'Редактировать скрипты, возражения и сообщения'),
    'cold.view_queue': ('cold', 'Видеть очередь обзвона без ответственного'),
    'cold.view_all': ('cold', 'Видеть базу обзвона всей команды'),
    'cold.edit': ('cold', 'Добавлять и редактировать компании обзвона'),
    'cold.result': ('cold', 'Записывать результаты обзвона и планировать повторный звонок'),
    'cold.assign': ('cold', 'Назначать партии обзвона'),
    'cold.reassign': ('cold', 'Перераспределять назначенные компании'),
    'cold.promote': ('cold', 'Переводить компании обзвона в контрагенты'),
    'cold.move': ('cold', 'Массово переносить контрагентов в базу обзвона'),
    'cold.import': ('cold', 'Импортировать базу обзвона из Excel'),
    'cold.export': ('cold', 'Экспортировать базу обзвона'),
    'cold.delete': ('cold', 'Исключать компании из базы обзвона'),
    'leads.view_all': ('leads', 'Видеть заявки всей команды'),
    'leads.assign': ('leads', 'Назначать ответственного и возвращать заявки в очередь'),
    'deals.view_all': ('deals', 'Видеть сделки всей команды'),
    'deals.edit_all': ('deals', 'Редактировать чужие сделки'),
    'deals.assign': ('deals', 'Менять ответственного за сделку'),
    'deals.export': ('deals', 'Выгружать отчёт по сделкам в Excel'),
    'partners.import': ('partners', 'Импортировать контрагентов из Excel'),
    'partners.archive': ('partners', 'Архивировать и восстанавливать контрагентов'),
    'documents.publish': ('documents', 'Публиковать собственные файлы'),
    'documents.moderate': ('documents', 'Подтверждать и отклонять файлы сотрудников'),
    'contracts.create': ('contracts', 'Создавать договоры'),
    'contracts.status': ('contracts', 'Изменять статус договоров'),
    'calculation.paid_search': ('calculation', 'Запускать платный поиск тарифов'),
}
DEFAULT_ACTIONS = ['partners.carriers_call', 'cold.result', 'deals.export', 'partners.archive', 'contracts.create']
COLLECTION_ACCESS = {
    'items': ('cargo',), 'partners': ('partners',), 'deals': ('deals',),
    'calls': ('tasks', 'calendar'), 'notes': ('notes',), 'templates': ('templates',),
}


def default_access():
    return dict(sections=list(SECTIONS), actions=list(DEFAULT_ACTIONS))


def employee_access(q, uid):
    row = q('SELECT data,revision FROM staff_access WHERE user_id=?', (uid,)).fetchone()
    return (json.loads(row['data']), row['revision']) if row else (default_access(), 0)


def section_allowed(*keys):
    policy = getattr(g, 'staff_access', None)
    return policy is None or any(key in policy['sections'] for key in keys)


def action_allowed(key):
    policy = getattr(g, 'staff_access', None)
    if getattr(g, 'user', None) is None:
        return False
    if g.user['role'] != 'member':
        return True
    allowed = DEFAULT_ACTIONS if policy is None else policy['actions']
    return key in allowed and section_allowed(ACTIONS[key][0])


def require_section(*keys):
    if not section_allowed(*keys):
        abort(403, 'У вас нет доступа к этому разделу')


def require_action(key):
    if not action_allowed(key):
        abort(403, 'У вас нет права на это действие')


def restricted_collections():
    return {name for name, sections in COLLECTION_ACCESS.items() if not section_allowed(*sections)}


def verify_route_access(path):
    groups = {
        'cold': ('cold',),
        'leads': ('leads',), 'deals': ('deals',), 'partners': ('partners',),
        'items': ('cargo',), 'calls': ('tasks', 'calendar'),
        'documents': ('documents',), 'contracts': ('contracts',), 'diadoc': ('contracts',),
        'chat': ('chat',), 'ai-logistics': ('calculation',), 'import': ('partners',),
        'company-lookup': ('partners', 'verification', 'cargo', 'deals', 'contracts'),
        'bank-lookup': ('partners', 'verification', 'contracts'),
        'routes': ('cargo', 'deals', 'calculation', 'contracts'),
        'places': ('cargo', 'deals', 'calculation', 'contracts'),
        'address-lookup': ('cargo', 'deals', 'calculation', 'contracts', 'partners'),
    }
    sections = groups.get(path.split('/')[2])
    if sections:
        require_section(*sections)
