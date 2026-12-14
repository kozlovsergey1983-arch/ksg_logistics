"""Server-owned history and approval of task deadline changes."""
import time
import uuid

from flask import abort

DEADLINE_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS task_deadline_events (
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL, created BIGINT NOT NULL,
        previous_date TEXT NOT NULL, previous_time TEXT NOT NULL,
        next_date TEXT NOT NULL, next_time TEXT NOT NULL,
        reason TEXT NOT NULL, requested_by TEXT NOT NULL,
        status TEXT NOT NULL, decided_by TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS task_deadline_history ON task_deadline_events(task_id,created,id)",
    """CREATE UNIQUE INDEX IF NOT EXISTS task_deadline_pending ON task_deadline_events(task_id)
       WHERE status='pending'""",
]


def can_manage_deadline(task, user):
    return user['role'] in ('owner', 'admin') or task.get('createdBy') == user['id']


def schedule(task):
    return task.get('date') or '', task.get('time') or ''


def apply_deadline_change(q, task, prior, user):
    reason = task.pop('deadlineReason', '')
    decision = task.pop('deadlineDecision', '')
    request_id = task.pop('deadlineRequestId', '')
    approval = task.get('deadlineApproval', False)
    if type(approval) is not bool:
        abort(400, 'Неверная настройка согласования')
    manager = not prior or can_manage_deadline(prior, user)
    if prior and approval != prior.get('deadlineApproval', False) and not manager:
        abort(403, 'Согласование настраивает постановщик или администратор')
    if not prior:
        if decision:
            abort(400, 'Сохрани задачу перед согласованием')
        return
    old = schedule(prior)
    proposed = schedule(task)
    if proposed == old and not decision:
        return
    pending = q("SELECT * FROM task_deadline_events WHERE task_id=? AND status='pending'",
                (task['id'],)).fetchone()
    if decision:
        if not manager:
            abort(403, 'Срок согласует постановщик или администратор')
        if decision not in ('approved', 'rejected') or proposed != old:
            abort(400, 'Подтверди или отклони предложенный срок отдельно от редактирования')
        if not pending or pending['id'] != request_id or (pending['previous_date'], pending['previous_time']) != old:
            abort(409, 'Запрос на перенос изменился. Обнови карточку')
        if decision == 'approved':
            task['date'], task['time'] = pending['next_date'], pending['next_time']
        q("""UPDATE task_deadline_events SET status=?,decided_by=?
             WHERE id=? AND status='pending'""", (decision, user['name'], pending['id']))
        return
    if pending:
        abort(409, 'Сначала согласуй или отклони предыдущий запрос')
    if not old[0] and not q('SELECT 1 FROM task_deadline_events WHERE task_id=?',
                             (task['id'],)).fetchone():
        return
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 500:
        abort(400, 'Укажи причину переноса срока (до 500 символов)')
    needs_approval = prior.get('deadlineApproval', False) and not manager
    status = 'pending' if needs_approval else 'applied'
    inserted = q('INSERT INTO task_deadline_events VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING',
                 (uuid.uuid4().hex, task['id'], time.time_ns(), *old, *proposed, reason.strip(),
                  user['name'], status, ''))
    if not inserted.rowcount:
        abort(409, 'Запрос на перенос уже появился. Обнови карточку')
    if needs_approval:
        task['date'], task['time'] = old


def pending_deadlines(q):
    rows = q("""SELECT id,task_id,created,next_date,next_time,reason,requested_by
                FROM task_deadline_events WHERE status='pending' ORDER BY created,id""").fetchall()
    return {row['task_id']: dict(id=row['id'], proposed=[row['next_date'], row['next_time']],
                                reason=row['reason'], requestedBy=row['requested_by'],
                                created=row['created'] // 1000000)
            for row in rows}


def deadline_history(q, task):
    rows = q('SELECT * FROM task_deadline_events WHERE task_id=? ORDER BY created,id',
             (task['id'],)).fetchall()
    initial = (rows[0]['previous_date'], rows[0]['previous_time']) if rows else schedule(task)
    return dict(initial=initial, events=[
        dict(id=row['id'], previous=[row['previous_date'], row['previous_time']],
             proposed=[row['next_date'], row['next_time']], reason=row['reason'],
             requestedBy=row['requested_by'], status=row['status'], decidedBy=row['decided_by'],
             created=row['created'] // 1000000)
        for row in rows
    ])
