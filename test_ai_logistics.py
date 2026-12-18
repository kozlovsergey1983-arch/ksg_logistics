import json
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from ai_logistics import today
from server import create_app


class LogisticsTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.app = create_app(dict(
            APP_ENV='test', SQLITE_PATH=folder.name + '/test.sqlite',
            DATABASE_URL=None, TESTING=True, AI_LOGISTICS_ENABLED=True,
            SECRET_KEY='isolated-tests-only-' * 3, ADMIN_PASSWORD='temporary-test-password',
        ))
        self.client = self.app.test_client()
        self.mutate('/login', {'login': 'admin', 'password': 'temporary-test-password'})
        self.mutate('/password', {'old': 'temporary-test-password', 'password': 'permanent-test-password'})
        self.mutate('/login', {'login': 'admin', 'password': 'permanent-test-password'})
        self.data = dict(weight='20', body='Тент', loadingDate=today().isoformat(),
                         client='120000', carrier='100000', extras='3000',
                         clientVatMode='none', carrierVatMode='none', paymentMode='on_delivery')
        self.data.update({'from': 'Москва', 'to': 'Тула'})

    def mutate(self, path, data):
        csrf = self.client.get('/api/session').json['csrf']
        return self.client.post('/api' + path, json=data, headers={'X-CSRF-Token': csrf})

    def analysis(self, **changes):
        response = self.mutate('/ai-logistics/analysis', dict(self.data, **changes))
        self.assertEqual(response.status_code, 201, response.json)
        return response.json

    def test_paid_search_reuses_results_and_keeps_history(self):
        self.app.config.update(APP_ENV='production', KSG_YANDEX_SEARCH_FOLDER='fixture',
                               KSG_YANDEX_SEARCH_KEY='fixture')
        url = '/ai-logistics/web-search'
        self.assertEqual(self.client.get('/api' + url + '/quota').json['remaining'], 100)
        with patch('ai_logistics.logistics_web.search', return_value=[]) as search, \
                patch('ai_logistics.checked_tariffs', return_value=[]):
            results = [self.mutate(url, dict(self.data, client=str(client))).json
                       for client in (120000, 150000)]
            self.assertEqual(search.call_count, 1)
            self.assertEqual([result['remaining'] for result in results], [99, 99])
            self.assertTrue(results[1]['cached'])
            self.assertNotEqual(results[0]['carrierBudget'], results[1]['carrierBudget'])
            with self.app.crm_db() as q:
                q('UPDATE logistics_search_locks SET started=started-86400')
                q('UPDATE logistics_search_history SET started=started-86400')
            fresh = self.mutate(url, self.data).json
            self.assertEqual(search.call_count, 2)
            self.assertEqual(fresh['remaining'], 98)
            self.assertEqual(len(fresh['history']), 1)
            self.assertEqual(fresh['history'][0]['terms']['to'], 'Тула')

    def test_paid_search_adds_grounded_gpt_metadata_and_reuses_it(self):
        self.app.config.update(APP_ENV='production', KSG_YANDEX_SEARCH_FOLDER='fixture',
                               KSG_YANDEX_SEARCH_KEY='fixture', OPENAI_API_KEY='fixture')
        url = '/ai-logistics/web-search'
        source = 'https://carrier.example/route'
        links = [dict(url=source, title='Тариф перевозчика', passages=['Тариф с НДС, оплата после выгрузки'])]
        tariffs = [dict(url=source, origin='carrier.example', amount=61000, minimum=False)]
        output = dict(sources=[dict(id=0, kind='tariff', kindEvidence='Тариф перевозчика',
                                    vatEvidence='с НДС', paymentEvidence='оплата после выгрузки',
                                    amount=1, url='https://unrelated.example/')])
        response = dict(choices=[dict(message=dict(content=json.dumps(output)))])
        with patch('ai_logistics.logistics_web.search', return_value=links), \
                patch('ai_logistics.checked_tariffs', return_value=[]), \
                patch('ai_logistics.logistics_web.search_tariffs', return_value=tariffs), \
                patch('ai_logistics.logistics_web.fetch', return_value=json.dumps(response).encode()) as gpt:
            first = self.mutate(url, self.data).json
            cached = self.mutate(url, self.data).json
            self.assertEqual(gpt.call_count, 1)
            self.assertTrue(cached['cached'])
            self.assertEqual(first['gptStatus'], 'ready')
            self.assertEqual(first['tariffs'], tariffs)
            self.assertEqual(cached['sourceMetadata'], first['sourceMetadata'])
            self.assertEqual(first['sourceMetadata'][source],
                             dict(kind='tariff', vat='с НДС', payment='оплата после выгрузки'))
            with self.app.crm_db() as q:
                q('UPDATE logistics_search_locks SET started=started-86400')
            gpt.side_effect = TimeoutError()
            fallback = self.mutate(url, self.data)
            self.assertEqual(fallback.status_code, 200)
            self.assertEqual(fallback.json['gptStatus'], 'unavailable')
            self.assertEqual(fallback.json['tariffs'], tariffs)

    def test_two_direct_tariffs_avoid_paid_search_and_fill_empty_history(self):
        self.app.config.update(APP_ENV='production', KSG_YANDEX_SEARCH_FOLDER='fixture',
                               KSG_YANDEX_SEARCH_KEY='fixture')
        url = '/ai-logistics/web-search'
        rates = [{'url': 'https://carrier-a.example/hub', 'amount': 61000},
                 {'url': 'https://carrier-b.example/hub', 'amount': 65000}]
        with patch('ai_logistics.logistics_web.search', return_value=[]) as search, \
                patch('ai_logistics.checked_tariffs', side_effect=[rates, [], rates]):
            fresh = self.mutate(url, dict(self.data, to='Казань')).json
            self.assertTrue(fresh['direct'])
            self.assertEqual(fresh['remaining'], 100)
            empty = self.mutate(url, self.data).json
            self.assertFalse(empty['tariffs'])
            recovered = self.mutate(url, self.data).json
            self.assertTrue(recovered['cached'])
            self.assertEqual(recovered['remaining'], 99)
            self.assertEqual([row['amount'] for row in recovered['tariffs']], [61000, 65000])
            self.assertIn('checkedAt', recovered['tariffs'][0])
            self.assertEqual(search.call_count, 1)

    def test_menu_retains_order_and_supports_reset(self):
        csrf = self.client.get('/api/session').json['csrf']
        headers = {'X-CSRF-Token': csrf}
        order = ['Календарь', 'Контрагенты']
        self.assertEqual(self.client.put('/api/menu', json={'order': order}, headers=headers).status_code, 200)
        self.assertEqual(self.client.get('/api/session').json['menuOrder'], order)
        self.assertEqual(self.client.put('/api/menu', json={'order': order * 2}, headers=headers).status_code, 400)
        self.assertEqual(self.client.put('/api/menu', json={'order': None}, headers=headers).status_code, 200)
        self.assertIsNone(self.client.get('/api/session').json['menuOrder'])

    def test_tax_and_transfer(self):
        response = self.analysis()
        analysis = response['analysis']
        self.assertEqual(analysis['result']['tax20'], '3400.00')
        self.assertEqual(analysis['result']['tax'], '3600.00')
        self.assertEqual(analysis['result']['profit'], '13400.00')
        self.assertEqual(response['market']['offer']['rangeMinor'], [])
        endpoint = f'/ai-logistics/analysis/{analysis["id"]}/deal'
        self.assertEqual(self.mutate(endpoint, {}).status_code, 400)
        self.assertEqual(self.client.get('/api/state').json['data']['deals'], [])
        first = self.mutate(endpoint, {'confirmed': True})
        self.assertEqual(first.status_code, 201, first.json)
        self.assertEqual(first.json, self.mutate(endpoint, {'confirmed': True}).json)
        self.assertEqual(len(self.client.get('/api/state').json['data']['deals']), 1)
        self.assertEqual(self.client.get('/api/ai-logistics/history').json['history'][0]['dealId'],
                         first.json['dealId'])

    def test_vat_and_insufficient_data(self):
        response = self.analysis(clientVatMode='included', clientVatRate='20',
                                 carrier='60000', carrierVatMode='excluded', carrierVatRate='20')
        result = response['analysis']['result']
        self.assertEqual(result['revenue'], '100000.00')
        self.assertEqual(result['carrierCost'], '72000.00')
        self.assertEqual(result['tax'], '5000.00')
        self.assertEqual(result['profit'], '20000.00')
        path = f'/ai-logistics/analysis/{response["analysis"]["id"]}/observations'
        row = dict(kind='offer', origin='Источник А', reference='1', amount='80000', date=today().isoformat())
        first = self.mutate(path, row)
        self.assertEqual(first.status_code, 201, first.json)
        self.assertFalse(first.json['market']['offer']['rangeMinor'])
        self.assertEqual(self.mutate(path, row).status_code, 409)
        self.mutate(path, dict(row, origin='Источник Б', reference='2', amount='90000'))
        third = self.mutate(path, dict(row, origin='Источник Б', reference='3', amount='110000'))
        self.assertEqual(third.json['market']['offer']['sources'], 2)
        self.assertEqual(third.json['market']['offer']['rangeMinor'], [8000000, 11000000])
        self.assertEqual(third.json['market']['completed']['count'], 0)
        self.assertEqual(self.analysis(carrierVatMode='none')['market']['offer']['count'], 0)

    def test_suggest_without_carrier_rate(self):
        route = dict(self.data)
        del route['carrier']
        paths = ('/ai-logistics/suggest', '/ai-logistics/observations')
        with self.app.crm_db() as q:
            state = json.loads(q('SELECT data FROM workspace WHERE id=1').fetchone()['data'])
            state['items'].append({
                'id': 'truck-1', 'kind': 'truck', 'from': 'Москва', 'to': 'Тула',
                'body': 'Тент', 'weight': 20, 'rate': 92000, 'vat': 'Без НДС',
                'name': 'Машина КСГ', 'date': today().isoformat(),
            })
            q('UPDATE workspace SET data=? WHERE id=1', (json.dumps(state),))
        result = self.mutate(paths[0], route)
        self.assertEqual(result.status_code, 200, result.json)
        self.assertEqual(result.json['crm'][0]['amount_minor'], 9200000)
        self.assertEqual(result.json['market']['offer']['count'], 0)
        quote = {'kind': 'offer', 'origin': 'Источник', 'reference': 'https://example.test/quote',
                 'amount': '95000', 'date': today().isoformat()}
        added = self.mutate(paths[1], {'route': route, 'observation': quote})
        self.assertEqual(added.status_code, 201, added.json)
        self.assertEqual(added.json['market']['offer']['observations'][0]['amount_minor'], 9500000)
        self.assertEqual(self.client.get('/api/ai-logistics/history').json['history'], [])

    def test_feature_flag_and_authentication(self):
        anonymous = self.app.test_client()
        self.assertEqual(anonymous.get('/api/ai-logistics/history').status_code, 401)
        self.assertTrue(self.client.get('/api/session').json['aiLogistics'])
        self.app.config['AI_LOGISTICS_ENABLED'] = False
        self.assertFalse(self.client.get('/api/session').json['aiLogistics'])
        self.assertEqual(self.client.get('/api/ai-logistics/history').status_code, 404)
