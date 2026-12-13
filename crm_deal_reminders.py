"""Track inactivity by deal and notification cycle."""
import time
import uuid

IDLE_SECONDS = 72 * 60 * 60
TRACKED_STAGES = {'Новая', 'Поиск машины', 'Согласование', 'Документы'}
DEAL_REMINDER_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS deal_activity (
        deal_id TEXT PRIMARY KEY, touched BIGINT NOT NULL, cycle TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS deal_reminder_deliveries (
        deal_id TEXT NOT NULL REFERENCES deal_activity(deal_id) ON DELETE CASCADE,
        cycle TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(deal_id,cycle,user_id)
    )""",
]


def start_deal_activity(q, deal_id, now):
    q('INSERT INTO deal_activity VALUES (?,?,?) ON CONFLICT DO NOTHING',
      (deal_id, now, uuid.uuid4().hex))


def touch_deal(q, deal_id, now=None, *, existing=False):
    if not deal_id:
        return
    now = int(time.time()) if now is None else now
    cycle = uuid.uuid4().hex
    if existing:
        q('UPDATE deal_activity SET touched=?,cycle=? WHERE deal_id=?', (now, cycle, deal_id))
    else:
        q("""INSERT INTO deal_activity VALUES (?,?,?) ON CONFLICT(deal_id) DO UPDATE
             SET touched=excluded.touched,cycle=excluded.cycle""", (deal_id, now, cycle))
    q("""DELETE FROM deal_reminder_deliveries WHERE deal_id=? AND cycle NOT IN
         (SELECT cycle FROM deal_activity WHERE deal_id=?)""", (deal_id, deal_id))


def track_deal_changes(q, previous, current, now):
    before = {deal['id']: deal for deal in previous}
    after = {deal['id']: deal for deal in current}
    for deal_id in before.keys() - after.keys():
        q('DELETE FROM deal_activity WHERE deal_id=?', (deal_id,))
    for deal_id, deal in after.items():
        if deal != before.get(deal_id):
            touch_deal(q, deal_id, now)


def idle_deals(q, deals, now):
    cutoff = now - IDLE_SECONDS
    due = {row['deal_id']: row for row in q(
        'SELECT deal_id,cycle FROM deal_activity WHERE touched<=?', (cutoff,)).fetchall()}
    return [(deal, due[deal['id']]['cycle']) for deal in deals
            if deal.get('status') in TRACKED_STAGES and deal['id'] in due]
