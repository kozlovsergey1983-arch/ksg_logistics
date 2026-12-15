const taskTypes=['Звонок','Холодный звонок','Встреча','Документы','Контроль перевозки','Прочее'];
const taskType=c=>taskTypes.includes(c.taskType)?c.taskType:'Звонок';
let taskTypeFilter='Все', taskStatusFilter='all';
const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])), money=n=>Number(n||0).toLocaleString('ru-RU')+' ₽', today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Moscow'}), uid=()=>crypto.randomUUID();
const stages=['Новая','Поиск машины','Согласование','В пути','Документы','Выполнена','Не состоялась'];
const templates=[{id:'t1',name:'Первичный звонок клиенту',type:'Звонок',text:'Добрый день! Это компания «Ключевые системы грузоперевозок». Организуем перевозки по России: машины 10 и 20 тонн, тент, изотерм и рефрижератор. Подскажите, кто у вас занимается отгрузками?\n\nКакие направления и объёмы сейчас актуальны? Есть ли ближайшая заявка, по которой можно предложить машину? Уточню маршрут, вес, габариты, дату подачи, способ загрузки и условия оплаты.\n\nКуда отправить предложение и когда удобно перезвонить?'},{id:'t2',name:'Повторный звонок клиенту',type:'Звонок',text:'Добрый день, {имя}! Это Это компания «Ключевые системы грузоперевозок». Мы обсуждали перевозку {маршрут}. Удобно уточнить, актуальна ли заявка на {дата}?\n\nПодготовил вариант: {кузов}, {вес} тонн, подача {подача}, ставка {ставка} рублей, {НДС/без НДС}. Какие условия нужно уточнить?\n\nЕсли сейчас неактуально, когда лучше вернуться к разговору?'},{id:'t3',name:'Предложение клиенту',type:'Письмо',text:'Тема: Перевозка {маршрут} — предложение КСГ\n\nДобрый день, {имя}!\nПредлагаем организовать перевозку:\nМаршрут: {маршрут}\nГруз и вес: {груз}, {вес} т\nКузов и загрузка: {кузов}, {загрузка}\nДата подачи: {дата}\nСтавка: {ставка} ₽, {НДС/без НДС}\nОплата: {условия}\n\nПросим подтвердить адреса, габариты и особые требования. Окончательные условия фиксируем в договоре-заявке после согласования машины.\n\nС уважением, Команда КСГ\nКлючевые системы грузоперевозок\n{телефон}'},{id:'t4',name:'Запрос перевозчику',type:'Письмо',text:'Тема: Запрос машины — {маршрут}, {дата}\n\nДобрый день! Ищем перевозчика:\nМаршрут: {маршрут}\nГруз: {груз}, {вес} т, {объём} м³\nКузов: {кузов}; загрузка: {загрузка}\nПодача: {дата и время}\nТемпература, если требуется: {режим}\n\nСообщите ставку с указанием НДС, условия оплаты и доступность машины. Для согласования понадобятся реквизиты, документы на ТС, данные водителя и подтверждение полномочий.\n\nКоманда «Ключевые системы грузоперевозок»\n{телефон}'}];
let db={items:[],partners:[],deals:[],calls:[],notes:[],templates:[]};let page='Обзор',kind='cargo',selected=new Set(),partnerWorkFilter='all',partnerWorkBusy=false,partnerTypeFilter='all';
function toast(t){$('#toast').textContent=t;$('#toast').style.display='block';setTimeout(()=>$('#toast').style.display='none',3000)}
const workspaceSections=[
 ['Обзор','grid'],['Грузы и перевозчики','truck'],['Сделки','briefcase'],
 ['Контрагенты','users'],['Задачи и звонки','phone'],
];
const workspaceIcons={
 grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
 truck:'<path d="M3 5h12v12H3zM15 9h4l3 4v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
 briefcase:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 13h18m-11 0v2h4v-2"/>',
 users:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1"/>',
 phone:'<path d="m8 3 3 5-2 2c1 2 3 4 5 5l2-2 5 3c0 3-2 5-5 5C9 20 4 15 3 8c0-3 2-5 5-5z"/>',
 file:'<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h8"/>',
 more:'<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
};
function workspaceIcon(name){
 return `<svg class="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${workspaceIcons[name]}</svg>`;
}
let workspaceMenuOrder=null;
function workspaceAdditionalSections(){
 const sections=['База обзвона','Перевозчики по направлениям','Документы','Договоры','Проверка','Календарь','Шаблоны','Заметки','Мессенджер'];
 if(currentUser.role!=='member')sections.push('Телефония','Пользователи');
 return sections.filter(canOpenPage);
}
function workspaceMenuForm(){
 const all=[...workspaceSections.filter(([name])=>canOpenPage(name)).map(([name])=>name),...workspaceAdditionalSections()];
 const configured=(workspaceMenuOrder??workspaceSections.filter(([name])=>canOpenPage(name)).map(([name])=>name)).filter(name=>all.includes(name));
 const renderEditor=()=>{
  const row=(name,index)=>`<li><span>${name}</span><div class="calendar-agenda-actions">
   ${index<0?`<button data-menu-add="${all.indexOf(name)}">В основное</button>`:`
   <button aria-label="Поднять ${name}" data-menu-up="${index}" ${index===0?'disabled':''}>↑</button>
   <button aria-label="Опустить ${name}" data-menu-down="${index}" ${index===configured.length-1?'disabled':''}>↓</button>
   <button data-menu-remove="${index}">В «Ещё»</button>`}</div></li>`;
  show(`<h2>Настроить меню</h2><section class="workspace-menu-editor">
   <h3>Основное меню</h3><ul>${configured.map(row).join('')}</ul>
   <h3>В разделе «Ещё»</h3><ul>${all.filter(name=>!configured.includes(name)).map(name=>row(name,-1)).join('')}</ul>
   <div class="actions"><button data-menu-reset>Вернуть стандартное</button><button onclick="closeModal()">Отмена</button>
   <button class="primary" data-menu-save>Сохранить</button></div></section>`);
  const editor=$('#modal .workspace-menu-editor');
  editor.onclick=async event=>{
   const button=event.target.closest('button');
   if(!button)return;
   const {menuUp,menuDown,menuAdd,menuRemove,menuSave,menuReset}=button.dataset;
   if(menuSave!==undefined||menuReset!==undefined){
    button.disabled=true;
    try{
     const result=await api('/menu','PUT',{order:menuReset!==undefined?null:configured});
     workspaceMenuOrder=result.menuOrder;
     $('#workspaceNav').dataset.page='';
     renderWorkspaceNav();
     closeModal();
    }catch(error){button.disabled=false;toast(error.message)}
    return;
   }
   if(menuAdd!==undefined)configured.push(all[Number(menuAdd)]);
   else if(menuRemove!==undefined)configured.splice(Number(menuRemove),1);
   else if(menuUp!==undefined||menuDown!==undefined){
    const from=Number(menuUp??menuDown), to=from+(menuUp!==undefined?-1:1);
    [configured[from],configured[to]]=[configured[to],configured[from]];
   }else return;
   renderEditor();
  };
 };
 renderEditor();
}

function renderWorkspaceNav(){
 const nav=$('#workspaceNav');
 if(nav.dataset.page===page&&nav.dataset.role===currentUser.role&&nav.dataset.actor===currentUser.id)return;
 const open=new Set([...nav.querySelectorAll('details[open]')].map(group=>group.dataset.group));
 const pageChanged=nav.dataset.page!==page;
 const entry=(name,icon)=>`<button type="button" class="${name===page?'active':''}" ${name===page?'aria-current="page"':''} onclick="go('${name}')">${icon?workspaceIcon(icon):''}<span ${name==='Мессенджер'?'id="chatNav"':''}>${name}</span></button>`;
 const group=(id,label,icon,names)=>{
  const containsActive=names.includes(page);
  return `<details class="nav-group${containsActive?' has-active':''}" data-group="${id}" ${open.has(id)||(pageChanged&&containsActive)?'open':''}>
   <summary>${workspaceIcon(icon)}<span>${label}</span>${id==='more'?'<span id="chatNavGroupCount" class="nav-count" hidden></span>':''}<span class="nav-chevron" aria-hidden="true"></span></summary>
   <div class="nav-members">${names.map(name=>entry(name)).join('')}</div>
  </details>`;
 };
 const extra=workspaceAdditionalSections();
 const all=[...workspaceSections.filter(([name])=>canOpenPage(name)).map(([name])=>name),...extra];
 const icons=Object.fromEntries(workspaceSections);
 const settings='<button type="button" class="nav-menu-settings" onclick="workspaceMenuForm()">Настроить меню</button>';
 if(workspaceMenuOrder===null){
  const documents=extra.filter(name=>['Документы','Договоры'].includes(name));
  const others=extra.filter(name=>!documents.includes(name));
  nav.innerHTML=workspaceSections.filter(([name])=>canOpenPage(name)).map(([name,icon])=>entry(name,icon)).join('')+
   (documents.length?group('documents','Документы','file',documents):'')+
   (others.length?group('more','Ещё','more',others):'')+settings;
 }else{
  const pinned=workspaceMenuOrder.filter(name=>all.includes(name));
  const others=all.filter(name=>!pinned.includes(name));
  nav.innerHTML=pinned.map(name=>entry(name,icons[name]||'file')).join('')+
   (others.length?group('more','Ещё','more',others):'')+settings;
 }
 nav.dataset.page=page;
 nav.dataset.role=currentUser.role;
 nav.dataset.actor=currentUser.id;
 if(typeof showChatNavCount==='function')showChatNavCount(syncActor===currentUser.id?previousUnread:0);
}
function go(p){if(!canOpenPage(p))return toast('У вас нет доступа к этому разделу');viewingLeads=false;if(p!=='Сделки')dealAssignee='';if(p==='Грузы и перевозчики')cargoCalculation=false;page=p;if(p==='Пользователи')return usersPage();render()}function heading(title,desc,button=''){return `<div class="heading"><div><div class="eyebrow">КСГ / РАБОЧЕЕ МЕСТО</div><h1>${title}</h1><p>${desc}</p></div>${button}</div>`}function addbtn(label,fn){return `<button class="primary" onclick="${fn}">＋ ${label}</button>`}function render(){if(!currentUser)return;
 if(!canOpenPage(page))page=Object.keys(staffSectionsByPage).find(canOpenPage)||'';
 rememberWorkspaceLocation();
 renderWorkspaceNav();const app=$('#app');
 if(page==='Шаблоны'){salesLibrary(app);return;}
 if(page==='Перевозчики по направлениям'){renderCarrierRoutes(app);return;}
 if(page==='Телефония'){renderTelephony(app);return;}
 if(!page){app.innerHTML='<p class="panel">Нет доступных разделов. Обратись к администратору.</p>';return;}
 if(page==='База обзвона'||(page==='Контрагенты'&&!canOpen('partners')&&canOpen('cold'))){renderColdCalls(app);return;}
 if(!workspaceIsLoaded()&&page==='Пользователи'){app.innerHTML='<p class="panel" role="status">Загружаем пользователей…</p>';return;}
 if(!workspaceIsLoaded()&&page!=='Обзор'&&
    !(page==='Грузы и перевозчики'&&viewingLeads)){
  const actor=currentUser, section=page;
  app.innerHTML='<p class="panel" role="status">Загружаем данные…</p>';
  ensureWorkspace().then(()=>{
   if(currentUser===actor&&page===section&&workspaceIsLoaded())render();
  }).catch(error=>{
   if(currentUser===actor&&page===section)app.innerHTML=`<div class="panel"><p>${esc(error.message)}</p><button onclick="render()">Повторить</button></div>`;
  });
  return;
 }

 if(page==='Грузы и перевозчики'){
  if(viewingLeads&&!canOpen('leads'))viewingLeads=false;
  if(cargoCalculation&&!canOpen('calculation'))cargoCalculation=false;
  if(!viewingLeads&&!cargoCalculation&&!canOpen('cargo')){
   if(canOpen('leads'))viewingLeads=true;
   else if(canOpen('calculation')&&logisticsEnabled())cargoCalculation=true;
   else {app.innerHTML='<p class="panel">Нет доступных вкладок.</p>';return;}
  }
  rememberWorkspaceLocation();
 }if(page==='Обзор'){overview(app);return}if(page==='Грузы и перевозчики'&&viewingLeads){renderLeadQueue(app);return}if(page==='Грузы и перевозчики'&&logisticsEnabled()&&cargoCalculation){
 app.innerHTML=heading('Грузы и перевозчики','Рабочая база и расчёт экономики рейса.')+
  `<div class="panel cargo-calculation-tabs">${cargoTabs(true)}</div><div id="cargoCalculation"></div>`;
 renderAiLogistics($('#cargoCalculation'));return
}if(page==='Мессенджер'){resetChat();app.innerHTML=chatShell();refreshDialogs();return}if(page==='Договоры'){contractsPage();return}if(page==='Календарь'){app.innerHTML=calendarShell();return}if(page==='Документы'){app.innerHTML=documentsShell();loadDocuments();return}if(page==='Грузы и перевозчики'){app.innerHTML=heading('Грузы и перевозчики','Москва — отправная точка. Вся Россия — направления работы.',addbtn(kind==='truck'?'Добавить машину':'Добавить заявку',"itemForm()"))+`<section class="panel"><div class="sectionhead"><h2>Поиск в рабочей базе</h2><button onclick="compare()">Сравнить <span id="count">${selected.size}</span></button></div>${cargoTabs(page==='Грузы и перевозчики')}<div class="filters"><label>Направление<input id="route" placeholder="Город или маршрут" oninput="rows()"></label><label>Тип кузова<select id="body" onchange="rows()"><option value="">Любой кузов</option><option>Тент</option><option>Изотерм</option><option>Рефрижератор</option></select></label><label>Вес до, тонн<input id="weight" type="number" min="0" placeholder="20" oninput="rows()"></label><label>Объём до, м³<input id="volume" type="number" min="0" step="any" placeholder="Без ограничений" oninput="rows()"></label><label>Ставка до, ₽<input id="rate" type="number" min="0" placeholder="Без ограничений" oninput="rows()"></label><label>Подача не позднее<input id="date" type="date" onchange="rows()"></label></div><div class="cargo-workbench"><div id="rows" class="route-cards"></div><section id="cargoRatePanel" class="cargo-rate-panel" hidden></section></div><div class="help">Общая база команды. Добавляй реальные заявки вручную. Внешний поиск: <a href="https://ati.su" target="_blank" rel="noopener">ATI.SU ↗</a></div></section>`;rows()}else if(page==='Контрагенты'){renderPartnerList(app)}else if(page==='Проверка'){renderVerification(app)}else if(page==='Сделки'){renderDeals(app)}else if(page==='Задачи и звонки'){renderTasks(app)}else{app.innerHTML=heading('Заметки и история','Хронология звонков, договорённостей и изменений сделок.',addbtn('Добавить заметку',"noteForm()"))+`<section class="panel">${history()}</section>`}}
function rows(){
 const filters=['route','body','weight','volume','rate','date'].map(id=>$('#'+id).value);
 const [route,body,weight,volume,rate,date]=filters;
 const terms=route.toLowerCase().split(/\s+|→|—/).filter(Boolean);
 const items=db.items.filter(item=>item.kind===kind&&
  terms.every(term=>(item.from+' '+item.to).toLowerCase().includes(term))&&
  (!body||item.body===body)&&(!weight||+item.weight<=+weight)&&
  (!volume||(item.volume!=null&&item.volume!==''&&+item.volume<=+volume))&&
  (!rate||+item.rate<=+rate)&&(!date||item.date<=date));
 $('#rows').innerHTML=items.map(routeCard).join('')||'<p class="empty">По этим фильтрам вариантов нет</p>';
 queueRouteEstimates(items);
}

function routeCard(item){
 const route=[item.from,item.to].filter(Boolean).join(' → ');
 const id=item.id;
 const canCalculate=logisticsEnabled()&&item.kind==='cargo'&&!item.deletionRequested;
 const map=itemRouteInfo(item);
 const specs=[map.text,item.weight!==''&&item.weight!=null?item.weight+' т':'',item.volume!==''&&item.volume!=null?volumeText(item):'',
  item.body,item.date?item.date.split('-').reverse().join('.'):'' ].filter(Boolean);
 return `<article class="route-card" data-kind="${item.kind}">
  <input type="checkbox" aria-label="Сравнить ${esc(route)}" ${selected.has(id)?'checked':''} onchange="toggle('${id}',this.checked)">
  <div class="route-card-main"><strong>${esc(route)}</strong>
   <div class="route-card-specs">${specs.map(value=>`<span>${esc(value)}</span>`).join('')}</div>
   <small>${[item.cargo,item.name,item.createdBy&&'Добавил: '+item.createdBy].filter(Boolean).map(esc).join(' · ')}</small>
   ${itemDeletionInfo(item)}
  </div>
  <div class="route-card-price"><strong>${item.rate===''||item.rate==null?'По запросу':money(item.rate)}</strong><small>${esc(item.vat)}</small></div>
  <div class="route-card-tools">${map.actions}
   <button onclick="itemForm('${id}')">Открыть →</button>
   ${canCalculate?`<button type="button" class="cargo-rate-action" onclick="openCargoRate('${id}')">Рассчитать</button>`:''}
   ${itemDeletionButtons(item)}
  </div>
 </article>`;
}

function toggle(id,v){v?selected.add(id):selected.delete(id);$('#count').textContent=selected.size}function show(html){$('#modal').innerHTML=html;if(!$('#modal').open)$('#modal').showModal()}function closeModal(){$('#modal').close()}function field(name,label,val='',type='text',required=false){return `<label>${label}<input name="${name}" type="${type==='number'?'text':type}" value="${esc(val)}" ${required?'required':''} ${type==='number'?'data-decimal inputmode="decimal"':''} ${name==='inn'?'data-inn inputmode="numeric"':''}></label>`}function select(name,label,opts,val){return `<label>${label}<select aria-label="${esc(label)}" name="${name}">${opts.map(o=>`<option ${val===o?'selected':''}>${o}</option>`).join('')}</select></label>`}function form(title,content,submit){show(`<h2>${title}</h2><form autocomplete="off" onsubmit="${submit};return false"><div class="formgrid">${content}</div><div class="actions"><button type="button" onclick="closeModal()">Отмена</button><button class="primary">Сохранить</button></div></form>`)}function values(form){return Object.fromEntries(new FormData(form))}async function put(key,obj){const next=structuredClone(db);let i=next[key].findIndex(x=>x.id===obj.id);i<0?next[key].push(obj):next[key][i]=obj;if(await persist(next)){closeModal();render();toast('Сохранено в общей базе');return true}return false}
function itemDeletionInfo(item) {
    if (!item.deletionRequested) return '';
    return `<span class="badge amber">На удаление</span><small>${esc(item.deletionBy)}${item.deletionReason ? ' · ' + esc(item.deletionReason) : ''}</small>`;
}

function itemDeletionButtons(item) {
    const button = (action, label) => `<button type="button" onclick="itemDeletion('${item.id}','${action}')">${label}</button>`;
    if (currentUser.role === 'member') return item.deletionRequested ? '' : button('mark', 'Пометить на удаление');
    return (item.deletionRequested ? button('cancel', 'Снять пометку') + ' ' : '') + button('delete', 'Удалить');
}

async function itemDeletion(id, action) {
    if (busy) return toast('Дождись завершения сохранения');
    let reason = '';
    if (action === 'mark') {
        reason = prompt('Причина удаления (необязательно):', '');
        if (reason === null) return;
        if (reason.length > 1000) return toast('Причина: не больше 1000 символов');
    }
    if (action === 'delete' && !confirm('Удалить заявку из общей базы?')) return;
    busy = true;
    try {
        await api('/items/' + encodeURIComponent(id) + '/deletion', 'POST', {action, reason, revision});
        if (action === 'delete') selected.delete(id);
        if ($('#modal').open) closeModal();
        await loadState();
        updateItemDeletionList();
        toast({mark: 'Запрос отправлен администратору', cancel: 'Пометка снята', delete: 'Заявка удалена'}[action]);
    } catch (error) {
        if (error.status === 409) {
            await loadState();
            updateItemDeletionList();
        }
        toast(error.message);
    } finally {
        busy = false;
    }
}

function updateItemDeletionList() {
    if (!$('#rows') || !$('#route')) return;
    if ($('#count')) $('#count').textContent = selected.size;
    rows();
}

function newTruckForm(){
 form('Добавить машину',
  '<input type="hidden" name="kind" value="Машина">'+
  companyFields({},'carrier','Перевозчик')+
  field('from','Где свободна','','text',true)+field('to','Куда готова ехать','','text',true)+
  field('date','Когда доступна','','date')+
  select('body','Тип кузова',['Тент','Изотерм','Рефрижератор'],'Тент')+
  field('weight','Грузоподъёмность, т','','number')+field('volume','Объём, м³','','number')+
  field('rate','Ставка перевозчика, ₽','','number')+select('vat','НДС',['Без НДС','С НДС','Уточнить'],'Уточнить')+
  field('distanceKm','Расстояние по дороге, км','','number')+
  '<p id="routeEstimateStatus" style="grid-column:1/-1"></p>',
  "saveItem(this,'')");
 const editor=$('#modal form');
 editor.elements.carrier.required=true;
 prepareRouteForm();
}
function itemForm(id){if(!id&&kind==='truck')return newTruckForm();let i=db.items.find(x=>x.id===id)||{kind,from:'Москва',date:today(),weight:20};form(id?'Заявка / машина':'Добавить в рабочую базу',select('kind','Тип',['Груз','Машина'],i.kind==='cargo'?'Груз':'Машина')+field('name','Компания / контакт',i.name)+companyFields(i,'partner','Грузоотправитель')+companyFields(i,'carrier','Перевозчик')+field('from','Откуда',i.from,'text',true)+field('to','Куда',i.to,'text',true)+field('loadingInstructions','Комментарий к погрузке',i.loadingInstructions)+field('unloadingInstructions','Комментарий к выгрузке',i.unloadingInstructions)+select('body','Кузов',['Тент','Изотерм','Рефрижератор'],i.body)+field('weight','Вес / грузоподъёмность, т',i.weight,'number')+field('volume','Объём / вместимость, м³',i.volume,'number')+field('distanceKm','Расстояние по дороге, км',i.distanceKm,'number')+`<p id="routeEstimateStatus" style="grid-column:1/-1">Рассчитывается автоматически после указания маршрута.</p>`+field('rate','Ставка, ₽',i.rate,'number')+field('date','Дата подачи',i.date,'date')+field('cargo','Груз / загрузка / температура',i.cargo)+select('vat','НДС',['Без НДС','С НДС','Уточнить'],i.vat)+`<div style="grid-column:1/-1"><button type="button" onclick="saveRoutedItem(this.form,'${id||''}',true)">Сохранить и создать сделку</button></div>`+(i.id ? `<div>${itemDeletionInfo(i)}${itemDeletionButtons(i)}</div>` : ''),`saveItem(this,'${id||''}')`);prepareRouteForm(i)}function saveItem(f,id){return saveRoutedItem(f,id)}
function compare(){let a=db.items.filter(i=>selected.has(i.id));if(a.length<2)return toast('Выбери минимум два варианта');show(`<h2>Сравнение вариантов</h2><p>Ставки нужно сопоставлять с учётом НДС, груза и даты.</p><div class="tablewrap"><table><tr><th>Параметр</th>${a.map(i=>`<th>${esc(i.name)}</th>`).join('')}</tr>${[['Маршрут',i=>i.from+' → '+i.to],['Тип',i=>i.kind==='cargo'?'Груз':'Машина'],['Кузов',i=>i.body],['Тоннаж',i=>i.weight+' т'],['Объём',i=>volumeText(i)],['Расстояние',i=>routeDistanceText(i)],['Добавил',i=>i.createdBy||'Не указан'],['Подача',i=>i.date],['Ставка',i=>money(i.rate)],['НДС',i=>i.vat],['Груз / условия',i=>i.cargo]].map(([n,f])=>`<tr><td>${n}</td>${a.map(i=>`<td>${esc(f(i))}</td>`).join('')}</tr>`).join('')}</table></div><div class="actions"><button onclick="closeModal()">Закрыть</button></div>`)}
const docs=['Реквизиты и выписка ФНС','Полномочия подписанта','Договор / заявка','СТС / право использования ТС','Водитель и водительское удостоверение','Страхование (условия и срок)','Реквизиты получателя оплаты'];function partnerWorkInfo(p){
 if(!p.workById)return '<span class="badge gray">Свободен</span>';
 const stamp=Number(p.workAt),when=Number.isFinite(stamp)&&stamp>0?new Date(stamp*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'время не указано';
 return `<span class="badge green">В работе: ${esc(p.workBy||'сотрудник')}</span><small style="display:block;margin:6px 0">${when} МСК</small>`;
}
function partnerWorkControls(p){
 if(!p.id||p.deletionRequested||p.archived)return '';
 if(!p.workById)return `<button class="primary" onclick="partnerWork('${p.id}','take',this)">Взять в работу</button>`;
 if(['owner','admin'].includes(currentUser.role)||p.workById===currentUser.id)return `<button onclick="partnerWork('${p.id}','release',this)">Снять с работы</button>`;
 return '<button disabled>Занят сотрудником</button>';
}
function setPartnerWorkFilter(value){partnerWorkFilter=value;partnerPage=1;document.querySelectorAll('#partnersFilter button').forEach(b=>b.classList.toggle('active',b.dataset.filter===value));const input=$('#partnerSearch');partnerRows(input?.value||'');}
async function partnerWork(id,action,button){
 if(busy||partnerWorkBusy)return toast('Дождись завершения сохранения');
 partnerWorkBusy=true;
 const actor=currentUser;
 const label=button.textContent;
 button.disabled=true;
 button.textContent='Сохраняем…';
 try{
  try{
   const result=await api('/partners/'+encodeURIComponent(id)+'/work','POST',{action,revision});
   if(currentUser?.id!==actor.id)return;
   if(result.revision>revision){
    db.partners=db.partners.map(partner=>partner.id===id?{...result.partner,role:partnerRole(result.partner)}:partner);
    revision=result.revision;
    $('#syncStatus').textContent='Сохранено в общей базе · версия '+revision;
   }
  }
  catch(e){
   if(e.status!==404)throw e;
   const next=structuredClone(db),partner=next.partners.find(p=>p.id===id);if(!partner)throw e;
   if(action==='take'){
    if(partner.workById)throw new Error('Контрагент уже в работе у '+(partner.workBy||'сотрудника'));
    if(partner.deletionRequested)throw new Error('Контрагент помечен на удаление');
    partner.workById=currentUser.id;partner.workBy=currentUser.name;partner.workAt=String(Math.floor(Date.now()/1000));
   }else{
    if(!partner.workById)throw new Error('Контрагент уже свободен');
    if(!['owner','admin'].includes(currentUser.role)&&partner.workById!==currentUser.id)throw new Error('Снять карточку с работы может назначенный сотрудник или администратор');
    delete partner.workById;delete partner.workBy;delete partner.workAt;
   }
   if(!await persist(next))throw new Error('Не удалось сохранить статус в общей базе');
  }
  if(page==='Контрагенты')partnerRows($('#partnerSearch')?.value||'');
  toast(action==='take'?'Контрагент взят в работу':'Контрагент освобождён');
 }catch(e){
  if(e.status===409){
   try{
    await loadState();
    if(page==='Контрагенты')partnerRows($('#partnerSearch')?.value||'');
   }catch(refreshError){
    toast(refreshError.message);
    return;
   }
  }
  toast(e.message);
 }finally{
  partnerWorkBusy=false;
  button.textContent=label;
  button.disabled=false;
 }
}
function partnerRole(p){return p.role==='Клиент'||!p.role?'Грузоотправитель':p.role}
const partnerViews = [['3','3'], ['4','4'], ['5','5'], ['list','Список']];
const partnerViewKey = () => 'ksg.partner-view.' + currentUser.id;
let partnerView = '3';
function setPartnerView(view){
 if(!partnerViews.some(([value])=>value===view))return;
 partnerView=view;
 try{localStorage.setItem(partnerViewKey(),view)}catch{}
 for(const button of $('#partnerViews').querySelectorAll('button')){
  button.setAttribute('aria-pressed',String(button.dataset.view===view));
 }
 partnerRows(partnerSearchValue);
}
function partnerPick(p, label='Выбрать'){
 if(!canAct('cold.move')||p.archived)return '';
 return `<label class="partner-pick"><input type="checkbox" data-partner-pick="${esc(p.id)}"
  aria-label="Выбрать ${esc(p.name)}" ${partnerSelected.has(p.id)?'checked':''}>${esc(label)}</label>`;
}
function partnerSeparatedRows(rows){
 return `<ul class="partner-separated-list" aria-label="Контрагенты">${rows.map(p=>{
  const pick=partnerPick(p,'');
  const more=partnerDeletionButtons(p);
  return `<li class="partner-separated-row">
   <div class="partner-row-company">${pick}<div><small class="partner-row-label">Компания</small>
    <strong>${esc(p.name)}</strong><small>${esc(partnerRole(p))}</small></div></div>
   <div class="partner-row-contact"><small class="partner-row-label">Контакты</small>
    <strong>${esc(p.phone)||'Телефон не указан'}</strong>
    ${p.contact?`<small>${esc(p.contact)}</small>`:''}<small>ИНН ${esc(p.inn)||'—'}</small></div>
   <div class="partner-row-status"><small class="partner-row-label">Статусы</small>
    ${partnerWorkInfo(p)}${partnerDeletionInfo(p)}
    ${p.registryStatus?`<small>${registryCheckBadge(p)}</small>`:''}</div>
   <div class="partner-row-actions"><small class="partner-row-label">Действия</small>
    <div class="actions"><button onclick="partnerForm('${p.id}')">Открыть</button>
     ${partnerCallButton(p)}${partnerWorkControls(p)}</div>
    ${more?`<details class="partner-row-more"><summary aria-label="Другие действия для ${esc(p.name)}">⋯</summary>
      <div class="actions">${more}</div></details>`:''}</div>
  </li>`;
 }).join('')}</ul>`;
}
function renderPartnerList(root) {
 try{
  const saved=localStorage.getItem(partnerViewKey());
  partnerView=partnerViews.some(([value])=>value===saved)?saved:'3';
 }catch{}
 const tabs=partnerTabs('partners');
 root.innerHTML=heading('Контрагенты','Клиенты и перевозчики: реквизиты, документы, история общения.',
  `<div class="actions">${canAct('partners.import')?'<button onclick="excelImportForm()">Импорт Excel</button>':''}
   ${addbtn('Контрагент',"partnerForm()")}</div>`)+tabs+
  `<label class="cold-search">Поиск<input id="partnerSearch" placeholder="Поиск по названию, ИНН или телефону" value="${esc(partnerSearchValue)}"></label>
  <div id="partnersFilter" class="chips">
   ${[['all','Все'],['free','Свободные'],['working','В работе'],['mine','Мои'],['archive','Архив']].map(([value,label])=>
    `<button class="${partnerWorkFilter===value?'active':''}" data-filter="${value}" onclick="setPartnerWorkFilter('${value}')">${label}</button>`).join('')}
  </div><div class="chips"><select aria-label="Тип контрагента" id="partnerType">
   ${options([['all','Все типы'],['Грузоотправитель','Грузоотправители'],['Перевозчик','Перевозчики'],['Оба','Оба типа']],partnerTypeFilter)}
  </select></div>
  <div class="partner-toolbar">
   ${canAct('cold.move')?`<div class="actions"><label class="partner-select-page">
   <input type="checkbox" id="partnerSelectAll">Выбрать все на странице</label>
   <button data-partner-move onclick="movePartnersToCold()">В базу обзвона</button></div>`:''}
   <div id="partnerViews" class="chips" role="group" aria-label="Вид контрагентов">
    <span>Карточек в ряду</span>${partnerViews.map(([value,label])=>`<button data-view="${value}" aria-pressed="${partnerView===value}"
      onclick="setPartnerView('${value}')">${label}</button>`).join('')}
   </div>
  </div>
  <div class="partner-results"><div class="cards" id="partners"></div></div><div id="partnerPager"></div>`;
 if($('#partnerSelectAll'))$('#partnerSelectAll').onchange=event=>{
  const checked=event.target.checked;
  for(const box of $('#partners').querySelectorAll('[data-partner-pick]')){
   box.checked=checked;
   if(checked)partnerSelected.add(box.dataset.partnerPick);else partnerSelected.delete(box.dataset.partnerPick);
  }
  updatePartnerSelection();
 };
 $('#partnerSearch').oninput=event=>{
  partnerSearchValue=event.target.value;partnerPage=1;clearTimeout(partnerSearchTimer);
  partnerSearchTimer=setTimeout(()=>{if($('#partners'))partnerRows(partnerSearchValue)},250);
 };
 $('#partnerType').onchange=event=>{partnerTypeFilter=event.target.value;partnerPage=1;partnerRows(partnerSearchValue)};
 partnerRows(partnerSearchValue);
}
function partnerRows(q=''){
 const needle=String(q||'').trim().toLocaleLowerCase('ru-RU');
 const rows=db.partners.filter(p=>{
  if(Boolean(p.archived)!==(partnerWorkFilter==='archive'))return false;
  if(partnerTypeFilter!=='all'&&partnerRole(p)!==partnerTypeFilter&&!(partnerRole(p)==='Оба'&&partnerTypeFilter!=='Оба'))return false;
  const text=[p.name,p.inn,p.phone,p.contact,p.extraPhones].join(' ').toLocaleLowerCase('ru-RU');
  if(needle&&!text.includes(needle))return false;
  if(partnerWorkFilter==='free'&&p.workById)return false;
  if(partnerWorkFilter==='working'&&!p.workById)return false;
  if(partnerWorkFilter==='mine'&&p.workById!==currentUser.id)return false;
  return true;
 });
 partnerPage=Math.max(1,Math.min(partnerPage,Math.ceil(rows.length/40)));
 const pageRows=rows.slice((partnerPage-1)*40,partnerPage*40);
 const panel=$('#partners');
 panel.classList.toggle('cards',partnerView!=='list');
 panel.dataset.view=partnerView;
 panel.innerHTML=!pageRows.length?'<div class="empty">Нет контрагентов по выбранному фильтру</div>':
  partnerView==='list'?partnerSeparatedRows(pageRows):pageRows.map(p=>`<div class="card partner-card">
 ${partnerPick(p)}<span class="badge partner-role" data-role="${esc(partnerRole(p))}">${esc(partnerRole(p))}</span><h3>${esc(p.name)}</h3>${partnerWorkInfo(p)}${partnerDeletionInfo(p)}${p.registryStatus?`<small>${registryCheckBadge(p)}</small>`:''}<p>ИНН: ${esc(p.inn)||'не указан'}<br><span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap"><span>${[p.contact,p.phone].filter(Boolean).map(esc).join(' · ')}</span>${partnerCallButton(p)}</span></p><span class="badge amber">${(p.docs||[]).length} / ${docs.length} пунктов</span>${verificationSummary(p)||'<p>Результат проверки не записан</p>'}<div class="actions"><button onclick="partnerForm('${p.id}')">Карточка и история →</button>${partnerWorkControls(p)}</div>${partnerDeletionButtons(p)}</div>`).join('');
 if($('#partnerPager'))$('#partnerPager').innerHTML=companyPager(partnerPage,rows.length,'partnerTurnPage');
 for(const box of $('#partners').querySelectorAll('[data-partner-pick]')){
  box.onchange=()=>{if(box.checked)partnerSelected.add(box.dataset.partnerPick);else partnerSelected.delete(box.dataset.partnerPick);updatePartnerSelection()};
 }
 updatePartnerSelection();
}
function partnerRegistrationLabel(inn,ogrn){
 if(/^\d{12}$/.test(inn)||(!/^\d{10}$/.test(inn)&&/^\d{15}$/.test(ogrn)))return 'ОГРНИП';
 if(/^\d{10}$/.test(inn)||/^\d{13}$/.test(ogrn))return 'ОГРН';
 return 'ОГРН / ОГРНИП';
}
function partnerForm(id, fromContract=false){let p=db.partners.find(p=>p.id===id)||{};form('Карточка контрагента',field('name','Название',p.name,'text',true)+select('role','Тип контрагента',['Грузоотправитель','Перевозчик','Оба'],partnerRole(p))+`<div>${field('inn','ИНН',p.inn)}<div class="actions"><button type="button" data-partner-lookup>Дополнить по ИНН</button>${fromContract?'':'<button type="button" class="primary" data-open-verification>Проверить по ИНН</button>'}</div><div class="help" role="status" data-partner-lookup-status></div><div data-partner-lookup-results></div><small data-registry-status>${registryCheckBadge(p)}</small>${verificationSummary(p)}<input type="hidden" name="registryStatus" value="${esc(p.registryStatus||'')}"><input type="hidden" name="registryCheckedAt" value="${esc(p.registryCheckedAt||'')}"></div>`+field('contact','Контактное лицо',p.contact)+`<div>${field('phone','Основной телефон',p.phone,'tel')}${partnerCallButton(p)}</div>`+field('kpp','КПП',p.kpp)+`<label><span data-partner-registration-label>ОГРН / ОГРНИП</span><input name="ogrn" inputmode="numeric" value="${esc(p.ogrn||'')}"></label>`+field('address','Юридический адрес',p.address)+field('warehouseAddress','Адрес склада',p.warehouseAddress)+field('bank','Банк',p.bank)+`<div>${field('bik','БИК',p.bik)}<button type="button" data-bank-lookup>Найти банк по БИК</button><div class="help" role="status" data-bank-lookup-status></div></div>`+field('account','Расчётный счёт',p.account)+field('correspondentAccount','Корреспондентский счёт',p.correspondentAccount)+extraContactFields(p)+field('email','Почта',p.email,'email')+field('city','Город / район',p.city)+field('industry','Отрасль',p.industry)+field('website','Сайт',p.website)+field('checked','Дата проверки',p.checked,'date')+field('result','Результат проверки',p.result)+field('verificationSource','Источник проверки',p.verificationSource)+
 (p.verificationBy?`<small>Проверил: ${esc(p.verificationBy)}</small>`:'')+`<div style="grid-column:1/-1"><h3>Чек-лист документов</h3>${partnerDeletionInfo(p)}${id&&!fromContract?partnerDeletionButtons(p):''}${docs.map((d,i)=>`<label class="row"><span>${d}</span><input name="doc${i}" type="checkbox" ${(p.docs||[]).includes(i)?'checked':''}></label>`).join('')}<p>Отметки заполняются вручную и не подтверждают подлинность.</p>${id&&!fromContract?`<button type="button" onclick="noteForm('${id}')">Записать контакт / заметку</button> <button type="button" onclick="contractRegister('partners','${id}')">Договоры</button> <button type="button" onclick="openPartnerRelated('${id}')">Связанные записи</button>`:''}${id?`<h3>История</h3><div data-partner-history="${esc(id)}">${history(id)}</div>`:''}</div>`,`savePartner(this,'${id||''}')`);const card=$('#modal form');
 const original=new URLSearchParams(new FormData(card));
 preparePartnerLookup(card,id,fields=>{
  for(const name of fields)original.set(name,card.elements.namedItem(name).value);
 });
 prepareBankLookup(card);
 setupAddressPicker(card,'address',option=>{
  if(option.city&&!card.elements.city.value.trim())card.elements.city.value=option.city;
 });
 setupAddressPicker(card,'warehouseAddress');
 if(!fromContract){
  const button=card.querySelector('[data-open-verification]');
  const inn=card.elements.inn;
  const updateButton=()=>{button.disabled=!validInn(inn.value.replace(/\s/g,''));};
  updateButton();
  inn.addEventListener('input',updateButton);
  button.addEventListener('click',()=>{
   const value=inn.value.replace(/\s/g,'');
   if(!validInn(value))return;
   if(original.toString()!==new URLSearchParams(new FormData(card)).toString()&&!confirm('В карточке есть несохранённые изменения. Перейти к проверке без сохранения?'))return;
   closeModal();
   go('Проверка');
   const input=$('#inn');
   if(id)input.dataset.partnerId=id;
   input.value=value;
   input.dispatchEvent(new Event('input'));
  });
 }
}
function partnerCallButton(partner){
 const phone=String(partner.phone||'').trim();
 const number=phone.replace(/[\s().\-–—]/g,'');
 if(partner.doNotCall||!partner.id||!/^\+?\d{3,15}$/.test(number))return '';
 return `<button type="button" data-call-partner="${esc(partner.id)}" data-call-number="${number}" aria-label="Позвонить: ${esc(phone)}">Позвонить</button>`;
}

let pendingPartnerCall=null;
document.addEventListener('click',event=>{
 const button=event.target.closest('button[data-call-partner]');
 if(!button||!currentUser)return;
 startPartnerDial({partnerId:button.dataset.callPartner,userId:currentUser.id,number:button.dataset.callNumber});
});
function startPartnerDial(call){
 if(window.ksgNativePartnerCalls){
  if(window.prompt('ksg-android:dial-partner',JSON.stringify(call))!=='ok')toast('Не удалось открыть приложение «Телефон»');
  return;
 }
 pendingPartnerCall={...call,background:false};
 location.href='tel:'+call.number;
}
function checkPartnerCallReturn(){
 if(!pendingPartnerCall)return;
 if(document.hidden||!document.hasFocus()){
  pendingPartnerCall.background=true;
  return;
 }
 if(!pendingPartnerCall.background)return;
 const {partnerId,userId}=pendingPartnerCall;
 pendingPartnerCall=null;
 openPartnerCallResult(partnerId,userId);
}
function resumeNativePartnerCall(){
 if(!window.ksgNativePartnerCalls||!currentUser||currentUser.must_change||document.body.classList.contains('locked'))return;
 const value=window.prompt('ksg-android:take-partner-call','');
 if(value){
  const {partnerId,userId}=JSON.parse(value);
  openPartnerCallResult(partnerId,userId);
 }
}
function openPartnerCallResult(partnerId,userId){
 if(currentUser?.id!==userId)return;
 if(partnerId.startsWith('cold_')){openColdResultAfterCall(partnerId.slice(5));return;}
 const partner=db.partners.find(p=>p.id===partnerId);
 if(currentUser?.id===userId&&partner)showPartnerCallResult(partner,userId);
}
document.addEventListener('visibilitychange',checkPartnerCallReturn);
window.addEventListener('blur',checkPartnerCallReturn);
window.addEventListener('focus',checkPartnerCallReturn);

function showPartnerCallResult(partner,userId){
 const dialog=document.createElement('dialog');
 dialog.setAttribute('aria-labelledby','partnerCallResultTitle');
 dialog.innerHTML=`<h2 id="partnerCallResultTitle">Результат звонка</h2><p>${esc(partner.name)}</p>
  <form><label>Результат<select name="outcome" required autofocus><option value="">Выбери результат</option>
  <option>Договорились</option><option>Не ответил</option><option>Перезвонить</option><option>Неактуально</option><option>Звонок отменён</option></select></label>
  <label>Договорённости<textarea name="text" maxlength="5000"></textarea></label>
  ${partner.archived||partner.deletionRequested?'':`<label class="row"><span>Запланировать повторный звонок</span><input type="checkbox" name="callback"></label>
  <fieldset hidden disabled><legend>Повторный звонок</legend>${field('date','Дата',today(),'date')}${field('time','Время (Москва)','10:00','time')}</fieldset>`}
  <div class="actions"><button type="button">Пропустить</button><button class="primary">Сохранить</button></div></form>`;
 const form=dialog.querySelector('form');
 const callback=form.elements.callback;
 if(callback){
  const schedule=form.querySelector('fieldset');
  callback.addEventListener('change',()=>{schedule.hidden=schedule.disabled=!callback.checked;});
 }
 const skip=form.querySelector('button[type="button"]');
 const save=form.querySelector('.primary');
 skip.addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 dialog.addEventListener('cancel',event=>{if(save.disabled)event.preventDefault();});
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(save.disabled)return;
  const {outcome,text,date,time}=values(form);
  if(!outcome)return toast('Выбери результат звонка');
  if(currentUser?.id!==userId||!db.partners.some(p=>p.id===partner.id)){
   dialog.close();
   return toast('Карточка контрагента недоступна');
  }
  const next=structuredClone(db);
  const summary=outcome+(text.trim()?' — '+text.trim():'');
  if(callback?.checked){
   const target=next.partners.find(p=>p.id===partner.id);
   if(target.archived||target.deletionRequested)return toast('Карточка недоступна для повторного звонка');
   if(!(taskInstant({date,time})>Date.now()))return toast('Выбери будущее время по Москве');
   next.calls.unshift({id:uid(),taskType:'Звонок',name:'Перезвонить: '+target.name,partner:target.id,
    phone:target.phone||'',date,time,topic:summary,assigneeId:userId,reminder:'0',done:false});
  }
  save.disabled=skip.disabled=true;
  next.notes.unshift({id:uid(),date:new Date().toISOString(),partner:partner.id,text:'Звонок: '+summary});
  if(await persist(next)){
   const historyPanel=$('#modal [data-partner-history]');
   if(historyPanel?.dataset.partnerHistory===partner.id)historyPanel.innerHTML=history(partner.id);
   dialog.close();
   toast('Результат звонка сохранён');
  }else{
   save.disabled=skip.disabled=false;
  }
 });
 document.body.append(dialog);
 dialog.showModal();
}
function prepareBankLookup(card){
 const bik=card.elements.bik;
 const button=card.querySelector('[data-bank-lookup]');
 const status=card.querySelector('[data-bank-lookup-status]');
 const filled=new Map();
 let timer, request=0, lastLookup=0;
 const readBik=()=>bik.value.replace(/\s/g,'');
 bik.inputMode='numeric';
 const lookup=async ()=>{
  clearTimeout(timer);
  const query=readBik();
  if(!/^\d{9}$/.test(query)){
   status.textContent='Укажи БИК из 9 цифр.';
   return;
  }
  const wait=1050-(Date.now()-lastLookup);
  if(wait>0){
   timer=setTimeout(lookup,wait);
   return;
  }
  bik.value=query;
  const version=++request;
  const isCurrent=()=>version===request&&card.isConnected&&card.closest('dialog')?.open&&readBik()===query;
  lastLookup=Date.now();
  button.disabled=true;
  status.textContent='Ищем банк…';
  try{
   const result=await api('/bank-lookup','POST',{bik:query});
   if(!isCurrent())return;
   if(!result.bank){
    status.textContent='Банк с таким БИК не найден.';
    return;
   }
   for(const name of ['bank','correspondentAccount']){
    const field=card.elements.namedItem(name);
    if(result[name]&&!field.value.trim()){
     field.value=result[name];
     filled.set(field,field.value);
    }
   }
   status.textContent='Банк найден в DaData: '+result.bank+'. Проверь реквизиты перед сохранением.';
  }catch(error){
   if(isCurrent())status.textContent=error.message;
  }finally{
   if(isCurrent())button.disabled=false;
  }
 };
 button.addEventListener('click',lookup);
 bik.addEventListener('input',()=>{
  clearTimeout(timer);
  request++;
  for(const [field,value] of filled){
   if(field.value===value)field.value='';
  }
  filled.clear();
  button.disabled=false;
  status.textContent='';
  if(/^\d{9}$/.test(readBik()))timer=setTimeout(lookup,450);
 });
}
function preparePartnerLookup(card,id,onSaved){
 const inn=card.elements.inn;
 const button=card.querySelector('[data-partner-lookup]');
 const status=card.querySelector('[data-partner-lookup-status]');
 const results=card.querySelector('[data-partner-lookup-results]');
 const filled=new Map();
 const originalInn=inn.value.replace(/\s/g,'');
 const originalKpp=card.elements.kpp.value.trim();
 let timer, request=0, lastLookup=0, saving=false;
 const readInn=()=>inn.value.replace(/\s/g,'');
 const ogrn=card.elements.ogrn;
 const registrationLabel=card.querySelector('[data-partner-registration-label]');
 const updateRegistrationLabel=()=>{
  registrationLabel.textContent=partnerRegistrationLabel(readInn(),ogrn.value.trim());
 };
 updateRegistrationLabel();
 ogrn.addEventListener('input',updateRegistrationLabel);
 inn.inputMode='numeric';
 const apply=async company=>{
  const fields=[];
  let count=0;
  for(const name of ['name','kpp','ogrn','address']){
   const field=card.elements.namedItem(name);
   if(company[name]&&(name==='name'?field.value!==company.name:!field.value.trim())){
    field.value=company[name];
    filled.set(field,field.value);
    fields.push(name);
    count++;
   }else if(company[name]&&filled.get(field)===field.value&&field.value===company[name]){
    fields.push(name);
   }
  }
  results.replaceChildren();
  updateRegistrationLabel();
  card.elements.registryStatus.value=company.registryStatus||'';
  card.elements.registryCheckedAt.value=company.registryStatus?new Date().toISOString():'';
  card.querySelector('[data-registry-status]').innerHTML=registryCheckBadge(values(card));
  const current=db.partners.find(partner=>partner.id===id);
  if(!current||String(current.inn||'').replace(/\s/g,'')!==company.inn){
   status.textContent=count?'Реквизиты заполнены. Нажми «Сохранить», чтобы записать карточку.':'Доступные реквизиты уже заполнены.';
   return;
  }
  const updates={};
  if(company.name&&company.name!==current.name)updates.name=company.name;
  for(const name of fields){
   if(name!=='name'&&!String(current[name]||'').trim())updates[name]=company[name];
  }
  if(company.registryStatus){
   updates.registryStatus=company.registryStatus;
   updates.registryCheckedAt=card.elements.registryCheckedAt.value;
  }
  if(!Object.keys(updates).length){
   status.textContent='Доступные реквизиты уже заполнены.';
   return;
  }
  if(busy){
   status.textContent='Идёт другое сохранение. Повтори заполнение после его завершения.';
   return;
  }
  const next=structuredClone(db),target=next.partners.find(partner=>partner.id===id);
  Object.assign(target,updates);
  const version=request;
  saving=true;
  button.disabled=true;
  status.textContent='Сохраняем реквизиты DaData…';
  try{
   const saved=await persist(next);
   if(version===request&&card.isConnected){
    if(saved){
     const savedFields=Object.keys(updates).filter(name=>card.elements.namedItem(name).value===updates[name]);
     onSaved(savedFields);
     for(const name of savedFields)filled.delete(card.elements.namedItem(name));
    }
    status.textContent=saved?'Реквизиты DaData сохранены в карточке.':'Реквизиты заполнены в форме. Изменения не сохранены.';
   }
  }catch(error){
   if(version===request&&card.isConnected)status.textContent=error.message;
  }finally{
   saving=false;
   button.disabled=false;
  }
 };
 async function lookup(){
  if(saving)return;
  clearTimeout(timer);
  const query=readInn();
  if(!validInn(query)){
   showFieldError(input,'Введи корректный ИНН из 10 или 12 цифр');
   input.focus();
   return;
  }
  if(Date.now()-lastLookup<1050){
   timer=setTimeout(lookup,1050-(Date.now()-lastLookup));
   return;
  }
  inn.value=query;
  const version=++request;
  const isCurrent=()=>version===request&&card.isConnected&&card.closest('dialog')?.open&&readInn()===query;
  lastLookup=Date.now();
  button.disabled=true;
  results.replaceChildren();
  status.textContent='Ищем реквизиты…';
  try{
   const {companies}=await companyLookup(query);
   if(!isCurrent())return;
   const matches=companies.filter(company=>company.inn===query);
   const kpp=card.elements.kpp.value.trim();
   const useKpp=kpp&&(query===originalInn||kpp!==originalKpp);
   const candidates=useKpp?matches.filter(company=>company.kpp===kpp):matches;
   if(!candidates.length){
    status.textContent=matches.length?'Не найдено подразделение с указанным КПП. Проверь КПП в карточке.':'Организация с таким ИНН не найдена.';
   }else if(candidates.length===1){
    await apply(candidates[0]);
   }else{
    status.textContent='Выбери нужное подразделение по КПП и адресу.';
    for(const company of candidates){
     const choice=document.createElement('button');
     choice.type='button';
     choice.textContent=[company.name,company.kpp&&'КПП '+company.kpp,company.address].filter(Boolean).join(' · ');
     choice.addEventListener('click',()=>{if(isCurrent())apply(company);});
     results.append(choice);
    }
   }
  }catch(error){
   if(isCurrent())status.textContent=error.message;
  }finally{
   if(isCurrent())button.disabled=false;
  }
 }
 button.addEventListener('click',lookup);
 inn.addEventListener('input',()=>{
  clearTimeout(timer);
  request++;
  for(const [field,value] of filled){
   if(field.value===value)field.value='';
  }
  filled.clear();
  card.elements.registryStatus.value='';
  card.elements.registryCheckedAt.value='';
  card.querySelector('[data-registry-status]').textContent='';
  updateRegistrationLabel();
  results.replaceChildren();
  button.disabled=false;
  status.textContent='';
  if(validInn(readInn()))timer=setTimeout(lookup,450);
 });
}
function savePartner(f,id){let v=values(f);const contacts=[...f.querySelectorAll('.extra-contact')].map(el=>Object.fromEntries([...el.querySelectorAll('input')].map(x=>[x.dataset.key,x.value.trim()]))).filter(x=>x.phone);v.extraPhones=JSON.stringify(contacts);v.name=v.name.trim();if(!v.name)return toast('Укажи название');put('partners',{...db.partners.find(p=>p.id===id),...v,id:id||uid(),docs:docs.map((_,i)=>i).filter(i=>v['doc'+i])})}
function validInn(s){if(!/^\d{10}$|^\d{12}$/.test(s))return false;const c=w=>w.reduce((a,x,i)=>a+x*+s[i],0)%11%10;return s.length===10?c([2,4,10,3,5,9,4,6,8])===+s[9]:c([7,2,4,10,3,5,9,4,6,8])===+s[10]&&c([3,7,2,4,10,3,5,9,4,6,8])===+s[11]}function registryCheckBadge(partner){
 const status=partner.registryStatus;
 if(!status)return '';
 const tone=new Map([
  ['Действующая','green'],
  ['Банкротство','red'],
  ['Ликвидирована','red'],
  ['В процессе ликвидации','amber'],
  ['В процессе реорганизации','amber'],
 ]).get(status)||'gray';
 const date=new Date(partner.registryCheckedAt);
 const stamp=Number.isFinite(date.getTime())?' · '+date.toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК':'';
 return `Статус по DaData: <span class="badge ${tone}">${esc(status)}</span>${esc(stamp)}`;
}

function renderVerification(app){
 app.innerHTML=heading('Проверка контрагента','Проверь сведения по ИНН и сохрани результат в карточке.')+`
  <section class="panel">
   <label for="inn">ИНН организации или ИП</label>
   <div class="actions">
    <input id="inn" required inputmode="numeric" autocomplete="off" placeholder="10 или 12 цифр" style="max-width:340px">
    <button type="button" class="primary" data-check-inn>Проверить</button>
    <button type="button" data-copy-inn disabled>Скопировать ИНН</button>
   </div>
   <div id="innResult" class="help" role="status">Введи ИНН для автоматического поиска в DaData.</div>
   <div class="actions">
    <button type="button" class="primary" data-save-registry-check disabled>Сохранить результат DaData</button>
    <button type="button" data-return-partner hidden>Вернуться в карточку</button>
    <button type="button" data-record-check disabled>Записать ручную проверку</button>
   </div>
   <div data-saved-check></div>
  </section>
  <div class="cards">${[['ФНС · ЕГРЮЛ / ЕГРИП','Выписка, статус, руководитель','https://egrul.nalog.ru/'],['ФНС · Прозрачный бизнес','Сведения о компании','https://pb.nalog.ru/'],['Картотека арбитража','Судебные дела','https://kad.arbitr.ru/'],['Федресурс','Юридически значимые сообщения','https://fedresurs.ru/'],['ФССП','Исполнительные производства','https://fssp.gov.ru/iss/ip/']].map(x=>`<div class="card"><h3>${x[0]}</h3><p>${x[1]}</p><a class="link" href="${x[2]}" target="_blank" rel="noopener">Открыть источник ↗</a></div>`).join('')}</div>
  <p class="help">Судебные дела, публикации и исполнительные производства проверяются на сайтах реестров.</p>`;
 const input=app.querySelector('#inn'),status=app.querySelector('#innResult');
 markRequiredField(input);
 const check=app.querySelector('[data-check-inn]'),copy=app.querySelector('[data-copy-inn]');
 const record=app.querySelector('[data-record-check]'),saved=app.querySelector('[data-saved-check]');
 const save=app.querySelector('[data-save-registry-check]'),back=app.querySelector('[data-return-partner]');
 let timer, request=0, lastLookup=0, registryResult=null, saving=false;
 const readInn=()=>input.value.replace(/\s/g,'');
 const findPartner=()=>{
  const matches=db.partners.filter(p=>String(p.inn||'').replace(/\s/g,'')===readInn());
  return matches.find(p=>p.id===input.dataset.partnerId)||matches[0];
 };
 const updateActions=()=>{
  const valid=validInn(readInn()),partner=valid?findPartner():null;
  copy.disabled=!valid;
  record.disabled=!partner;
  back.hidden=!partner||partner.id!==input.dataset.partnerId;
  save.disabled=saving||!partner||registryResult?.inn!==readInn()||
   Boolean(partner&&registryResult&&partner.registryStatus===registryResult.status&&partner.registryCheckedAt===registryResult.checkedAt);
  saved.innerHTML=partner?(partner.registryStatus?`<p>В карточке ${esc(partner.name)} · ${registryCheckBadge(partner)}</p>`:'')+verificationSummary(partner):
   valid?'<p>Чтобы сохранить проверку, сначала добавь контрагента с этим ИНН.</p>':'';
 };
 const lookup=async (retry=true)=>{
  clearTimeout(timer);
  const inn=readInn();
  if(!validInn(inn)){
   showFieldError(input,'Введи корректный ИНН из 10 или 12 цифр');
   input.focus();
   return;
  }
  const wait=1050-(Date.now()-lastLookup);
  if(wait>0){
   timer=setTimeout(()=>lookup(retry),wait);
   return;
  }
  const version=++request;
  const isCurrent=()=>input.isConnected&&version===request&&readInn()===inn;
  lastLookup=Date.now();
  check.disabled=true;
  registryResult=null;
  updateActions();
  status.textContent='Получаем сведения из DaData…';
  try{
   const {companies}=await companyLookup(inn);
   if(!isCurrent())return;
   const matches=companies.filter(company=>company.inn===inn);
   const main=matches.find(company=>company.kpp&&company.kpp===findPartner()?.kpp)||matches[0];
   if(!main){
    status.textContent='По этому ИНН DaData не нашла организацию.';
    return;
   }
   const checkedAt=new Date().toISOString();
   if(main.registryStatus)registryResult={inn,status:main.registryStatus,checkedAt};
   updateActions();
   status.innerHTML=`<strong>${esc(main.name)}</strong>
    <div>${registryCheckBadge(main)||'Статус по DaData: нет сведений'}</div>
    ${main.ogrn?`<div>${partnerRegistrationLabel(inn,main.ogrn)}: ${esc(main.ogrn)}</div>`:''}
    ${main.address?`<div>${esc(main.address)}</div>`:''}
    <small>Запрос выполнен ${esc(new Date(checkedAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}))} МСК</small>`;
   if(registryResult&&input.dataset.partnerId===findPartner()?.id&&input.dataset.partnerId)await saveResult();
  }catch(error){
   if(isCurrent()){
    if(error.status===429&&retry)timer=setTimeout(()=>lookup(false),1100);
    else status.textContent=error.message;
   }
  }finally{
   if(isCurrent())check.disabled=false;
  }
 };
 input.addEventListener('input',()=>{
  clearTimeout(timer);
  request++;
  registryResult=null;
  check.disabled=false;
  updateActions();
  status.textContent=validInn(readInn())?'Готовим запрос в DaData…':'Введи ИНН для автоматического поиска в DaData.';
  if(validInn(readInn()))timer=setTimeout(lookup,500);
 });
 input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();lookup();}});
 check.addEventListener('click',()=>lookup());
 copy.addEventListener('click',async ()=>{
  try{await navigator.clipboard.writeText(readInn());toast('ИНН скопирован');}
  catch{input.select();toast('ИНН выделен. Скопируй его вручную.');}
 });
 async function saveResult(){
  if(save.disabled||busy)return;
  const partner=findPartner(),result=registryResult;
  const next=structuredClone(db),target=next.partners.find(p=>p.id===partner.id);
  Object.assign(target,{registryStatus:result.status,registryCheckedAt:result.checkedAt});
  saving=true;
  updateActions();
  try{
   if(await persist(next))toast('Результат DaData сохранён в карточке');
  }catch(error){
   toast(error.message);
  }finally{
   saving=false;
   updateActions();
  }
 }
 save.addEventListener('click',saveResult);
 back.addEventListener('click',()=>{
  const partner=findPartner();
  if(!partner||busy)return;
  go('Контрагенты');
  partnerForm(partner.id);
 });
 record.addEventListener('click',()=>{
  const partner=findPartner();
  if(partner)verificationForm(partner,updateActions);
 });
}

function verificationSource(value){
 try{
  const url=new URL(value);
  return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';
 }catch{return '';}
}

function verificationSummary(partner){
 if(!partner.result&&!partner.checked&&!partner.verificationSource)return '';
 const source=verificationSource(partner.verificationSource);
 return `<div class="help"><strong>Последняя ручная проверка${partner.checked?' · '+esc(partner.checked):''}</strong>
  ${partner.result?`<p style="white-space:pre-wrap">${esc(partner.result)}</p>`:''}
  ${partner.verificationBy?`<div>Проверил: ${esc(partner.verificationBy)}</div>`:''}
  ${source?`<a class="link" href="${esc(source)}" target="_blank" rel="noopener noreferrer">Открыть источник ↗</a>`:
   partner.verificationSource?`<div>Источник: ${esc(partner.verificationSource)}</div>`:''}</div>`;
}

function verificationForm(partner,afterSave){
 show(`<h2>Ручная проверка</h2><p>${esc(partner.name)} · ИНН ${esc(partner.inn)}</p>
  <form><label>Результат<textarea required name="result" maxlength="50000">${esc(partner.result||'')}</textarea></label>
   <label>Дата проверки<input required name="checked" type="date" value="${today()}"></label>
   <label class="row"><input type="checkbox" name="includeSource" checked> Указать источник</label>
   <label data-verification-source>Источник<input required name="verificationSource" placeholder="Например, DaData или ссылка на реестр" maxlength="2000" value="${esc(partner.verificationSource||'')}"></label>
   <div class="actions"><button type="button" onclick="closeModal()">Отмена</button><button class="primary">Сохранить в карточке</button></div>
  </form>`);
 const editor=$('#modal form'),button=editor.querySelector('.primary');
 const includeSource=editor.elements.includeSource;
 const source=editor.elements.verificationSource;
 const sourceLabel=editor.querySelector('[data-verification-source]');
 includeSource.addEventListener('change',()=>{
  source.required=includeSource.checked;
  source.disabled=!includeSource.checked;
  sourceLabel.hidden=!includeSource.checked;
 });
 editor.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy)return;
  const {result,checked}=values(editor);
  const sourceValue=includeSource.checked?source.value.trim():'';
  if(!result.trim())return toast('Введи результат проверки');
  if(includeSource.checked&&!sourceValue)return toast('Укажи название источника или ссылку');
  const next=structuredClone(db),target=next.partners.find(p=>p.id===partner.id&&p.inn===partner.inn);
  if(!target)return toast('Карточка изменилась. Открой проверку заново');
  Object.assign(target,{result:result.trim(),checked,verificationSource:sourceValue});
  button.disabled=true;
  try{
   if(await persist(next)){
    if(editor.isConnected)closeModal();
    afterSave();
    toast('Проверка сохранена в карточке');
   }
  }finally{button.disabled=false;}
 });
}

let idleDealIds=new Set(), idleDealActor=null, idleDealRequest=0;

function showDealReminderState(){
 const counter=$('#idleDealCount');
 if(counter)counter.textContent=idleDealIds.size;
 for(const badge of document.querySelectorAll('[data-idle-deal]')){
  badge.hidden=!idleDealIds.has(badge.dataset.idleDeal);
 }
}

async function refreshDealReminders(){
 if(!currentUser||currentUser.must_change||!canOpen('deals'))return;
 const actor=currentUser.id;
 if(actor!==idleDealActor){
  idleDealActor=actor;
  idleDealIds=new Set();
 }
 const request=++idleDealRequest;
 try{
  const {dealIds}=await api('/deals/reminders');
  if(actor!==currentUser?.id||request!==idleDealRequest)return;
  idleDealIds=new Set(dealIds);
  showDealReminderState();
 }catch{
  const counter=$('#idleDealCount');
  if(counter&&request===idleDealRequest&&actor===currentUser?.id)counter.textContent='—';
 }
}

function dealReminderBadge(deal){
 return `<span class="badge deal-idle" data-idle-deal="${esc(deal.id)}" ${idleDealActor===currentUser.id&&idleDealIds.has(deal.id)?'':'hidden'}>Без действий 3 дня</span>`;
}

async function openIdleDeals(){
 const actor=currentUser, section=page;
 try{await ensureWorkspace()}catch(error){return toast(error.message)}
 if(actor!==currentUser||section!==page||!workspaceIsLoaded())return;
 const deals=db.deals.filter(deal=>idleDealActor===currentUser.id&&idleDealIds.has(deal.id));
 show(`<h2>Сделки без движения</h2>${deals.map(deal=>`<div class="row"><div><strong>${esc(deal.name)}</strong>
  <small>${esc(dealStage(deal))}</small></div><button data-reminder-open="${esc(deal.id)}">Открыть</button></div>`).join('')
  ||'<p>Нет сделок без действий за последние 3 дня.</p>'}
  <div class="actions"><button onclick="closeModal()">Закрыть</button></div>`);
 for(const button of $('#modal').querySelectorAll('[data-reminder-open]')){
  button.onclick=()=>openReminderDeal(button.dataset.reminderOpen);
 }
}

function openReminderDeal(id){
 const deal=db.deals.find(record=>record.id===id);
 if(!canOpen('deals')||!deal)return toast('Сделка недоступна');
 go('Сделки');
 if(document.body.dataset.mobileMember==='yes'||
    (currentUser.role==='member'&&deal.assigneeId!==currentUser.id&&!canAct('deals.edit_all')))viewDeal(id);
 else dealForm(id);
}

function resumeDealReminder(){
 const url=new URL(location.href);
 const id=url.searchParams.get('deal');
 if(!id)return;
 url.searchParams.delete('deal');
 leadBrowserHistory.replaceState(null,'',url);
 openReminderDeal(id);
}

setInterval(()=>{
 if(!document.hidden&&(page==='Обзор'||page==='Сделки'))refreshDealReminders();
},30000);

let dealReportMode='month', dealReportPeriod='', dealAssignee='';
let dealBoardActor=null, dealBoardOwner='', dealBoardPeople=new Map();

function renderDeals(root) {
 if(dealBoardActor!==currentUser.id){
  dealBoardActor=currentUser.id;
  dealBoardOwner='';
  dealAssignee='';
  dealBoardPeople=new Map([[currentUser.id,currentUser.name]]);
 }
 if(document.body.classList.contains('ksg-mobile'))return renderMobileDeals(root);
 const readOnly=document.body.dataset.mobileMember==='yes';
 const team=canAct('deals.view_all');
 if(!team)dealBoardOwner='';
 root.innerHTML=heading('Сделки','От заявки до завершения перевозки',readOnly?'':addbtn('Новая сделка','dealForm()'))+
  `<div class="deals-layout">
   <section class="panel deal-report" id="dealReport"></section>
   ${team?'<label class="deal-board-filter">Ответственный<select aria-label="Ответственный на доске"></select></label>':''}
   <div class="board"></div>
  </div>`;
 const board=root.querySelector('.board');
 const filter=root.querySelector('.deal-board-filter select');
 const updateOptions=()=>{
  if(!filter)return;
  const people=[...dealBoardPeople];
  const known=new Set(dealBoardPeople.keys());
  for(const id of new Set(db.deals.map(deal=>deal.assigneeId).filter(Boolean))){
   if(!known.has(id))people.push([id,'Сотрудник недоступен']);
  }
  people.sort((a,b)=>a[1].localeCompare(b[1],'ru'));
  const choices=[['','Все сотрудники'],['unassigned','Без ответственного'],
   ...people.map(([id,name])=>['staff:'+id,name])];
  if(!choices.some(([key])=>key===dealBoardOwner))dealBoardOwner='';
  filter.innerHTML=options(choices,dealBoardOwner);
 };
 const assigneeLabel=deal=>deal.assigneeId?'Ответственный: '+(dealBoardPeople.get(deal.assigneeId)||'сотрудник недоступен'):'Без ответственного';
 const updateBoard=()=>{
  const visible=db.deals.filter(deal=>!dealBoardOwner||
   (dealBoardOwner==='unassigned'?!deal.assigneeId:'staff:'+deal.assigneeId===dealBoardOwner));
  board.innerHTML=stages.map(stage=>{
   const deals=visible.filter(d=>dealStage(d)===stage);
   return `<section data-stage-tone="${stages.indexOf(stage)}" data-stage="${stage}" class="column ${stage==='Выполнена'?'deal-completed':stage==='Не состоялась'?'deal-cancelled':''}">
    <b>${stage} <span class="badge gray">${deals.length}</span></b>${deals.map(d=>{
    const locked=readOnly||(currentUser.role==='member'&&d.assigneeId!==currentUser.id&&!canAct('deals.edit_all'));
    return `<div class="card" ${locked?'':`draggable="true" data-deal-id="${d.id}"`}>
    <strong>${esc(d.name)}</strong><small class="deal-card-owner" data-assignee="${esc(d.assigneeId||'')}">${esc(assigneeLabel(d))}</small>
    ${dealReminderBadge(d)}
    <p>${esc(d.partner)}${d.carrierCompany?`<br>Перевозчик: ${esc(d.carrierCompany)}`:''}</p>
    <small>Заказчик: ${money(d.client)}<br>Перевозчик: ${money(d.carrier)}</small>
    <p>Разница ставок: ${money(d.client-d.carrier)}</p>
    ${d.closedDate?`<p>Завершена: ${esc(d.closedDate)}</p>`:''}
    ${d.cancelReason?`<p>Причина: ${esc(d.cancelReason)}</p>`:''}
    ${locked?'':`<select aria-label="Статус" onchange="changeStage('${d.id}',this.value)">
    ${options(stages.map(name=>[name,name]),stage)}</select>
    <button onclick="dealForm('${d.id}')">Подробнее</button>`}${locked&&!readOnly?`<button onclick='viewDeal("${d.id}")'>Посмотреть</button>`:''}</div>`}).join('')}</section>`;
  }).join('');
 };
 if(filter)filter.onchange=()=>{
  dealBoardOwner=filter.value;
  board.scrollLeft=0;
  updateBoard();
 };
 updateOptions();
 updateBoard();
 if(!readOnly)enableDealDragging(board);
 refreshDealReminders();
 loadDealReport(staff=>{
  dealBoardPeople=new Map(staff.map(person=>[person.id,person.name]));
  updateOptions();
  for(const label of board.querySelectorAll('.deal-card-owner')){
   label.textContent=assigneeLabel({assigneeId:label.dataset.assignee});
  }
 });
}

let mobileDealFilters={actor:null, query:'', status:'', owner:'all'};

function renderMobileDeals(root){
 const readOnly=document.body.dataset.mobileMember==='yes';
 const team=canAct('deals.view_all');
 if(mobileDealFilters.actor!==currentUser.id){
  mobileDealFilters={actor:currentUser.id, query:'', status:'', owner:'all'};
 }
 const {query,status,owner}=mobileDealFilters;
 const reportOpen=root.querySelector('.mobile-deal-report')?.open;
 root.innerHTML=heading('Сделки','',readOnly?'':addbtn('Сделка','dealForm()'))+
  `<div class="mobile-deal-filters">
   <input type="search" name="query" aria-label="Поиск по маршруту" placeholder="Найти по маршруту" value="${esc(query)}">
   <select name="status" aria-label="Фильтр по статусу">
    ${options([['','Все статусы'],...stages.map(stage=>[stage,stage])],status)}
   </select>
   ${team?`<select name="owner" aria-label="Фильтр по ответственному">
    ${options([['all','Все сделки'],['mine','Мои сделки'],['unassigned','Без ответственного']],owner)}
   </select>`:''}
  </div>
  <div class="mobile-deal-list"></div>
  <details class="panel mobile-deal-report" ${reportOpen?'open':''}>
   <summary>Отчёт по выполненным</summary><section class="deal-report" id="dealReport"></section>
  </details>`;
 const list=root.querySelector('.mobile-deal-list');
 const update=()=>{
  const {query,status,owner}=mobileDealFilters;
  const terms=query.toLocaleLowerCase('ru').split(/[\s→—-]+/).filter(Boolean);
  const cards=db.deals.filter(deal=>{
   const route=[deal.name,deal.loadingAddress,deal.unloadingAddress].filter(Boolean).join(' ').toLocaleLowerCase('ru');
   return (!status||dealStage(deal)===status)&&terms.every(term=>route.includes(term))&&
    (!team||owner==='all'||(owner==='mine'?deal.assigneeId===currentUser.id:!deal.assigneeId));
  });
  list.innerHTML=cards.map(deal=>{
   const stage=dealStage(deal);
   const editable=!readOnly&&(currentUser.role!=='member'||deal.assigneeId===currentUser.id||canAct('deals.edit_all'));
   return `<article class="mobile-deal-card" data-stage-tone="${stages.indexOf(stage)}">
    <span class="badge mobile-deal-stage">${esc(stage)}</span>
    <strong class="mobile-deal-route">${esc(deal.name)}</strong>
    ${dealReminderBadge(deal)}
    <small>Заказчик · ${deal.client!=null&&deal.client!==''?money(deal.client):'Ставка не указана'}</small>
    <div class="mobile-deal-actions">
     ${editable?`<select aria-label="Сменить статус" onchange="changeStage('${deal.id}',this.value)">
      <option selected disabled value="">Сменить статус</option>
      ${options(stages.filter(name=>name!==stage).map(name=>[name,name]),'')}
     </select>`:''}
     <button type="button" class="primary" onclick="${editable?'dealForm':'viewDeal'}('${deal.id}')">Открыть</button>
    </div>
   </article>`;
  }).join('')||'<p class="empty">Сделок по этим фильтрам нет</p>';
 };
 for(const control of root.querySelectorAll('.mobile-deal-filters input,.mobile-deal-filters select')){
  control.addEventListener(control.type==='search'?'input':'change',()=>{
   mobileDealFilters[control.name]=control.value;
   update();
  });
 }
 update();
 refreshDealReminders();
 loadDealReport();
}

async function viewDeal(id){
 const deal=db.deals.find(record=>record.id===id);
 if(!deal)return;
 let assign='';
 if(canAct('deals.assign')&&document.body.dataset.mobileMember!=='yes'){
  try{
   const {users}=await api('/task-assignees');
   assign=`<label>Ответственный<select id="viewDealOwner">${options([['','Не назначен'],...users.map(user=>[user.id,user.name])],deal.assigneeId||'')}</select></label>
    <button id="viewDealAssign">Сменить ответственного</button>`;
  }catch(error){toast(error.message)}
 }
 show(`<h2>${esc(deal.name)}</h2><p>${esc(deal.status)}</p><p>${esc(deal.loadingAddress)} → ${esc(deal.unloadingAddress)}</p>
  <p>${esc(deal.cargo)}</p><p>Заказчик · ${money(deal.client)}<br>Перевозчик · ${money(deal.carrier)}</p>
  ${assign}<button onclick="closeModal()">Закрыть</button>`);
 const button=$('#viewDealAssign');
 if(button)button.onclick=()=>{
  const current=db.deals.find(record=>record.id===id);
  if(current)put('deals',{...current,assigneeId:$('#viewDealOwner').value});
 };
}

function enableDealDragging(board){
 let card, target, step=0, frame=0;
 const highlight=column=>{
  if(target===column)return;
  target?.classList.remove('deal-drop-target');
  target=column;
  target?.classList.add('deal-drop-target');
 };
 const scroll=()=>{
  if(!step){frame=0;return;}
  board.scrollLeft+=step;
  frame=requestAnimationFrame(scroll);
 };
 const clear=()=>{
  card?.classList.remove('deal-dragging');
  card=null;
  highlight(null);
  step=0;
  cancelAnimationFrame(frame);
  frame=0;
 };
 board.addEventListener('dragstart',event=>{
  card=event.target.closest('[data-deal-id]');
  if(!card)return;
  event.dataTransfer.effectAllowed='move';
  event.dataTransfer.setData('text/plain',card.dataset.dealId);
  card.classList.add('deal-dragging');
 });
 board.addEventListener('dragover',event=>{
  if(!card)return;
  event.preventDefault();
  const {left,right}=board.getBoundingClientRect();
  step=event.clientX<left+42?-9:event.clientX>right-42?9:0;
  if(step&&!frame)frame=requestAnimationFrame(scroll);
  const column=event.target.closest('[data-stage]');
  highlight(column===card.closest('[data-stage]')?null:column);
  event.dataTransfer.dropEffect=target?'move':'none';
 });
 board.addEventListener('dragleave',event=>{
  if(!board.contains(event.relatedTarget)){highlight(null);step=0;}
 });
 board.addEventListener('drop',event=>{
  if(!card)return;
  event.preventDefault();
  const id=card.dataset.dealId;
  const stage=event.target.closest('[data-stage]')?.dataset.stage;
  clear();
  if(stage)changeStage(id,stage);
 });
 board.addEventListener('dragend',clear);
}

async function loadDealReport(onStaff) {
 const panel=$('#dealReport');
 if(!panel)return;
 const mode=dealReportMode;
 const period=dealReportPeriod||(mode==='month'?today().slice(0,7):today().slice(0,4));
 const query=new URLSearchParams({mode,period,assignee:canAct('deals.view_all')?dealAssignee:''});
 panel.textContent='Загружаем отчёт…';
 try{
  const {summary,periods,staff,undated}=await api('/deals/report?'+query);
  if(!panel.isConnected)return;
  if(onStaff)onStaff(staff);
  const max=Math.max(1,...periods.flatMap(row=>[Number(row.client),Number(row.carrier)]));
  panel.innerHTML=`<h2>Отчёт по выполненным</h2><div class="actions">
   <select aria-label="Группировка" onchange="dealReportMode=this.value;dealReportPeriod='';render()">
   ${options([['month','По месяцам'],['year','По годам']],mode)}</select>
   <input aria-label="Период отчёта" type="${mode==='month'?'month':'number'}" min="${mode==='year'?'1000':'0001-01'}"
    value="${esc(period)}" onchange="if(this.validity.valid&&this.value){dealReportPeriod=this.value;render()}">
   ${canAct('deals.view_all')?`<select aria-label="Сотрудник" onchange="dealAssignee=this.value;render()">
    ${options([['','Все сотрудники'],...staff.map(u=>[u.id,u.name])],dealAssignee)}</select>`:''}
   ${canAct('deals.export')?`<a class="link" href="/api/deals/report.xlsx?${esc(query)}">Выгрузить Excel</a>`:''}</div>
   <div class="deal-totals">${[['Выполнено',summary.count],['Заказчики',money(summary.client)],
   ['Перевозчики',money(summary.carrier)],['Разница ставок',money(summary.spread)]].map(([label,value])=>
    `<div><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>
   ${undated?`<p>Исторических сделок без даты завершения: ${undated}. В отчёт входят сделки с датой завершения.</p>`:''}
   <small>Разница ставок без учёта налогов и дополнительных расходов.</small>
   ${periods.length?`${onStaff?'<details class="deal-dynamics"><summary>Динамика ставок за период</summary>':'<h3>Динамика ставок за период</h3>'}${periods.map(row=>`<div class="deal-period"><b>${esc(row.period)} · ${row.count}</b>
    <span>Заказчики · ${money(row.client)}</span><meter min="0" max="${max}" value="${Math.max(0, Number(row.client))}"></meter>
    <span>Перевозчики · ${money(row.carrier)}</span><meter min="0" max="${max}" value="${Math.max(0, Number(row.carrier))}"></meter>
   </div>`).join('')}${onStaff?'</details>':''}`:'<p>Нет выполненных сделок с датой завершения.</p>'}`;
 }catch(error){if(panel.isConnected)panel.textContent=error.message}
}

const dealNumbers={
 weight:['Вес, т','Укажи вес груза'],
 volume:['Объём, м³',''],
 distanceKm:['Расстояние, км',''],
 client:['Ставка клиента, ₽',''],
 carrier:['Ставка перевозчика, ₽','']
};
function dealField(name,label,value,attributes=''){
 return `<label>${label}<input name="${name}" value="${esc(value)}" ${attributes}></label>`;
}

async function dealForm(id,routeItem='',stage=''){
 const d=db.deals.find(deal=>deal.id===id)||{routeItem};
 let owner='';
 if(canAct('deals.assign')){
  try{
   const {users}=await api('/task-assignees');
   const selected=d.assigneeId??(id?'':currentUser.id);
   const people=users.map(u=>[u.id,u.name]);
   if(selected&&!users.some(u=>u.id===selected))people.push([selected,'Неактивный сотрудник']);
   owner=`<label>Ответственный<select name="assigneeId">${options([['','Не назначен'],...people],selected)}</select></label>`;
  }catch(error){return toast(error.message)}
 }
 form('Сделка',dealField('name','Маршрут / название',d.name,'required')+companyFields(d,'partner','Грузоотправитель')+
  companyFields(d,'carrierCompany','Перевозчик')+routeAddressFields(d,true)+field('cargo','Груз',d.cargo)+
  Object.entries(dealNumbers).map(([name,[label,requiredMessage]])=>{
   const required=name==='weight'&&(!id||Boolean(d.weight));
   return dealField(name,label,d[name],`data-decimal inputmode="decimal" ${required?`required data-required-message="${requiredMessage}"`:''}`);
  }).join('')+`<p class="deal-route-status" role="status"></p>`+
  select('status','Статус',stages,stage||(d.status==='Закрыта'?'Выполнена':d.status))+owner+
  dealField('cancelReason','Причина, если не состоялась',d.cancelReason,'maxlength="500"')+field('details','Условия оплаты, НДС, документы',d.details)+
  field('activityNote','Итог последнего действия',d.activityNote)+
  (id?`<button type="button" onclick="contractRegister('deals','${id}')">Договоры сделки</button>${canOpen('tasks')?`<button type="button" onclick="callForm('',{dealId:'${id}',quick:true})">Новая задача по сделке</button>`:''}`:''),
  `saveDeal(this,'${id||''}')`);
 const editor=$('#modal form');
 editor.noValidate=true;
 editor.elements.status.addEventListener('change',()=>{
  const reason=editor.elements.cancelReason;
  reason.required=editor.elements.status.value==='Не состоялась';
  reason.parentElement.classList.toggle('deal-field-hidden',!reason.required);
  showFieldError(reason,'');
  const needsAddresses=editor.elements.status.value==='Поиск машины'&&d.status!=='Поиск машины'&&!linkedCargo(editor.elements.routeItem.value,d.routeItem);
  for(const name of ['loadingAddress','unloadingAddress']){
   editor.elements[name].required=needsAddresses;
   if(!needsAddresses)showFieldError(editor.elements[name],'');
  }
 });
 editor.elements.status.dispatchEvent(new Event('change'));
 prepareDealRoute(editor,d);
 editor.elements.routeItem.addEventListener('change',()=>{
  transferRouteItem(editor,id);
  editor.elements.status.dispatchEvent(new Event('change'));
 });
 if(routeItem)transferRouteItem(editor,id);
}

function transferRouteItem(editor,dealId){
 const item=db.items.find(item=>item.id===editor.elements.routeItem.value);
 if(!item)return;
 for(const [name,value] of Object.entries({loadingAddress:item.from,unloadingAddress:item.to,
  loadingLocation:item.fromLocation,unloadingLocation:item.toLocation,distanceKm:item.distanceKm})){
  editor.elements[name].value=value??'';
 }
 editor.refreshDealRoute(false);
 for(const prefix of ['partner','carrier']){
  const box=editor.querySelector(`[data-company-prefix="${prefix==='carrier'?'carrierCompany':prefix}"]`);
  if(!item[prefix+'Id']&&!item[prefix+'Inn']&&!item[prefix])continue;
  const party=db.partners.find(p=>p.id===item[prefix+'Id']&&!p.archived&&!p.deletionRequested);
  box._generation=(box._generation||0)+1;
  companyChoose(box,party||{id:'',inn:item[prefix+'Inn'],name:item[prefix]});
 }
 if(!dealId){
  for(const name of ['weight','volume']){
   const input=editor.elements[name];
   if(!input.value.trim()&&item[name]!=null)input.value=item[name];
  }
  if(!editor.elements.name.value.trim())editor.elements.name.value=[item.from,item.to].filter(Boolean).join(' → ');
  if(!editor.elements.cargo.value.trim())editor.elements.cargo.value=item.cargo||'';
  const rate=editor.elements[item.kind==='truck'?'carrier':'client'];
  if(!rate.value.trim())rate.value=item.rate??'';
 }
}
function routeAddressFields(record={},withItem=false){
 return (withItem?`<label>Заявка / машина<select name="routeItem"><option value="">Выбери заявку для подстановки адресов</option>${db.items.map(item=>`<option value="${esc(item.id)}" ${item.id===record.routeItem?'selected':''}>${esc(item.from)} → ${esc(item.to)} · ${esc(item.name)}</option>`).join('')}</select></label>`:'')+
  (withItem?dealField:field)('loadingAddress','Адрес погрузки',record.loadingAddress)+
  (withItem?dealField:field)('unloadingAddress','Адрес выгрузки',record.unloadingAddress);
}
function prepareTransferAddresses(editor){
 for(const name of ['loadingAddress','unloadingAddress'])setupAddressPicker(editor,name);
}
function prepareDealRoute(form,deal){
 const status=form.querySelector('.deal-route-status');
 const distance=form.elements.distanceKm;
 let generation=0;
 const refresh=(reset)=>{
  const ticket=++generation;
  if(reset)distance.value='';
  showFieldError(distance,'');
  const item={from:form.elements.loadingAddress.value,to:form.elements.unloadingAddress.value,
   fromLocation:form.elements.loadingLocation.value,toLocation:form.elements.unloadingLocation.value};
  form.pendingDealRoute=false;
  if(!hasSelectedCities(item)){
   status.textContent='Выбери оба адреса из подсказок для расчёта по дороге или введи километраж вручную.';
   return;
  }
  if(distance.value){
   status.textContent='';
   return;
  }
  status.textContent='Рассчитываем расстояние по дороге…';
  form.pendingDealRoute=true;
  estimateRoute(item).then(result=>{
   if(ticket!==generation||!form.isConnected)return;
   distance.value=result.distanceKm;
   status.textContent='Расстояние по дороге. Ограничения для грузовиков не учтены.';
  }).catch(()=>{
   if(ticket===generation&&form.isConnected)status.textContent='Маршрут не рассчитан. Уточни адреса или введи километраж вручную.';
  }).finally(()=>{
   if(ticket===generation)form.pendingDealRoute=false;
  });
 };
 const linked=db.items.find(item=>item.id===deal.routeItem);
 for(const [address,name,side] of [['loadingAddress','loadingLocation','from'],['unloadingAddress','unloadingLocation','to']]){
  const hidden=document.createElement('input');
  hidden.type='hidden';
  hidden.name=name;
  hidden.value=deal[name]||(linked&&linked[side]===deal[address]?linked[side+'Location']||'':'');
  form.append(hidden);
  const update=token=>{
   hidden.value=token;
   showFieldError(form.elements[address],'');
   refresh(true);
  };
  setupAddressPicker(form,address,option=>{
   if(hidden.value!==option.token||!option.token)update(option.token);
  },()=>update(''),true,true);
 }
 distance.addEventListener('input',()=>{
  generation++;
  form.pendingDealRoute=false;
  status.textContent='';
 });
 form.refreshDealRoute=refresh;
 refresh(false);
}
function saveDeal(form,id){
 if(form.pendingDealRoute)return toast('Дождись расчёта расстояния или введи его вручную');
 const record=values(form);
 let firstError;
 const check=(name,message)=>{
  const input=form.elements[name];
  showFieldError(input,message);
  if(message&&!firstError)firstError=input;
 };
 record.name=record.name.trim();
 check('name',record.name?'':'Укажи маршрут или название');
 for(const [name,[,requiredMessage]] of Object.entries(dealNumbers)){
  const value=record[name].trim();
  const normalized=decimalValue(value);
  let message='';
  if(!value&&form.elements[name].required)message=requiredMessage;
  if(value)message=decimalError(form.elements[name],normalized);
  check(name,message);
  record[name]=normalized;
 }
 const status=record.status;
 const source=db.deals.find(deal=>deal.id===id);
 const needsAddresses=status==='Поиск машины'&&source?.status!==status&&!linkedCargo(record.routeItem,source?.routeItem);
 for(const [name,message] of [['loadingAddress','Укажи адрес погрузки'],['unloadingAddress','Укажи адрес выгрузки']]){
  record[name]=record[name].trim();
  check(name,needsAddresses&&!record[name]?message:'');
 }
 record.cancelReason=record.cancelReason.trim();
 check('cancelReason',status==='Не состоялась'&&!record.cancelReason?'Укажи причину':'');
 if(firstError){
  firstError.focus();
  return;
 }
 if(source&&dealStage(source)!==status)record.closedDate='';
 put('deals',{...source,...record,id:id||uid()});
}
function dealStage(deal){return deal.status==='Закрыта'?'Выполнена':deal.status}
function linkedCargo(...ids){return db.items.some(item=>ids.includes(item.id)&&item.kind==='cargo'&&!item.deletionRequested)}
async function changeStage(id,status){
 const deal=db.deals.find(row=>row.id===id);
 if(!deal||!stages.includes(status)||dealStage(deal)===status)return;
 if(busy){render();return toast('Дождись сохранения предыдущего изменения');}
 const needsAddresses=status==='Поиск машины'&&!linkedCargo(deal.routeItem)&&
  (!deal.loadingAddress?.trim()||!deal.unloadingAddress?.trim());
 if(status==='Не состоялась'||needsAddresses){
  render();
  await dealForm(id,'',status);
  return;
 }
 const next=structuredClone(db);
 Object.assign(next.deals.find(row=>row.id===id),{status,closedDate:''});
 const scroll=$('.board')?.scrollLeft??0;
 if(await persist(next))toast('Статус сделки сохранён');
 if(page==='Сделки'){
  render();
  const board=$('.board');
  if(board)board.scrollLeft=scroll;
 }
}

const taskFilters = [
 ['all','Все'],['mine','Мои задачи'],['assigned','Я поставил'],['today','Сегодня'],
 ['tomorrow','Завтра'],['week','На 7 дней'],['late','Просрочено'],['no-date','Без срока'],['done','Выполнено']
];
let taskView = 'list';
function renderTasks(root){
 if(taskControlOpen&&currentUser.role!=='member')return renderTaskControl(root);
 taskControlOpen=false;
 root.innerHTML=heading('Задачи и звонки','Время — московское.',
  `<div class="actions">${addbtn('Новая задача',"callForm('',{quick:true})")}
   <button onclick="callForm('',{kind:'Звонок',quick:true})">Запланировать звонок</button>
   ${currentUser.role!=='member'?'<button onclick="taskControlOpen=true;render()">Контроль поручений</button>':''}</div>`)+
  `<section class="panel"><div class="chips task-view-switch" role="group" aria-label="Вид задач">
   ${[['list','Список'],['board','Канбан']].map(([value,label])=>`<button aria-pressed="${taskView===value}" onclick="taskView='${value}';render()">${label}</button>`).join('')}
  </div><div class="chips task-status-filters" aria-label="Фильтр задач">
   ${taskFilters.map(([value,label])=>`<button aria-pressed="${taskStatusFilter===value}" onclick="taskStatusFilter='${value}';render()">${label}</button>`).join('')}
  </div><label>Тип<select onchange="taskTypeFilter=this.value;render()">${['Все',...taskTypes].map(t=>`<option ${t===taskTypeFilter?'selected':''}>${t}</option>`).join('')}</select></label>
  ${taskView==='board'?taskBoard(filteredTasks()):callRows()}</section>`;
 if(taskView==='board')bindTaskBoard(root.querySelector('[data-task-board]'));
}
function filteredTasks(){
 const base=today();
 const dayAhead=days=>new Date(Date.parse(base+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
 const tomorrow=dayAhead(1), weekEnd=dayAhead(6);
 const matches=task=>{
  switch(taskStatusFilter){
   case 'mine': return task.assigneeId===currentUser.id;
   case 'assigned': return task.createdBy===currentUser.id;
   case 'done': return task.done;
   case 'today': return taskActive(task)&&task.date===base;
   case 'tomorrow': return taskActive(task)&&task.date===tomorrow;
   case 'week': return taskActive(task)&&task.date>=base&&task.date<=weekEnd;
   case 'late': return taskActive(task)&&task.date&&taskInstant(task)<Date.now();
   case 'no-date': return taskActive(task)&&!task.date;
   default: return true;
  }
 };
 return db.calls.filter(c=>callInQueue(c)&&(page!=='Задачи и звонки'||taskTypeFilter==='Все'||taskType(c)===taskTypeFilter)&&matches(c))
  .sort((a,b)=>Number(taskActive(b))-Number(taskActive(a))||
   ((a.date||'9999')+' '+(a.time||'')).localeCompare((b.date||'9999')+' '+(b.time||'')));
}
function taskCard(c, onBoard=false){
   const cold=Boolean(c.coldBatchId||c.coldCompanyId);
   const coldButton=c.coldBatchId?`<button onclick="openColdBatch('${esc(c.coldBatchId)}')">Открыть партию</button>`:
    `<button onclick="coldOpen('${esc(c.coldCompanyId)}')">Открыть компанию</button>`;
   const linked=db.deals.find(deal=>deal.id===c.dealId);
   const dial=String(c.phone||'').replace(/[ ()-]/g,'');
   const late=taskActive(c)&&c.date&&taskInstant(c)<Date.now();
   const checklist=taskChecklist(c);
   const mainTask=db.calls.find(task=>task.id===c.parentTaskId);
   return `<div class="row task-card" ${onBoard?`data-task-id="${esc(c.id)}" draggable="true"`: ''}><div>
    <span class="badge task-type" data-type="${esc(taskType(c))}">${esc(taskType(c))}</span> <strong>${esc(c.name)}</strong>
    ${c.deletionRequested?' <span class="badge amber">На удаление</span>':''}
    ${c.priority==='high'?' <span class="badge amber">Высокий приоритет</span>':''}
    ${checklist.length?`<small>Чек-лист: ${checklist.filter(item=>item.done).length} из ${checklist.length}</small>`:''}
    ${c.parentTaskId?`<small>Подзадача${mainTask?' · '+esc(mainTask.name):''}</small>`:''}
    ${onBoard?`<small data-task-assignee="${esc(c.assigneeId||'')}">Исполнитель: ${c.assigneeId===currentUser.id?esc(currentUser.name):c.assigneeId?'—':'Не назначен'}</small>`:''}
    <small>${[c.phone,c.topic,c.result].filter(Boolean).map(esc).join(' · ')}</small>
    </div><div class="actions"><span class="badge">${esc(taskWorkLabel(c))}</span>
    <span class="badge ${late?'amber':'gray'}">${late?'Просрочено · ':''}${c.date?esc([c.date,c.time].filter(Boolean).join(' ')):'Без срока'}</span>
    ${linked?`<button onclick="viewDeal('${linked.id}')">Открыть сделку</button>`:''}
    ${/^\+?\d{7,15}$/.test(dial)?`<a class="link" href="tel:${dial}">Позвонить</a>`:''}
    ${cold?(canOpen('cold')?coldButton:''):`<button onclick="callForm('${c.id}')">Изменить</button>`}
    ${onBoard&&!cold?taskMoveSelect(c):''}
    ${cold||c.workStatus==='cancelled'||(c.reviewRequired&&!c.done)?'':`<button onclick="finishCall('${c.id}')">${c.done?'Вернуть':'✓ Готово'}</button>`}
    ${cold?'':currentUser.role==='member'?(c.deletionRequested?'<button disabled>Запрос отправлен</button>':`<button onclick="requestCallDeletion('${c.id}')">Пометить на удаление</button>`):
     `${c.deletionRequested?`<button onclick="cancelCallDeletion('${c.id}')">Снять пометку</button>`:''}<button onclick="deleteCall('${c.id}')">Удалить</button>`}
   </div></div>`;
 }
function callRows(limit=999){
 return filteredTasks().slice(0,limit).map(task=>taskCard(task)).join('')||'<div class="empty">Нет задач по этим фильтрам</div>';
}
async function finishCall(id, workStatus){const next=structuredClone(db),c=next.calls.find(x=>x.id===id);if(!c||c.coldBatchId||c.coldCompanyId||c.workStatus==='cancelled')return;c.done=!c.done;if(workStatus)c.workStatus=workStatus;if(c.done)if(canOpen('notes'))next.notes.unshift({id:uid(),date:new Date().toISOString(),partner:c.partner||'',text:`Задача выполнена (${taskType(c)}): ${c.name}. ${c.topic||''}`});await persist(next);render()}
function history(partner){let a=db.notes.filter(n=>!partner||n.partner===partner);return a.map(n=>`<div class="note timeline-note"><small>${new Date(n.date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} · ${esc(db.partners.find(p=>p.id===n.partner)?.name||'Общая заметка')}</small><div style="white-space:pre-wrap">${esc(n.text)}</div></div>`).join('')||'<p>История пока пуста</p>'}function noteForm(partner=''){if($('#modal').open)closeModal();form('Новая заметка',`<label style="grid-column:1/-1">Контрагент<select name="partner"><option value="">Общая заметка</option>${db.partners.map(p=>`<option value="${p.id}" ${partner===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label><label style="grid-column:1/-1">Итог контакта / договорённости<textarea name="text" required></textarea></label>`,`put('notes',{...values(this),id:uid(),date:new Date().toISOString()})`)}async function backup(){const actor=currentUser;try{await ensureWorkspace()}catch(error){return toast(error.message)}if(actor!==currentUser||!workspaceIsLoaded())return;let a=document.createElement('a'),u=URL.createObjectURL(new Blob([JSON.stringify(db,null,2)],{type:'application/json'}));a.href=u;a.download='ksg-backup-'+today()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),5000)}async function restore(e){try{if(currentUser.role==='member')return toast('Импорт доступен администратору');const f=e.target.files[0];if(!f)return;if(f.size>4000000)throw Error('Файл должен быть меньше 4 МБ');const actor=currentUser;const x=JSON.parse(await f.text());if(!['items','partners','deals','calls','notes','templates'].every(k=>Array.isArray(x[k])))throw Error('Неверный формат резервной копии');await ensureWorkspace();if(currentUser!==actor||!workspaceIsLoaded())return;if(confirm('Заменить общую базу данными из файла? Сначала сохрани текущую базу кнопкой Экспорт.')){if(await persist(x)){render();toast('Данные импортированы')}}}catch(err){toast(err.message)}e.target.value=''}

async function archivePartner(id,archived){const p=db.partners.find(x=>x.id===id);if(!p)return;const reason=archived?prompt('Причина архивации:'):'';if(archived&&(!reason||!reason.trim()))return;const next=structuredClone(db),target=next.partners.find(x=>x.id===id);target.archived=archived;target.archiveReason=archived?reason.trim():'';if(await persist(next)){closeModal();render();toast(archived?'Перенесён в архив':'Восстановлен')}}
function partnerDeletionInfo(p){
 const archive=p.archived?`<p>Архив: ${esc(p.archiveReason||'')}</p>`:'';
 const request=p.deletionRequested?`<p class="badge amber">На удаление</p><p><small>${esc(p.deletionBy)} · ${esc(p.deletionReason||'Причина не указана')}</small></p>`:'';
 return archive+request;
}
function partnerDeletionButtons(p){
 if(!p.id)return '';
 if(p.archived)return !canAct('partners.archive')?'':`<button type="button" onclick="archivePartner('${p.id}',false)">Восстановить</button>`;
 const archive=canAct('partners.archive')?`<button type="button" onclick="archivePartner('${p.id}',true)">В архив</button>`:'';
 if(currentUser.role==='member')return archive+(p.deletionRequested?'':` <button type="button" onclick="partnerDeletion('${p.id}','mark')">Пометить на удаление</button>`);
 return `<div class="actions">${archive}${p.deletionRequested?`<button type="button" onclick="partnerDeletion('${p.id}','cancel')">Снять пометку</button>`:''}<button type="button" onclick="partnerDeletion('${p.id}','delete')">Удалить контрагента</button></div>`;
}
async function partnerDeletion(id,action){
 if(busy)return toast('Дождись завершения сохранения');
 const partner=db.partners.find(p=>p.id===id);if(!partner)return;
 let reason='';
 if(action==='mark'){reason=prompt('Причина удаления (до 1000 символов):','');if(reason===null)return;if(reason.length>1000)return toast('Причина: не больше 1000 символов')}
 if(action==='delete'&&!confirm(`Удалить контрагента «${partner.name}»? История и запланированные звонки сохранятся. Это действие нельзя отменить.`))return;
 if(action==='cancel'&&!confirm(`Снять пометку с «${partner.name}»?`))return;
 busy=true;
 try{
  await api('/partners/'+encodeURIComponent(id)+'/deletion','POST',{action,reason,revision});
  if($('#modal').open)closeModal();await loadState();render();
  toast(action==='delete'?'Контрагент удалён':action==='mark'?'Пометка отправлена администратору':'Пометка снята');
 }catch(e){if(e.status===409){await loadState();if(!$('#modal').open)render()}toast(e.message)}
 finally{busy=false}
}

function volumeText(i){return i.volume===undefined||i.volume===null||i.volume===''?'Не указан':String(i.volume)+' м³'}


// Company picker shared by Android and web; only explicit selection adds records.
function companyFields(record={},prefix='partner',label='Клиент / контрагент',role=prefix==='partner'?'Грузоотправитель':'Перевозчик'){
 const selected=db.partners.find(p=>p.id===record[prefix+'Id']);
 return `<div class="company-picker" data-company-prefix="${prefix}" data-company-role="${role}" style="grid-column:1/-1">
  <label>${label}<input name="${prefix}" data-company-query maxlength="150" autocomplete="off" value="${esc(selected?.name||record[prefix]||'')}" placeholder="Название или ИНН"></label>
  <input type="hidden" name="${prefix}Id" data-company-id value="${esc(record[prefix+'Id']||'')}">
  <input type="hidden" name="${prefix}Inn" data-company-inn value="${esc(selected?.inn||record[prefix+'Inn']||'')}">
  <div class="company-results" aria-live="polite"></div>
  <button type="button" data-company="lookup">Найти в DaData</button>
  <button type="button" data-company="browser">Открыть интернет-поиск</button>
  <p class="company-message" role="status">${selected?.inn?'ИНН '+esc(selected.inn):record[prefix+'Inn']?'ИНН '+esc(record[prefix+'Inn']):''}</p></div>`;
}
function companyQuery(box){return box.querySelector('[data-company-query]').value.trim();}
function companyLocal(box,q){const term=q.toLocaleLowerCase('ru-RU').trim(),digits=term.replace(/\D/g,'');return db.partners.filter(p=>!p.archived&&!p.deletionRequested&&(!term||(p.name||'').toLocaleLowerCase('ru-RU').includes(term)||(digits&&String(p.inn||'').replace(/\D/g,'').includes(digits)))).slice(0,20);}
function companyResults(box,rows,external=false){box._rows=rows;box._external=external;box.querySelector('.company-results').innerHTML=rows.map((p,i)=>`<button type="button" data-company="pick" data-index="${i}" style="display:block;width:100%;text-align:left;margin:5px 0">${esc(p.name)} · ИНН ${esc(p.inn||'не указан')}${p.address?`<small style="display:block">${esc(p.address)}</small>`:''}${external?' — Добавить и выбрать':''}</button>`).join('')||'<p>В контрагентах совпадений нет. Можно найти компанию в интернете.</p>';}
function companyChoose(box,p){box.querySelector('[data-company-query]').value=p.name||'';box.querySelector('[data-company-inn]').value=p.inn||'';box.querySelector('[data-company-id]').value=p.id||'';box.dataset.query='';box.querySelector('.company-results').innerHTML='';box.querySelector('.company-message').textContent=p.inn?'ИНН '+p.inn:'';box.dispatchEvent(new Event('companychange',{bubbles:true}));}
function companyChanged(e){const box=e.target.closest('.company-picker');if(!box||!e.target.matches('[data-company-query]'))return;box._generation=(box._generation||0)+1;box.dataset.query=e.target.value.trim();box.querySelector('[data-company-id]').value='';box.querySelector('[data-company-inn]').value='';box.querySelector('.company-message').textContent='';companyResults(box,companyLocal(box,companyQuery(box)));box.dispatchEvent(new Event('companychange',{bubbles:true}));}
document.addEventListener('input',companyChanged);
document.addEventListener('focusin',e=>{const box=e.target.closest('.company-picker');if(box&&e.target.matches('[data-company-query]'))companyResults(box,companyLocal(box,e.target.value.trim()));});
document.addEventListener('click',async e=>{const button=e.target.closest('[data-company]');if(!button)return;const box=button.closest('.company-picker'),message=box.querySelector('.company-message'),q=companyQuery(box);if(box._pending)return;
 try{
 if(button.dataset.company==='browser'){if(q.length<3)throw Error('Введи название или ИНН');companyBrowser(q);return;}
 if(button.dataset.company==='pick'){
  let p=box._rows?.[Number(button.dataset.index)];if(!p)return;
  const generation=box._generation||0;
  if(box._external){const existing=db.partners.find(x=>x.inn&&x.inn===p.inn);if(existing){if(existing.archived)throw Error('Этот контрагент в архиве. Восстанови его карточку, если нужно продолжить работу.');if(existing.deletionRequested)throw Error('Этот контрагент помечен на удаление. Проверь его карточку.');p=existing;}else{box._pending=true;button.disabled=true;const record={...p,id:uid(),role:box.dataset.companyRole,docs:[],contact:'',phone:'',source:'DaData'};await companyAdd(record);p=record;}}
  if(box.isConnected&&generation===(box._generation||0))companyChoose(box,p);return;
 }
 if(q.length<3)throw Error('Введи не менее трёх символов названия или полный ИНН');
 const local=companyLocal(box,q);if(local.length){companyResults(box,local);message.textContent='Найдены совпадения в своей базе. Выбери контрагента.';return;}
 box._pending=true;button.disabled=true;message.textContent='Поиск компании…';const generation=box._generation||0;
 const r=await companyLookup(q);if(!box.isConnected||generation!==(box._generation||0))return;
 companyResults(box,r.companies,true);message.textContent=r.companies.length?'Источник: DaData. Проверь ИНН и адрес перед добавлением.':'Компания не найдена. Уточни ИНН или открой интернет-поиск.';
 }catch(err){if(box.isConnected)message.textContent=err.message;}finally{box._pending=false;button.disabled=false;}
});

function companyLookup(query){return api('/company-lookup','POST',{query});}
async function companyAdd(p){const next=structuredClone(db);next.partners.unshift(p);if(!await persist(next))throw Error('Не удалось сохранить контрагента');}
function companyBrowser(q){window.open('https://yandex.ru/search/?text='+encodeURIComponent(q+' ИНН реквизиты'),'_blank','noopener,noreferrer');}

async function cancelCallDeletion(id){if(currentUser.role==='member')return toast('Только администратор может снять пометку');if(!confirm('Снять запрос на удаление задачи?'))return;try{await api('/calls/'+encodeURIComponent(id)+'/deletion','POST',{action:'cancel',revision});await loadState();render();toast('Пометка снята')}catch(e){toast(e.message);if(e.status===409){await loadState();render()}}}async function deleteCall(id){if(currentUser.role==='member')return toast('Удалять задачи может только администратор');if(!confirm('Удалить задачу? Это действие нельзя отменить.'))return;try{await api('/calls/'+encodeURIComponent(id)+'/deletion','POST',{action:'delete',revision});await loadState();render();toast('Задача удалена')}catch(e){toast(e.message);if(e.status===409){await loadState();render()}}}
async function requestCallDeletion(id){const reason=prompt('Причина удаления (необязательно):','');if(reason===null)return;try{await api('/calls/'+encodeURIComponent(id)+'/deletion','POST',{action:'mark',reason,revision});await loadState();render();toast('Запрос на удаление отправлен администратору')}catch(e){toast(e.message);if(e.status===409){await loadState();render()}}}

function extraContactRow(c={}){return `<div class="extra-contact" style="border:1px solid #aaa;padding:8px;margin:8px 0"><label>Телефон<input type="tel" data-key="phone" maxlength="500" value="${esc(c.phone||'')}"></label><label>Контактное лицо<input maxlength="500" data-key="name" value="${esc(c.name||'')}"></label><label>Должность<input maxlength="500" data-key="position" value="${esc(c.position||'')}"></label><label>Комментарий<input maxlength="500" data-key="comment" value="${esc(c.comment||'')}"></label><button type="button" onclick="this.closest('.extra-contact').remove()">Убрать номер</button></div>`}
function extraContactFields(p){let a=[];try{a=JSON.parse(p.extraPhones||'[]');if(!Array.isArray(a))a=[]}catch(e){a=[{phone:p.extraPhones}]}return `<div style="grid-column:1/-1"><h3>Дополнительные контакты</h3><div id="extraContacts">${a.map(extraContactRow).join('')}</div><button type="button" onclick="document.getElementById('extraContacts').insertAdjacentHTML('beforeend',extraContactRow())">＋ Добавить телефон</button></div>`}
