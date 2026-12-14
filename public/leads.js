const leadBrowserHistory=window.history;
let viewingLeads=false;
let leadView='queue';
const leadDate=time=>new Date(time*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});

let leadCountRequest=0;
function showLeadCount(count){
 const badge=document.querySelector('#leadTabCount');
 if(!badge)return;
 badge.textContent=count;
 badge.hidden=!count;
 badge.setAttribute('aria-label', 'Без ответственного: '+count);
}
async function refreshLeadCount(){
 if(!currentUser||currentUser.must_change||!$('#leadTabCount')||document.hidden)return;
 const request=++leadCountRequest;
 const actor=currentUser.id;
 try{
  const {counts}=await api('/leads/counts');
  if(request===leadCountRequest&&currentUser?.id===actor)showLeadCount(counts.queue);
 }catch{}
}
document.addEventListener('visibilitychange',refreshLeadCount);
setInterval(refreshLeadCount,15000);

async function resumeLeadNotification(){
 const url=new URL(location.href);
 const id=url.searchParams.get('lead');
 if(!id||!currentUser||currentUser.must_change||!canOpen('leads'))return;
 url.searchParams.delete('lead');
 leadBrowserHistory.replaceState(null,'',url);
 openLeadQueue('queue');
 try{
  const {lead,responsible,assigned}=await api('/leads/'+encodeURIComponent(id));
  if(assigned)return toast('Заявка уже в работе'+(responsible?' · '+responsible:''));
  openLeadQueue(lead.assignee===currentUser.id?'mine':lead.assignee?'all':'queue');
  await openLeadCard(lead);
 }catch(error){toast(error.message)}
}

function openLeadQueue(view='queue'){
 if(!canOpen('leads'))return;
 leadView=view;
 page='Грузы и перевозчики';
 viewingLeads=true;
 render();
}

const presenceDate=new Intl.DateTimeFormat('ru-RU',{
 timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'
});
let presencePingPending=false, presenceListPending=false;
async function updateStaffPresence(){
 if(!currentUser||currentUser.must_change||document.hidden)return;
 if(!presencePingPending){
  presencePingPending=true;
  api('/presence','POST',{}).catch(()=>{}).finally(()=>{presencePingPending=false});
 }
 await loadStaffPresence();
}
async function loadStaffPresence(){
 const list=$('#staffPresence');
 if(!list||presenceListPending||document.hidden)return;
 presenceListPending=true;
 const actor=currentUser?.id;
 try{
  const {staff}=await api('/overview/presence');
  if(currentUser?.id!==actor||!list.isConnected)return;
  $('#staffOnlineCount').textContent=staff.filter(person=>person.online).length;
  list.innerHTML=staff.length?staff.map(person=>`<li>
   <div><strong>${esc(person.name)}</strong><small>${person.lastSeen==null?'Пока нет данных':
    'Последний раз · '+presenceDate.format(person.lastSeen*1000)+' МСК'}</small></div>
   <span class="staff-presence-state ${person.online?'is-online':''}">${person.online?'В сети':'Не в сети'}</span>
  </li>`).join(''):'<li>Активных сотрудников пока нет.</li>';
 }catch(error){
  if(list.isConnected)list.innerHTML='<li>Не удалось обновить статусы.</li>';
 }finally{
  presenceListPending=false;
  if(!list.isConnected&&$('#staffPresence'))loadStaffPresence();
 }
}
document.addEventListener('visibilitychange',updateStaffPresence);
setInterval(updateStaffPresence,30000);

function overview(root){
 const summary=workspaceIsLoaded()?null:overviewData();
 const loading=!workspaceIsLoaded()&&!summary;
 const due=summary?.due|| (workspaceIsLoaded()?db.calls.filter(c=>taskActive(c)&&c.date&&c.date<=today()&&callInQueue(c)):[]);
 const taskCount=summary?.taskCount??due.filter(c=>c.date===today()).length;
 root.innerHTML=heading('Обзор','Заявки и задачи на сегодня')+`<div class="stats">
  ${canOpen('leads')?`<button class="stat overview-link overview-queue" onclick="openLeadQueue('queue')"><small>Без ответственного</small><strong id="leadQueueCount">…</strong></button>
  <button class="stat overview-link overview-mine" onclick="openLeadQueue('mine')"><small>Мои заявки в работе</small><strong id="leadMineCount">…</strong></button>`:''}
  <button class="stat overview-link overview-tasks" onclick="go('Задачи и звонки')"><small>Задачи на сегодня</small><strong>${loading?'…':taskCount}</strong></button>
  ${canOpen('deals')?`<button class="stat overview-link overview-idle" onclick="openIdleDeals()"><small>Сделки без движения</small><strong id="idleDealCount">${idleDealActor===currentUser.id?idleDealIds.size:'…'}</strong></button>`:''}
  ${currentUser.role!=='member'?`<section class="stat staff-presence" aria-labelledby="staffPresenceTitle">
   <div class="staff-presence-heading"><h2 id="staffPresenceTitle">Сотрудники онлайн</h2><span class="badge" id="staffOnlineCount" aria-label="Количество сотрудников в сети">…</span></div>
   <ul id="staffPresence" tabindex="0" aria-label="Статусы сотрудников"><li>Загрузка…</li></ul>
  </section>`:''}
  </div><section class="panel"><div class="sectionhead"><h2>Ближайшие дела</h2><button onclick="go('Календарь')">Календарь →</button></div>
  ${due.sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time)).slice(0,5).map(c=>`<div class="row"><div><strong>${esc(c.name)}</strong>
   <small>${esc(c.date)} · ${esc(c.time)}${c.date<today()?' · Просрочена':''}</small></div>
   <button onclick="go('Задачи и звонки')">К задачам</button></div>`).join('')||(loading?'<p id="overviewTaskLoading">Загружаем задачи…</p>':'<p>На сегодня дел нет.</p>')}</section>`;
 if(loading){
  const status=$('#overviewTaskLoading');
  syncOverview().then(()=>{if(status.isConnected&&overviewData())render()}).catch(error=>{
   if(status.isConnected)status.textContent=error.message;
  });
 }
 loadStaffPresence();
 refreshDealReminders();
 const pending=$('#leadQueueCount'), mine=$('#leadMineCount');
 if(!pending)return;
 api('/leads/counts').then(({counts})=>{
  pending.textContent=counts.queue;
  mine.textContent=counts.mine;
 }).catch(()=>{pending.textContent=mine.textContent='—'});
}

async function renderLeadQueue(root){
 root.innerHTML=heading('Грузы и перевозчики','Входящие заявки с сайта')+
  `<section class="panel">${cargoTabs(true)}<div class="sectionhead"><h2>Входящие заявки</h2>
  <div><button id="leadPushSettings" hidden>Уведомления</button>
  <button onclick="render()">Обновить</button></div></div><div id="leadQueue">Загрузка…</div></section>`;
 const queue=$('#leadQueue');
 const admin=canAct('leads.view_all');
 if(currentUser.role==='member')prepareLeadPushSettings($('#leadPushSettings'));
 try{
  const {leads,counts}=await api('/leads?view='+leadView);
  if(!queue.isConnected)return;
  leadCountRequest++;
  showLeadCount(counts.queue);
  queue.innerHTML=`<div class="chips">
   ${[['queue','Без ответственного · '+counts.queue],['mine','Мои заявки · '+counts.mine],...(admin?[['all','Все заявки']]:[])].map(([key,title])=>
    `<button aria-pressed="${key===leadView}" class="${key===leadView?'active':''}" onclick="openLeadQueue('${key}')">${title}</button>`).join('')}</div>
   ${leads.map((lead,index)=>`<div class="row lead-row"><div><strong>${esc(leadRoute(lead))}</strong>
    <small>${esc(lead.cargo||'Груз не указан')} · ${leadDate(lead.created)} МСК</small>
    <span class="badge lead-state ${lead.assignee?'lead-assigned':'lead-unassigned'}">${lead.dealId?'Перенесена в сделку':esc(lead.responsible||'Без ответственного')}</span></div>
    <button data-lead="${index}">Открыть →</button></div>`).join('')||'<p>В этом списке пока нет заявок.</p>'}`;
  for(const button of queue.querySelectorAll('[data-lead]')){
   button.onclick=()=>openLeadCard(leads[Number(button.dataset.lead)]);
  }
 }catch(error){if(queue.isConnected)queue.textContent=error.message}
}

async function prepareLeadPushSettings(button){
 try{
  let {enabled}=await api('/leads/notifications');
  if(!button.isConnected)return;
  const update=()=>{
   button.textContent=enabled?'Новые заявки · уведомления вкл.':'Новые заявки · уведомления выкл.';
   button.setAttribute('aria-pressed',String(enabled));
  };
  update();
  button.hidden=false;
  button.onclick=async()=>{
   button.disabled=true;
   try{
    ({enabled}=await api('/leads/notifications','PUT',{enabled:!enabled}));
    update();
    if(enabled&&typeof window.enableNotifications==='function')window.enableNotifications();
   }catch(error){toast(error.message)}
   finally{button.disabled=false}
  };
 }catch{}
}

function leadRoute(lead){return [lead.from,lead.to].filter(Boolean).join(' → ')||'Маршрут не указан'}

async function openLeadCard(lead){
 const admin=canAct('leads.assign');
 let people=[];
 if(admin&&!lead.dealId){
  try{people=(await api('/task-assignees')).users}
  catch(error){return toast(error.message)}
 }
 show(`<h2>${esc(leadRoute(lead))}</h2><p>Заявка с сайта · ${leadDate(lead.created)} МСК</p>
  <p>${esc(lead.cargo||'Груз не указан')}</p>
  ${lead.name?`<p>${esc(lead.name)} · ${esc(lead.phone)} ${esc(lead.email)}</p>`:'<p>Контакты откроются после взятия заявки в работу.</p>'}
  <p>Ответственный: ${esc(lead.responsible||'не назначен')}</p>
  ${admin&&!lead.dealId?`<label>Назначить сотрудника<select id="leadAssignee">${options([['','Вернуть в очередь'],...people.map(u=>[u.id,u.name])],lead.assignee||'')}</select></label>`:''}
  <div class="actions">
  ${!lead.assignee&&!lead.dealId?'<button data-lead-action="claim" class="primary">Взять в работу</button>':''}
  ${admin&&!lead.dealId?'<button data-lead-action="assign">Назначить</button>':''}
  ${lead.assignee&&!lead.dealId&&canOpen('deals')&&(currentUser.role!=='member'||lead.assignee===currentUser.id)?'<button data-lead-action="convert">Создать сделку</button>':''}
  <button onclick="closeModal()">Закрыть</button></div>`);
 const modal=$('#modal');
 for(const button of modal.querySelectorAll('[data-lead-action]')){
  button.onclick=async()=>{
   const action=button.dataset.leadAction;
   if(action==='convert'&&!confirm('Создать сделку из этой заявки?'))return;
   const buttons=[...modal.querySelectorAll('button')];
   buttons.forEach(b=>b.disabled=true);
   try{
    await api('/leads/'+lead.id,'PATCH',{action,version:lead.version,assignee:$('#leadAssignee')?.value||null});
    closeModal();
    if(action==='convert'){await loadState();go('Сделки')}
    else if(action==='claim')openLeadQueue('mine');
    else render();
   }catch(error){
    toast(error.message);
    if(error.status===409){closeModal();render()}
    else buttons.forEach(b=>b.disabled=false);
   }
  };
 }
}
