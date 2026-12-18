import json
import os
import tempfile
import unittest
from server import create_app

class CRMTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = dict(TESTING=True, APP_ENV='test', SECRET_KEY='test-only-secret-'*4, SQLITE_PATH=self.tmp.name+'/test.sqlite', DATABASE_URL=None, ADMIN_PASSWORD='owner-initial-test-password')
        self.app = create_app(self.config)
        self.owner = self.app.test_client()
        self.login(self.owner,'admin','owner-initial-test-password')
        self.post(self.owner,'/api/password',dict(old='owner-initial-test-password',password='owner-changed-test-password'))
        self.login(self.owner,'admin','owner-changed-test-password')
    def tearDown(self):
        self.tmp.cleanup()
    def post(self,c,path,payload,method='POST'):
        csrf=c.get('/api/session').json['csrf']
        return c.open(path,method=method,json=payload,headers={'X-CSRF-Token':csrf})
    def login(self,c,login,password):
        r=self.post(c,'/api/login',dict(login=login,password=password))
        self.assertEqual(r.status_code,200,r.json)
        return r.json
    def member(self):
        r=self.post(self.owner,'/api/users',dict(login='worker',name='Логист',password='worker-initial-test-password',role='member'))
        self.assertEqual(r.status_code,201,r.json)
        c=self.app.test_client()
        self.login(c,'worker','worker-initial-test-password')
        return c
    def test_auth_and_csrf(self):
        anon=self.app.test_client()
        self.assertEqual(anon.get('/api/state').status_code,401)
        self.assertEqual(anon.post('/api/login',json={}).status_code,403)
        self.assertNotIn('password',self.owner.get('/api/session').json['user'])
        self.assertEqual(self.owner.get('/server.py').status_code,404)
        self.assertEqual(self.owner.get('/.env').status_code,404)
        r=self.post(self.owner,'/api/login',dict(login='admin',password='wrong'))
        self.assertEqual(r.status_code,401)
    def test_forced_change_permissions_and_disable(self):
        c=self.member()
        self.assertEqual(c.get('/api/state').status_code,403)
        self.assertEqual(self.post(c,'/api/password',dict(old='worker-initial-test-password',password='worker-changed-test-password')).status_code,200)
        self.assertEqual(c.get('/api/state').status_code,401)
        self.login(c,'worker','worker-changed-test-password')
        self.assertEqual(c.get('/api/state').status_code,200)
        self.assertEqual(c.get('/api/users').status_code,403)
        self.assertEqual(self.post(c,'/api/users',dict(login='evil',name='Evil',password='some-strong-test-password',role='admin')).status_code,403)
        users=self.owner.get('/api/users').json['users']
        owner=next(u for u in users if u['role']=='owner')
        worker=next(u for u in users if u['role']=='member')
        self.assertEqual(self.post(self.owner,'/api/users/'+owner['id'],dict(active=False),method='PATCH').status_code,403)
        self.assertEqual(self.post(self.owner,'/api/users/'+worker['id'],dict(active=False),method='PATCH').status_code,200)
        self.assertEqual(c.get('/api/state').status_code,401)
        self.assertEqual(self.post(c,'/api/login',dict(login='worker',password='worker-changed-test-password')).status_code,401)
    def test_shared_data_conflicts_and_restart(self):
        state=self.owner.get('/api/state').json
        state['data']['notes'].append(dict(id='note-1',text='Контакт с клиентом',date='2026-11-15T06:00:00Z',partner=''))
        r=self.post(self.owner,'/api/state',state,method='PUT')
        self.assertEqual(r.status_code,200,r.json)
        self.assertEqual(self.post(self.owner,'/api/state',state,method='PUT').status_code,409)
        other=self.app.test_client()
        self.login(other,'admin','owner-changed-test-password')
        self.assertEqual(other.get('/api/state').json['data']['notes'][0]['text'],'Контакт с клиентом')
        restarted=create_app(self.config).test_client()
        self.login(restarted,'admin','owner-changed-test-password')
        self.assertEqual(restarted.get('/api/state').json['revision'],1)
    def test_conditional_workspace_sync_respects_revision_and_access(self):
        path = '/api/state'
        worker, worker_id = self.ready_member()
        initial = self.owner.get(path + '?snapshot=').json
        hint = {'snapshot': initial['snapshot']}
        self.assertEqual(self.owner.get(path, query_string=hint).json,
                         dict(revision=initial['revision'], unchanged=True))
        self.assertIn('data', worker.get(path, query_string=hint).json)
        self.assertEqual(self.app.test_client().get(path, query_string=hint).status_code, 401)

        initial['data']['items'].append(dict(id='cargo', kind='cargo', name='Проверка', **{'from': 'Москва', 'to': 'Тула'}))
        self.assertEqual(self.write(self.owner, initial).status_code, 200)
        updated = self.owner.get(path, query_string=hint).json
        self.assertEqual(updated['revision'], initial['revision'] + 1)
        self.assertEqual(updated['data']['items'][0]['id'], 'cargo')
        self.assertEqual(self.owner.get(path).json, dict(revision=updated['revision'], data=updated['data']))
        self.assertEqual(self.write(self.owner, initial).status_code, 409)

        visible = worker.get(path + '?snapshot=').json
        self.assertEqual(visible['data']['items'][0]['id'], 'cargo')
        mobile = self.app.test_client()
        self.login(mobile, 'mobile:worker', 'worker-changed-test-password')
        self.assertEqual(mobile.get(path, query_string={'snapshot': visible['snapshot']}).json['data']['items'], [])

        access_path = '/api/users/' + worker_id + '/access'
        self.assertEqual(self.post(self.owner, access_path, dict(sections=['tasks'], actions=[], revision=0), 'PUT').status_code, 200)
        self.login(worker, 'worker', 'worker-changed-test-password')
        restricted = worker.get(path, query_string={'snapshot': visible['snapshot']}).json
        self.assertEqual(restricted['revision'], visible['revision'])
        self.assertEqual(restricted['data']['items'], [])
        self.assertNotEqual(restricted['snapshot'], visible['snapshot'])

    def test_workspace_overview_limits_data_and_revalidates_task_access(self):
        from datetime import datetime
        from crm_workspace import MOSCOW

        worker, worker_id = self.ready_member()
        day = datetime.now(MOSCOW).date().isoformat()
        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='archived', name='Архив'))
        state['data']['calls'] = [
            dict(id='worker', name='Задача сотрудника', taskType='Встреча', date=day, time='10:00',
                 reminder='0', assigneeId=worker_id, topic='Подробности задачи'),
            dict(id='team', name='Задача команды', taskType='Встреча', date=day, time='09:00'),
            dict(id='archive-call', name='Звонок в архив', taskType='Звонок', date=day, time='08:00',
                 partner='archived'),
            dict(id='done', name='Завершено', taskType='Встреча', date=day, time='08:00', done=True),
        ]
        result = self.write(self.owner, state)
        self.assertEqual(result.status_code, 200, result.json)
        state = self.owner.get('/api/state').json
        state['data']['partners'][0].update(archived=True, archiveReason='Тест')
        result = self.write(self.owner, state)
        self.assertEqual(result.status_code, 200, result.json)
        path = '/api/workspace-overview'
        summary = self.owner.get(path).json
        self.assertEqual(summary['taskCount'], 2)
        self.assertEqual([task['name'] for task in summary['due']], ['Задача команды', 'Задача сотрудника'])
        self.assertNotIn('data', summary)
        self.assertNotIn('topic', summary['due'][1])
        self.assertEqual(self.owner.get(path, query_string={'snapshot': summary['snapshot']}).json, {'unchanged': True})
        own = worker.get(path, query_string={'snapshot': summary['snapshot']}).json
        self.assertEqual(own['taskCount'], 1)
        self.assertEqual([task['id'] for task in own['reminders']], ['worker'])

        access = dict(sections=['overview'], actions=[], revision=0)
        self.assertEqual(self.post(self.owner, '/api/users/' + worker_id + '/access', access, 'PUT').status_code, 200)
        self.login(worker, 'worker', 'worker-changed-test-password')
        restricted = worker.get(path, query_string={'snapshot': own['snapshot']}).json
        self.assertEqual((restricted['taskCount'], restricted['due'], restricted['reminders']), (0, [], []))

    def verify_cold_company(self, cid, inn, status='ACTIVE'):
        import io
        from unittest.mock import patch

        body = json.dumps({'suggestions':[{'data':{'inn':inn,'state':{'status':status}}}]}).encode()
        with patch.dict(os.environ, {'DADATA_API_KEY':'test-key'}):
            with patch('urllib.request.urlopen', return_value=io.BytesIO(body)):
                return self.post(self.owner,'/api/cold/company/'+cid+'/verify',{})

    def test_cold_registry_blocks_unverified_and_bankrupt_calls(self):
        from datetime import datetime, timedelta
        from crm_workspace import MOSCOW

        worker, worker_id = self.ready_member()
        company = self.post(self.owner,'/api/cold/companies',
                            dict(name='Проверка',phone='+79998887766',inn='1234567890')).json
        cid = company['id']
        path = '/api/cold/company/'+cid
        self.assertEqual(self.post(self.owner,path+'/dial',{}).status_code,409)
        self.assertEqual(self.owner.get('/api/cold/companies').json['assignable'],0)
        self.assertEqual(self.verify_cold_company(cid,'1234567890').status_code,200)
        self.assertEqual(self.post(self.owner,path+'/dial',{}).json['number'],'+79998887766')
        day = (datetime.now(MOSCOW).date()+timedelta(days=1)).isoformat()
        batch = self.post(self.owner,'/api/cold/batches',dict(ids=[cid],assignee=worker_id,date=day,time='15:00'))
        self.assertEqual(batch.status_code,200,batch.json)
        # A fresh session models a later recheck after the request rate limit.
        self.login(self.owner,'admin','owner-changed-test-password')
        self.assertEqual(self.verify_cold_company(cid,'1234567890','BANKRUPT').json['status'],'Банкротство')
        self.assertEqual(self.post(self.owner,path+'/dial',{}).status_code,409)
        self.assertEqual(self.owner.get('/api/cold/companies').json['assignable'],0)
        card = self.owner.get(path).json['company']
        self.assertEqual(self.post(self.owner,'/api/cold/companies/'+cid,
            dict(version=card['version'],inn='0987654321'),'PATCH').status_code,200)
        self.assertEqual(self.owner.get(path).json['company']['registryStatus'],'')
        self.assertEqual(self.post(self.owner,path+'/dial',{}).status_code,409)
        self.assertEqual(worker.get('/api/cold/batches/'+batch.json['batchId']).json['blocked'],1)

    def test_cold_call_batch_mobile_callback_and_conversion(self):
        from datetime import datetime, timedelta
        from crm_workspace import MOSCOW

        worker, worker_id = self.ready_member()
        mobile = self.app.test_client()
        self.login(mobile, 'mobile:worker', 'worker-changed-test-password')
        tomorrow = (datetime.now(MOSCOW).date()+timedelta(days=1)).isoformat()
        company_data = dict(name='Перспективная компания', phone='+79991234567', inn='1234567890')
        created = self.post(self.owner, '/api/cold/companies', company_data)
        self.assertEqual(created.status_code, 200, created.json)
        cid = created.json['id']
        path = '/api/cold/company/'+cid
        self.assertEqual(self.post(self.owner, '/api/cold/companies', {**company_data,'phone':'89991234567'}).status_code, 409)
        self.assertEqual(worker.get('/api/cold/companies').json['total'], 0)
        self.assertEqual(worker.get(path).status_code, 404)
        self.assertEqual(self.post(worker,'/api/cold/companies',company_data).status_code,403)
        self.assertEqual(self.post(worker,'/api/cold/batches',{}).status_code,403)

        self.assertEqual(self.verify_cold_company(cid,company_data['inn']).status_code,200)
        selection = self.owner.get('/api/cold/companies').json['selection']
        assignment = dict(filters={}, selection=selection, assignee=worker_id, date=tomorrow, time='14:00')
        batch = self.post(self.owner, '/api/cold/batches', assignment)
        self.assertEqual(batch.status_code, 200, batch.json)
        bid, tid = batch.json['batchId'], batch.json['taskId']
        self.assertEqual(self.post(self.owner, '/api/cold/batches', assignment).status_code, 409)
        self.assertEqual(mobile.get('/api/cold/batches/'+bid).json['total'], 1)
        task_state = mobile.get('/api/state').json
        self.assertEqual(self.write(mobile, dict(revision=task_state['revision'],
                                                data=dict(taskId=tid,done=True))).status_code,403)
        card = mobile.get(path).json['company']
        self.assertEqual(self.post(mobile,path+'/result',dict(status='callback',version=card['version'])).status_code,400)
        payload=dict(status='callback',version=card['version'],date=tomorrow,time='15:00',comment='После обеда')
        saved = self.post(mobile,path+'/result',payload)
        self.assertEqual(saved.status_code,200,saved.json)
        self.assertEqual(self.post(mobile,path+'/result',payload).status_code,409)
        self.assertEqual(worker.get('/api/cold/batches/'+bid).json['done'],1)
        state = self.owner.get('/api/state').json
        self.assertFalse(any(row['id']==cid for row in state['data']['partners']))
        self.assertFalse(any(row.get('partner')==cid for row in state['data']['notes']))
        self.assertTrue(any(row.get('coldCompanyId')==cid and not row['done'] for row in state['data']['calls']))
        self.assertIn('После обеда',mobile.get(path).json['history'][0]['text'])
        self.assertEqual(self.post(worker,path+'/promote',{}).status_code,403)
        deal = self.post(worker,path+'/promote',dict(createDeal=True,origin='Москва',destination='Казань'))
        self.assertEqual(deal.status_code,200,deal.json)
        state = self.owner.get('/api/state').json['data']
        self.assertEqual(next(row for row in state['partners'] if row['id']==cid)['workById'],worker_id)
        self.assertEqual(next(row for row in state['deals'] if row['id']==deal.json['dealId'])['partnerId'],cid)
        self.assertTrue(any(row.get('partner')==cid and 'После обеда' in row['text'] for row in state['notes']))
        self.assertEqual(worker.get('/api/cold/companies').json['total'],0)
        self.assertEqual(self.post(self.owner,'/api/cold/move',dict(ids=[cid])).json['skipped'],[cid])

    def test_cold_import_pagination_and_existing_contacts_move(self):
        import io
        from openpyxl import Workbook

        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='old-cold',name='Из старой базы',phone='+79998887766',industry='Стройматериалы',contact='Иван'))
        state['data']['notes'].append(dict(id='old-call',partner='old-cold',date='2026-12-10',text='Первичный звонок'))
        self.assertEqual(self.write(self.owner,state).status_code,200)
        result = self.post(self.owner,'/api/cold/move',dict(ids=['old-cold']))
        self.assertEqual(result.json['moved'],['old-cold'])
        self.assertEqual(self.owner.get('/api/cold/company/old-cold').json['history'][0]['text'],'Первичный звонок')
        moved = self.owner.get('/api/cold/companies').json['companies'][0]
        self.assertEqual((moved['industry'],moved['contact']),('Стройматериалы','Иван'))
        book = Workbook()
        sheet = book.active
        sheet.append(['Компания','Телефон','Отрасль','Контактное лицо'])
        for index in range(43):
            sheet.append([f'Тест {index:02d}', f'+790000000{index:02d}','Упаковка','Анна'])
        sheet.append(['Совпадение','89998887766'])
        sheet.append(['Без телефона',''])
        def upload_cold(commit):
            stream = io.BytesIO()
            book.save(stream)
            stream.seek(0)
            csrf = self.owner.get('/api/session').json['csrf']
            return self.owner.post('/api/cold/import',data=dict(commit=commit,file=(stream,'test.xlsx')),
                headers={'X-CSRF-Token':csrf})
        preview = upload_cold('0')
        self.assertEqual(preview.status_code,200,preview.json)
        self.assertEqual(tuple(preview.json[k] for k in ('addedCount','duplicateCount','errorCount')),(43,1,1))
        self.assertEqual(self.owner.get('/api/cold/companies').json['total'],1)
        self.assertEqual(upload_cold('1').status_code,200)
        self.assertEqual(len(self.owner.get('/api/cold/companies').json['companies']),40)
        self.assertEqual(len(self.owner.get('/api/cold/companies?page=2').json['companies']),4)
        self.assertEqual(self.owner.get('/api/cold/companies',query_string={'q':'Тест 42'}).json['total'],1)
        matched = self.owner.get('/api/cold/companies',query_string={'q':'Упаковка'}).json
        self.assertEqual(matched['total'],43)
        self.assertEqual(matched['companies'][0]['contact'],'Анна')

    def test_do_not_call_cancels_callback_and_excludes_assignment(self):
        from datetime import datetime, timedelta
        from crm_workspace import MOSCOW

        worker, worker_id = self.ready_member()
        tomorrow = (datetime.now(MOSCOW).date()+timedelta(days=1)).isoformat()
        result = self.post(self.owner,'/api/cold/companies',dict(name='Стоп-звонок',phone='+79998887766',inn='1234567890'))
        cid = result.json['id']
        path = '/api/cold/company/'+cid
        self.assertEqual(self.verify_cold_company(cid,'1234567890').status_code,200)
        for status in ('no_contact','contacted','callback','do_not_call'):
            version = self.owner.get(path).json['company']['version']
            saved = self.post(self.owner,path+'/result',dict(status=status,version=version,date=tomorrow,time='15:00'))
            self.assertEqual(saved.status_code,200,saved.json)
        company = self.owner.get(path).json['company']
        self.assertEqual(company['nextAt'],'')
        self.assertEqual(company['status'],'do_not_call')
        tasks = [task for task in self.owner.get('/api/state').json['data']['calls'] if task.get('coldCompanyId')==cid]
        self.assertEqual([task['workStatus'] for task in tasks],['cancelled'])
        self.assertEqual(self.post(self.owner,path+'/result',dict(status='contacted',version=company['version'])).status_code,409)
        filters = self.owner.get('/api/cold/companies').json
        self.assertEqual((filters['total'],filters['assignable']),(1,0))
        data = dict(assignee=worker_id,date=tomorrow,time='15:00')
        self.assertEqual(self.post(self.owner,'/api/cold/batches',dict(data,ids=[cid],reassign=True)).status_code,409)
        self.assertEqual(self.post(self.owner,'/api/cold/batches',dict(data,filters={},selection=filters['selection'])).status_code,400)

    def test_sales_template_seed_and_separate_edit_permission(self):
        worker, worker_id = self.ready_member()
        path = '/api/templates'
        initial = self.owner.get(path).json
        objections = [card for card in initial['templates'] if card['type']=='Возражение']
        self.assertTrue(any(card['id']=='ksg-carrier-call-checklist' for card in initial['templates']))
        self.assertTrue(all('Сергей' not in card['text'] for card in initial['templates']))
        self.assertEqual(len(objections),17)
        self.assertEqual(worker.get(path).status_code,200)
        changed = dict(objections[0],name='Согласованное возражение',revision=initial['revision'])
        self.assertEqual(self.post(worker,path,changed,'PUT').status_code,403)
        snapshot = worker.get('/api/state').json
        snapshot['data']['templates'][0]['text']='Прямая запись'
        self.assertEqual(self.write(worker,snapshot).status_code,403)
        policy = dict(sections=['templates'],actions=['templates.edit'],revision=0)
        self.assertEqual(self.post(self.owner,'/api/users/'+worker_id+'/access',policy,'PUT').status_code,200)
        self.login(worker,'worker','worker-changed-test-password')
        self.assertEqual(self.post(worker,path,changed,'PUT').status_code,200)
        self.assertEqual(self.post(worker,path,changed,'PUT').status_code,409)
        restarted = create_app(self.config).test_client()
        self.login(restarted,'admin','owner-changed-test-password')
        stored = restarted.get(path).json['templates']
        self.assertEqual(len(stored),len(initial['templates']))
        self.assertEqual(next(card['name'] for card in stored if card['id']==changed['id']),changed['name'])

    def test_partner_related_records_and_move_reasons(self):
        import io
        worker, worker_id = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='linked-company',name='Проверка связей'))
        state['data']['items'].append(dict(id='linked-cargo',kind='cargo',name='Груз',partnerId='linked-company',
                                          **{'from':'Москва','to':'Казань'}))
        state['data']['deals'].append(dict(id='linked-deal',name='Сделка',status='Новая',partnerId='linked-company'))
        result = self.write(self.owner,state)
        self.assertEqual(result.status_code,200,result.json)
        path='/api/partners/linked-company/related'
        upload=self.upload(self.owner,'/api/documents',dict(revision='0',file=(io.BytesIO(b'Act'),'act.txt')))
        self.assertEqual(upload.status_code,201,upload.json)
        payload=dict(document=upload.json['id'])
        self.assertEqual(self.post(worker,path+'/documents',payload).status_code,403)
        self.assertEqual(self.post(self.owner,path+'/documents',payload).status_code,200)
        self.assertEqual(self.post(self.owner,path+'/documents',payload).status_code,200)
        records=self.owner.get(path).json['records']
        self.assertEqual({row['kind'] for row in records},{'cargo','deal','document'})
        self.assertEqual(len(records),3)
        self.assertEqual({row['kind'] for row in records if row['blocks']},{'cargo','deal'})
        self.assertTrue(worker.get(path).json['restricted'])
        self.assertNotIn('deal',{row['kind'] for row in worker.get(path).json['records']})
        moved=self.post(self.owner,'/api/cold/move',dict(ids=['linked-company'])).json
        self.assertEqual(moved['moved'],[])
        self.assertEqual({row['kind'] for row in moved['details'][0]['records']},{'cargo','deal'})
        self.assertEqual(self.app.test_client().get(path).status_code,401)

    def test_telephony_is_admin_only_and_disabled(self):
        worker, worker_id = self.ready_member()
        path = '/api/telephony/settings'
        initial = self.owner.get(path).json
        self.assertFalse(initial['enabled'])
        payload = dict(revision=initial['revision'], provider='Пилот', numbers={worker_id:'+7 (900) 000-00-01'})
        self.assertEqual(worker.get(path).status_code,403)
        self.assertEqual(self.post(worker,path,payload,'PUT').status_code,403)
        self.assertEqual(self.post(self.owner,path,dict(payload,enabled=True),'PUT').status_code,409)
        self.assertEqual(self.post(self.owner,path,payload,'PUT').status_code,200)
        saved = self.owner.get(path).json
        self.assertFalse(saved['enabled'])
        self.assertEqual(saved['provider'],'Пилот')
        self.assertEqual(next(row['number'] for row in saved['staff'] if row['id']==worker_id),'+79000000001')
        self.assertEqual(self.post(self.owner,path,payload,'PUT').status_code,409)
        self.assertEqual(self.post(self.owner,'/api/telephony/call',{},'POST').status_code,404)

    def test_carrier_routes_direction_rate_history_and_permissions(self):
        worker, member_id = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='route-carrier',name='Машины КСГ',
                                              role='Перевозчик',phone='+79000000001'))
        self.assertEqual(self.write(self.owner,state).status_code,200)
        path = '/api/carrier-routes'
        draft = dict(partnerId='route-carrier',origin='Москва',destination='Казань',body='Тент',
                     rate='45000',rateKind='preliminary',vat='excluded',reliability='verified',
                     vehicles='10',freeVehicles='2',availableFrom='2027-01-10',availableUntil='2027-01-12',
                     reviewOn='2020-01-01',capacity='20',payment='После выгрузки',paymentDays='15')
        self.assertEqual(self.post(worker,path,draft).status_code,403)
        saved = self.post(self.owner,path,draft)
        self.assertEqual(saved.status_code,200,saved.json)
        rid = saved.json['id']
        self.assertEqual(self.post(self.owner,path,{**draft,'origin':'  москва '}).status_code,409)
        self.assertEqual(self.post(self.owner,path,{**draft,'origin':'Казань','destination':'Москва'}).status_code,200)
        quote = {**draft,'revision':1,'rate':'47000','rateKind':'confirmed','vat':'included'}
        self.assertEqual(self.post(self.owner,path+'/'+rid,quote,'PUT').status_code,200)
        self.assertEqual(self.post(self.owner,path+'/'+rid,quote,'PUT').status_code,409)
        result = worker.get(path+'/'+rid).json
        self.assertEqual([row['kind'] for row in result['history']],['confirmed','preliminary'])
        self.assertEqual(result['route']['rates']['preliminary']['amount'],'45000.00')
        self.assertEqual(result['route']['rates']['confirmed']['amount'],'47000.00')
        found = worker.get(path,query_string=dict(origin='Москва',destination='Казань',
                           available='2027-01-11',due='1',rateKind='confirmed')).json
        self.assertEqual(found['total'],1)
        self.assertEqual(found['routes'][0]['partnerId'],'route-carrier')
        self.assertEqual(next(row['verified'] for row in found['targets'] if row['destination']=='Казань'),1)
        self.assertEqual(worker.get(path,query_string=dict(available='2027-01-15')).json['total'],0)
        comparison = dict(origin='Москва', destination='Казань', capacity='20', rateKind='confirmed',
                          compareVat='included', comparePayment='после выгрузки', compareDays='15')
        self.assertEqual(worker.get(path,query_string=comparison).json['analytics'],
                         dict(count=1, minimum='47000.00', maximum='47000.00', average='47000.00'))
        self.assertIsNone(worker.get(path,query_string={**comparison,'compareDays':'10'}).json['analytics'])
        self.assertEqual(worker.get(path,query_string={**comparison,'capacity':'21'}).json['total'],0)
        call_path = path+'/'+rid+'/calls'
        call = dict(id='a'*32, result='callback', stage='contact_confirmed',
                    source='ATI.SU', nextOn='2099-01-11', notes='Подтвердил обратные загрузки')
        self.assertEqual(self.post(worker,call_path,{**call,'nextOn':''}).status_code,400)
        self.assertEqual(self.post(worker,call_path,call).status_code,200)
        self.assertEqual(self.post(worker,call_path,call).status_code,200)
        detail = worker.get(path+'/'+rid).json
        self.assertEqual(detail['stage'],'contact_confirmed')
        self.assertEqual(len(detail['calls']),1)
        self.assertEqual(detail['calls'][0]['notes'],call['notes'])
        tasks = [task for task in worker.get('/api/state').json['data']['calls']
                 if task.get('partnerId')=='route-carrier']
        self.assertEqual([(task['date'], task['taskType']) for task in tasks],[('2099-01-11','Звонок')])
        self.assertEqual(self.post(self.owner,'/api/users/'+member_id+'/access',
                                  dict(sections=['partners'],actions=[],revision=0),'PUT').status_code,200)
        self.login(worker,'worker','worker-changed-test-password')
        self.assertEqual(self.post(worker,call_path,{**call,'id':'b'*32}).status_code,403)


    def test_carrier_inn_creates_and_reuses_partner(self):
        import io
        from unittest.mock import patch

        inn = '7707083893'
        data = dict(inn=inn, name={'short_with_opf':'ООО Тест'}, branch_type='MAIN',
                    address={'value':'г. Москва'}, kpp='770101001', ogrn='1027700000000',
                    state={'status':'ACTIVE'})
        lookup_path = '/api/carrier-routes/lookup'
        self.assertEqual(self.post(self.owner,lookup_path,{'inn':'7707083894'}).status_code,400)
        with patch.dict(os.environ, {'DADATA_API_KEY':'test-key'}):
            with patch('urllib.request.urlopen', return_value=io.BytesIO(
                    json.dumps({'suggestions':[{'data':data}]}).encode())):
                lookup = self.post(self.owner,lookup_path,{'inn':inn})
        self.assertEqual(lookup.status_code,200,lookup.json)
        self.assertEqual(lookup.json['company']['registryStatus'],'Действующая')
        self.assertEqual(lookup.json['partnerId'],'')
        route = dict(companyToken=lookup.json['token'],origin='Москва',destination='Казань',body='Тент')
        self.assertEqual(self.post(self.owner,'/api/carrier-routes',route).status_code,200)
        self.assertEqual(self.post(self.owner,'/api/carrier-routes',route).status_code,409)
        self.assertEqual(self.post(self.owner,'/api/carrier-routes',{**route,'destination':'Клин'}).status_code,200)
        partners = self.owner.get('/api/state').json['data']['partners']
        matches = [p for p in partners if p.get('inn')==inn]
        self.assertEqual(len(matches),1)
        self.assertEqual(matches[0]['name'],'ООО Тест')
        self.assertEqual(matches[0]['registryStatus'],'Действующая')

    def test_quick_task_without_deadline_and_deal_scope(self):
        worker, worker_id = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['deals'].extend([
            dict(id='task-own-deal', name='Рейс исполнителя', status='Новая', assigneeId=worker_id),
            dict(id='task-other-deal', name='Чужой рейс', status='Новая', assigneeId=''),
        ])
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        state = worker.get('/api/state').json
        task = dict(id='quick-task', name='Уточнить ставку', taskType='Прочее',
                    workStatus='working', priority='high', dealId='task-other-deal')
        state['data']['calls'].append(task)
        self.assertEqual(self.write(worker, state).status_code, 403)
        task['dealId'] = 'task-own-deal'
        saved = self.write(worker, state)
        self.assertEqual(saved.status_code, 200, saved.json)
        saved_state = saved.json
        persisted = next(t for t in saved_state['data']['calls'] if t['id'] == 'quick-task')
        self.assertEqual(persisted['createdBy'], worker_id)
        self.assertEqual(persisted['workStatus'], 'working')
        persisted['createdBy'] = 'somebody-else'
        self.assertEqual(self.write(worker, saved_state).status_code, 403)

    def test_task_checklist_and_subtask_access(self):
        import json
        worker, worker_id = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['calls'].append(dict(id='parent-task', name='Подобрать три машины',
            taskType='Прочее', checklist=json.dumps([dict(text=' Собрать ставки ', done=True)])))
        saved = self.write(self.owner, state)
        self.assertEqual(saved.status_code, 200, saved.json)
        state = saved.json
        parent = next(t for t in state['data']['calls'] if t['id'] == 'parent-task')
        self.assertEqual(json.loads(parent['checklist']), [dict(text='Собрать ставки', done=True)])
        state['data']['calls'].append(dict(id='subtask', name='Проверить перевозчика',
            parentTaskId='parent-task', assigneeId=worker_id, date='2026-12-16', time='12:00'))
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        own = worker.get('/api/state').json
        self.assertEqual([t['id'] for t in own['data']['calls']], ['subtask'])
        own['data']['calls'].append(dict(id='forged-subtask', name='Чужая задача',
            parentTaskId='parent-task', assigneeId=worker_id))
        self.assertEqual(self.write(worker, own).status_code, 403)
        own['data']['calls'].pop()
        own['data']['calls'][0]['checklist'] = '[{"text":"Договор","done":"да"}]'
        self.assertEqual(self.write(worker, own).status_code, 400)

    def test_deadline_history_and_approval_preserve_the_active_deadline(self):
        worker, worker_id = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['calls'].append(dict(id='deadline-task', name='Проверить перевозчика',
            assigneeId=worker_id, date='2026-12-16', time='12:00', deadlineApproval=True))
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        path = '/api/calls/deadline-task/deadlines'
        worker_state = worker.get('/api/state').json
        task = next(item for item in worker_state['data']['calls'] if item['id'] == 'deadline-task')
        task['date'] = '2026-12-17'
        self.assertEqual(self.write(worker, worker_state).status_code, 400)
        task['deadlineReason'] = 'Перевозчик готовит документы'
        pending_state = self.write(worker, worker_state)
        self.assertEqual(pending_state.status_code, 200, pending_state.json)
        report = worker.get(path).json
        self.assertEqual(report['initial'], ['2026-12-16', '12:00'])
        request_id = report['events'][0]['id']
        self.assertEqual(report['events'][0]['status'], 'pending')
        worker_state = pending_state.json
        task = next(item for item in worker_state['data']['calls'] if item['id'] == 'deadline-task')
        self.assertEqual(task['date'], '2026-12-16')
        task.update(deadlineDecision='approved', deadlineRequestId=request_id)
        self.assertEqual(self.write(worker, worker_state).status_code, 403)

        owner_state = self.owner.get('/api/state').json
        task = next(item for item in owner_state['data']['calls'] if item['id'] == 'deadline-task')
        task.update(deadlineDecision='rejected', deadlineRequestId='stale-request')
        self.assertEqual(self.write(self.owner, owner_state).status_code, 409)
        task['deadlineRequestId'] = request_id
        self.assertEqual(self.write(self.owner, owner_state).status_code, 200)
        self.assertEqual(worker.get(path).json['events'][0]['status'], 'rejected')

        worker_state = worker.get('/api/state').json
        task = next(item for item in worker_state['data']['calls'] if item['id'] == 'deadline-task')
        task.update(date='2026-12-18', deadlineReason='Подтвердили новый срок')
        self.assertEqual(self.write(worker, worker_state).status_code, 200)
        request_id = worker.get(path).json['events'][-1]['id']
        owner_state = self.owner.get('/api/state').json
        task = next(item for item in owner_state['data']['calls'] if item['id'] == 'deadline-task')
        task.update(deadlineDecision='approved', deadlineRequestId=request_id)
        result = self.write(self.owner, owner_state)
        self.assertEqual(result.status_code, 200, result.json)
        task = next(item for item in result.json['data']['calls'] if item['id'] == 'deadline-task')
        self.assertEqual(task['date'], '2026-12-18')
        self.assertNotIn('deadlineReason', task)
        self.assertEqual([event['status'] for event in worker.get(path).json['events']], ['rejected', 'approved'])

    def test_task_control_groups_and_administrator_access(self):
        from datetime import datetime, timedelta
        from crm_workspace import MOSCOW

        worker, worker_id = self.ready_member()
        today = datetime.now(MOSCOW).date()
        previous = (today - timedelta(days=1)).isoformat()
        upcoming = (today + timedelta(days=1)).isoformat()
        far = (today + timedelta(days=12)).isoformat()
        initial = self.owner.get('/api/state').json
        initial['data']['calls'] = [
            dict(id='control-late', name='Проверить перевозчика', date=previous, time='12:00',
                 deadlineApproval=True, assigneeId=worker_id),
            dict(id='control-soon', name='Проверить оплату', date=upcoming, time='12:00'),
            dict(id='control-far', name='Следующая перевозка', date=far, time='12:00'),
            dict(id='control-complete', name='Готово', date=previous, time='12:00', done=True),
            dict(id='control-cancelled', name='Отмена', date=previous, time='12:00', workStatus='cancelled'),
        ]
        self.assertEqual(self.write(self.owner, initial).status_code, 200)
        worker_state = worker.get('/api/state').json
        worker_state['data']['calls'][0].update(date=upcoming, deadlineReason='Срок уточняется')
        self.assertEqual(self.write(worker, worker_state).status_code, 200)
        path = '/api/calls/control'
        self.assertEqual(worker.get(path).status_code, 403)
        groups = self.owner.get(path).json
        self.assertEqual([item['id'] for item in groups['overdue']], ['control-late'])
        self.assertEqual([item['id'] for item in groups['upcoming']], ['control-soon'])
        self.assertEqual([item['id'] for item in groups['requests']], ['control-late'])
        request = groups['requests'][0]['request']
        self.assertEqual(request['proposed'], [upcoming, '12:00'])
        self.assertEqual(request['reason'], 'Срок уточняется')
        current = self.owner.get('/api/state').json
        current['data']['calls'][0].update(deadlineDecision='approved', deadlineRequestId=request['id'])
        self.assertEqual(self.write(self.owner, current).status_code, 200)
        updated = self.owner.get(path).json
        self.assertFalse(updated['requests'])
        self.assertFalse(updated['overdue'])
        self.assertEqual({item['id'] for item in updated['upcoming']}, {'control-soon', 'control-late'})

    def test_task_result_required_review_and_return(self):
        worker, worker_id = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['calls'].append(dict(id='review-task', name='Проверить перевозчика',
                                          assigneeId=worker_id, reviewRequired=True))
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        worker_state = worker.get('/api/state').json
        task = worker_state['data']['calls'][0]
        task['done'] = True
        self.assertEqual(self.write(worker, worker_state).status_code, 403)
        task.update(done=False, reviewAction='submit', result='  ')
        self.assertEqual(self.write(worker, worker_state).status_code, 400)
        task['result'] = 'Документы проверены'
        self.assertEqual(self.write(worker, worker_state).status_code, 200)
        group = self.owner.get('/api/calls/control').json['reviews']
        self.assertEqual([(item['id'], item['result']) for item in group],
                         [('review-task', 'Документы проверены')])
        worker_state = worker.get('/api/state').json
        worker_state['data']['calls'][0]['reviewAction'] = 'accept'
        self.assertEqual(self.write(worker, worker_state).status_code, 403)
        owner_state = self.owner.get('/api/state').json
        task = next(item for item in owner_state['data']['calls'] if item['id'] == 'review-task')
        task.update(reviewAction='return', reviewResponse='Проверить срок страхования')
        self.assertEqual(self.write(self.owner, owner_state).status_code, 200)
        worker_state = worker.get('/api/state').json
        task = worker_state['data']['calls'][0]
        self.assertEqual(task['reviewComment'], 'Проверить срок страхования')
        task.update(reviewAction='submit', result='Страховка действительна')
        self.assertEqual(self.write(worker, worker_state).status_code, 200)
        owner_state = self.owner.get('/api/state').json
        task = next(item for item in owner_state['data']['calls'] if item['id'] == 'review-task')
        task['reviewAction'] = 'accept'
        self.assertEqual(self.write(self.owner, owner_state).status_code, 200)
        self.assertTrue(worker.get('/api/state').json['data']['calls'][0]['done'])
        self.assertFalse(self.owner.get('/api/calls/control').json['reviews'])

    def test_deal_report_and_visibility(self):
        import io
        from openpyxl import load_workbook
        member, member_id = self.ready_member()
        owner_id = self.owner.get('/api/session').json['user']['id']
        state = self.owner.get('/api/state').json
        state['data']['deals'] = [
            dict(id='own', name='=Ставка', status='Выполнена', assigneeId=member_id,
                 closedDate='2025-01-02', client=11000, carrier=8000),
            dict(id='other', name='Чужой рейс', status='Выполнена', assigneeId=owner_id,
                 closedDate='2025-01-03', client=20000, carrier=12000),
            dict(id='cancelled', name='Отмена', status='Не состоялась', assigneeId=member_id,
                 cancelReason='Заказчик отменил', closedDate='2025-01-04', client=4000, carrier=3000),
        ]
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        own = member.get('/api/state').json
        self.assertEqual([row['id'] for row in own['data']['deals']], ['own', 'cancelled'])
        mobile = self.app.test_client()
        self.login(mobile, 'mobile:worker', 'worker-changed-test-password')
        self.assertEqual(mobile.get('/api/state').json['data']['deals'], own['data']['deals'])
        own['data']['deals'].append(state['data']['deals'][1])
        self.assertEqual(self.write(member, own).status_code, 403)
        own['data']['deals'].pop()
        self.assertEqual(self.write(member, own).status_code, 200)
        suffix = '?mode=month&period=2025-01'
        path = '/api/deals/report'
        self.assertEqual(member.get(path + suffix).json['summary']['count'], 1)
        self.assertEqual(self.owner.get(path + suffix).json['summary']['spread'], '11000')
        self.assertEqual(member.get(path + suffix + '&assignee=' + owner_id).status_code, 403)
        book = load_workbook(io.BytesIO(member.get(path + '.xlsx' + suffix).data))
        self.assertEqual(book.active['B2'].value, '=Ставка')
        self.assertEqual(book.active['B2'].data_type, 's')
        self.assertEqual(book.active.max_row, 3)

    def test_overview_staff_presence_keeps_last_seen_after_logout(self):
        worker, worker_id = self.ready_member()
        path = '/api/overview/presence'
        self.assertEqual(worker.get(path).status_code, 403)
        self.assertEqual(self.owner.get(path).json['staff'], [
            {'name': 'Логист', 'online': False, 'lastSeen': None},
        ])
        self.assertEqual(self.post(worker, '/api/presence', {}).status_code, 204)
        staff = self.owner.get(path).json['staff']
        self.assertTrue(staff[0]['online'])
        last_seen = staff[0]['lastSeen']
        self.assertIsInstance(last_seen, int)
        with self.app.crm_db() as q:
            q('UPDATE staff_live_sessions SET seen=?', (last_seen - 76,))
        self.assertFalse(self.owner.get(path).json['staff'][0]['online'])
        self.assertEqual(self.post(worker, '/api/presence', {}).status_code, 204)
        self.assertTrue(self.owner.get(path).json['staff'][0]['online'])
        self.assertEqual(self.post(worker, '/api/logout', {}).status_code, 200)
        after = self.owner.get(path).json['staff'][0]
        self.assertFalse(after['online'])
        self.assertGreaterEqual(after['lastSeen'], last_seen)
        with self.app.crm_db() as q:
            q('UPDATE users SET active=0 WHERE id=?', (worker_id,))
        self.assertEqual(self.owner.get(path).json['staff'], [])

    def test_employee_access_blocks_direct_requests_and_keeps_hidden_records(self):
        worker, worker_id = self.ready_member()
        uid = '/api/users/' + worker_id + '/access'
        state = self.owner.get('/api/state').json
        state['data']['items'] = [dict(id='private-cargo', kind='cargo', name='Внутренняя заявка',
                                     **{'from': 'Москва', 'to': 'Тула'})]
        state['data']['deals'] = [
            dict(id='team-deal', name='Командная сделка', status='Новая'),
            dict(id='worker-deal', name='Своя сделка', status='Новая', assigneeId=worker_id),
        ]
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        initial = self.owner.get(uid).json
        self.assertIn('documents', initial['access']['sections'])
        self.assertEqual(worker.get(uid).status_code, 403)
        scoped = dict(sections=['deals', 'leads'], actions=['deals.view_all', 'deals.assign', 'leads.assign'], revision=0)
        self.assertEqual(self.post(worker, uid, scoped, 'PUT').status_code, 403)
        self.assertEqual(self.post(self.owner, uid, scoped, 'PUT').status_code, 200)
        self.assertEqual(worker.get('/api/state').status_code, 401)
        self.login(worker, 'worker', 'worker-changed-test-password')
        self.assertEqual(self.post(self.owner, uid, scoped, 'PUT').status_code, 409)
        self.assertEqual(worker.get('/api/documents').status_code, 403)
        self.assertEqual(worker.get('/api/chat/unread').status_code, 403)
        self.assertEqual(worker.get('/api/contracts').status_code, 403)
        self.assertEqual(worker.get('/api/ai-logistics/history').status_code, 403)
        self.assertEqual(worker.get('/api/deals/report.xlsx').status_code, 403)
        self.assertEqual(worker.get('/api/leads?view=all').status_code, 403)
        self.assertEqual(worker.get('/api/task-assignees').status_code, 200)
        view = worker.get('/api/state').json
        self.assertEqual(view['data']['items'], [])
        self.assertEqual(len(view['data']['deals']), 2)
        view['data']['deals'][0]['name'] = 'Недопустимое изменение'
        self.assertEqual(self.write(worker, view).status_code, 403)
        view = worker.get('/api/state').json
        view['data']['items'] = state['data']['items']
        self.assertEqual(self.write(worker, view).status_code, 403)
        view = worker.get('/api/state').json
        own = next(deal for deal in view['data']['deals'] if deal['id'] == 'worker-deal')
        own['name'] = 'Допустимое изменение'
        self.assertEqual(self.write(worker, view).status_code, 200)
        fresh = self.owner.get('/api/state').json['data']
        self.assertEqual(fresh['items'][0]['id'], 'private-cargo')
        self.assertEqual(fresh['deals'][0]['name'], 'Командная сделка')
        view = worker.get('/api/state').json
        view['data']['deals'][0]['assigneeId'] = worker_id
        self.assertEqual(self.write(worker, view).status_code, 200)

        incoming = dict(requestId='01234567-aaaa-bbbb-cccc-0123456789ab', name='Клиент',
                        phone='+79991234567', **{'from': 'Москва', 'to': 'Тула'})
        visitor = self.app.test_client()
        self.assertEqual(visitor.post('/api/lead', json=incoming, headers={'Origin': 'https://ksg-logistics.ru'}).status_code, 201)
        route = '/api/leads/' + incoming['requestId']
        assignee = self.owner.get('/api/session').json['user']['id']
        self.assertEqual(self.post(worker, route, dict(action='assign', version=0, assignee=assignee), 'PATCH').status_code, 200)
        self.assertEqual(worker.get(route).json, {'assigned': True, 'responsible': self.owner.get('/api/session').json['user']['name']})
        self.assertEqual(self.post(worker, route, dict(action='convert', version=1), 'PATCH').status_code, 409)

    def test_website_lead_intake_claim_and_conversion(self):
        member, member_id = self.ready_member()
        public = self.app.test_client()
        origin = {'Origin': 'https://ksg-logistics.ru'}
        form = dict(requestId='01234567-aaaa-bbbb-cccc-0123456789ab', name='Клиент',
                    phone='+7 999 111-22-33', email='lead@example.org',
                    **{'from': 'Москва', 'to': 'Казань', 'cargo': 'Паллеты 10 т'})
        self.assertEqual(public.post('/api/lead', json=form).status_code, 403)
        self.assertEqual(public.options('/api/lead', headers=origin).status_code, 204)
        self.assertEqual(public.post('/api/lead', json=form, headers=origin).status_code, 201)
        duplicate = public.post('/api/lead', json=form, headers=origin)
        self.assertEqual(duplicate.status_code, 200)
        self.assertEqual(duplicate.headers.get('Access-Control-Allow-Origin'), origin['Origin'])
        self.assertEqual(public.get('/api/leads').status_code, 401)
        self.assertEqual(member.get('/api/leads?view=all').status_code, 403)
        queue = member.get('/api/leads').json
        self.assertEqual(queue['counts']['queue'], 1)
        self.assertNotIn('phone', queue['leads'][0])
        path = '/api/leads/' + form['requestId']
        assigned = self.post(self.owner, path, dict(action='assign', version=0, assignee=member_id), 'PATCH')
        self.assertEqual(assigned.status_code, 200)
        self.assertEqual(self.post(member, path, dict(action='claim',version=0), 'PATCH').status_code, 409)
        released = self.post(self.owner, path, dict(action='assign',version=1,assignee=None),'PATCH')
        self.assertEqual(released.status_code, 200)
        claim = self.post(member, path, dict(action='claim', version=2), 'PATCH')
        self.assertEqual(claim.status_code, 200)
        self.assertEqual(member.get('/api/leads?view=mine').json['leads'][0]['phone'], form['phone'])
        deal = self.post(member, path, dict(action='convert', version=3), 'PATCH')
        self.assertEqual(deal.status_code, 201)
        self.assertEqual(self.post(member,path,dict(action='convert',version=3),'PATCH').json, deal.json)
        rows = [row for row in member.get('/api/state').json['data']['deals'] if row['id']==deal.json['dealId']]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['name'], 'Москва → Казань')

    def test_import_validation(self):
        state=self.owner.get('/api/state').json
        state['data']['notes']=[dict(id="');alert(1)//",text='bad',date='',partner='')]
        self.assertEqual(self.post(self.owner,'/api/state',state,method='PUT').status_code,400)
        state['data']['notes']=[dict(id='same',text='1',date='',partner=''),dict(id='same',text='2',date='',partner='')]
        self.assertEqual(self.post(self.owner,'/api/state',state,method='PUT').status_code,400)
        self.assertEqual(self.owner.get('/api/state').json['revision'],0)
    def test_reset_revokes_sessions(self):
        c=self.member()
        uid=next(u['id'] for u in self.owner.get('/api/users').json['users'] if u['login']=='worker')
        self.assertEqual(self.post(self.owner,'/api/users/'+uid,dict(password='new-temporary-password'),method='PATCH').status_code,200)
        self.assertEqual(c.get('/api/session').json['user'],None)
        self.assertEqual(self.post(c,'/api/login',dict(login='worker',password='worker-initial-test-password')).status_code,401)
        self.login(c,'worker','new-temporary-password')
        self.assertEqual(c.get('/api/state').status_code,403)
    def test_lockout(self):
        c=self.app.test_client()
        for _ in range(10):
            self.assertEqual(self.post(c,'/api/login',dict(login='nobody',password='wrong')).status_code,401)
        self.assertEqual(self.post(c,'/api/login',dict(login='nobody',password='wrong')).status_code,429)
    def test_admin_cannot_manage_user_accounts(self):
        self.assertEqual(self.post(self.owner,'/api/users',dict(login='manager',name='Администратор',password='manager-initial-password',role='admin')).status_code,201)
        c=self.app.test_client()
        self.login(c,'manager','manager-initial-password')
        self.post(c,'/api/password',dict(old='manager-initial-password',password='manager-changed-password'))
        self.login(c,'manager','manager-changed-password')
        self.assertEqual(c.get('/api/users').status_code,403)
        owner=next(u for u in self.owner.get('/api/users').json['users'] if u['role']=='owner')
        self.assertEqual(self.post(c,'/api/users/'+owner['id'],dict(active=False),method='PATCH').status_code,403)
        self.assertEqual(self.post(c,'/api/users',dict(login='newadmin',name='Another',password='newadmin-test-password',role='admin')).status_code,403)
    def test_owner_edits_and_deletes_member(self):
        worker = self.member()
        users = self.owner.get('/api/users').json['users']
        uid = next(u['id'] for u in users if u['login'] == 'worker')
        path = '/api/users/' + uid
        self.assertEqual(self.post(self.owner, path, dict(login='admin'), method='PATCH').status_code, 409)
        self.assertEqual(self.post(self.owner, path, dict(name=''), method='PATCH').status_code, 400)
        self.assertEqual(self.post(self.owner, path, dict(name='Новое имя', login='newworker'), method='PATCH').status_code, 200)
        self.assertIsNone(worker.get('/api/session').json['user'])
        edited = next(u for u in self.owner.get('/api/users').json['users'] if u['id'] == uid)
        self.assertEqual((edited['name'], edited['login']), ('Новое имя', 'newworker'))
        self.login(worker, 'newworker', 'worker-initial-test-password')
        with self.app.crm_db() as q:
            q('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?,?)',
              ('doc-user', 'test.txt', 1, 'YQ==', 'pending', 0, uid, 'Логист', 1, ''))
        state = self.owner.get('/api/state').json
        for u in users:
            if u['role'] != 'member':
                self.assertEqual(self.post(self.owner, '/api/users/' + u['id'], {}, method='DELETE').status_code, 403)
        self.assertEqual(self.post(self.owner, path, {}, method='DELETE').status_code, 200)
        self.assertIsNone(worker.get('/api/session').json['user'])
        self.assertNotIn(uid, [u['id'] for u in self.owner.get('/api/users').json['users']])
        self.assertEqual(self.post(self.owner, path, {}, method='DELETE').status_code, 404)
        self.assertEqual(self.post(self.owner, path, dict(active=True), method='PATCH').status_code, 404)
        self.assertEqual(self.post(worker, '/api/login', dict(login='newworker', password='worker-initial-test-password')).status_code, 401)
        self.assertEqual(self.owner.get('/api/state').json, state)
        with self.app.crm_db() as q:
            self.assertEqual(q('SELECT uploader_id FROM documents WHERE id=?', ('doc-user',)).fetchone()['uploader_id'], uid)
        self.assertEqual(self.post(self.owner, '/api/users', dict(name='Replacement', login='newworker', password='replacement-password')).status_code, 201)

    def test_health_and_hashed_passwords(self):
        self.assertEqual(self.owner.get('/healthz').status_code,200)
        with self.app.crm_db() as q:
            row=q('SELECT password FROM users WHERE login=?',('admin',)).fetchone()
            self.assertNotIn('owner-changed-test-password',row['password'])
            self.assertTrue(row['password'].startswith('scrypt:'))
        self.assertGreaterEqual(len(self.owner.get('/api/audit').json['events']),3)

    def ready_member(self):
        member = self.member()
        self.post(member, '/api/password', dict(old='worker-initial-test-password', password='worker-changed-test-password'))
        user = self.login(member, 'worker', 'worker-changed-test-password')['user']
        return member, user['id']

    def upload(self, client, path, data):
        csrf = client.get('/api/session').json['csrf']
        return client.post(path, data=data, headers={'X-CSRF-Token': csrf})

    def write(self, client, state):
        return self.post(client, '/api/state', state, 'PUT')

    def test_item_deletion_permissions_and_revision(self):
        member, _ = self.ready_member()
        state = self.owner.get('/api/state').json
        state['data']['items'] = [
            {'id': kind, 'name': 'Тестовая заявка', 'kind': kind, 'from': 'Москва', 'to': 'Тула'}
            for kind in ('cargo', 'truck')
        ]
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        for kind in ('cargo', 'truck'):
            path = f'/api/items/{kind}/deletion'
            state = member.get('/api/state').json
            revision = state['revision']
            mark = dict(action='mark', revision=revision, reason='Устарела')
            self.assertEqual(self.post(member, path, dict(action='delete', revision=revision)).status_code, 403)
            state['data']['items'] = [item for item in state['data']['items'] if item['id'] != kind]
            self.assertEqual(self.write(member, state).status_code, 403)
            self.assertEqual(self.post(member, path, mark).status_code, 200)
            self.assertEqual(self.post(member, path, mark).status_code, 409)
            latest = self.owner.get('/api/state').json
            item = next(item for item in latest['data']['items'] if item['id'] == kind)
            self.assertTrue(item['deletionRequested'])
            self.assertEqual(item['deletionReason'], 'Устарела')
            current = latest['revision']
            item.pop('deletionRequested')
            self.assertEqual(self.write(member, latest).status_code, 403)
            self.assertEqual(self.post(member, path, dict(action='cancel', revision=current)).status_code, 403)
            self.assertEqual(self.post(self.owner, path, dict(action='cancel', revision=current)).status_code, 200)
            self.assertEqual(self.post(self.owner, path, dict(action='delete', revision=current + 1)).status_code, 200)
        self.assertEqual(self.owner.get('/api/state').json['data']['items'], [])

    def test_partner_archive_contacts_existing_cards_and_excel(self):
        import io
        from openpyxl import Workbook

        state = self.owner.get('/api/state').json
        contacts = json.dumps([dict(phone='+70000000002', name='Анна', position='Логист', comment='После 10')])
        partner = dict(id='partner', name='Тестовая компания', inn='0000000000', role='Клиент',
                       phone='+70000000001', extraPhones=contacts)
        raw = state['data']
        raw['partners'].append(partner)
        with self.app.crm_db() as q:
            q('UPDATE workspace SET data=? WHERE id=1', (json.dumps(raw),))
        state = self.owner.get('/api/state').json
        self.assertEqual(state['data']['partners'][0]['role'], 'Грузоотправитель')
        target = state['data']['partners'][0]
        target['role'] = 'Оба'
        target.update(archived=True, archiveReason='  ')
        self.assertEqual(self.write(self.owner, state).status_code, 400)
        target['archived'] = False
        r = self.write(self.owner, state)
        self.assertEqual(r.status_code, 200, r.json)
        result = self.post(self.owner, '/api/partners/partner/work', dict(action='take', revision=r.json['revision']))
        self.assertEqual(result.status_code, 200, result.json)
        state = self.owner.get('/api/state').json
        state['data']['partners'][0].update(archived=True, archiveReason='Договор завершён')
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        state = self.owner.get('/api/state').json
        archived = state['data']['partners'][0]
        self.assertEqual((archived['role'], archived['phone'], archived['extraPhones']), ('Оба', partner['phone'], contacts))
        self.assertNotIn('workById', archived)
        self.assertIn('Договор завершён', state['data']['notes'][0]['text'])
        take = self.post(self.owner, '/api/partners/partner/work', dict(action='take', revision=state['revision']))
        self.assertEqual(take.status_code, 409)
        state['data']['partners'].append(dict(id='another', name='Другое название', inn='00000 00000'))
        self.assertEqual(self.write(self.owner, state).status_code, 409)
        book = Workbook()
        book.active.append(['Компания', 'ИНН'])
        book.active.append(['Импортированный дубль', '00000 00000'])
        book.active.append(['Тестовая компания', ''])
        stream = io.BytesIO()
        book.save(stream)
        stream.seek(0)
        result = self.upload(self.owner, '/api/import/excel', dict(file=(stream, 'contacts.xlsx'), mode='commit', revision=str(state['revision'])))
        self.assertEqual(result.status_code, 200, result.json)
        self.assertEqual((result.json['added'], result.json['skipped']), (0, 2))
        state['data']['partners'].pop()
        state['data']['partners'][0].update(archived=False, archiveReason='')
        restored = self.write(self.owner, state)
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(len(restored.json['data']['notes']), 2)

    def test_concurrent_workspace_writes_do_not_overwrite(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        clients = [self.owner, self.app.test_client()]
        self.login(clients[1], 'admin', 'owner-changed-test-password')
        barrier = Barrier(2)

        def save(index):
            client = clients[index]
            state = client.get('/api/state').json
            state['data']['notes'].append(dict(id=f'concurrent-{index}', text='Синтетическая запись'))
            barrier.wait(timeout=5)
            return self.write(client, state).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(save, [0, 1])), [200, 409])
        state = self.owner.get('/api/state').json
        self.assertEqual(state['revision'], 1)
        self.assertEqual(len(state['data']['notes']), 1)

    def test_archived_partner_preserves_tasks_and_blocks_queue(self):
        _, member_id = self.ready_member()
        mobile = self.app.test_client()
        self.login(mobile, 'mobile:worker', 'worker-changed-test-password')
        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='partner', name='Архивируемая компания'))
        state['data']['calls'].append(dict(id='cold', name='Холодный звонок', taskType='Холодный звонок',
            assigneeId=member_id, date='2026-12-05', time='10:00', partner='partner'))
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        self.assertEqual(len(mobile.get('/api/state').json['data']['calls']), 1)
        state = self.owner.get('/api/state').json
        state['data']['partners'][0].update(archived=True, archiveReason='Контакт завершён')
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        state = self.owner.get('/api/state').json
        self.assertEqual(len(state['data']['calls']), 1)
        self.assertEqual(mobile.get('/api/state').json['data']['calls'], [])
        self.assertEqual(self.write(mobile, dict(revision=state['revision'], data=dict(taskId='cold', done=True))).status_code, 403)
        state['data']['calls'].append(dict(id='fresh', name='Новый звонок', partner='partner'))
        self.assertEqual(self.write(self.owner, state).status_code, 409)

    def test_calendar_web_mobile_permissions_and_repeat(self):
        member, member_id = self.ready_member()
        mobile = self.app.test_client()
        self.login(mobile, 'mobile:worker', 'worker-changed-test-password')
        state = self.owner.get('/api/state').json
        state['data']['calls'] = [
            dict(id='private', name='Только для администратора', date='2026-12-01', time='10:00'),
            dict(id='scheduled', name='Встреча', taskType='Встреча', date='2026-12-02', time='09:00',
                 assigneeId=member_id, repeat='weekly', reminder='60', done=False),
        ]
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        state = member.get('/api/state').json
        self.assertEqual([c['id'] for c in state['data']['calls']], ['scheduled'])
        self.assertEqual(mobile.get('/api/state').json['data']['calls'], state['data']['calls'])
        self.assertEqual(self.post(member, '/api/calls/private/deletion', dict(action='mark', revision=state['revision'])).status_code, 404)
        state['data']['calls'][0]['assigneeId'] = ''
        self.assertEqual(self.write(member, state).status_code, 403)
        done = self.write(mobile, dict(revision=state['revision'], data=dict(taskId='scheduled', done=True)))
        self.assertEqual(done.status_code, 200, done.json)
        self.assertEqual(self.write(mobile, dict(revision=state['revision'], data=dict(taskId='scheduled', done=True))).status_code, 409)
        data = member.get('/api/state').json
        first, repeat = data['data']['calls']
        self.assertTrue(first['done'])
        self.assertEqual((repeat['date'], repeat['reminder'], repeat['done']), ('2026-12-09', '60', False))
        first['done'] = False
        self.assertEqual(self.write(member, data).status_code, 200)
        data = member.get('/api/state').json
        data['data']['calls'][0]['done'] = True
        self.assertEqual(len(self.write(member, data).json['data']['calls']), 2)
        self.assertEqual(len(self.owner.get('/api/state').json['data']['calls']), 3)

    def test_chat_files_read_receipts_private_and_mobile(self):
        import io

        member, member_id = self.ready_member()
        owner_id = self.owner.get('/api/session').json['user']['id']
        third = self.app.test_client()
        self.post(self.owner, '/api/users', dict(login='third', name='Третий', password='third-initial-test-password'))
        self.login(third, 'third', 'third-initial-test-password')
        self.post(third, '/api/password', dict(old='third-initial-test-password', password='third-changed-test-password'))
        self.login(third, 'third', 'third-changed-test-password')
        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='company', name='Компания'))
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        result = self.upload(self.owner, '/api/chat', dict(peer=member_id, text='Личное',
            kind='partners', card_id='company', file=(io.BytesIO(b'test file'), 'test.txt')))
        self.assertEqual(result.status_code, 201, result.json)
        mid = result.json['id']
        path = '/api/chat/files/' + mid
        self.assertEqual(third.get(path).status_code, 404)
        self.assertEqual(third.get('/api/chat?peer=' + owner_id).json['messages'], [])
        self.assertEqual(third.get('/api/chat/unread').json['conversations'], [])
        third_dialogs = third.get('/api/chat/dialogs').json['dialogs']
        self.assertFalse(any(d.get('preview') == 'Личное' for d in third_dialogs))
        dialogs = member.get('/api/chat/dialogs').json['dialogs']
        private = next(d for d in dialogs if d['peer'] == owner_id)
        self.assertEqual((private['preview'], private['count']), ('Личное', 1))
        self.assertEqual(member.get(path).data, b'test file')
        self.assertEqual(member.get('/api/chat?peer=' + owner_id).json['messages'][0]['card_id'], 'company')
        self.assertEqual(member.get('/api/chat/unread').json['conversations'][0]['count'], 1)
        self.assertEqual(self.post(member, '/api/chat/read', dict(ids=[mid])).status_code, 200)
        self.assertEqual(self.post(member, '/api/chat/read', dict(ids=[mid])).status_code, 200)
        self.assertEqual(member.get('/api/chat/unread').json['conversations'], [])
        dialogs = member.get('/api/chat/dialogs').json['dialogs']
        self.assertEqual(next(d for d in dialogs if d['peer'] == owner_id)['count'], 0)
        self.assertEqual(self.owner.get('/api/chat?peer=' + member_id).json['messages'][0]['read_count'], 1)
        mobile = self.app.test_client()
        self.login(mobile, 'mobile:worker', 'worker-changed-test-password')
        self.assertNotIn('card_id', mobile.get('/api/chat?peer=' + owner_id).json['messages'][0])
        self.assertEqual(self.post(mobile, '/api/chat', dict(text='Общий')).status_code, 201)
        self.assertEqual(third.get('/api/chat').json['messages'][0]['body'], 'Общий')

    def test_chat_history_cursor_stays_within_conversation(self):
        member, member_id = self.ready_member()
        owner_id = self.owner.get('/api/session').json['user']['id']
        with self.app.crm_db() as q:
            for index in range(201):
                q('INSERT INTO chat_messages VALUES (?,?,?,?,?,?)',
                  (f'group-{index:03}', owner_id, 'Владелец', '', str(index), 1000))
            q('INSERT INTO chat_messages VALUES (?,?,?,?,?,?)',
              ('private', owner_id, 'Владелец', member_id, 'Только получателю', 1000))
        first = member.get('/api/chat').json
        self.assertEqual(len(first['messages']), 200)
        remaining = member.get('/api/chat', query_string={'before': first['before']}).json
        self.assertEqual([m['id'] for m in remaining['messages']], ['group-000'])
        self.assertEqual(remaining['before'], '')
        self.assertEqual(member.get('/api/chat?peer=' + owner_id).json['messages'][0]['id'], 'private')

    def make_contract(self):
        import io
        from docx import Document

        self.app.config['CONTRACT_COMPANY'] = dict(name='Синтетическая КСГ', inn='0000000000')
        state = self.owner.get('/api/state').json
        state['data']['partners'].append(dict(id='customer', name='Тестовый заказчик', inn='1111111111', kpp='111111111'))
        state['data']['deals'].append(dict(id='deal', name='Маршрут', status='Новая', partnerId='customer'))
        self.assertEqual(self.write(self.owner, state).status_code, 200)
        template = Document()
        paragraph = template.add_paragraph('Договор {{num')
        paragraph.add_run('ber}}').bold = True
        template.add_paragraph('{{company.name}} / {{partner.name}} / {{partner.kpp}} / {{route}}')
        stream = io.BytesIO()
        template.save(stream)
        stream.seek(0)
        result = self.upload(self.owner, '/api/contracts/templates', dict(name='Шаблон', file=(stream, 'contract.docx')))
        self.assertEqual(result.status_code, 201, result.json)
        data = dict(template=result.json['id'], partner='customer', deal='deal', route='Москва – Тула', rate='10000')
        contract = self.post(self.owner, '/api/contracts', data)
        self.assertEqual(contract.status_code, 201, contract.json)
        return contract.json, data

    def test_contract_company_settings_permissions_and_generation(self):
        contract, data = self.make_contract()
        settings = self.owner.get('/api/contracts/company').json
        self.assertEqual(settings['revision'], 0)
        self.assertEqual(settings['company']['name'], 'Синтетическая КСГ')
        member, _ = self.ready_member()
        self.assertEqual(member.get('/api/contracts/company').status_code, 403)
        payload = dict(company=dict(settings['company'], name='Обновлённое название КСГ'), revision=0)
        self.assertEqual(self.post(member, '/api/contracts/company', payload, 'PUT').status_code, 403)
        self.assertEqual(self.post(self.owner, '/api/contracts/company', payload, 'PUT').status_code, 200)
        self.assertEqual(self.post(self.owner, '/api/contracts/company', payload, 'PUT').status_code, 409)
        result = self.post(self.owner, '/api/contracts', data)
        self.assertEqual(result.status_code, 201)
        registry = {c['id']: c for c in self.owner.get('/api/contracts').json['contracts']}
        self.assertEqual(registry[contract['id']]['snapshot']['company.name'], 'Синтетическая КСГ')
        self.assertEqual(registry[result.json['id']]['snapshot']['company.name'], 'Обновлённое название КСГ')

    def test_contract_generation_links_status_and_pdf(self):
        import io
        import shutil
        from docx import Document

        contract, data = self.make_contract()
        next_contract = self.post(self.owner, '/api/contracts', data).json
        self.assertNotEqual(contract['number'], next_contract['number'])
        cid = contract['id']
        path = '/api/contracts/' + cid
        response = self.owner.get(path + '/docx')
        self.assertEqual(response.status_code, 200)
        doc = Document(io.BytesIO(response.data))
        self.assertEqual(doc.paragraphs[0].text, 'Договор ' + contract['number'])
        self.assertIn('Тестовый заказчик / 111111111 / Москва – Тула', doc.paragraphs[1].text)
        self.assertEqual(len(self.owner.get('/api/contracts?partner=customer&deal=deal').json['contracts']), 2)
        self.assertEqual(self.owner.get('/api/contracts?deal=other').json['contracts'], [])
        status = dict(status='На согласовании', expected='Черновик')
        self.assertEqual(self.post(self.owner, path, status, 'PATCH').status_code, 200)
        self.assertEqual(self.post(self.owner, path, status, 'PATCH').status_code, 409)
        response = self.owner.get(path + '/pdf')
        self.assertEqual(response.status_code, 200 if shutil.which('libreoffice') else 503)
        if response.status_code == 200:
            self.assertTrue(response.data.startswith(b'%PDF-'))
            self.assertEqual(self.owner.get(path + '/pdf').data, response.data)

    def test_diadoc_adapter_signer_recipient_and_idempotency(self):
        from unittest.mock import Mock

        contract, _ = self.make_contract()
        cid = contract['id']
        self.assertEqual(self.owner.get('/api/diadoc/organizations?inn=1111111111').status_code, 503)
        member, _ = self.ready_member()
        self.assertEqual(member.get('/api/diadoc').status_code, 403)
        self.app.config['DIADOC'] = dict(token='fake-test-token', box='sender', signer='not-admin')
        path = '/api/diadoc/contracts/' + cid
        payload = dict(box='recipient', signature='dGVzdA==')
        self.assertEqual(self.post(self.owner, path, payload).status_code, 403)
        self.app.config['DIADOC']['signer'] = 'admin'
        with self.app.crm_db() as q:
            q('INSERT INTO contract_pdfs VALUES (?,?)', (cid, b'%PDF-mocked'))
        mock = Mock(side_effect=[
            ({'Organizations': [{'Boxes': [{'BoxId': 'wrong'}]}]}, 200),
            ({'Organizations': [{'Boxes': [{'BoxId': 'recipient'}]}]}, 200),
            ({'ToBoxId': 'recipient', 'MessageId': 'message', 'Entities': [{'EntityType': 'Attachment', 'EntityId': 'document'}]}, 200),
            ({'TaskId': 'task'}, 200), ({'Status': 'Success'}, 200),
            ({'Documents': []}, 200), ({'DocumentStatus': 'Signed'}, 200), (b'test', 200),
        ])
        self.app.config['DIADOC_TRANSPORT'] = mock
        self.assertEqual(self.post(self.owner, path, payload).status_code, 400)
        sent = self.post(self.owner, path, payload)
        self.assertEqual(sent.status_code, 201, sent.json)
        self.assertEqual(sent.json['entity_id'], 'document')
        self.assertEqual(mock.call_args.args[1], {'operationId': cid})
        self.assertEqual(mock.call_args.args[3]['DocumentAttachments'][0]['SignedContent']['Signature'], 'dGVzdA==')
        self.assertEqual(self.post(self.owner, path, payload).status_code, 200)
        self.assertEqual(mock.call_count, 3)
        self.assertEqual(self.post(self.owner, '/api/diadoc/invitations', dict(box='recipient')).json['TaskId'], 'task')
        self.assertEqual(self.owner.get('/api/diadoc/invitations/task').json['Status'], 'Success')
        self.assertEqual(self.owner.get('/api/diadoc/documents').json['Documents'], [])
        self.assertEqual(self.owner.get('/api/diadoc/documents/message/document').json['DocumentStatus'], 'Signed')
        self.assertEqual(self.owner.get('/api/diadoc/documents/message/document/file').data, b'test')

if __name__=='__main__':
    unittest.main(verbosity=2)
