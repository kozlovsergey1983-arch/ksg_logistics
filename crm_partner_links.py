"""Related records for the partner card and cold-call move report."""
import json
from collections import defaultdict

from flask import abort, g, jsonify, request, session

from crm_access import action_allowed, require_action, require_section, section_allowed
from crm_deals import FINAL_STAGES, visible_deals
from documents import preview_type

PARTNER_LINK_SCHEMA = [
    """CREATE TABLE IF NOT EXISTS partner_document_links (
        partner_id TEXT NOT NULL, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        PRIMARY KEY(partner_id,document_id)
    )""",
]


def partner_links(q, data, ids, *, documents=False):
    found = defaultdict(list)
    ids = set(ids)
    allowed_deals = {d['id'] for d in visible_deals(data['deals'], g.user)}
    own_contract_deals = {d['id'] for d in data['deals'] if d['id'] in allowed_deals and d.get('assigneeId')==g.user['id']}
    deal_partners = {}
    mobile = session.get('mobile_member')
    for deal in data['deals']:
        parties = ids.intersection((deal.get('partnerId'), deal.get('carrierCompanyId')))
        if parties:
            deal_partners[deal['id']] = parties
        for pid in parties:
            found[pid].append(dict(kind='deal', id=deal['id'], name=deal['name'],
                status=deal['status'], blocks=deal['status'] not in FINAL_STAGES,
                visible=deal['id'] in allowed_deals))
    for item in data['items']:
        for pid in ids.intersection((item.get('partnerId'), item.get('carrierId'))):
            found[pid].append(dict(kind='truck' if item['kind']=='truck' else 'cargo',
                id=item['id'], name=item['name'], blocks=True, visible=section_allowed('cargo') and not mobile))
    for row in q('SELECT id,number,partner,deal,status FROM contracts').fetchall():
        for pid in ids.intersection((row['partner'],)) | deal_partners.get(row['deal'], set()):
            found[pid].append(dict(kind='contract', id=row['id'], name=row['number'], status=row['status'],
                blocks=row['partner']==pid and row['status']!='Аннулирован',
                visible=section_allowed('contracts') and not mobile and
                        (g.user['role']!='member' or not row['deal'] or row['deal'] in own_contract_deals)))
    if documents and section_allowed('documents'):
        links = q("""SELECT l.partner_id,d.id,d.name,d.status FROM partner_document_links l
                     JOIN documents d ON d.id=l.document_id
                     WHERE d.status='approved' OR ?=1 OR d.uploader_id=? ORDER BY d.name,d.id""",
                  (int(action_allowed('documents.moderate')), g.user['id'])).fetchall()
        for row in links:
            if row['partner_id'] in ids:
                found[row['partner_id']].append(dict(kind='document', id=row['id'], name=row['name'],
                    status=row['status'], preview=preview_type(row['name']), blocks=False, visible=True))
    return found


def public_links(records):
    return [{key:value for key,value in row.items() if key!='visible'} for row in records if row['visible']]


def register_partner_links(app, db, audit):
    def partner_data(q, pid):
        data = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
        partner = next((p for p in data['partners'] if p['id']==pid),None)
        if not partner:
            abort(404, 'Контрагент не найден')
        return partner, data

    @app.get('/api/partners/<pid>/related')
    def related_partner(pid):
        with db() as q:
            partner, data = partner_data(q,pid)
            rows = partner_links(q,data,[pid],documents=True)[pid]
        return jsonify(name=partner['name'], records=public_links(rows),
                       restricted=any(row['blocks'] and not row['visible'] for row in rows))

    @app.post('/api/partners/<pid>/related/documents')
    def attach_partner_document(pid):
        require_section('documents')
        require_action('documents.moderate')
        document = request.json.get('document')
        if not isinstance(document,str):
            abort(400, 'Выбери документ')
        with db() as q:
            partner_data(q,pid)
            if not q('SELECT id FROM documents WHERE id=?',(document,)).fetchone():
                abort(404, 'Документ не найден')
            if q('INSERT INTO partner_document_links VALUES (?,?) ON CONFLICT DO NOTHING',(pid,document)).rowcount:
                audit(q,g.user['login'],'Привязка документа к контрагенту',pid+' · '+document)
        return jsonify(ok=True)
