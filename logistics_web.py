"""One-request Yandex Search pilot for public freight tariffs."""
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import html
import json
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree

SEARCH_URL = 'https://searchapi.api.cloud.yandex.net/v2/web/search'
LIMIT = 1024 * 1024
SOURCES = {
    'https://letk.ru/directions/perevozka-moskva-ekaterinburg-20-t-tent/': (
        'Л.Э.Т.О.', r'Москва\s*[–—-]\s*Екатеринбург, 20 т Тент\s+([\d ]+) ₽ На дату (\d{2}\.\d{2}\.\d{4})',
        False, True),
    'https://foruslogistics.ru/napravleniya/fury-moskva-ekaterinburg/': (
        'Форус', r'Цены на грузоперевозки Москва\s*[–—-]\s*Екатеринбург\s+Фура тентованная 20 тонн \(Тент\) от ([\d ]+) руб',
        True, False),
    'https://stcargo.ru/avtoperevozki-moskva-ekaterinburg': (
        'Сервис Транс-Карго', r'5 тонн 10 тонн 20 тонн Тент [\d ]+ [PР₽] [\d ]+ [PР₽] ([\d ]+) [PР₽]',
        False, False),
    'https://www.eastlines.ru/moskva-ekaterinburg/fury-20-tonn/': (
        'EastLines', r'из Москвы в Москву Тент, 20 тонн ([\d ]+) ₽',
        False, False),
}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(request):
    with build_opener(NoRedirect()).open(request, timeout=8) as response:
        payload = response.read(LIMIT + 1)
    if len(payload) > LIMIT:
        raise ValueError('Response too large')
    return payload


def parse_results(raw):
    if len(raw) > LIMIT or re.search(rb'<!\s*(DOCTYPE|ENTITY)', raw, re.I):
        raise ValueError('Invalid search XML')
    root = ElementTree.fromstring(raw)
    results = []
    seen = set()
    for doc in root.findall('.//doc'):
        url = doc.findtext('url', '').strip()
        try:
            address = urlsplit(url)
        except ValueError:
            continue
        if address.scheme != 'https' or not address.hostname or address.username or address.password or url in seen:
            continue
        seen.add(url)
        results.append({'url': url, 'title': ''.join(doc.find('title').itertext())
                        if doc.find('title') is not None else address.hostname})
        if len(results) >= 10:
            break
    return results


def search(query, folder, key):
    body = {
        'folderId': folder, 'query': {'searchType': 'SEARCH_TYPE_RU', 'queryText': query},
        'groupSpec': {'groupsOnPage': '10', 'docsInGroup': '1'}, 'responseFormat': 'FORMAT_XML',
    }
    request = Request(SEARCH_URL, data=json.dumps(body).encode(), headers={
        'Authorization': 'Api-Key ' + key, 'Content-Type': 'application/json',
    })
    return parse_results(base64.b64decode(json.loads(fetch(request))['rawData'], validate=True))


def matches_pilot_route(data):
    def city(value):
        return re.sub(r'(?:^г[. ]+|[, ]+(?:россия|рф)$)', '', value.strip().casefold()).strip()
    return (city(data['from']) == 'москва' and city(data['to']) == 'екатеринбург'
            and data['body'] == 'Тент' and data['weight'] == '20.00')


def public_tariffs(read=fetch):
    def extract(entry):
        url, (name, pattern, minimum, dated) = entry
        try:
            raw = read(Request(url, headers={'User-Agent': 'KSG-CRM-Pilot/1.0'})).decode('utf-8')
            raw = re.sub(r'<(script|style)\b[^>]*>.*?</\1>', ' ', raw, flags=re.I | re.S)
            plain = ' '.join(html.unescape(re.sub(r'<[^>]+>', ' ', raw)).split())
            match = re.search(pattern, plain, re.I)
            if not match:
                return None
            amount = int(match[1].replace(' ', ''))
            if not 0 < amount <= 1000000000:
                return None
            observed = datetime.strptime(match[2], '%d.%m.%Y').date().isoformat() if dated else None
        except (OSError, ValueError):
            return None
        return {'url': url, 'origin': name, 'amount': amount, 'minimum': minimum, 'date': observed}

    with ThreadPoolExecutor(max_workers=4) as pool:
        return sorted(filter(None, pool.map(extract, SOURCES.items())), key=lambda row: row['amount'])
