"""Administrative settings for the disabled telephony rollout."""
import json
import re

from flask import abort, g, jsonify, request

TELEPHONY_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS telephony_settings (
        id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, provider TEXT NOT NULL, numbers TEXT NOT NULL
    )""",
    "INSERT INTO telephony_settings VALUES (1,0,'','{}') ON CONFLICT DO NOTHING",
]


def register_telephony(app, db, admin, audit):
    @app.get('/api/telephony/settings')
    def read_telephony_settings():
        admin()
        with db() as q:
            row = q('SELECT revision,provider,numbers FROM telephony_settings WHERE id=1').fetchone()
            numbers = json.loads(row['numbers'])
            users = q('SELECT id,name FROM users WHERE active=1 ORDER BY name,id').fetchall()
        return jsonify(enabled=False, provider=row['provider'], revision=row['revision'],
                       staff=[dict(id=user['id'], name=user['name'], number=numbers.get(user['id'],''))
                              for user in users])

    @app.put('/api/telephony/settings')
    def save_telephony_settings():
        admin()
        payload = request.json
        if payload.get('enabled', False) is not False:
            abort(409, 'Телефонию можно включить после подключения оператора')
        expected, provider, numbers = (payload.get(key) for key in ('revision','provider','numbers'))
        if (type(expected) is not int or not isinstance(provider,str) or len(provider.strip()) > 120
                or not isinstance(numbers,dict)):
            abort(400, 'Проверь настройки телефонии')
        with db() as q:
            active = {user['id'] for user in q('SELECT id FROM users WHERE active=1').fetchall()}
            if numbers.keys() - active:
                abort(409, 'Список сотрудников изменился. Обнови настройки')
            row = q('SELECT revision,numbers FROM telephony_settings WHERE id=1').fetchone()
            if expected != row['revision']:
                abort(409, 'Настройки изменились. Обнови страницу')
            saved = json.loads(row['numbers'])
            for uid, value in numbers.items():
                if not isinstance(value,str):
                    abort(400, 'Проверь номера сотрудников')
                value = re.sub(r'[ ()-]', '', value.strip())
                if value:
                    if not re.fullmatch(r'\+?[0-9]{2,15}',value):
                        abort(400, 'Проверь номера сотрудников')
                    saved[uid] = value
                else:
                    saved.pop(uid,None)
            if not q('UPDATE telephony_settings SET provider=?,numbers=?,revision=revision+1 WHERE id=1 AND revision=?',
                     (provider.strip(),json.dumps(saved),expected)).rowcount:
                abort(409, 'Настройки изменились. Обнови страницу')
            audit(q,g.user['login'],'Настройки телефонии')
        return jsonify(enabled=False,revision=expected+1)
