(function () {
    if (document.querySelector('#ksgMobile')) return;
    const existingNav = document.querySelector('aside nav');
    const main = document.querySelector('body > main');
    if (!existingNav || !main) return;
    document.body.classList.add('ksg-mobile');
    if (typeof window.openDocumentPreview === 'function') {
        const openPreview = window.openDocumentPreview;
        window.openDocumentPreview = function (id) {
            const document = documentsCache.find(item => item.id === id);
            if (document?.preview_type === 'pdf') {
                window.prompt('ksg-android:open-pdf', JSON.stringify({id, name: document.name}));
                return;
            }
            return openPreview.call(this, id);
        };
        const preview = window.documentPreview;
        window.documentPreview = function (document) {
            if (document.preview_type !== 'pdf') return preview.call(this, document);
            return '<div class="document-preview unavailable"><span>PDF</span></div>';
        };
    }
    let pushActor;
    window.ksgRegisterPush = async (token, interactive) => {
        if (!currentUser || currentUser.must_change) return;
        try {
            await api('/push/device', 'PUT', {token, dealReminders: true});
            if (interactive) toast('Уведомления Android подключены');
        } catch {
            if (interactive) toast('Сервер CRM пока не принимает push-уведомления');
        }
    };
    window.enableNotifications = () => window.prompt('ksg-android:push-enable', '');

    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
        const response = await originalFetch(input, options);
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = options?.method || (input instanceof Request ? input.method : 'GET');
        if (response.ok && url.origin === location.origin && url.pathname === '/api/login' &&
            method.toUpperCase() === 'POST' && document.querySelector('#authScreen input[autocomplete="current-password"]')) {
            try {
                const {user} = await response.clone().json();
                if (user && !user.must_change) window.prompt('ksg-android:autofill-ok', '');
            } catch { /* The CRM handles unusable login responses. */ }
        }
        return response;
    };
    const shell = document.createElement('div');
    shell.id = 'ksgMobile';
    shell.innerHTML = `
        <div class="mobile-header">
            <div class="mobile-brand">КСГ <small>Логистика</small></div>
            <button type="button" class="mobile-gear" aria-label="Настройки">⚙</button>
        </div>
        <div class="mobile-status"></div>
        <div class="mobile-nav" role="navigation" aria-label="Разделы CRM"></div>
        <dialog class="mobile-menu">
            <div class="mobile-menu-head"><h2></h2><button type="button" aria-label="Закрыть">×</button></div>
            <div class="mobile-menu-body"></div>
        </dialog>`;
    document.body.insertBefore(shell, main);
    const bottom = shell.querySelector('.mobile-nav');
    const dialog = shell.querySelector('dialog');
    const menu = dialog.querySelector('.mobile-menu-body');
    const status = shell.querySelector('.mobile-status');
    const primary = [
        ['Обзор', 'Главная', '⌂'], ['Сделки', 'Сделки', '⇄'],
        ['Контрагенты', 'Контрагенты', '♧'], ['Задачи и звонки', 'Задачи и звонки', '✓'],
        ['Мессенджер', 'Мессенджер', '☏']
    ];
    const additional = [
        ['Документы', 'Документы', '▤'], ['Календарь', 'Календарь', '▦'],
        ['Договоры', 'Договоры', '▤'], ['Грузы и перевозчики', 'Грузы и перевозчики', '⇄'],
        ['Проверка', 'Проверка', '◇'], ['Шаблоны', 'Шаблоны', '▧'],
        ['Заметки', 'Заметки', '✎'], ['Пользователи', 'Пользователи', '♙']
    ];
    const navButton = name => [...existingNav.querySelectorAll('button')].find(button =>
        button.getAttribute('onclick') === "go('" + name + "')");
    function makeButton(label, icon, action, active = false) {
        const button = document.createElement('button');
        button.type = 'button';
        const glyph = document.createElement('b');
        glyph.textContent = icon;
        glyph.setAttribute('aria-hidden', 'true');
        button.append(glyph, document.createTextNode(label));
        button.classList.toggle('active', active);
        if (active) button.setAttribute('aria-current', 'page');
        button.addEventListener('click', action);
        return button;
    }
    function pageButton([name, label, icon]) {
        const original = navButton(name);
        if (!original) return null;
        const unreadLabel = name === 'Мессенджер' ? original.querySelector('#chatNav')?.textContent : '';
        return makeButton(unreadLabel || label, icon, () => {
            if (dialog.open) dialog.close();
            original.click();
            window.scrollTo(0, 0);
        }, original.classList.contains('active'));
    }
    function populate(mode) {
        dialog.querySelector('h2').textContent = mode === 'settings' ? 'Настройки' : 'Разделы';
        if (mode === 'settings') {
            const account = document.querySelector('#accountBar');
            const buttons = [...account.querySelectorAll('button')].map(original =>
                makeButton(original.textContent.trim(), '', () => { dialog.close(); original.click(); }));
            menu.replaceChildren(...buttons);
        } else {
            menu.replaceChildren(...additional.map(pageButton).filter(Boolean));
        }
    }
    function openMenu(mode) {
        dialog.dataset.mode = mode;
        populate(mode);
        if (!dialog.open) dialog.showModal();
    }
    function refresh() {
        const more = makeButton('Ещё', '⋯', () => openMenu('pages'),
            additional.some(([name]) => navButton(name)?.classList.contains('active')));
        bottom.replaceChildren(...primary.map(pageButton).filter(Boolean), more);
        if (dialog.open && dialog.dataset.mode === 'pages') populate('pages');
    }
    function refreshStatus() {
        const actor = currentUser && !currentUser.must_change ? currentUser.id : null;
        if (actor !== pushActor) {
            pushActor = actor;
            if (actor) window.prompt('ksg-android:push-sync', '');
        }
        const name = document.querySelector('#accountBar b')?.textContent || '';
        const sync = document.querySelector('#syncStatus')?.textContent || '';
        status.textContent = name ? 'CRM · ' + name + (sync ? ' · ' + sync : '') : '';
    }
    dialog.querySelector('.mobile-menu-head button').addEventListener('click', () => dialog.close());
    shell.querySelector('.mobile-gear').addEventListener('click', () => openMenu('settings'));
    new MutationObserver(refresh).observe(existingNav, {childList: true, subtree: true, characterData: true, attributes: true});
    for (const selector of ['#syncStatus', '#accountBar']) {
        const target = document.querySelector(selector);
        if (target) new MutationObserver(refreshStatus).observe(target, {childList: true, subtree: true, characterData: true});
    }
    refresh();
    refreshStatus();
})();
