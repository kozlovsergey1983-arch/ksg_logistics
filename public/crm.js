async function multipart(path, data) {
    const response = await fetch('/api' + path, {
        method: 'POST', headers: {'X-CSRF-Token': csrf}, body: data
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Ошибка загрузки');
    return result;
}

const repeatOptions = [['', 'Без повтора'], ['daily', 'Каждый день'], ['weekly', 'Каждую неделю']];
const reminderOptions = [['', 'Без напоминания'], ['0', 'В момент задачи'],
    ['15', 'За 15 минут'], ['60', 'За час'], ['1440', 'За сутки']];

function options(rows, selected) {
    return rows.map(([value, label]) =>
        `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`
    ).join('');
}

const workTaskStatuses = [['open','Новая'],['working','В работе'],['paused','Приостановлена'],['cancelled','Отменена']];
const workTaskPriorities = [['normal','Обычный'],['high','Высокий']];
const taskActive = task => !task.done && task.workStatus !== 'cancelled';
const taskWorkLabel = task => task.done ? 'Выполнена' :
    task.reviewStatus === 'pending' ? 'На проверке' :
    task.reviewStatus === 'rework' ? 'На доработке' :
    (workTaskStatuses.find(([key]) => key === task.workStatus)?.[1] || 'Новая');

function taskChecklist(task){
    return task?.checklist ? JSON.parse(task.checklist) : [];
}

function checklistRow(item = {text:'', done:false}){
    return `<div class="task-checklist-row">
        <input type="checkbox" aria-label="Пункт выполнен" ${item.done?'checked':''}>
        <input type="text" aria-label="Пункт чек-листа" maxlength="250" value="${esc(item.text)}" placeholder="Например, собрать предложения">
        <button type="button" aria-label="Удалить пункт" data-check-remove>×</button>
    </div>`;
}

function bindTaskParts(editor, task){
    let dirty = false;
    editor.addEventListener('input', () => { dirty = true; });
    const list = editor.querySelector('[data-checklist]');
    const add = editor.querySelector('[data-check-add]');
    const updateLimit = () => { add.disabled = list.children.length >= 40; };
    updateLimit();
    add.onclick = () => {
        list.insertAdjacentHTML('beforeend', checklistRow());
        updateLimit();
        dirty = true;
        list.lastElementChild.querySelector('input[type=text]').focus();
    };
    list.onclick = event => {
        const remove = event.target.closest('[data-check-remove]');
        if (!remove) return;
        remove.closest('.task-checklist-row').remove();
        dirty = true;
        updateLimit();
        add.focus();
    };
    for (const button of editor.querySelectorAll('[data-task-open],[data-task-child]')) {
        button.onclick = () => {
            if (dirty && !confirm('В карточке есть изменения. Открыть другую задачу без сохранения?')) return;
            if (button.dataset.taskOpen) callForm(button.dataset.taskOpen);
            else callForm('', {parentTaskId:task.id});
        };
    }
}

const deadlineText = ([date, time]) => date ? [date, time].filter(Boolean).join(' · ') : 'Без срока';

let taskControlOpen=false;
let taskControlGroup='requests';
let taskControlAssignee='';

function renderTaskControl(root){
    root.innerHTML=heading('Контроль поручений','Ближайшие сроки — сегодня и следующие шесть дней, по Москве.',
        `<div class="actions"><button type="button" onclick="taskControlOpen=false;render()">К задачам и звонкам</button>
         <button type="button" onclick="render()">Обновить</button></div>`)+
        '<section class="panel task-control" aria-label="Контроль поручений"><p role="status">Загрузка…</p></section>';
    loadTaskControl(root.querySelector('.task-control'));
}

async function loadTaskControl(panel){
    try{
        const data=await api('/calls/control');
        if(!panel.isConnected)return;
        const groups=[['requests','Запросы на перенос'],['reviews','На проверке'],['overdue','Просрочено'],['upcoming','Ближайшие сроки']];
        const assignees=new Map(groups.flatMap(([key])=>data[key].map(item=>['user:'+item.assigneeId,item.assignee])));
        const draw=()=>{
            const relevant=key=>data[key].filter(item=>!taskControlAssignee||'user:'+item.assigneeId===taskControlAssignee);
            if(taskControlAssignee&&!assignees.has(taskControlAssignee))taskControlAssignee='';
            const items=relevant(taskControlGroup);
            panel.innerHTML=`<label class="task-control-filter">Исполнитель<select data-control-assignee>
                ${options([['','Все исполнители'],...assignees],taskControlAssignee)}</select></label>
              <div class="chips" aria-label="Состояние поручений">${groups.map(([key,label])=>
                `<button type="button" data-control-group="${key}" aria-pressed="${key===taskControlGroup}">
                  ${label} · ${relevant(key).length}</button>`).join('')}</div>
              ${items.map(item=>`<article class="row task-control-row" data-control-task="${esc(item.id)}">
                <div><strong>${esc(item.name)}</strong><small>${esc(item.assignee)} · ${esc(deadlineText(item.deadline))}</small>
                ${item.request?`<p>Предложен срок: <strong>${esc(deadlineText(item.request.proposed))}</strong></p>
                   <p>${esc(item.request.reason)}</p><small>Запросил: ${esc(item.request.requestedBy)}</small>`:''}
                ${item.result?`<p>Результат: ${esc(item.result)}</p>`:''}</div>
                <div class="actions">
                  <button type="button" data-control-open>Открыть задачу</button>
                  ${item.request?'<button type="button" class="primary" data-control-decide="approved">Согласовать</button><button type="button" data-control-decide="rejected">Отклонить</button>':''}
                </div></article>`).join('')||'<p class="empty">В этой группе нет задач</p>'}`;
            const select=panel.querySelector('[data-control-assignee]');
            select.onchange=()=>{
                taskControlAssignee=select.value;
                draw();
                panel.querySelector('[data-control-assignee]').focus();
            };
            for(const button of panel.querySelectorAll('[data-control-group]')){
                button.onclick=()=>{
                    taskControlGroup=button.dataset.controlGroup;
                    draw();
                    panel.querySelector('[data-control-group][aria-pressed=true]').focus();
                };
            }
            const byId=new Map(items.map(item=>[item.id,item]));
            for(const button of panel.querySelectorAll('[data-control-open],[data-control-decide]')){
                button.onclick=async()=>{
                    if(busy)return;
                    const item=byId.get(button.closest('[data-control-task]').dataset.controlTask);
                    const actions=button.closest('.actions').querySelectorAll('button');
                    actions.forEach(action=>action.disabled=true);
                    try{
                        await loadState();
                        if(!panel.isConnected)return;
                        const task=db.calls.find(record=>record.id===item.id);
                        if(!task){toast('Задача больше недоступна');render();return;}
                        if(button.hasAttribute('data-control-open'))await callForm(task.id);
                        else {
                            await put('calls',{...task,deadlineDecision:button.dataset.controlDecide,deadlineRequestId:item.request.id});
                            if(panel.isConnected)await loadTaskControl(panel);
                        }
                    }catch(error){toast(error.message);}
                    finally{actions.forEach(action=>action.disabled=false);}
                };
            }
        };
        draw();
    }catch(error){if(panel.isConnected)panel.textContent=error.message;}
}

function bindDeadlineFields(editor, task){
    if (!task.id) return;
    const history=editor.querySelector('[data-deadline-history]');
    const reason=editor.elements.deadlineReason;
    let dirty=false;
    editor.addEventListener('input',()=>{dirty=true;});
    api('/calls/'+encodeURIComponent(task.id)+'/deadlines').then(report=>{
        if(!editor.isConnected)return;
        const changes=report.events;
        const pending=changes.find(event=>event.status==='pending');
        const status={pending:'Ожидает согласования',approved:'Согласован',rejected:'Отклонён',applied:'Применён'};
        history.innerHTML=`${task.deadlineApproval?'<p>Перенос исполнителем требует согласования.</p>':''}<p>Первоначальный срок: <strong>${esc(deadlineText(report.initial))}</strong>
            · Переносов: ${changes.filter(item=>item.status==='applied'||item.status==='approved').length}</p>
            ${changes.length?`<ol>${[...changes].reverse().map(item=>`<li>
            <strong>${esc(deadlineText(item.previous))} → ${esc(deadlineText(item.proposed))}</strong>
            <small>${esc(item.requestedBy)} · ${esc(new Date(item.created).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}))}
            · ${status[item.status]}${item.decidedBy?' · '+esc(item.decidedBy):''}</small>
            <div>${esc(item.reason)}</div></li>`).join('')}</ol>`:'<p>Переносов пока нет.</p>'}
            ${pending&&report.canManage?`<div class="actions">
                <button type="button" class="primary" data-deadline-decision="approved">Согласовать срок</button>
                <button type="button" data-deadline-decision="rejected">Отклонить перенос</button></div>`:''}`;
        if(pending){
            editor.elements.date.readOnly=true;
            editor.elements.time.readOnly=true;
            history.closest('details').open=true;
        }
        for(const button of history.querySelectorAll('[data-deadline-decision]')){
            button.onclick=()=>{
                const current=db.calls.find(item=>item.id===task.id);
                if(dirty&&!confirm('Принять решение без сохранения правок карточки?'))return;
                if(current)put('calls',{...current,deadlineDecision:button.dataset.deadlineDecision,deadlineRequestId:pending.id});
            };
        }
        const update=()=>{
            const changed=editor.elements.date.value!==(task.date||'')||editor.elements.time.value!==(task.time||'');
            reason.required=Boolean(!pending&&changed&&(task.date||changes.length));
            reason.closest('label').hidden=!reason.required;
        };
        editor.elements.date.addEventListener('change',()=>{
            if(!editor.elements.date.value)editor.elements.time.value='';
            update();
        });
        editor.elements.time.addEventListener('change',update);
        update();
    }).catch(error=>{if(editor.isConnected)history.textContent=error.message;});
}

function bindTaskReview(editor, task){
    const submit=editor.querySelector('[data-review-submit]');
    if(submit)editor.querySelector(':scope > .actions').append(submit);
    let dirty=false;
    editor.addEventListener('input',()=>{dirty=true;});
    for(const button of editor.querySelectorAll('[data-task-review]')){
        button.onclick=()=>{
            if(dirty&&!confirm('Принять решение без сохранения правок карточки?'))return;
            const current=db.calls.find(item=>item.id===task.id);
            if(!current)return;
            const action=button.dataset.taskReview;
            const response=action==='return'?prompt('Что нужно доработать?'):'';
            if(action==='return'&&(!response||!response.trim()))return;
            put('calls',{...current,reviewAction:action,reviewResponse:response});
        };
    }
}

async function callForm(id, {kind = '', dealId = '', quick = false, parentTaskId = ''} = {}) {
    const coldTask = db.calls.find(task => task.id === id);
    if (coldTask?.coldBatchId || coldTask?.coldCompanyId) {
        if (!canOpen('cold')) return toast('База обзвона недоступна');
        return coldTask.coldBatchId ? openColdBatch(coldTask.coldBatchId) : coldOpen(coldTask.coldCompanyId);
    }
    const parent = db.calls.find(c => c.id === parentTaskId);
    if (parentTaskId && !parent) return toast('Основная задача недоступна');
    const parentDeal = db.deals.find(deal => deal.id === parent?.dealId);
    const task = db.calls.find(c => c.id === id) || {
        date: page === 'Календарь' ? calendarDate || today() : '',
        taskType: kind || 'Прочее',
        dealId: dealId || parentDeal?.id || '', partner: parent?.partner,
        parentTaskId, assigneeId: currentUser.id
    };
    const actor = currentUser;
    let assignment = '';
    let people = [];
    if (actor.role !== 'member') {
        try {
            const result = await api('/task-assignees');
            if (actor !== currentUser) return;
            people = result.users.map(u => [u.id, u.name]);
            const choices = [...people];
            if (task.assigneeId && !choices.some(([uid]) => uid === task.assigneeId)) {
                choices.push([task.assigneeId, 'Неактивный сотрудник']);
            }
            assignment = `<label>Исполнитель<select name="assigneeId">${options([['', 'Не назначен'], ...choices], task.assigneeId)}</select></label>`;
        } catch (error) {
            return toast(error.message);
        }
    }
    const partners = db.partners.filter(p => (!p.archived && !p.deletionRequested) || p.id === task.partner);
    const availableDeals = db.deals.map(d => [d.id, d.name]);
    const linked = task.dealId && !availableDeals.some(([key]) => key === task.dealId);
    if (linked) availableDeals.push([task.dealId, 'Связанная сделка']);
    const creator = task.createdBy === actor.id ? actor.name : people.find(([key]) => key === task.createdBy)?.[1] || task.createdByName;
    const canReview=actor.role!=='member'||task.createdBy===actor.id;
    const pending=task.reviewStatus==='pending';
    const main = field('name', 'Что нужно сделать?', task.name, 'text', true) + assignment +
        field('date', 'Срок / дата звонка', task.date, 'date') +
        field('time', 'Время (Москва)', task.time || (!id && task.date ? '10:00' : ''), 'time') +
        (kind === 'Звонок' ? field('phone', 'Телефон', task.phone, 'tel') : '');
    const advanced = select('taskType', 'Тип', taskTypes, taskType(task)) +
        (kind === 'Звонок' ? '' : field('phone', 'Телефон', task.phone, 'tel')) +
        field('topic', 'Тема / следующий шаг', task.topic) +
        `<label>Приоритет<select name="priority">${options(workTaskPriorities, task.priority || 'normal')}</select></label>
         ${task.done ? '<p>Задача выполнена</p>' : `<label>Статус<select name="workStatus">${options(workTaskStatuses, task.workStatus || 'open')}</select></label>`}
         ${creator ? `<p>Постановщик: ${esc(creator)}</p>` : ''}
         ${!id || actor.role!=='member' || task.createdBy===actor.id?
            `<label class="row task-form-wide"><input type="checkbox" name="deadlineApproval" ${task.deadlineApproval?'checked':''}>
              Согласовывать перенос срока</label>`:''}
         ${!id || canReview?`<label class="row task-form-wide"><input type="checkbox" name="reviewRequired"
            ${task.reviewRequired?'checked':''} ${pending?'disabled':''}>Принимать результат задачи</label>`:''}
         <label>Контрагент<select name="partner">${options([['', 'Без привязки'], ...partners.map(p => [p.id, p.name])], task.partner)}</select></label>
         <label>Сделка<select name="dealId">${options([['', 'Без привязки'], ...availableDeals], task.dealId)}</select></label>
         <label>Повтор<select name="repeat">${options(repeatOptions, task.repeat)}</select></label>
         <label>Напоминание<select name="reminder">${options(reminderOptions, task.reminder)}</select></label>
         <label class="task-form-wide">Описание<textarea name="description">${esc(task.description)}</textarea></label>
         <label class="task-form-wide">Итог задачи или звонка<textarea name="result" ${pending?'readonly':''}>${esc(task.result)}</textarea></label>`;
    const mainTask = db.calls.find(c => c.id === task.parentTaskId);
    const children = id ? db.calls.filter(c => c.parentTaskId === id) : [];
    const checklist = taskChecklist(task);
    const parts = `<fieldset class="task-form-wide task-parts"><legend>Чек-лист</legend>
        <div data-checklist>${checklist.map(checklistRow).join('')}</div>
        <button type="button" data-check-add>Добавить пункт</button>
    </fieldset>
    ${task.parentTaskId ? `<div class="task-form-wide">Основная задача:
        ${mainTask ? `<button type="button" data-task-open="${esc(mainTask.id)}">${esc(mainTask.name)}</button>` : 'недоступна'} </div>` : ''}
    ${id && !task.parentTaskId ? `<fieldset class="task-form-wide task-parts"><legend>Подзадачи</legend>
        ${children.map(child => `<div class="row"><button type="button" data-task-open="${esc(child.id)}">${esc(child.name)}</button>
          <small>${esc(taskWorkLabel(child))}${child.date ? ' · ' + esc(child.date) : ''}</small></div>`).join('')}
        <button type="button" data-task-child>Добавить подзадачу</button>
    </fieldset>` : ''}`;
    const deadlines=id?`<label class="task-form-wide" hidden>Причина переноса
        <textarea name="deadlineReason" maxlength="500"></textarea></label>
        <details class="task-form-wide"><summary>История сроков</summary>
          <div class="task-deadline-history" data-deadline-history>Загрузка…</div>
        </details>`:'';
    const reviewActions=id&&task.reviewRequired?`<fieldset class="task-form-wide task-parts"><legend>Приёмка результата</legend>
        <p>${esc(taskWorkLabel(task))}</p>
        ${task.reviewComment?`<p>${esc(task.reviewBy)} · ${esc(task.reviewComment)}</p>`:''}
        ${pending&&canReview?`<div class="actions">
          <button type="button" class="primary" data-task-review="accept">Принять результат</button>
          <button type="button" data-task-review="return">Вернуть на доработку</button>
        </div>`:''}
        ${!pending&&taskActive(task)&&task.assigneeId===actor.id?
           '<button type="submit" data-review-submit="submit">Отправить на проверку</button>':''}
    </fieldset>`:'';
    form(id ? 'Изменить задачу' : parentTaskId ? 'Новая подзадача' : kind === 'Звонок' ? 'Запланировать звонок' : 'Новая задача',
        main + (quick ? `<details class="task-form-wide"><summary>Дополнительные поля</summary><div class="formgrid">${advanced}</div></details>` : advanced) + (quick ? `<details class="task-form-wide"><summary>Чек-лист</summary>${parts}</details>` : parts) + deadlines + reviewActions,
        `saveCall(this,'${id || ''}','${parentTaskId}',event.submitter?.dataset.reviewSubmit || '')`);
    const editor=$('#modal form');
    bindTaskParts(editor, task);
    bindDeadlineFields(editor, task);
    bindTaskReview(editor, task);
}

function saveCall(form, id, parentTaskId = '', reviewAction = '') {
    const value = values(form);
    const previous = db.calls.find(c => c.id === id);
    if (!value.date && (value.time || value.repeat || value.reminder)) {
        const input = form.elements.date;
        showFieldError(input, 'Укажи дату для времени, повтора или напоминания');
        input.focus();
        return;
    }
    if (value.date && !value.time && value.date!==previous?.date) value.time = '10:00';
    if (form.elements.deadlineApproval) value.deadlineApproval=form.elements.deadlineApproval.checked;
    if(form.elements.reviewRequired&&!form.elements.reviewRequired.disabled)value.reviewRequired=form.elements.reviewRequired.checked;
    if(reviewAction&&!value.result?.trim()){
        showFieldError(form.elements.result,'Укажи результат выполнения');
        form.elements.result.focus();
        return;
    }
    if(previous?.date&&(value.date!==previous.date||value.time!==(previous.time||''))&&!value.deadlineReason.trim()){
        const input=form.elements.deadlineReason;
        input.closest('label').hidden=false;
        showFieldError(input,'Укажи причину переноса срока');
        input.focus();
        return;
    }
    const items = [...form.querySelectorAll('.task-checklist-row')].map(row => ({
        text: row.querySelector('input[type=text]').value.trim(), done: row.querySelector('input[type=checkbox]').checked
    })).filter(item => item.text);
    put('calls', {...previous, ...value, id: id || uid(), done: previous?.done || false,
        checklist: JSON.stringify(items), reviewAction, parentTaskId: previous?.parentTaskId || parentTaskId,
        assigneeId: currentUser.role === 'member' ? currentUser.id : value.assigneeId});
}

let calendarDate = '', calendarMode = 'month';
function calendarMove(direction) {
    const date = new Date((calendarDate || today()) + 'T12:00:00Z');
    if (calendarMode === 'month') {
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth() + direction);
    } else {
        date.setUTCDate(date.getUTCDate() + direction * (calendarMode === 'week' ? 7 : 1));
    }
    calendarDate = date.toISOString().slice(0, 10);
    render();
}

function callInQueue(task) {
    return task.done || !['Звонок', 'Холодный звонок'].includes(taskType(task)) ||
        !db.partners.some(p => p.id === task.partner && p.archived);
}

function taskInstant(task) {
    return Date.parse(`${task.date}T${task.time || '00:00'}:00+03:00`);
}

const calendarDayLabel = new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'
});
const calendarMonthLabel = new Intl.DateTimeFormat('ru-RU', {
    month: 'long', year: 'numeric', timeZone: 'UTC'
});

function calendarEventClass(task) {
    const type = taskType(task);
    if (task.done) return 'calendar-done';
    if (type === 'Встреча') return 'calendar-meeting';
    return type.includes('звонок') || type === 'Звонок' ? 'calendar-call' : 'calendar-task';
}

function selectCalendarDay(day) {
    calendarDate = day;
    render();
    document.querySelector(`[data-calendar-day="${day}"]`)?.focus({preventScroll: true});
}

function calendarGrid(start, end, tasksByDay, base) {
    if (calendarMode === 'day') return '';
    const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
    const cells = weekdays.map(day => `<span class="calendar-weekday">${day}</span>`);
    const now = today();
    for (let i = 0; i < (start.getUTCDay()+6)%7; i++) cells.push('<span class="calendar-spacer"></span>');
    for (const day = new Date(start); day <= end; day.setUTCDate(day.getUTCDate()+1)) {
        const key = day.toISOString().slice(0, 10);
        const events = tasksByDay.get(key) || [];
        cells.push(`<button type="button" class="calendar-cell${key === base ? ' active' : ''}"
            aria-pressed="${key === base}" ${key === now ? 'aria-current="date"' : ''}
            aria-label="${calendarDayLabel.format(day)}, задач: ${events.length}" data-calendar-day="${key}"
            onclick="selectCalendarDay('${key}')">
            <span class="calendar-number">${day.getUTCDate()}</span>
            <span class="calendar-previews">${events.slice(0, 2).map(task => `<span class="calendar-event ${calendarEventClass(task)}"><b>${esc(task.time)}</b> ${esc(task.name)}</span>`).join('')}
            ${events.length > 2 ? `<small>Ещё ${events.length - 2}</small>` : ''}</span>
            <span class="calendar-mobile-count" aria-hidden="true">${events.length || ''}</span></button>`);
    }
    while ((cells.length % 7) !== 0) cells.push('<span class="calendar-spacer"></span>');
    return `<div class="calendar-grid">${cells.join('')}</div>`;
}

function calendarShell() {
    const base = calendarDate || today();
    const start = new Date(base + 'T12:00:00Z');
    const end = new Date(start);
    if (calendarMode === 'month') {
        start.setUTCDate(1);
        end.setUTCMonth(end.getUTCMonth() + 1, 0);
    } else if (calendarMode === 'week') {
        start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
        end.setTime(start.getTime());
        end.setUTCDate(end.getUTCDate() + 6);
    }
    const key = date => date.toISOString().slice(0, 10);
    const tasks = db.calls.filter(c => c.date >= key(start) && c.date <= key(end))
        .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const tasksByDay = new Map();
    for (const task of tasks) {
        if (!tasksByDay.has(task.date)) tasksByDay.set(task.date, []);
        tasksByDay.get(task.date).push(task);
    }
    const selectedDay = new Date(base + 'T12:00:00Z');
    const agenda = (tasksByDay.get(base) || []).map(c => `<article class="calendar-agenda-item ${calendarEventClass(c)}">
        <div class="calendar-agenda-title"><time>${esc(c.time || '')}</time><strong>${esc(c.name)}</strong></div>
        ${c.topic ? `<p>${esc(c.topic)}</p>` : ''}
        ${c.done || c.workStatus === 'cancelled' || c.reviewStatus === 'pending' || c.reviewStatus === 'rework' ? `<span class="badge">${taskWorkLabel(c)}</span>` : taskInstant(c) < Date.now() ? '<span class="badge amber">Просрочена</span>' : ''}
        <div class="calendar-agenda-actions"><button onclick="callForm('${c.id}')">Изменить</button>
        ${c.coldBatchId || c.coldCompanyId || c.workStatus === 'cancelled' || (c.reviewRequired&&!c.done) ? '' : `<button onclick="finishCall('${c.id}')">${c.done ? 'Вернуть' : 'Готово'}</button>`}
        ${c.partner && db.partners.some(p => p.id === c.partner) ? `<button onclick="partnerForm('${c.partner}')">${esc(db.partners.find(p => p.id === c.partner).name)}</button>` : ''}</div>
        </article>`).join('');
    return `<div class="calendar-workspace">
        ${heading('Календарь', 'Московское время', addbtn('Новая задача', 'callForm()'))}
        <div class="calendar-toolbar">
        <div class="calendar-period">
        <button aria-label="Предыдущий период" onclick="calendarMove(-1)">‹</button>
        <strong>${calendarMonthLabel.format(selectedDay).replace(/ г\.$/, '')}</strong>
        <button aria-label="Следующий период" onclick="calendarMove(1)">›</button>
        <button onclick="calendarDate='';render()">Сегодня</button>
        </div>
        <div class="calendar-modes" role="group" aria-label="Период">
        ${[['month', 'Месяц'], ['week', 'Неделя'], ['day', 'День']].map(([mode, label]) =>
            `<button aria-pressed="${calendarMode === mode}" onclick="calendarMode='${mode}';render()">${label}</button>`).join('')}
        </div>
        <input aria-label="Перейти к дате" type="date" value="${base}" onchange="calendarDate=this.value;render()">
        </div>
        <div class="calendar-layout${calendarMode === 'day' ? ' calendar-single' : ''}">
        ${calendarGrid(start, end, tasksByDay, base)}
        <section class="calendar-agenda"><h2>${calendarDayLabel.format(selectedDay)}</h2>
        ${agenda || '<p class="calendar-empty">На этот день задач нет</p>'}</section>
        </div></div>`;

}

const notifiedTasks = new Set();
function taskReminders(reminders = null) {
    for (const task of reminders ?? db.calls) {
        if (!reminders && (!callInQueue(task) || !taskActive(task) || task.deletionRequested || task.assigneeId !== currentUser.id || !task.reminder)) continue;
        const key = [currentUser.id, task.id, task.date, task.time, task.reminder].join(':');
        const instant = taskInstant(task);
        if (Date.now() >= instant - Number(task.reminder) * 60000 && Date.now() <= instant + 15 * 60000 && !notifiedTasks.has(key)) {
            notifiedTasks.add(key);
            toast('Напоминание · ' + task.name);
            if (window.Notification?.permission === 'granted') new Notification('Задача КСГ', {body: task.name});
        }
    }
}

let chatPeer = null, previousUnread = 0, syncActor = '';
let chatPages = new Map(), chatBefore = '', viewingHistory = false;
let chatDialogs = [], chatRequest = 0, unreadBoundary = '', chatReadBusy = false;

// A WebView can resize either viewport when its keyboard opens.
let chatKeyboardFrame = 0;
let chatComposerHeight = 0;
function positionChatComposer() {
    cancelAnimationFrame(chatKeyboardFrame);
    chatKeyboardFrame = requestAnimationFrame(() => {
        const form = document.querySelector('#chatForm');
        const mobile = document.body.classList.contains('ksg-mobile') || matchMedia('(max-width: 700px)').matches;
        const focused = mobile && form?.contains(document.activeElement);
        const viewport = window.visualViewport;
        const height = viewport?.height ?? window.innerHeight;
        if (focused && chatComposerHeight && height - chatComposerHeight > 120 &&
                document.activeElement.matches('textarea')) {
            document.activeElement.blur();
        }
        const composing = focused && form.contains(document.activeElement);
        document.body.classList.toggle('chat-composing', Boolean(composing));
        chatComposerHeight = composing ? height : 0;
        if (!composing) return;
        const bounds = form.closest('.chat-workspace').getBoundingClientRect();
        form.style.setProperty('--chat-composer-top', `${(viewport?.offsetTop ?? 0) + height}px`);
        form.style.setProperty('--chat-composer-height', `${height}px`);
        form.style.setProperty('--chat-composer-left', `${bounds.left}px`);
        form.style.setProperty('--chat-composer-width', `${bounds.width}px`);
    });
}
document.addEventListener('focusin', positionChatComposer);
document.addEventListener('focusout', positionChatComposer);
window.addEventListener('resize', positionChatComposer);
window.visualViewport?.addEventListener('resize', positionChatComposer);
window.visualViewport?.addEventListener('scroll', positionChatComposer);

function chatShell() {
    return `<section class="chat-workspace">
        <header class="chat-top"><button type="button" id="chatBack" hidden onclick="chatSelect(null)">‹ Назад</button>
        <div><h1 id="chatTitle">Мессенджер</h1><small id="chatPresence"></small></div>
        <button type="button" id="chatBell" aria-label="Уведомления браузера" onclick="enableNotifications()">🔔</button></header>
        <div id="chatList"><input type="search" id="chatSearch" placeholder="Найти сотрудника" aria-label="Найти сотрудника" oninput="renderDialogs()">
        <div id="chatDialogs" aria-live="polite">Загрузка диалогов…</div></div>
        <div id="chatThread" hidden>
          <div class="chat-log" id="chatLog" onscroll="markVisibleChat()">
            <button type="button" id="chatHistory" hidden onclick="loadChat(true)">Предыдущие сообщения</button>
            <div id="chatMessages" aria-live="polite"></div>
          </div>
          <form id="chatForm" onsubmit="sendChat(this);return false">
            <div class="chat-composer">
                <button type="button" aria-label="Добавить вложение" onclick="toggleChatAttachment()">＋</button>
                <textarea name="text" rows="1" maxlength="10000" placeholder="Сообщение" aria-label="Сообщение"></textarea>
                <button type="submit" class="primary">Отправить</button>
            </div>
            <div id="chatAttachment" hidden>
              <label>Фото или файл<input name="file" type="file"></label>
              <label>Карточка<select name="card">${options([['', 'Без карточки'],
                ...db.partners.map(p => ['partners:' + p.id, 'Контрагент · ' + p.name]),
                ...db.deals.map(d => ['deals:' + d.id, 'Сделка · ' + d.name])], '')}</select></label>
            </div>
          </form>
        </div></section>`;
}

async function enableNotifications() {
    if (!window.Notification) return toast('Системные уведомления недоступны в этом браузере');
    try {
        if (await Notification.requestPermission() !== 'granted') toast('Уведомления остаются доступны в CRM');
    } catch {
        toast('В Android включи уведомления через настройки приложения');
    }
}

function resetChatHistory() {
    chatRequest++;
    chatPages.clear();
    chatBefore = '';
    unreadBoundary = '';
    viewingHistory = false;
}

function resetChat() {
    chatPeer = null;
    chatDialogs = [];
    resetChatHistory();
}

function showChatNavCount(count) {
    const nav = $('#chatNav');
    const title = 'Мессенджер' + (count ? ' (' + count + ')' : '');
    if (nav && nav.textContent !== title) nav.textContent = title;
    const group = $('#chatNavGroupCount');
    if (group) {
        group.hidden = !count;
        group.textContent = count || '';
        group.setAttribute('aria-label', 'Непрочитанные сообщения: ' + count);
    }
}

function renderDialogs() {
    const target = $('#chatDialogs');
    if (!target) return;
    const query = $('#chatSearch').value.trim().toLocaleLowerCase('ru');
    const visible = chatDialogs.filter(dialog => dialog.name.toLocaleLowerCase('ru').includes(query));
    const snapshot = JSON.stringify([query, visible]);
    if (target.renderedDialogs === snapshot) return;
    target.renderedDialogs = snapshot;
    const buttons = visible.map(dialog => {
        const initials = dialog.peer ? dialog.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('') : 'КСГ';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-dialog' + (dialog.count ? ' chat-unread' : '');
        button.innerHTML = `<span class="chat-avatar" aria-hidden="true">${esc(initials)}</span>
            <span class="chat-dialog-name"><strong>${esc(dialog.name)}</strong>
            <small>${esc(dialog.preview || (dialog.peer ? 'Начать переписку' : 'Сообщений пока нет'))}</small></span>
            <span class="chat-dialog-meta">${dialog.created ? `<time>${chatTime(dialog.created, true)}</time>` : ''}
            ${dialog.count ? `<span class="chat-counter" aria-label="Непрочитанных: ${dialog.count}">${dialog.count}</span>` : ''}</span>`;
        button.onclick = () => chatSelect(dialog.peer);
        return button;
    });
    if (buttons.length) target.replaceChildren(...buttons);
    else target.textContent = query ? 'Сотрудники не найдены' : 'Диалогов пока нет';
}

async function refreshDialogs() {
    const actor = currentUser?.id;
    const target = $('#chatDialogs');
    if (!actor || !target) return;
    try {
        const result = await api('/chat/dialogs');
        if (currentUser?.id !== actor || $('#chatDialogs') !== target) return;
        chatDialogs = result.dialogs;
        renderDialogs();
        const dialog = chatDialogs.find(d => d.peer === chatPeer);
        if (chatPeer !== null && dialog) {
            $('#chatPresence').textContent = dialog.online ? 'В сети' : dialog.active ? '' : 'Сотрудник отключён';
        }
        showChatNavCount(chatDialogs.reduce((sum, dialog) => sum + dialog.count, 0));
    } catch (error) {
        if ($('#chatDialogs') === target && !chatDialogs.length) target.textContent = error.message;
    }
}

function chatSelect(peer) {
    chatPeer = peer;
    resetChatHistory();
    const dialog = chatDialogs.find(d => d.peer === peer);
    $('#chatList').hidden = peer !== null;
    $('#chatThread').hidden = peer === null;
    $('#chatBack').hidden = peer === null;
    $('#chatBell').hidden = peer !== null;
    $('#chatTitle').textContent = peer === null ? 'Мессенджер' : dialog?.name || 'Переписка';
    $('#chatPresence').textContent = dialog?.online ? 'В сети' : '';
    $('#chatForm').reset();
    $('#chatAttachment').hidden = true;
    $('#chatHistory').hidden = true;
    $('#chatMessages').textContent = 'Загрузка…';
    $('#chatMessages').renderedMessages = null;
    if (peer === null) refreshDialogs();
    else loadChat();
}

function chatTime(timestamp, withDate = false) {
    const date = new Date(timestamp);
    const zone = {timeZone: 'Europe/Moscow'};
    if (withDate && date.toLocaleDateString('sv-SE', zone) !== today()) {
        return date.toLocaleDateString('ru-RU', {...zone, day: '2-digit', month: '2-digit'});
    }
    return date.toLocaleTimeString('ru-RU', {...zone, hour: '2-digit', minute: '2-digit'});
}

function renderChatMessages(target, actor, older, initial) {
    const log = $('#chatLog');
    const messages = [...chatPages.values()].sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
    let lastDay = '';
    const content = messages.map(message => {
        const mine = message.sender === actor;
        const day = new Date(message.created).toLocaleDateString('ru-RU', {timeZone: 'Europe/Moscow'});
        const date = day !== lastDay ? `<div class="chat-date">${day}</div>` : '';
        lastDay = day;
        const marker = message.id === unreadBoundary ? '<div class="chat-unread-line">Непрочитанные сообщения</div>' : '';
        const card = message.kind && db[message.kind]?.find(c => c.id === message.card_id);
        const openCard = message.kind === 'partners' ? 'partnerForm' : 'dealForm';
        const file = '/api/chat/files/' + encodeURIComponent(message.id);
        return `${date}${marker}<article class="chat-bubble ${mine ? 'mine' : ''}" data-message="${esc(message.id)}">
            ${!mine && !chatPeer ? `<strong>${esc(message.sender_name)}</strong>` : ''}
            ${message.body ? `<p class="chat-text">${esc(message.body)}</p>` : ''}
            ${message.filename && /\.(?:jpe?g|png|gif|webp)$/i.test(message.filename) ? `<img class="chat-photo" loading="lazy" src="${file}?preview=1" alt="${esc(message.filename)}">` : ''}
            ${message.filename ? `<a href="${file}">Скачать ${esc(message.filename)}</a>` : ''}
            ${card ? `<button type="button" onclick="${openCard}('${card.id}')">${esc(card.name)}</button>` : esc(message.title)}
            <small>${chatTime(message.created)}${mine ? (message.read_count ? ' · Прочитано' : ' · Отправлено') : ''}</small>
        </article>`;
    }).join('') || '<p>Сообщений пока нет</p>';
    if (target.renderedMessages === content) return;
    const oldHeight = log.scrollHeight;
    const atBottom = oldHeight - log.clientHeight - log.scrollTop < 40;
    target.innerHTML = content;
    target.renderedMessages = content;
    if (initial && unreadBoundary) {
        const boundary = target.querySelector('.chat-unread-line');
        if (boundary) log.scrollTop += boundary.getBoundingClientRect().top - log.getBoundingClientRect().top;
    } else if (older) log.scrollTop += log.scrollHeight - oldHeight;
    else if (initial || atBottom) log.scrollTop = log.scrollHeight;
}

async function loadChat(older = false) {
    const target = $('#chatMessages'), peer = chatPeer, actor = currentUser?.id;
    if (!target || !actor || peer === null || target.loadingOlder || (older && !chatBefore)) return;
    if (older) target.loadingOlder = true;
    const request = ++chatRequest;
    try {
        const query = new URLSearchParams({peer});
        if (older) query.set('before', chatBefore);
        const result = await api('/chat?' + query);
        if (request !== chatRequest || target !== $('#chatMessages') || currentUser?.id !== actor) return;
        const initial = target.renderedMessages == null;
        if (older) viewingHistory = true;
        if (older || !viewingHistory) chatBefore = result.before;
        if (!viewingHistory) chatPages.clear();
        for (const message of result.messages) chatPages.set(message.id, message);
        if (!unreadBoundary) unreadBoundary = result.messages.find(m => m.sender !== actor && !m.read_by_me)?.id || '';
        $('#chatHistory').hidden = !chatBefore;
        renderChatMessages(target, actor, older, initial);
        markVisibleChat();
    } catch (error) {
        if (request === chatRequest && target === $('#chatMessages')) {
            if (target.renderedMessages == null) target.textContent = error.message;
            else toast(error.message);
        }
    } finally {
        if (older) {
            target.loadingOlder = false;
            if (request !== chatRequest && target === $('#chatMessages') && chatPeer !== null) loadChat();
        }
    }
}

async function markVisibleChat() {
    const log = $('#chatLog');
    const actor = currentUser?.id;
    if (!log || log.closest('[hidden]') || !actor || chatReadBusy || document.hidden || $('#modal').open) return;
    const bounds = log.getBoundingClientRect();
    const ids = [...log.querySelectorAll('[data-message]')].filter(node => {
        const message = chatPages.get(node.dataset.message);
        if (!message || message.sender === actor || message.read_by_me) return false;
        const box = node.getBoundingClientRect();
        return Math.min(box.bottom, bounds.bottom, innerHeight) - Math.max(box.top, bounds.top, 0)
            >= Math.min(box.height, 32);
    }).slice(0, 200).map(node => node.dataset.message);
    if (!ids.length) return;
    chatReadBusy = true;
    const peer = chatPeer;
    try {
        await api('/chat/read', 'POST', {ids});
        if (currentUser?.id !== actor) return;
        if (chatPeer === peer) ids.forEach(id => {
            const message = chatPages.get(id);
            if (message) message.read_by_me = 1;
        });
        await refreshDialogs();
    } catch {
        // The next scroll or refresh retries receipts.
    } finally {
        chatReadBusy = false;
    }
}

function toggleChatAttachment() {
    const panel = $('#chatAttachment');
    panel.hidden = !panel.hidden;
}

async function sendChat(form) {
    const button = form.querySelector('[type=submit]');
    if (button.disabled || chatPeer === null) return;
    const payload = new FormData(form), peer = chatPeer;
    payload.set('peer', peer);
    const [kind, id] = payload.get('card').split(':');
    if (id) {
        payload.set('kind', kind);
        payload.set('card_id', id);
    }
    if (!payload.get('file')?.size) payload.delete('file');
    if (!payload.get('text').trim() && !payload.has('file') && !id) return;
    button.disabled = true;
    try {
        await multipart('/chat', payload);
        if ($('#chatForm') === form && chatPeer === peer) {
            form.reset();
            $('#chatAttachment').hidden = true;
            await loadChat();
            if (chatPeer === peer && $('#chatLog')) $('#chatLog').scrollTop = $('#chatLog').scrollHeight;
        }
        refreshDialogs();
    } catch (error) {
        toast(error.message);
    } finally {
        button.disabled = false;
    }
}

let backgroundBusy = false;
async function pollCrm() {
    if (!currentUser || currentUser.must_change || backgroundBusy) return;
    const actor = currentUser.id;
    if (syncActor !== actor) {
        syncActor = actor;
        previousUnread = 0;
    }
    backgroundBusy = true;
    try {
        const unread = canOpen('chat') ? await api('/chat/unread') : {conversations:[]};
        if (currentUser?.id !== actor) return;
        const count = unread.conversations.reduce((sum, peer) => sum + peer.count, 0);
        showChatNavCount(count);
        if (count > previousUnread && (page !== 'Мессенджер' || document.hidden)) {
            toast('Новые сообщения · ' + count);
            if (window.Notification?.permission === 'granted') new Notification('Сообщения КСГ', {body: 'Непрочитанных: ' + count});
        }
        previousUnread = count;
        if (page === 'Мессенджер') await Promise.all([refreshDialogs(), loadChat()]);
        if (!workspaceIsLoaded() && canOpen('overview')) {
            const changed = await syncOverview();
            if (currentUser?.id !== actor) return;
            if (changed && page === 'Обзор' && !document.hidden && !$('#modal').open) render();
            if (!workspaceIsLoaded()) taskReminders(overviewData()?.reminders ?? []);
        } else if (workspaceIsLoaded() && !document.hidden && !busy && !$('#modal').open &&
                   ['Обзор', 'Календарь', 'Задачи и звонки'].includes(page) &&
                   !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)) {
            const section = page;
            const changed = await loadState({conditional:true});
            if (changed && currentUser?.id === actor && page === section && !busy && !$('#modal').open) render();
        }
        if (currentUser?.id === actor && workspaceIsLoaded()) taskReminders();
    } catch {
        // A transient failure is retried on the next poll.
    } finally {
        backgroundBusy = false;
    }
}
setInterval(pollCrm, 8000);

const taskBoardColumns = [...workTaskStatuses.slice(0, 3), ['rework', 'На доработке'],
    ['pending', 'На проверке'], ['done', 'Выполнена'], workTaskStatuses[3]];

function taskBoardStage(task) {
    if (task.done) return 'done';
    if (task.workStatus === 'cancelled') return 'cancelled';
    return task.reviewStatus === 'pending' || task.reviewStatus === 'rework'
        ? task.reviewStatus : task.workStatus || 'open';
}

function taskBoardTargets(task) {
    if (task.coldBatchId || task.coldCompanyId) return [];
    const stage = taskBoardStage(task);
    const canReview = currentUser.role !== 'member' || task.createdBy === currentUser.id;
    if (stage === 'pending') return canReview ? ['done', 'rework'] : [];
    if (stage === 'rework' && task.reviewRequired) {
        return task.assigneeId === currentUser.id ? ['pending'] : [];
    }
    const active = ['open', 'working', 'paused'].filter(value => value !== stage);
    if (stage === 'done' || stage === 'cancelled') return active;
    if (!task.reviewRequired) return [...active, 'done', 'cancelled'];
    return task.assigneeId === currentUser.id ? [...active, 'pending', 'cancelled'] : [...active, 'cancelled'];
}

function taskMoveSelect(task) {
    const targets = taskBoardTargets(task);
    return targets.length ? `<select aria-label="Переместить задачу" data-task-move>
        <option value="">Переместить…</option>${options(taskBoardColumns.filter(([key]) => targets.includes(key)), '')}</select>` : '';
}

function taskBoard(tasks) {
    const groups = new Map(taskBoardColumns.map(([key]) => [key, []]));
    for (const task of tasks) groups.get(taskBoardStage(task)).push(taskCard(task, true));
    return `<div class="task-board" data-task-board>${taskBoardColumns.map(([key, label]) => {
        const cards = groups.get(key);
        return `<section class="task-lane" data-task-stage="${key}" aria-label="${label}">
            <h2>${label} <span class="badge">${cards.length}</span></h2>
            ${cards.join('') || '<p class="task-lane-empty">Нет задач</p>'}
        </section>`;
    }).join('')}</div>`;
}

async function moveTaskCard(id, stage) {
    const task = db.calls.find(item => item.id === id);
    if (!task || !taskBoardTargets(task).includes(stage)) return;
    if (stage === 'pending' || task.reviewStatus === 'pending') return callForm(id);
    if (task.done) return finishCall(id, stage);
    if (stage === 'done') return finishCall(id);
    const candidate = structuredClone(db);
    candidate.calls.find(item => item.id === id).workStatus = stage;
    const saved = await persist(candidate);
    if (page === 'Задачи и звонки' && taskView === 'board') render();
    if (saved) toast('Статус задачи обновлён');
}

function bindTaskBoard(board) {
    if (currentUser.role !== 'member' && board.querySelector('[data-task-assignee]:not([data-task-assignee=""])')) {
        api('/task-assignees').then(({users}) => {
            if (!board.isConnected) return;
            const names = new Map(users.map(user => [user.id, user.name]));
            for (const label of board.querySelectorAll('[data-task-assignee]:not([data-task-assignee=""])')) {
                label.textContent = 'Исполнитель: ' + (names.get(label.dataset.taskAssignee) || 'Неактивный сотрудник');
            }
        }).catch(() => {});
    }
    board.addEventListener('change', event => {
        const select = event.target.closest('[data-task-move]');
        if (!select) return;
        const stage = select.value;
        select.value = '';
        if (stage) moveTaskCard(select.closest('[data-task-id]').dataset.taskId, stage);
    });
    let draggedId = '';
    let highlighted = null;
    const highlight = lane => {
        if (highlighted === lane) return;
        highlighted?.classList.remove('task-lane-target');
        lane?.classList.add('task-lane-target');
        highlighted = lane;
    };
    board.addEventListener('dragstart', event => {
        const card = event.target.closest('[data-task-id]');
        if (!card || event.target.closest('button, a, select') || !card.querySelector('[data-task-move]')) {
            event.preventDefault();
            return;
        }
        draggedId = card.dataset.taskId;
        event.dataTransfer.setData('text/plain', draggedId);
        event.dataTransfer.effectAllowed = 'move';
    });
    board.addEventListener('dragover', event => {
        const lane = event.target.closest('[data-task-stage]');
        const task = db.calls.find(item => item.id === draggedId);
        const allowed = lane && task && taskBoardTargets(task).includes(lane.dataset.taskStage);
        highlight(allowed ? lane : null);
        if (!allowed) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    });
    board.addEventListener('dragleave', event => {
        if (!board.contains(event.relatedTarget)) highlight(null);
    });
    board.addEventListener('drop', event => {
        const lane = event.target.closest('[data-task-stage]');
        if (!lane || !draggedId) return;
        event.preventDefault();
        const id = draggedId;
        draggedId = '';
        highlight(null);
        moveTaskCard(id, lane.dataset.taskStage);
    });
    board.addEventListener('dragend', () => {
        draggedId = '';
        highlight(null);
    });
}
