const coldStatuses = [['new','Не звонили'],['callback','Перезвонить'],['interest','Есть интерес'],
 ['unreachable','Не дозвонились'],['no_contact','Не вышли на ответственного'],
 ['contacted','Контакт установлен'],['refused','Отказ'],['do_not_call','Не звонить']];
const coldLabels = Object.fromEntries(coldStatuses);
let coldFilters = {q:'',status:'',assignment:''}, coldPage = 1, coldSelected = new Set();
let coldRequest = 0, coldSearchTimer, coldActor, coldTotal = 0, coldSelection = '';
let partnerSearchValue = '', partnerPage = 1, partnerSearchTimer, partnerSelected = new Set();

function resetColdSession(){
 ++coldRequest;clearTimeout(coldSearchTimer);clearTimeout(partnerSearchTimer);
 coldActor=null;coldSelected.clear();partnerSelected.clear();partnerSearchValue='';partnerPage=1;
}
function partnerTabs(active) {
 return `<div class="chips cold-tabs" role="group" aria-label="База компаний">
  ${canOpen('partners')?`<button aria-pressed="${active==='partners'}" onclick="go('Контрагенты')">Контрагенты</button>`:''}
  ${canOpen('cold')?`<button aria-pressed="${active==='cold'}" onclick="go('База обзвона')">База обзвона</button>`:''}
  ${canOpen('partners')?`<button aria-pressed="${active==='carriers'}" onclick="go('Перевозчики по направлениям')">Перевозчики по направлениям</button>`:''}
 </div>`;
}
function companyPager(pageNo, total, action) {
 const last = Math.max(1,Math.ceil(total/40));
 return last===1?'':`<div class="actions cold-pager" aria-label="Страницы">
  <button ${pageNo<=1?'disabled':''} onclick="${action}(${pageNo-1})">←</button>
  <span>Страница ${pageNo} из ${last}</span><button ${pageNo>=last?'disabled':''} onclick="${action}(${pageNo+1})">→</button></div>`;
}
function coldRegistryBadge(c){
 const label=c.registryStatus||'Не проверено';
 const stale=c.registryStatus==='Действующая'&&!c.verified;
 const checked=c.registryCheckedAt?new Date(c.registryCheckedAt*1000)
  .toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}):'';
 return `<span class="badge ${c.verified?'green':'amber'}">${esc(label)}${stale?' · проверить снова':''}</span>`
  +(checked?`<small>Проверено ${esc(checked)} МСК</small>`:'');
}
function coldVerificationAction(c){
 if(c.status==='promoted'||c.status==='do_not_call')return '';
 if(c.inn&&(canAct('cold.edit')||canAct('cold.result'))){
  return `<button type="button" onclick="coldVerify('${esc(c.id)}',this)">Проверить ИНН</button>`;
 }
 return c.inn?'':`<small>Для проверки нужен ИНН</small>`;
}
async function coldVerify(id,button){
 button.disabled=true;
 try{
  const actor=currentUser;
  const result=await api('/cold/company/'+encodeURIComponent(id)+'/verify','POST',{});
  if(actor!==currentUser)return;
  if($('#modal').open)await coldOpen(id);
  if($('#coldList'))await loadColdList();
  else if(workspaceIsLoaded()){await loadState();render()}
  toast(result.status);
 }catch(error){toast(error.message)}
 finally{button.disabled=false}
}
function coldDialButton(c){
 if(!c.canCall||!canAct('cold.result')||(c.assignee&&c.assignee!==currentUser.id))return '';
 return `<button type="button" data-cold-dial="${esc(c.id)}" aria-label="Позвонить: ${esc(c.phone)}">Позвонить</button>`;
}
document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-cold-dial]');
 if(!button||button.disabled||!currentUser)return;
 const actor=currentUser;
 const id=button.dataset.coldDial;
 button.disabled=true;
 try{
  const {number}=await api('/cold/company/'+encodeURIComponent(id)+'/dial','POST',{});
  if(actor===currentUser&&button.isConnected)startPartnerDial({partnerId:'cold_'+id,userId:actor.id,number});
 }catch(error){toast(error.message)}
 finally{button.disabled=false}
});
function coldContactDetails(company){
 const copy=company.canCall;
 return `<div class="cold-contact-details">
  <span><b>Сфера</b> ${esc(company.industry)||'Не указана'}</span>
  <span><b>Контакт</b> ${esc(company.contact)||'Не указан'}</span>
  <div class="cold-contact-phone">
   ${copy?`<strong>${esc(company.phone)}</strong>`:company.phone?'<span>Номер доступен после проверки ИНН</span>':'<span>Телефон не указан</span>'}
   ${copy?`<button type="button" class="link" data-cold-copy-phone="${esc(company.phone)}">Копировать номер</button>`:''}
  </div>
 </div>`;
}
document.addEventListener('click',event=>{
 const button=event.target.closest('[data-cold-copy-phone]');
 if(button)copySalesText(button.dataset.coldCopyPhone);
});
let coldCompanyView = 'list';
const coldViewKey = () => 'ksg.cold-company-view.' + currentUser.id;
function setColdCompanyView(view){
 if(!partnerViews.some(([value])=>value===view))return;
 coldCompanyView=view;
 try{localStorage.setItem(coldViewKey(),view)}catch{}
 const list=$('#coldCompanies');
 if(list)list.dataset.view=view;
 for(const button of $('#coldViews').querySelectorAll('button')){
  button.setAttribute('aria-pressed',String(button.dataset.view===view));
 }
}
function renderColdCalls(root) {
 if(coldActor!==currentUser.id){
  coldActor=currentUser.id;
  coldFilters={q:'',status:'',assignment:''};coldPage=1;coldSelected.clear();coldTotal=0;
  coldCompanyView='list';
  try{
   const saved=localStorage.getItem(coldViewKey());
   if(partnerViews.some(([value])=>value===saved))coldCompanyView=saved;
  }catch{}
 }
 root.innerHTML=heading('База обзвона','Потенциальные клиенты и перевозчики.',
  `<div class="actions">${canAct('cold.edit')?addbtn('Добавить компанию','coldEdit()'):''}
   ${canAct('cold.import')?'<button onclick="coldImport()">Импорт Excel</button>':''}
   ${canAct('cold.export')?`<a class="link" id="coldExport" href="/api/cold/export?${esc(new URLSearchParams(coldFilters))}">Экспорт</a>`:''}</div>`)
  +partnerTabs('cold')+`<section class="panel">
  <div class="cold-filters">
   <label>Поиск<input id="coldSearch" value="${esc(coldFilters.q)}" placeholder="Компания, ИНН или телефон"></label>
   <label>Статус<select id="coldStatus">${options([['','Все статусы'],...coldStatuses],coldFilters.status)}</select></label>
   <label>Ответственный<select id="coldAssignment">${options([['','Все доступные'],['mine','Мои компании'],
    ...(canAct('cold.view_queue')||canAct('cold.view_all')?[['queue','Без ответственного']]:[])],coldFilters.assignment)}</select></label>
  </div>
  <div class="partner-toolbar"><div id="coldViews" class="chips" role="group" aria-label="Вид базы обзвона">
   <span>Карточек в ряду</span>${partnerViews.map(([value,label])=>`<button data-view="${value}" aria-pressed="${coldCompanyView===value}"
     onclick="setColdCompanyView('${value}')">${label}</button>`).join('')}
  </div></div><div id="coldList" aria-live="polite">Загрузка…</div></section>`;
 const filters = () => {
  coldFilters={q:$('#coldSearch').value,status:$('#coldStatus').value,assignment:$('#coldAssignment').value};
  coldPage=1;
  if($('#coldExport'))$('#coldExport').href='/api/cold/export?'+new URLSearchParams(coldFilters);
  loadColdList();
 };
 $('#coldSearch').oninput=()=>{clearTimeout(coldSearchTimer);++coldRequest;coldSearchTimer=setTimeout(()=>{if($('#coldSearch'))filters()},250)};
 $('#coldStatus').onchange=$('#coldAssignment').onchange=()=>{clearTimeout(coldSearchTimer);filters()};
 loadColdList();
}
function coldTurnPage(next) {coldPage=next;loadColdList()}
async function loadColdList({retry=true}={}) {
 const panel=$('#coldList');
 if(!panel)return;
 const seq=++coldRequest;
 try {
  const result=await api('/cold/companies?'+new URLSearchParams({...coldFilters,page:coldPage}));
  if(seq!==coldRequest||!panel.isConnected)return;
  coldPage=result.page;coldTotal=result.assignable;coldSelection=result.selection;
  const assign=canAct('cold.assign')&&canOpen('tasks');
  panel.innerHTML=`${assign?`<div class="actions cold-toolbar">
   <button onclick="coldSelectPage(this)">Выбрать страницу</button>
   <button onclick="coldAssign('picked')" data-cold-picked>Назначить выбранные</button>
   <button onclick="coldAssign('filtered')" ${coldTotal?'':'disabled'}>Назначить все по фильтру (${coldTotal})</button>
   <button onclick="coldAssign('next')">Взять следующие из очереди</button></div>`:''}
   <div class="partner-results"><ul id="coldCompanies" data-view="${coldCompanyView}" class="partner-separated-list" aria-label="Компании для обзвона">
   ${result.companies.map(c=>`<li class="partner-separated-row">
    <div class="partner-row-company">
     ${assign&&c.canCall?`<label class="partner-pick"><input type="checkbox" data-cold-select="${esc(c.id)}"
      aria-label="Выбрать ${esc(c.name)}" ${coldSelected.has(c.id)?'checked':''}></label>`:''}
     <div><small class="partner-row-label">Компания</small><strong>${esc(c.name)}</strong>
     ${c.city?`<small>${esc(c.city)}</small>`:''}</div></div>
    <div class="partner-row-contact"><small class="partner-row-label">Контакты</small>${coldContactDetails(c)}</div>
    <div class="partner-row-status"><small class="partner-row-label">Статус и ответственный</small>
     <span class="badge ${c.status==='interest'?'green':c.status==='callback'?'amber':''}">${esc(coldLabels[c.status])}</span>
     ${c.nextAt?`<small>${esc(c.nextAt.replace('T',' '))} МСК</small>`:''}
     <small>${esc(c.assignee?(result.people[c.assignee]||'Назначен'):'Не назначен')}</small>${coldRegistryBadge(c)}</div>
    <div class="partner-row-actions"><small class="partner-row-label">Действия</small><div class="actions">
     <button onclick="coldOpen('${esc(c.id)}')">Открыть</button>
     ${coldDialButton(c)}${!c.verified?coldVerificationAction(c):''}</div></div>
   </li>`).join('')}
   </ul></div>${result.total?'':'<p class="help">Компаний по этим фильтрам нет.</p>'}
   ${companyPager(coldPage,result.total,'coldTurnPage')}`;
  for(const box of panel.querySelectorAll('[data-cold-select]')){
   box.onchange=()=>{if(box.checked)coldSelected.add(box.dataset.coldSelect);else coldSelected.delete(box.dataset.coldSelect);coldSelectionLabel()};
  }
  coldSelectionLabel();
 }catch(error){
  if(seq!==coldRequest||!panel.isConnected)return;
  const networkError=error instanceof TypeError;
  if(retry&&networkError){
   await new Promise(resolve=>setTimeout(resolve,750));
   if(seq===coldRequest&&panel.isConnected)await loadColdList({retry:false});
   return;
  }
  const message=networkError?'Не удалось подключиться к CRM. Попробуй загрузить список ещё раз.':error.message;
  panel.innerHTML=`<p role="alert">${esc(message)}</p><button type="button" data-cold-retry>Повторить загрузку</button>`;
  panel.querySelector('[data-cold-retry]').onclick=()=>{
   panel.textContent='Загрузка…';
   loadColdList();
  };
 }
}
function coldSelectionLabel() {
 const button=$('[data-cold-picked]');
 if(!button)return;
 button.disabled=!coldSelected.size;
 button.textContent=`Назначить выбранные (${coldSelected.size})`;
}
function coldSelectPage(button) {
 const boxes=[...$('#coldList').querySelectorAll('[data-cold-select]')];
 const check=boxes.some(box=>!box.checked);
 for(const box of boxes){box.checked=check;box.onchange()}
 button.textContent=check?'Снять выбор со страницы':'Выбрать страницу';
}
function coldFieldCheck(form, name, message) {
 const input=form.elements.namedItem(name);
 if(input.value.trim())return true;
 showFieldError(input,message);input.focus();return false;
}
function coldBindSubmit(handler) {
 const editor=$('#modal form');
 editor.noValidate=true;
 editor.addEventListener('input',event=>showFieldError(event.target,''));
 editor.onsubmit=async event=>{
  event.preventDefault();
  const submit=editor.querySelector('button[type=submit],button.primary');
  if(submit.disabled)return;
  submit.disabled=true;
  const error=editor.querySelector('[data-cold-error]');
  if(error)error.textContent='';
  try{await handler(editor)}
  catch(e){if(error)error.textContent=e.message;else toast(e.message)}
  finally{submit.disabled=false}
 };
}
function coldForm(title, content, handler) {
 form(title,content+'<p class="help" role="alert" data-cold-error></p>','void 0');
 coldBindSubmit(handler);
}
async function coldEdit(c=null) {
 const company=c||{};
 const phoneRequired=!c||Boolean(c.phone);
 coldForm(c?'Редактировать компанию':'Новая компания для обзвона',
  field('name','Компания',company.name,'text',true)+field('phone','Телефон',company.phone,'tel',phoneRequired)+
  field('inn','ИНН',company.inn)+field('city','Город',company.city)+field('contact','Контактное лицо',company.contact)+field('industry','Сфера деятельности',company.industry)+
  select('role','Тип',['Грузоотправитель','Перевозчик','Оба'],company.role||'Грузоотправитель'),async editor=>{
   if(!coldFieldCheck(editor,'name','Укажи название компании')||(phoneRequired&&!coldFieldCheck(editor,'phone','Укажи телефон')))return;
   await api('/cold/companies'+(c?'/'+encodeURIComponent(c.id):''),c?'PATCH':'POST',{...values(editor),version:company.version});
   closeModal();await loadColdList();toast('Компания сохранена');
  });
}
async function coldOpen(id) {
 try{
  const actor=currentUser;
  const {company:c,history}=await api('/cold/company/'+encodeURIComponent(id));
  if(actor!==currentUser)return;
  if(c.status==='promoted'&&canOpen('partners')){
   await ensureWorkspace();
   if(actor===currentUser&&db.partners.some(partner=>partner.id===id))partnerForm(id);
   return;
  }
  show(`<h2>${esc(c.name)}</h2><p>${[c.city,c.inn].filter(Boolean).map(esc).join(' · ')}</p>${coldContactDetails(c)}
   <span class="badge">${esc(coldLabels[c.status]||'В работе')}</span>
   <section class="panel"><h3>Проверка по ИНН</h3>${c.inn?`<p>ИНН ${esc(c.inn)}</p>`:''}
   ${coldRegistryBadge(c)} <div class="actions">${coldVerificationAction(c)}</div></section>
   <div class="actions">${coldDialButton(c)}
   ${salesTemplateButton(`showSalesGuide(()=>coldOpen('${esc(c.id)}'))`)}
   ${canAct('cold.result')&&!['promoted','do_not_call'].includes(c.status)&&(!c.assignee||c.assignee===actor.id)?'<button data-cold-result>Записать результат</button>':''}
   ${canAct('cold.edit')&&c.status!=='promoted'?'<button data-cold-edit>Изменить</button>':''}
   ${canAct('cold.promote')&&canOpen('partners')&&c.status!=='promoted'?'<button data-cold-promote>Перевести в работу</button>':''}
   ${canAct('cold.result')&&canOpen('partners')&&canOpen('deals')&&c.status!=='promoted'&&(actor.role!=='member'||c.assignee===actor.id)?'<button data-cold-deal>Создать сделку</button>':''}
   ${canAct('cold.delete')&&c.status!=='promoted'?'<button data-cold-delete>Исключить из обзвона</button>':''}</div>
   <h3>История звонков</h3>${history.map(n=>`<div class="row"><span style="white-space:pre-wrap">${esc(n.text)}</span><small>${esc(new Date(n.date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}))}</small></div>`).join('')||'<p class="help">Записей пока нет.</p>'}
   <button onclick="closeModal()">Закрыть</button>`);
  const actions={'result':()=>coldResult(c),'edit':()=>coldEdit(c),'promote':()=>coldPromote(c).catch(error=>toast(error.message)),
   'deal':()=>coldDeal(c),'delete':()=>coldDelete(c)};
  for(const [key,handler] of Object.entries(actions)){
   const button=$('[data-cold-'+key+']');if(button)button.onclick=handler;
  }
 }catch(error){toast(error.message)}
}
async function openColdResultAfterCall(cid) {
 if(!canAct('cold.result'))return;
 try {
  const actor=currentUser;
  const {company}=await api('/cold/company/'+encodeURIComponent(cid));
  if(actor===currentUser&&(!company.assignee||company.assignee===actor.id)&&!['promoted','do_not_call'].includes(company.status))coldResult(company);
 }catch(error){toast(error.message)}
}
function coldResult(c) {
 if(c.status==='do_not_call'||!canAct('cold.result'))return;
 coldForm('Результат звонка',`<label class="cold-wide">Результат звонка
  <select name="status" required><option value="">Выбери результат</option>${options(coldStatuses.slice(1),'')}</select></label>
  <div class="cold-callback cold-wide" hidden>
   ${field('date','Дата *',today(),'date')}${field('time','Время *','','time')}
  </div>
  <details class="cold-wide"><summary>Добавить комментарий</summary>
   <label>Комментарий<textarea name="comment" maxlength="1000" rows="2"></textarea></label>
  </details>`,async editor=>{
   if(!coldFieldCheck(editor,'status','Выбери результат звонка'))return;
   const body=values(editor);
   if(body.status==='callback'&&(!coldFieldCheck(editor,'date','Укажи дату')||!coldFieldCheck(editor,'time','Укажи время')))return;
   await api('/cold/company/'+encodeURIComponent(c.id)+'/result','POST',{...body,version:c.version});
   closeModal();
   if(page==='База обзвона')await loadColdList();
   else if(workspaceIsLoaded()){await loadState();render()}
   toast('Результат записан');
   if(body.status==='interest')await coldOpen(c.id);
  });
 const editor=$('#modal form');
 editor.elements.status.onchange=()=>{editor.querySelector('.cold-callback').hidden=editor.elements.status.value!=='callback'};
 editor.elements.status.focus();
}
async function coldPromote(c, route=null) {
 try{
  const result=await api('/cold/company/'+encodeURIComponent(c.id)+'/promote','POST',route?{...route,createDeal:true}:{});
  closeModal();coldSelected.delete(c.id);
  if(workspaceIsLoaded()||route)await loadState();
  if(route){go('Сделки');viewDeal(result.dealId)}else await loadColdList();
  toast(route?'Сделка создана':'Компания переведена в контрагенты');
 }catch(error){throw error}
}
function coldDeal(c) {
 coldForm('Первая сделка',field('origin','Откуда','','text',true)+field('destination','Куда','','text',true),async editor=>{
  if(!coldFieldCheck(editor,'origin','Укажи пункт погрузки')||!coldFieldCheck(editor,'destination','Укажи пункт выгрузки'))return;
  await coldPromote(c,values(editor));
 });
}
async function coldDelete(c) {
 if(!confirm('Исключить компанию из базы обзвона?'))return;
 try{
  await api('/cold/company/'+encodeURIComponent(c.id),'DELETE',{version:c.version});
  closeModal();coldSelected.delete(c.id);await loadColdList();
 }catch(error){toast(error.message)}
}
async function coldAssign(mode) {
 const ids=[...coldSelected];
 const filters={...coldFilters};
 const selection=coldSelection;
 try{
  const {users}=await api('/cold/assignees');
  const label=mode==='picked'?String(ids.length):mode==='filtered'?String(coldTotal):'Из очереди';
  coldForm('Назначить обзвон',`<p class="cold-wide">Компании: ${label}</p>
   <label>Исполнитель *<select name="assignee"><option value="">Выбери сотрудника</option>${options(users.map(u=>[u.id,u.name]),'')}</select></label>
   ${field('date','Крайний срок *',today(),'date')}${field('time','Время (МСК) *','17:00','time')}
   ${mode==='next'?'<label>Размер партии *<input name="count" type="number" min="1" max="1000" value="20"></label>':''}
   <label class="cold-wide">Поручение<textarea name="topic" maxlength="1000" rows="2"></textarea></label>
   ${canAct('cold.reassign')&&mode!=='next'?'<label class="cold-wide"><input name="reassign" type="checkbox">Переназначить уже назначенные компании</label>':''}`,async editor=>{
    if(!['assignee','date','time'].every(name=>coldFieldCheck(editor,name,'Заполни обязательное поле')))return;
    const value=values(editor);
    const payload={assignee:value.assignee,date:value.date,time:value.time,topic:value.topic,reassign:editor.elements.reassign?.checked===true};
    if(mode==='picked')payload.ids=ids;else payload.filters=filters;
    if(mode==='filtered')payload.selection=selection;
    if(mode==='next'){payload.count=Number(value.count);payload.filters={...filters,assignment:'queue'};}
    const result=await api('/cold/batches','POST',payload);
    coldSelected.clear();closeModal();if(workspaceIsLoaded())await loadState();await loadColdList();
    toast('Поручение создано · '+result.count);
   });
 }catch(error){toast(error.message)}
}
async function openColdBatch(id) {
 try{
  const {companies,total,done,released,blocked}=await api('/cold/batches/'+encodeURIComponent(id));
  show(`<h2>Поручение на обзвон</h2><p>Обзвонено ${done} из ${total}${released?' · Передано другим: '+released:''}${blocked?' · Пропущено по проверке: '+blocked:''}</p>
   ${companies.map(c=>`<div class="row"><div><strong>${esc(c.name)}</strong>${coldContactDetails(c)}</div>
    <div class="actions"><span class="badge">${esc(c.batchState==='released'?'Передано':c.batchState==='blocked'?'Пропущено по проверке':coldLabels[c.status]||'В работе')}</span>
    ${coldRegistryBadge(c)}
    ${c.batchState==='pending'?coldDialButton(c):''}
    <button onclick="coldOpen('${esc(c.id)}')">Карточка</button></div></div>`).join('')}
   <div class="actions">${salesTemplateButton(`showSalesGuide(()=>openColdBatch('${esc(id)}'))`)}
   <button onclick="closeModal()">Закрыть</button></div>`);
 }catch(error){toast(error.message)}
}
async function coldImport() {
 coldForm('Импорт базы обзвона',`<label class="cold-wide">Файл .xlsx *<input name="file" type="file" accept=".xlsx"></label>
  <p class="help cold-wide">Столбцы «Компания» и «Телефон» обязательны. Дополнительно можно указать ИНН, город, контактное лицо и сферу деятельности.</p>
  <div class="cold-wide" data-cold-preview></div>`,async editor=>{
   if(!coldFieldCheck(editor,'file','Выбери файл Excel'))return;
   const payload=new FormData(editor);
   const preview=editor.querySelector('[data-cold-preview]');
   const submit=editor.querySelector('.primary');
   const commit=submit.dataset.ready==='yes';
   payload.set('commit',commit?'1':'0');
   const result=await multipart('/cold/import',payload);
   if(commit){closeModal();await loadColdList();toast('Добавлено компаний: '+result.addedCount);return}
   preview.innerHTML=`<p>Готово к импорту: ${result.addedCount}. Совпадения: ${result.duplicateCount}. Ошибки: ${result.errorCount}.</p>
   <ul>${[...result.duplicates.map(r=>({...r,reason:'Совпадение'})),...result.errors].slice(0,20)
   .map(r=>`<li>Запись ${r.row} · ${esc(r.name)} · ${esc(r.reason)}</li>`).join('')}</ul>`;
   if(result.addedCount){submit.dataset.ready='yes';submit.textContent='Импортировать'}
  });
 const editor=$('#modal form'), submit=editor.querySelector('.primary');
 submit.textContent='Проверить файл';
 editor.elements.file.onchange=()=>{delete submit.dataset.ready;submit.textContent='Проверить файл';editor.querySelector('[data-cold-preview]').textContent=''};
}

function partnerTurnPage(next){partnerPage=next;partnerRows(partnerSearchValue)}
function updatePartnerSelection(){
 const button=$('[data-partner-move]');
 if(!button)return;
 const selectAll=$('#partnerSelectAll');
 if(selectAll){
  const boxes=[...$('#partners').querySelectorAll('[data-partner-pick]')];
  const checked=boxes.filter(box=>box.checked).length;
  selectAll.disabled=!boxes.length;
  selectAll.checked=boxes.length>0&&checked===boxes.length;
  selectAll.indeterminate=checked>0&&checked<boxes.length;
 }
 button.disabled=!partnerSelected.size;
 button.textContent='В базу обзвона ('+partnerSelected.size+')';
}
async function movePartnersToCold(){
 if(!partnerSelected.size||!confirm('Перенести выбранные компании в базу обзвона?'))return;
 try{
  const result=await api('/cold/move','POST',{ids:[...partnerSelected]});
  partnerSelected.clear();await loadState();render();
  if(result.skipped.length)showPartnerMoveDetails(result);
  else toast('Перенесено: '+result.moved.length);
 }catch(error){toast(error.message)}
}
