"""Initial sales material and permission-scoped template editing."""
import json
import re
import uuid
from pathlib import Path

from flask import abort, g, jsonify, request

from crm_access import require_action, require_section

SALES_TEMPLATE_SCHEMA = [
    "CREATE TABLE IF NOT EXISTS template_seeds (id TEXT PRIMARY KEY)",
]
KINDS = ('Звонок', 'Письмо', 'Возражение', 'Сообщение', 'Памятка')


def neutral_template_text(value):
    value = re.sub(r'Меня зовут Сергей,\s*', 'Это ', value, flags=re.I)
    value = re.sub(r'Сергей,\s*(?=(?:компания|транспорт|ООО|«))', 'Это ', value, flags=re.I)
    return re.sub(r'(?<![\w-])Серге(?:й|я|ю|ем|е)(?![\w-])', '[имя сотрудника]', value, flags=re.I)


def seed_sales_templates(q, state, *, initial=False):
    if not q("INSERT INTO template_seeds VALUES ('ksg-sales-carrier-checklist-v1') ON CONFLICT DO NOTHING").rowcount:
        return
    records = json.loads(Path(__file__).with_name('sales-templates.json').read_text(encoding='utf-8'))
    ids = {row['id'] for row in state['templates']}
    first_seed = q("INSERT INTO template_seeds VALUES ('ksg-sales-v1') ON CONFLICT DO NOTHING").rowcount
    missing = [row for row in records if row['id'] not in ids and
               (first_seed or row['id'] == 'ksg-carrier-call-checklist')]
    changed = bool(missing)
    for row in state['templates']:
        for field in ('name', 'text'):
            old = row.get(field, '')
            neutral = neutral_template_text(old)
            if old != neutral:
                row[field] = neutral
                changed = True
    if changed:
        state['templates'].extend(missing)
        q("UPDATE workspace SET data=?,revision=revision+? WHERE id=1",
          (json.dumps(state, ensure_ascii=False), int(not initial)))


def register_sales_templates(app, db, audit):
    @app.get('/api/templates')
    def list_sales_templates():
        require_section('templates')
        with db() as q:
            row = q("SELECT revision,data FROM workspace WHERE id=1").fetchone()
        return jsonify(templates=json.loads(row['data'])['templates'], revision=row['revision'])

    @app.put('/api/templates')
    def save_sales_template():
        require_action('templates.edit')
        payload = request.json
        cid, name, kind, text = (payload.get(key, '') for key in ('id','name','type','text'))
        expected = payload.get('revision')
        if (not isinstance(cid, str) or (cid and not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',cid))
                or not isinstance(name,str) or not 1 <= len(name.strip()) <= 250
                or kind not in KINDS or not isinstance(text,str) or not 1 <= len(text.strip()) <= 50000
                or type(expected) is not int):
            abort(400, 'Проверь название, раздел и текст шаблона')
        with db() as q:
            row = q("SELECT revision,data FROM workspace WHERE id=1").fetchone()
            if row['revision'] != expected:
                abort(409, 'Общая база изменилась. Данные в форме сохранены')
            state = json.loads(row['data'])
            previous = next((record for record in state['templates'] if record['id']==cid),None)
            if cid and previous is None:
                abort(404, 'Шаблон не найден')
            if not previous and len(state['templates']) >= 10000:
                abort(400, 'Достигнут предел количества шаблонов')
            record = dict(id=cid or uuid.uuid4().hex,name=name.strip(),type=kind,text=text.strip())
            if previous:
                previous.update(record)
            else:
                state['templates'].append(record)
            if not q("UPDATE workspace SET data=?,revision=revision+1 WHERE id=1 AND revision=?",
                     (json.dumps(state,ensure_ascii=False),expected)).rowcount:
                abort(409, 'Общая база изменилась. Данные в форме сохранены')
            audit(q,g.user['login'],'Шаблон общения',record['id'])
        return jsonify(template=record,revision=expected+1)
