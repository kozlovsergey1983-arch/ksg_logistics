let currentUser=null,csrf='',revision=0,busy=false,usersCache=[];
const roles={owner:'Главный администратор',admin:'Администратор',member:'Сотрудник'};
let staffAccess=null;
const staffSectionsByPage={
 'Обзор':['overview'], 'Грузы и перевозчики':['cargo','leads','calculation'],
 'Сделки':['deals'], 'Контрагенты':['partners','cold'], 'База обзвона':['cold'], 'Перевозчики по направлениям':['partners'], 'Проверка':['verification'],
 'Задачи и звонки':['tasks'], 'Календарь':['calendar'], 'Документы':['documents'],
 'Договоры':['contracts'], 'Мессенджер':['chat'], 'Заметки':['notes'], 'Шаблоны':['templates'],
};
function canOpen(...sections){return !staffAccess||sections.some(section=>staffAccess.sections.includes(section))}
function canAct(action){return !staffAccess||staffAccess.actions.includes(action)&&canOpen(action.split('.')[0])}
function canOpenPage(name){if(name==='Телефония')return ['owner','admin'].includes(currentUser?.role);return name==='Пользователи'?currentUser?.role==='owner':canOpen(...(staffSectionsByPage[name]||[]))}
async function api(path,method='GET',data){
 const res=await fetch('/api'+path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:data===undefined?undefined:JSON.stringify(data)});
 const result=res.status===204?{}:await res.json();
 if(!res.ok){const error=new Error(result.error||'Ошибка запроса');error.status=res.status;if(res.status===401&&path!=='/login')await boot();throw error}return result;
}
function authCard(html){document.body.classList.add('locked');$('#authScreen').innerHTML=`<div class="authcard"><div class="authbrand">КСГ <small>РАБОЧЕЕ МЕСТО КОМАНДЫ</small></div>${html}</div>`;}
function loginScreen(){authCard(`<h1>Вход в рабочее место</h1><p>Введи учётные данные, полученные от администратора.</p><form onsubmit="signIn(this);return false"><label>Логин<input name="login" required autocomplete="username" maxlength="100" autofocus></label><label>Пароль<input name="password" required type="password" autocomplete="current-password" maxlength="256"></label><p id="authError" role="alert"></p><button class="primary">Войти</button></form><p class="authhint">Забыл пароль? Обратись к администратору своей команды.</p>`)}
const workspaceLocationKey = () => 'ksg.workspace-location.' + currentUser.id;
function rememberWorkspaceLocation(){
 if(!currentUser||!page||!canOpenPage(page))return;
 const locationState={page};
 if(page==='Грузы и перевозчики'){
  locationState.tab=viewingLeads?'leads':cargoCalculation?'calculation':kind;
  if(viewingLeads)locationState.leadView=leadView;
 }
 if(page==='Задачи и звонки')locationState.taskView=taskView;
 if(page==='Календарь')locationState.calendarMode=calendarMode;
 if(page==='Шаблоны')locationState.salesGroup=salesGroup;
 try{sessionStorage.setItem(workspaceLocationKey(),JSON.stringify(locationState))}catch{}
}
function restoreWorkspaceLocation(){
 const params=new URLSearchParams(location.search);
 if(params.has('lead')||params.has('deal')){
  page='Обзор';
  return;
 }
 let saved;
 try{saved=JSON.parse(sessionStorage.getItem(workspaceLocationKey()))}catch{}
 if(!saved||(!Object.hasOwn(staffSectionsByPage,saved.page)&&!['Пользователи','Телефония'].includes(saved.page))||!canOpenPage(saved.page)){
  page='Обзор';
  return;
 }
 page=saved.page;
 if(page==='Грузы и перевозчики'){
  viewingLeads=saved.tab==='leads'&&canOpen('leads');
  cargoCalculation=saved.tab==='calculation'&&canOpen('calculation')&&logisticsEnabled();
  kind=saved.tab==='truck'?'truck':'cargo';
  leadView=saved.leadView==='mine'||(saved.leadView==='all'&&canAct('leads.view_all'))?saved.leadView:'queue';
 }
 if(page==='Задачи и звонки')taskView=saved.taskView==='board'?'board':'list';
 if(page==='Календарь')calendarMode=['month','week','day'].includes(saved.calendarMode)?saved.calendarMode:'month';
 if(page==='Шаблоны'&&salesTemplateGroups.some(([key])=>key===saved.salesGroup))salesGroup=saved.salesGroup;
}
async function boot(){try{const r=await api('/session');csrf=r.csrf;currentUser=r.user;staffAccess=r.access??null;workspaceMenuOrder=r.menuOrder??null;document.body.dataset.mobileMember=r.mobileMember?'yes':'';document.body.dataset.aiLogistics=r.aiLogistics?'enabled':'';document.body.dataset.aiWebSearch=r.aiWebSearch?'enabled':'';document.body.dataset.aiPublicTariffs=r.aiPublicTariffs?'enabled':'';document.body.dataset.aiPaidSearch=r.aiPaidSearch?'enabled':'';if(!currentUser)return loginScreen();if(currentUser.must_change)return passwordScreen(true);restoreWorkspaceLocation();if(window.ksgNativePartnerCalls||new URLSearchParams(location.search).has('deal'))await ensureWorkspace();document.body.classList.remove('locked');$('#authScreen').innerHTML='';accountBar();if(page==='Пользователи')usersPage();else render();updateStaffPresence();resumeNativePartnerCall();resumeLeadNotification();resumeDealReminder()}catch(e){authCard(`<h1>Нет соединения</h1><p>${esc(e.message)}</p><button onclick="boot()">Повторить</button>`)}}
async function signIn(f){const b=f.querySelector('button');b.disabled=true;try{const r=await api('/login','POST',values(f));csrf=r.csrf;currentUser=r.user;workspaceMenuOrder=r.menuOrder??null;document.body.dataset.mobileMember=r.mobileMember?'yes':'';await boot()}catch(e){$('#authError').textContent=e.message;b.disabled=false}}
function passwordScreen(required=false){if($('#modal').open)closeModal();authCard(`<h1>${required?'Смени временный пароль':'Смена пароля'}</h1><p>Пароль от 12 символов. После смены войди заново.</p><form onsubmit="changePassword(this);return false"><label>Текущий пароль<input name="old" type="password" autocomplete="current-password" required maxlength="256"></label><label>Новый пароль<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label><label>Повтори новый пароль<input name="confirm" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label><p id="authError" role="alert"></p><button class="primary">Сохранить пароль</button></form><button onclick="signOut()">Выйти</button>${required?'':'<button onclick="boot()">Отмена</button>'}`)}
async function changePassword(f){const v=values(f);if(v.password!==v.confirm){showFieldError(f.elements.confirm,'Пароли не совпадают');f.elements.confirm.focus();return}const b=f.querySelector('button');b.disabled=true;try{await api('/password','POST',v);await boot();toast('Пароль изменён. Войди с новым паролем')}catch(e){$('#authError').textContent=e.message;b.disabled=false}}
function accountBar(){$('#accountBar').innerHTML=`<b>${esc(currentUser.name)}</b> · ${roles[currentUser.role]} <button onclick="passwordScreen()">Пароль</button> <button onclick="signOut()">Выйти</button>`;$('.import').style.display=currentUser.role==='member'?'none':'inline';}
async function signOut(){try{await api('/logout','POST',{});currentUser=null;resetColdSession();resetChat();syncActor='';previousUnread=0;notifiedTasks.clear();documentsCache=[];documentsRevision=0;documentsRequest++;db={items:[],partners:[],deals:[],calls:[],notes:[],templates:[]};selected.clear();page='Обзор';$('#app').innerHTML='';if($('#modal').open)closeModal();await boot()}catch(e){toast(e.message)}}
let workspaceSnapshot = null;
let workspaceActor = null;
let workspaceLoad = null;
let overviewSnapshot = null;
let overviewLoad = null;
function workspaceIsLoaded(){return workspaceActor!==null&&workspaceActor===currentUser}
async function ensureWorkspace(){
 if(workspaceIsLoaded())return;
 const actor=currentUser;
 if(workspaceLoad?.actor===actor)return workspaceLoad.promise;
 const entry={actor,promise:loadState()};
 workspaceLoad=entry;
 try{await entry.promise}finally{if(workspaceLoad===entry)workspaceLoad=null}
}
function overviewData(){return overviewSnapshot?.actor===currentUser?overviewSnapshot.data:null}
async function syncOverview(){
 const actor=currentUser;
 if(overviewLoad?.actor===actor)return overviewLoad.promise;
 const key=overviewData()?.snapshot||'';
 const entry={actor,promise:(async()=>{
  const result=await api('/workspace-overview?snapshot='+encodeURIComponent(key));
  if(actor!==currentUser||result.unchanged)return false;
  overviewSnapshot={actor,data:result};
  if(!workspaceIsLoaded())$('#syncStatus').textContent='Общая база · версия '+result.revision;
  return true;
 })()};
 overviewLoad=entry;
 try{return await entry.promise}finally{if(overviewLoad===entry)overviewLoad=null}
}
let workspacePolling = false;
async function loadState({conditional = false} = {}){
 const actor=currentUser;
 const baseline=revision;
 const snapshot=conditional&&workspaceSnapshot?.actor===actor&&workspaceSnapshot.revision===baseline?workspaceSnapshot.key:'';
 const r=await api('/state?snapshot='+encodeURIComponent(snapshot));
 if(currentUser!==actor||(revision!==baseline&&r.revision<revision))return false;
 if(!r.unchanged){
  db=r.data;
  revision=r.revision;
  workspaceActor=actor;
  workspaceSnapshot={actor,revision,key:r.snapshot||''};
 }
 $('#syncStatus').textContent='Общая база · версия '+revision+' · '+new Date().toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'});
 return !r.unchanged;
}
async function refreshWorkspace(){if(busy)return;try{if(!workspaceIsLoaded()&&page==='Обзор')await syncOverview();else await loadState({conditional:true});if(page==='Пользователи')await usersPage();else render();toast('Данные обновлены')}catch(e){toast(e.message)}}
async function persist(candidate){if(!workspaceIsLoaded()){toast('Дождись загрузки общей базы и повтори изменение');return false}if(busy){toast('Дождись сохранения предыдущего изменения');return false}busy=true;document.body.classList.add('saving');$('#syncStatus').textContent='Сохранение…';try{const r=await api('/state','PUT',{data:candidate,revision});db=r.data||candidate;revision=r.revision;$('#syncStatus').textContent='Сохранено в общей базе · версия '+revision;return true}catch(e){$('#syncStatus').textContent='Не сохранено';if(e.status===409){await loadState();alert('Другой сотрудник уже изменил базу. Твоё изменение НЕ записано. Проверь обновлённые данные, затем повтори изменение. В открытой форме текст сохранён.')}else toast(e.message);return false}finally{busy=false;document.body.classList.remove('saving')}}
async function usersPage(){if(currentUser?.role!=='owner')return;page='Пользователи';render();try{const [r,a]=await Promise.all([api('/users'),api('/audit')]);usersCache=r.users;$('#app').innerHTML=heading('Пользователи и доступ','Все активные сотрудники работают с общей базой. Управление доступом — у администраторов.',addbtn('Добавить пользователя','userForm()'))+`<section class="panel"><div class="tablewrap"><table><thead><tr><th>ИМЯ / ЛОГИН</th><th>РОЛЬ</th><th>СТАТУС</th><th></th></tr></thead><tbody>${r.users.map(u=>`<tr><td><strong>${esc(u.name)}</strong><small>${esc(u.login)}</small></td><td>${roles[u.role]}</td><td><span class="badge ${u.active?'':'gray'}">${u.active?'Активен':'Отключён'}</span>${u.must_change?'<small>Нужна смена пароля</small>':''}</td><td>${u.role!=='owner'&&u.id!==currentUser.id&&(currentUser.role==='owner'||u.role==='member')?`<button onclick="userForm('${u.id}')">Управлять</button>`:'—'}</td></tr>`).join('')}</tbody></table></div></section><section class="panel"><h2>Журнал действий</h2><p>Последние 200 событий: входы, изменения базы и доступа.</p>${a.events.map(e=>`<div class="row"><span>${esc(e.actor)} · ${esc(e.action)} ${esc(e.target)}</span><small>${new Date(e.created*1000).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})}</small></div>`).join('')||'<p>Пока пусто</p>'}</section>`}catch(e){toast(e.message)}}
function userForm(id){const u=usersCache.find(x=>x.id===id);const roleOptions=currentUser.role==='owner'?['member','admin']:['member'];show(`<h2>${u?'Управление пользователем':'Новый пользователь'}</h2><form></form>`);
 // Use an explicit form here, so administrator input never enters an inline handler.
 const f=$('#modal form');f.innerHTML=`<div class="formgrid">${field('name','Имя сотрудника',u?.name||'','text',true)+field('login','Логин (латиница)',u?.login||'','text',true)}
 ${currentUser.role==='owner'?`<label>Роль<select name="role">${roleOptions.map(r=>`<option value="${r}" ${u?.role===r?'selected':''}>${roles[r]}</option>`).join('')}</select></label>`:''}
 ${u?`<label>Доступ<select name="active"><option value="true" ${u.active?'selected':''}>Активен</option><option value="false" ${!u.active?'selected':''}>Отключён</option></select></label>`:''}
 <label>${u?'Новый временный пароль (необязательно)':'Временный пароль'}<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" ${u?'':'required'}></label></div><p>Передай временный пароль сотруднику лично. При первом входе он заменит его. Сохранение изменений завершает текущие сеансы сотрудника.</p><p id="userError" role="alert"></p><div class="actions"><button type="button" onclick="closeModal()">Отмена</button>${u?'<button type="button" id="deleteUser">Удалить пользователя</button>':''}<button class="primary">Сохранить</button></div>`;
 if(u?.role==='member'&&currentUser.role==='owner'){
  const rights=document.createElement('button');
  rights.type='button';
  rights.textContent='Права доступа';
  rights.onclick=()=>staffPermissionsForm(u);
  f.querySelector('.actions').prepend(rights);
 }
 if(u)f.querySelector('#deleteUser').onclick=async()=>{
  if(!confirm(`Удалить пользователя «${u.name}» (${u.login})? Вход будет закрыт. Рабочие записи и история сохранятся.`))return;
  const buttons=f.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
  try{await api('/users/'+u.id,'DELETE');closeModal();await usersPage();toast('Пользователь удалён')}catch(e){$('#userError').textContent=e.message;buttons.forEach(b=>b.disabled=false)}
 };
 f.onsubmit=async event=>{event.preventDefault();const v=values(f);if(u)v.active=v.active==='true';const b=f.querySelector('.primary');b.disabled=true;try{await api('/users'+(u?'/'+u.id:''),u?'PATCH':'POST',v);closeModal();await usersPage();toast('Пользователь сохранён')}catch(e){$('#userError').textContent=e.message;b.disabled=false}};
}
async function staffPermissionsForm(user){
 const endpoint='/users/'+encodeURIComponent(user.id)+'/access';
 try{
  const {access,revision,sections,actions}=await api(endpoint);
  const checkbox=(kind,key,label,checked,section)=>`<label class="access-check">
   <input type="checkbox" name="${kind}" value="${key}" ${checked?'checked':''} data-section="${section}">${esc(label)}
  </label>`;
  show(`<h2>Права доступа · ${esc(user.name)}</h2><form>
   <div class="access-columns">
    <fieldset><legend>Разделы CRM</legend>${Object.entries(sections).map(([key,label])=>
     checkbox('section',key,label,access.sections.includes(key),key)).join('')}</fieldset>
    <fieldset><legend>Дополнительные действия</legend>${Object.entries(sections).map(([section,label])=>{
     const entries=Object.entries(actions).filter(([,entry])=>entry[0]===section);
     return entries.length?`<h3>${esc(label)}</h3>${entries.map(([key,[,title]])=>
      checkbox('action',key,title,access.actions.includes(key),section)).join('')}`:'';
    }).join('')}</fieldset>
   </div><p role="alert" id="staffAccessError"></p>
   <div class="actions"><button type="button" id="staffAccessBack">Назад</button><button class="primary">Сохранить</button></div></form>`);
  const editor=$('#modal form');
  const sectionInputs=[...editor.querySelectorAll('[name=section]')];
  const actionInputs=[...editor.querySelectorAll('[name=action]')];
  const update=()=>{
   const open=sectionInputs.filter(input=>input.checked).map(input=>input.value);
   for(const input of actionInputs){
    input.disabled=!open.includes(input.dataset.section);
    if(input.disabled)input.checked=false;
   }
   const view=actionInputs.find(input=>input.value==='deals.view_all');
   const edit=actionInputs.find(input=>input.value==='deals.edit_all');
   if(!view.checked){edit.checked=false;edit.disabled=true;}
  };
  editor.onchange=update;
  update();
  $('#staffAccessBack').onclick=()=>userForm(user.id);
  editor.onsubmit=async event=>{
   event.preventDefault();
   const button=editor.querySelector('.primary');
   button.disabled=true;
   const data=new FormData(editor);
   try{
    await api(endpoint,'PUT',{revision,sections:data.getAll('section'),actions:data.getAll('action')});
    closeModal();
    toast('Права сотрудника сохранены');
   }catch(error){$('#staffAccessError').textContent=error.message;button.disabled=false}
  };
 }catch(error){toast(error.message)}
}
setInterval(async()=>{
 if(['Обзор','Календарь','Задачи и звонки'].includes(page)||!workspaceIsLoaded()||document.hidden||workspacePolling||!currentUser||currentUser.must_change||busy||partnerWorkBusy||
    $('#modal').open||page==='Пользователи'||['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName))return;
 workspacePolling=true;
 try{
  if(page==='Документы'){await loadDocuments();return}
  if(await loadState({conditional:true})&&!busy&&!$('#modal').open)render();
 }catch{ /* Keep current data; saving will report connection failures. */ }
 finally{workspacePolling=false}
},30000);
document.addEventListener('DOMContentLoaded',boot,{once:true});


function excelImportForm(){
 show(`<h2>Импорт контрагентов из Excel</h2><p>Файл .xlsx до 5 МБ. Первая строка — заголовки, обязательный столбец «Компания» или «Название». Существующие записи сохраняются. Совпадения по ИНН, а без ИНН — по названию, пропускаются.</p><form id="excelForm"><label>Excel-файл<input name="file" type="file" accept=".xlsx" required></label><label><input type="checkbox" name="checkAddresses"> Проверить адреса через DaData перед импортом</label><p id="excelError" role="alert"></p><div id="excelPreview"></div><div class="actions"><button type="button" onclick="closeModal()">Закрыть</button><button class="primary" id="excelSubmit">Проверить файл</button></div></form>`);
 const f=$('#excelForm');let checked=null,checkedFile=null;
 const button=f.querySelector('#excelSubmit'), preview=f.querySelector('#excelPreview'), errorBox=f.querySelector('#excelError');
 const checkAddresses=f.elements.checkAddresses;
 f.file.onchange=checkAddresses.onchange=()=>{
  checked=null;checkedFile=null;preview.replaceChildren();button.textContent='Проверить файл';button.disabled=false;
 };
 f.onsubmit=async event=>{
  event.preventDefault();if(busy)return toast('Дождись завершения сохранения');
  const file=f.file.files[0];if(!file)return;
  if(file.size>5*1024*1024){showFieldError(f.file,'Файл должен быть не больше 5 МБ');f.file.focus();return}
  const commit=checked!==null&&checkedFile===file;
  const body=new FormData();body.append('file',file);body.append('mode',commit?'commit':'preview');if(commit){
   body.append('revision',checked.revision);
   if(checked.addresses)body.append('addresses',JSON.stringify(checked.addresses));
  }
  busy=true;button.disabled=true;f.file.disabled=true;checkAddresses.disabled=true;errorBox.textContent='';
  try{
   const response=await fetch('/api/import/excel',{method:'POST',credentials:'same-origin',headers:{'X-CSRF-Token':csrf},body});
   const r=await response.json();if(!response.ok)throw Error(r.error||'Ошибка импорта');
   if(commit){closeModal();await loadState();page='Контрагенты';render();toast(`Добавлено: ${r.added}. Пропущено: ${r.skipped}`)}
   else{
    const lookup=checkAddresses.checked?await checkExcelAddresses(f,r.addressRows,preview):null;
    if(!f.isConnected||!f.closest('dialog')?.open)return;
    checked=r;checkedFile=file;
    if(lookup)checked.addresses=lookup.addresses;
    preview.innerHTML=`<p>Всего: ${r.total}. Будет добавлено: ${r.added}. Совпадений: ${r.skipped}.</p>
     <p>Первые ${r.preview.length} новых компаний:</p>${r.preview.map(p=>`<p><b>${esc(p.name)}</b> · ${esc(p.inn)} · ${esc(p.phone)}</p>`).join('')}
     <p>Дополнительные сведения из всех столбцов сохранятся в истории компании.</p>`;
    if(lookup){
     const unresolved=r.addressRows.flatMap(row=>[row.address,row.warehouseAddress]
      .filter(address=>address&&!Object.hasOwn(lookup.addresses,address)).map(address=>row.name+' — '+address));
     preview.insertAdjacentHTML('beforeend',`<p>Однозначных адресов: ${Object.keys(lookup.addresses).length}. Требуют уточнения: ${unresolved.length}. ${esc(lookup.message)}</p>`+
      (unresolved.length?`<details><summary>Посмотреть адреса для уточнения</summary><ul>${unresolved.map(address=>`<li>${esc(address)}</li>`).join('')}</ul></details><p>Эти адреса будут импортированы как в Excel.</p>`:''));
    }
    button.textContent=r.added?'Добавить в общую базу':'Новых компаний нет';
   }
  }catch(error){checked=null;checkedFile=null;errorBox.textContent=error.message;button.textContent='Проверить файл'}
  finally{busy=false;f.file.disabled=false;checkAddresses.disabled=false;button.disabled=checked!==null&&!checked.added}

 };
}


async function checkExcelAddresses(form,rows,preview){
 const addresses=Object.create(null);
 const unique=[...new Set(rows.flatMap(row=>[row.address,row.warehouseAddress]).filter(Boolean))];
 const comparable=text=>text.toLocaleLowerCase('ru-RU').replaceAll('ё','е')
  .replace(/(?:^|[ ,])(?:г|ул|д)\.?(?=[ ,])/g,' ').replace(/[.,\s]+/g,' ').trim();
 let message='';
 for(const [index,address] of unique.entries()){
  if(!form.isConnected||!form.closest('dialog')?.open)break;
  if(address.length<3||address.length>500)continue;
  preview.textContent=`Проверяем адреса в DaData: ${index+1} из ${unique.length}…`;
  try{
   const {suggestions}=await api('/address-lookup','POST',{query:address});
   const source=comparable(address);
   const matches=suggestions.filter(option=>{
    const label=comparable(option.label.replace(/^\d{6},\s*/,''));
    return option.house&&(label===source||label.endsWith(' '+source));
   });
   if(matches.length===1)addresses[address]={label:matches[0].label,city:matches[0].city};
  }catch(error){
   message=error.message;
   if([401,403,502,503].includes(error.status))break;
  }
  if(index<unique.length-1)await new Promise(resolve=>setTimeout(resolve,1050));
 }
 return {addresses,message};
}
