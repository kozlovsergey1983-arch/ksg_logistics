let fieldErrorId = 0;
const fieldErrors = new WeakMap();
let firstNativeError;

function showFieldError(input, message) {
    let output = fieldErrors.get(input);
    if (!output && !message) return;
    if (!output) {
        output = document.createElement('small');
        output.className = 'form-field-error';
        output.id = 'form-error-' + ++fieldErrorId;
        const describedBy = input.getAttribute('aria-describedby');
        input.setAttribute('aria-describedby', [describedBy, output.id].filter(Boolean).join(' '));
        input.after(output);
        fieldErrors.set(input, output);
    }
    output.textContent = message;
    output.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
}

function markRequiredField(input) {
    if (!input.matches('input:not([type=hidden]),select,textarea')) return;
    const label = input.labels?.[0];
    if (!label) return;
    const marker = label.querySelector(':scope > .form-required');
    if (!input.required || input.disabled) {
        marker?.remove();
    } else if (!marker) {
        const star = document.createElement('span');
        star.className = 'form-required';
        star.setAttribute('aria-hidden', 'true');
        star.textContent = ' *';
        if (input.parentElement === label) input.before(star);
        else label.append(star);
    }
}

new MutationObserver(records => {
    for (const record of records) {
        if (record.type === 'attributes') markRequiredField(record.target);
        for (const node of record.addedNodes) {
            if (!(node instanceof Element) || node.matches('.form-required,.form-field-error')) continue;
            markRequiredField(node);
            node.querySelectorAll('input[required],select[required],textarea[required]').forEach(markRequiredField);
        }
    }
}).observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['required', 'disabled']});

function decimalValue(value) {
    return value.trim().replace(/[ \u00a0\u202f]/g, '').replace(',', '.');
}

function phoneValue(value) {
    const compact = value.replace(/[\s()-]/g, '');
    if (/^9\d{9}$/.test(compact)) return '+7' + compact;
    if (/^[78]\d{10}$/.test(compact)) return '+7' + compact.slice(1);
    if (compact.startsWith('+7')) return /^\+7\d{10}$/.test(compact) ? compact : '';
    if (/^\+[1-9]\d{7,14}$/.test(compact) || /^\d{10,15}$/.test(compact)) return compact;
    return '';
}

function decimalError(input, value) {
    if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) return 'Введи неотрицательное число';
    const number = Number(value);
    const min = input.getAttribute('min');
    const max = input.getAttribute('max');
    const step = input.getAttribute('step');
    if (min !== null && number < Number(min)) return 'Минимальное значение — ' + min.replace('.', ',');
    if (max !== null && number > Number(max)) return 'Максимальное значение — ' + max.replace('.', ',');
    if (step === '1' && !Number.isInteger(number)) return 'Введи целое число';
    if (step === '0.01' && (value.split('.')[1]?.replace(/0+$/, '').length || 0) > 2) return 'Укажи до двух знаков после запятой';
    return '';
}

function validateFormFields(form) {
    let first;
    const updates = [];
    for (const input of form.elements) {
        if (!input.willValidate) continue;
        const value = input.value.trim();
        let message = '';
        let normalized = value;
        if (!input.validity.valid) message = input.validationMessage;
        if (input.required && !value && input.matches('input:not([type=checkbox],[type=radio]),textarea,select')) {
            message = input.dataset.requiredMessage || 'Заполни это поле';
        }
        if (!message && value && input.hasAttribute('data-decimal')) {
            normalized = decimalValue(value);
            message = decimalError(input, normalized);
        }
        if (!message && value && input.type === 'tel') {
            normalized = phoneValue(value);
            if (!normalized && (input.required || input.value !== input.defaultValue)) message = 'Введи полный номер телефона';
        }
        if (!message && value && input.hasAttribute('data-inn')) {
            normalized = value.replace(/\s/g, '');
            if (!validInn(normalized) && (input.required || input.value !== input.defaultValue)) message = 'Введи корректный ИНН из 10 или 12 цифр';
        }
        if (message) {
            showFieldError(input, message);
            first ||= input;
        } else {
            showFieldError(input, '');
            if (normalized && normalized !== input.value && input.matches('[data-decimal],[data-inn],[type=tel],[data-address]')) {
                updates.push([input, normalized]);
            }
        }
    }
    if (first) {
        first.focus();
        return false;
    }
    for (const [input, value] of updates) input.value = value;
    return true;
}

document.addEventListener('invalid', event => {
    const input = event.target;
    if (!input.form) return;
    event.preventDefault();
    showFieldError(input, input.validity.valueMissing ? input.dataset.requiredMessage || 'Заполни это поле' : input.validationMessage);
    if (firstNativeError) return;
    firstNativeError = input;
    queueMicrotask(() => {
        firstNativeError.focus();
        firstNativeError = null;
    });
}, true);

document.addEventListener('submit', event => {
    if (validateFormFields(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
}, true);

for (const type of ['input', 'change']) {
    document.addEventListener(type, event => {
        const input = event.target;
        if (fieldErrors.has(input)) showFieldError(input, '');
    });
}
