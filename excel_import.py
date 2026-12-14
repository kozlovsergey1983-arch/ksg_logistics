"""Read contact workbooks without executing formulas or following external links."""
from datetime import date, datetime, timezone
from zipfile import ZipFile, BadZipFile
from openpyxl import load_workbook
import uuid
from crm_workspace import partner_keys

MAX_ROWS = 10000


def text(value):
    if value is None:
        return ''
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def read_contacts(stream, *, allow_missing_name=False):
    try:
        with ZipFile(stream) as archive:
            if sum(i.file_size for i in archive.infolist()) > 30 * 1024 * 1024:
                raise ValueError('Распакованный Excel превышает 30 МБ')
        stream.seek(0)
        book = load_workbook(stream, read_only=True, data_only=True, keep_links=False)
    except (BadZipFile, OSError, KeyError) as exc:
        raise ValueError('Не удалось прочитать Excel. Выбери файл .xlsx') from exc
    contacts = []
    try:
        found = False
        for sheet in book:
            rows = sheet.iter_rows(values_only=True)
            headers = [text(v) for v in next(rows, ())]
            if 'Компания' not in headers and 'Название' not in headers:
                continue
            found = True
            if len(set(h for h in headers if h)) != len([h for h in headers if h]):
                raise ValueError('На листе повторяются заголовки столбцов')
            for number, values in enumerate(rows, 2):
                if number > MAX_ROWS + 1:
                    raise ValueError('На листе допускается не больше 10000 строк')
                row = {h: text(v) for h, v in zip(headers, values) if h}
                if not any(text(v) for v in values):
                    continue
                if not allow_missing_name and not (row.get('Компания') or row.get('Название')):
                    raise ValueError(f'Лист «{sheet.title}», строка {number}: нет названия компании')
                if any(len(v) > 5000 for v in row.values()):
                    raise ValueError(f'Строка {number}: текст в ячейке превышает 5000 символов')
                contacts.append(row)
                if len(contacts) > MAX_ROWS:
                    raise ValueError('В файле допускается не больше 10000 компаний')
        if not found:
            raise ValueError('В первой строке листа нужен столбец «Компания» или «Название»')
        if not contacts:
            raise ValueError('В файле нет компаний для импорта')
        return contacts
    finally:
        book.close()


def merge_contacts(data, rows, addresses=None):
    addresses = addresses or {}
    address_rows = []
    keys = [partner_keys(p) for p in data['partners']]
    inns = {inn for inn, _ in keys if inn}
    names = {name for _, name in keys}
    names_without_inn = {name for inn, name in keys if not inn}
    added, skipped, preview = 0, 0, []
    for row in rows:
        name = row.get('Компания') or row.get('Название')
        inn, key = partner_keys({'inn': row.get('ИНН', ''), 'name': name})
        duplicate = (inn in inns or key in names_without_inn) if inn else key in names
        if duplicate:
            skipped += 1
            continue
        pid = str(uuid.uuid4())
        street = row.get('Юридический адрес') or row.get('Адрес') or ''
        warehouse = row.get('Адрес склада') or ''
        if street or warehouse:
            address_rows.append(dict(name=name, address=street, warehouseAddress=warehouse))
        address = addresses.get(street, {})
        warehouse_address = addresses.get(warehouse, {})
        details = '\n'.join(f'{k}: {v}' for k, v in row.items() if v and k != '№')
        if len(details) > 50000:
            raise ValueError('Слишком много текста в строке компании')
        data['partners'].append(dict(id=pid, name=name, inn=inn, role='Грузоотправитель',
            phone=row.get('Телефон', ''), email=row.get('Email', ''), contact=row.get('Контактное лицо', ''),
            address=address.get('label', street),
            warehouseAddress=warehouse_address.get('label', warehouse),
            city=row.get('Город / район') or address.get('city', ''), industry=row.get('Отрасль', ''), website=row.get('Сайт', ''),
            checked='', result='', docs=[]))
        data['notes'].insert(0, dict(id=str(uuid.uuid4()), partner=pid,
            date=datetime.now(timezone.utc).isoformat(), text='Импорт из Excel\n' + details))
        if inn:
            inns.add(inn)
        else:
            names_without_inn.add(key)
        names.add(key)
        added += 1
        if len(preview) < 10:
            preview.append(dict(name=name, inn=inn, phone=row.get('Телефон', '')))
    return dict(added=added, skipped=skipped, total=len(rows), preview=preview, addressRows=address_rows)
