const carrierBodies=['Тент','Изотерм','Рефрижератор'];
const carrierFleet=[['','Не указан'],['own','Собственный'],['hired','Привлечённый'],['mixed','Смешанный']];
const carrierReliability=[['','Не указана'],['new','Новый'],['verified','Проверенный'],['attention','Требует внимания']];
const carrierRateKinds=[['preliminary','Предварительная'],['confirmed','Подтверждённая']];
const carrierCallResults=[['reached','Поговорили'],['no_answer','Не дозвонились'],
 ['callback','Перезвонить'],['declined','Отказ']];
const carrierStages=[['candidate','Кандидат'],['contact_confirmed','Контакт подтверждён'],
 ['documents_checked','Документы проверены'],['proven','Проверен практикой']];
const carrierVat=[['unknown','Не указан'],['included','С НДС'],['excluded','Без НДС']];
let carrierFilters={origin:'',destination:'',q:'',body:'',available:'',rateKind:'',due:'',capacity:'',compareVat:'',comparePayment:'',compareDays:''};
let carrierPage=1, carrierRequest=0, carrierActor='', carrierTab='directory', carrierDetail='';
const carrierTabs=[['directory','База перевозчиков'],['directions','По направлениям'],['rates','История ставок'],['review','Актуализация']];

function carrierQuote(quote){
 if(!quote)return '—';
 const vat=Object.fromEntries(carrierVat)[quote.vat];
 const terms=[vat,quote.payment,quote.paymentDays!==null?quote.paymentDays+' дн. отсрочки':''].filter(Boolean);
 return `<strong>${money(quote.amount)}</strong><small>${esc(terms.join(' · '))}</small>`;
}
function renderCarrierRoutes(root){
 if(carrierActor!==currentUser.id){
  carrierActor=currentUser.id;carrierPage=1;carrierTab='directory';carrierDetail='';
  carrierFilters={origin:'',destination:'',q:'',body:'',available:'',rateKind:'',due:'',capacity:'',compareVat:'',comparePayment:'',compareDays:''};
 }
 root.innerHTML=heading('База перевозчиков','Подбор транспорта, доступность и история ставок',
  canAct('partners.carriers_edit')?addbtn('Добавить направление','editCarrierRoute()'):'')+
  partnerTabs('carriers')+`<div class="carrier-dashboard">
    <div class="chips carrier-tabs" role="group" aria-label="Раздел базы перевозчиков">
     ${carrierTabs.map(([key,label])=>`<button type="button" data-carrier-tab="${key}" aria-pressed="${carrierTab===key}">${label}</button>`).join('')}
    </div>
    <section class="panel carrier-filter-panel">
    <div class="chips" id="carrierTargets" aria-label="Стартовые направления" ${carrierTab==='directions'?'':'hidden'}></div>
    <form class="formgrid" id="carrierFilters">
     ${field('origin','Откуда',carrierFilters.origin)}${field('destination','Куда',carrierFilters.destination)}
     ${field('q','Компания, ИНН, контакт или телефон',carrierFilters.q)}
     <label>Кузов<select name="body">${options([['','Любой кузов'],...carrierBodies.map(x=>[x,x])],carrierFilters.body)}</select></label>
     ${field('capacity','Минимальный тоннаж',carrierFilters.capacity)}
     ${field('available','Свободные машины на дату',carrierFilters.available,'date')}
     <label>Сравнить по ставке<select name="rateKind">${options([['','Все ставки'],...carrierRateKinds],carrierFilters.rateKind)}</select></label>
     <label>НДС для анализа<select name="compareVat">${options([['','Выбрать'],...carrierVat.slice(1)],carrierFilters.compareVat)}</select></label>
     ${field('comparePayment','Условия оплаты для анализа',carrierFilters.comparePayment)}
     ${field('compareDays','Отсрочка в днях для анализа',carrierFilters.compareDays,'number')}
     <label class="partner-select-page"><input type="checkbox" name="due" value="1" ${carrierFilters.due?'checked':''}>Пора актуализировать</label>
     <div class="actions"><button type="button" id="reverseCarrierRoute">Развернуть маршрут</button>
     <button class="primary">Применить фильтры</button>
     ${logisticsEnabled()?'<button type="button" id="carrierTripCalculation">Открыть расчёт рейса</button>':''}</div>
    </form>
    </section>
    <div class="carrier-overview" id="carrierOverview"></div>
    <section class="panel carrier-results-panel"><div id="carrierResults" aria-live="polite"></div></section>
    <div class="carrier-detail-grid" id="carrierDetail" aria-live="polite" hidden></div>
  </div>`;
 for(const button of root.querySelectorAll('[data-carrier-tab]'))button.onclick=()=>{
  carrierTab=button.dataset.carrierTab;
  carrierFilters.due=carrierTab==='review'?'1':'';
  carrierPage=1;
  renderCarrierRoutes(root);
 };
 const form=$('#carrierFilters');
 form.onsubmit=event=>{
  event.preventDefault();
  carrierFilters={...values(form),due:form.elements.due.checked?'1':''};carrierPage=1;
  loadCarrierRoutes();
 };
 $('#reverseCarrierRoute').onclick=()=>{
  const origin=form.elements.origin, destination=form.elements.destination;
  [origin.value,destination.value]=[destination.value,origin.value];form.requestSubmit();
 };
 const calculation=$('#carrierTripCalculation');
 if(calculation)calculation.onclick=()=>{
  const filters=values(form);
  go('Грузы и перевозчики');
  setCargoTab('calculation');
  const trip=$('#logisticsForm');
  if(!trip)return;
  for(const [name,value] of Object.entries({
   from:filters.origin,to:filters.destination,weight:filters.capacity,body:filters.body,loadingDate:filters.available
  })){
   if(value)trip.elements[name].value=value;
  }
 };
 loadCarrierRoutes();
}
function carrierTurnPage(pageNumber){carrierPage=pageNumber;loadCarrierRoutes()}
async function loadCarrierRoutes(){
 const panel=$('#carrierResults');
 if(!panel)return;
 const seq=++carrierRequest;
 const actor=currentUser;
 panel.textContent='Загрузка…';
 try{
  const {routes,total,page:returnedPage,targets,analytics}=await api('/carrier-routes?'+new URLSearchParams({...carrierFilters,page:carrierPage}));
  if(seq!==carrierRequest||!panel.isConnected||actor!==currentUser)return;
  carrierPage=returnedPage;
  const visibleCarriers=new Set(routes.map(route=>route.partnerId)).size;
  const date=carrierFilters.available||today();
  const free=routes.filter(route=>route.availableFrom && route.availableFrom<=date && date<=route.availableUntil)
   .reduce((sum,route)=>sum+(route.freeVehicles||0),0);
  const chosen=carrierFilters.origin&&carrierFilters.destination&&
   new Set(routes.map(route=>route.origin+' → '+route.destination)).size<=1;
  const metrics=[['Направлений по фильтру',total],['Перевозчиков на странице',visibleCarriers],
   ['Свободных машин на странице',chosen?free:'—'],['На актуализацию на странице',routes.filter(route=>route.needsReview).length]];
  $('#carrierOverview').innerHTML=metrics.map(([label,value])=>
   `<article class="panel carrier-metric"><small>${label}</small><strong>${value}</strong></article>`).join('');

  if(analytics){
   const values=[['Средняя ставка',money(analytics.average)],['Диапазон ставок',money(analytics.minimum)+' — '+money(analytics.maximum)],
    ['Предложения собственной базы за 30 дней',analytics.count]];
   $('#carrierOverview').insertAdjacentHTML('beforeend',values.map(([label,value])=>
    `<article class="panel carrier-metric"><small>${label}</small><strong>${esc(value)}</strong></article>`).join(''));
  }else if(carrierFilters.compareVat){
   $('#carrierOverview').insertAdjacentHTML('beforeend','<p class="muted">Для анализа выберите одно направление, кузов, тоннаж, тип ставки и условия оплаты. Учитываются сопоставимые ставки за последние 30 дней.</p>');
  }

  const targetPanel=$('#carrierTargets');
  targetPanel.innerHTML=targets.map((target,index)=>`<button type="button" data-carrier-target="${index}">
   ${esc(target.origin)} → ${esc(target.destination)} <span class="badge">${target.verified}/${target.target}</span></button>`).join('');
  for(const button of targetPanel.querySelectorAll('button')){
   button.onclick=()=>{
    const target=targets[Number(button.dataset.carrierTarget)];
    const form=$('#carrierFilters');
    form.elements.origin.value=target.origin;form.elements.destination.value=target.destination;form.requestSubmit();
   };
  }
  panel.innerHTML=routes.length?`<div class="tablewrap"><table class="carrier-table">
   <thead><tr><th scope="col">Перевозчик</th><th scope="col">Маршрут и транспорт</th><th scope="col">Доступность</th>
   <th scope="col">Предварительная</th><th scope="col">Подтверждённая</th><th scope="col">Актуализация</th><th scope="col">Действия</th></tr></thead>
   <tbody>${routes.map(route=>`<tr>
    <td><strong>${esc(route.company.name)}</strong>${route.company.inn?`<small>ИНН ${esc(route.company.inn)}</small>`:''}
     <small>${[route.company.contact,route.company.phone].filter(Boolean).map(esc).join(' · ')}</small></td>
    <td><strong>${esc(route.origin)} → ${esc(route.destination)}</strong>
     <small>${esc(route.body)}${route.capacity?' · '+esc(route.capacity)+' т':''}</small>
     <small>${esc(Object.fromEntries(carrierReliability)[route.reliability])}</small></td>
    <td>${route.availableFrom?`<small>${esc(route.availableFrom)} — ${esc(route.availableUntil)}</small>`:''}
     ${route.freeVehicles===null?'—':route.freeVehicles+' свободно'}</td>
    <td>${carrierQuote(route.rates.preliminary)}</td><td>${carrierQuote(route.rates.confirmed)}</td>
    <td>${route.checkedOn?esc(route.checkedOn):'—'}
     ${route.needsReview?'<small class="badge amber">Пора актуализировать</small>':
       route.reviewOn?`<small>Напомнить ${esc(route.reviewOn)}</small>`:''}</td>
    <td><div class="actions"><button onclick="showCarrierRoute('${esc(route.id)}')">Направление</button>
     <button onclick="openCarrierPartner('${esc(route.partnerId)}')">Карточка</button></div></td>
   </tr>`).join('')}</tbody></table></div>${companyPager(carrierPage,total,'carrierTurnPage')}`:
   '<p class="help">По этим фильтрам направлений пока нет.</p>';
  const detail=routes.find(route=>route.id===carrierDetail)||routes[0];
  if(detail){showCarrierRoute(detail.id)}
  else{$('#carrierDetail').hidden=true}
 }catch(error){if(panel.isConnected&&seq===carrierRequest)panel.textContent=error.message}
}
async function openCarrierPartner(id){
 const actor=currentUser;
 try{
  await loadState();
  if(actor!==currentUser)return;
  if(db.partners.some(p=>p.id===id))partnerForm(id);
  else toast('Карточка перевозчика недоступна');
 }catch(error){toast(error.message)}
}
function carrierRateChart(canvas,history,kind){
 const points=history.filter(quote=>quote.kind===kind).slice(0,16).reverse();
 const chart=canvas.getContext('2d');
 const width=canvas.width,height=canvas.height;
 chart.clearRect(0,0,width,height);
 if(!points.length){canvas.hidden=true;return;}
 canvas.hidden=false;
 const amounts=points.map(point=>Number(point.amount));
 const min=Math.min(...amounts),max=Math.max(...amounts),range=max-min||1;
 const coords=amounts.map((amount,index)=>[
  amounts.length===1?width/2:94+index*(width-112)/(amounts.length-1),
  max===min?height/2:20+(max-amount)*(height-52)/range
 ]);
 chart.font='12px sans-serif';
 chart.fillStyle='#465768';chart.fillText(money(max),8,24);
 if(min!==max)chart.fillText(money(min),8,height-31);
 chart.strokeStyle='#08736f';chart.lineWidth=2;
 chart.beginPath();
 coords.forEach(([x,y],index)=>index?chart.lineTo(x,y):chart.moveTo(x,y));
 chart.stroke();
 chart.fillStyle='#08736f';
 for(const [x,y] of coords){chart.beginPath();chart.arc(x,y,3.5,0,Math.PI*2);chart.fill();}
 chart.fillStyle='#465768';
 const formatter=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit'});
 chart.fillText(formatter.format(new Date(points[0].created)),coords[0][0]-15,height-8);
 if(points.length>1)chart.fillText(formatter.format(new Date(points.at(-1).created)),width-42,height-8);
}
async function showCarrierRoute(id){
 const panel=$('#carrierDetail'),actor=currentUser;
 if(!panel)return;
 carrierDetail=id;panel.hidden=false;panel.textContent='Загрузка направления…';
 try{
  const {route,history,calls,stage}=await api('/carrier-routes/'+encodeURIComponent(id));
  if(!panel.isConnected||actor!==currentUser||carrierDetail!==id)return;
  panel.innerHTML=`<section class="panel">
   <h2>История ставок</h2><p>${esc(route.origin)} → ${esc(route.destination)}</p>
   <label>Тип ставки<select data-carrier-series>${options(carrierRateKinds,history.some(r=>r.kind==='confirmed')?'confirmed':'preliminary')}</select></label>
   <canvas width="640" height="180" aria-hidden="true"></canvas>
   ${history.length?`<details><summary>Записи истории (${history.length})</summary>
    ${history.map(quote=>`<div class="row"><div>${carrierQuote(quote)}</div><div>
    ${esc(Object.fromEntries(carrierRateKinds)[quote.kind])}
    <small>${esc(new Date(quote.created).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}))} · ${esc(quote.actor)}</small></div></div>`).join('')}</details>`:
    '<p class="help">Ставки пока не добавлены.</p>'}
   </section>
   <section class="panel"><h2>Карточка перевозчика</h2><h3>${esc(route.company.name)}</h3>
   <span class="badge">${esc(Object.fromEntries(carrierStages)[stage])}</span>
   <p>ИНН ${esc(route.company.inn)||'—'}</p>
   <p>${[route.company.contact,route.company.phone].filter(Boolean).map(esc).join(' · ')}</p>
   <p>${[Object.fromEntries(carrierFleet)[route.fleet],route.body,route.capacity?route.capacity+' т':'',
     route.vehicles===null?'':route.vehicles+' машин'].filter(Boolean).map(esc).join(' · ')}</p>
   ${route.cooperation?`<p class="carrier-notes">${esc(route.cooperation)}</p>`:''}
   ${route.checkedOn?`<small>Актуально на ${esc(route.checkedOn)}</small>`:''}
   <div class="actions"><button onclick="openCarrierPartner('${esc(route.partnerId)}')">Карточка перевозчика</button>
    ${canAct('partners.carriers_call')?'<button type="button" data-carrier-record-call>Записать звонок</button>':''}
    ${canOpen('templates')?'<button type="button" data-carrier-checklist>Чек-лист звонка</button>':''}
    ${canAct('partners.carriers_edit')?`<button onclick="editCarrierRoute('${esc(id)}')">Изменить направление или добавить ставку</button>`:''}</div>
   <details><summary>История звонков (${calls.length})</summary>
   ${calls.map(call=>`<div class="row"><div><strong>${esc(Object.fromEntries(carrierCallResults)[call.result])}</strong>
   <small>${esc(new Date(call.created).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}))} · ${esc(call.actor)}</small>
   ${[call.source,call.frequency,call.leadTime,call.notes].filter(Boolean).map(value=>`<p>${esc(value)}</p>`).join('')}
   ${call.nextOn?`<p>Следующий контакт ${esc(call.nextOn)} · ${esc(call.nextTime)} МСК</p>`:''}</div></div>`).join('')}
   </details></section>`;
   const recordButton=panel.querySelector('[data-carrier-record-call]');
   const checklistButton=panel.querySelector('[data-carrier-checklist]');
   if(recordButton)recordButton.onclick=()=>recordCarrierCall(route);
   if(checklistButton)checklistButton.onclick=showCarrierChecklist;
   const chart=panel.querySelector('canvas'), kind=panel.querySelector('[data-carrier-series]');
   kind.onchange=()=>carrierRateChart(chart,history,kind.value);
   kind.onchange();
 }catch(error){if(panel.isConnected&&carrierDetail===id)panel.textContent=error.message}
}
async function showCarrierChecklist(){
 try{
  const {templates}=await api('/templates');
  const template=templates.find(item=>item.id==='ksg-carrier-call-checklist');
  if(!template)return toast('Чек-лист не найден в шаблонах');
  show(`<h2>${esc(template.name)}</h2><p class="carrier-notes">${esc(template.text)}</p>
   <button type="button" onclick="closeModal()">Закрыть</button>`);
 }catch(error){toast(error.message)}
}

function recordCarrierCall(route){
 const id=uid().replaceAll('-','');
 const canSchedule=canOpen('tasks');
 const results=carrierCallResults.filter(([value])=>value!=='callback'||canSchedule);
 coldForm('Результат звонка перевозчику',
  `<p class="cold-wide">${esc(route.company.name)} · ${esc(route.origin)} → ${esc(route.destination)}</p>
   <label>Итог звонка <select name="result" required>${options([['','Выбери итог'],...results],'')}</select></label>
   ${canSchedule?`<label>Дата следующего контакта
     <input type="date" name="nextOn" min="${today()}"></label>
     <label data-carrier-call-time hidden>Время (Москва)<input type="time" name="nextTime" value="10:00" disabled></label>`:''}
   <label class="cold-wide">Комментарий<textarea name="notes" maxlength="4000"></textarea></label>
   <details class="cold-wide"><summary>Сведения о перевозчике</summary><div class="formgrid">
   <label>Статус перевозчика<select name="stage">${options([['','Оставить текущий'],...carrierStages],'')}</select></label>
   ${field('source','Источник контакта')}${field('frequency','Частота рейсов')}
   ${field('leadTime','За сколько согласовывать загрузку')}</div></details>`,async editor=>{
   if(!coldFieldCheck(editor,'result','Выбери итог звонка'))return;
   const payload=values(editor);
   if(payload.result==='callback'&&!coldFieldCheck(editor,'nextOn','Укажи дату следующего контакта'))return;
   if(payload.nextOn && payload.nextOn<today()){
    showFieldError(editor.elements.nextOn,'Укажи дату не раньше сегодняшнего дня');
    editor.elements.nextOn.focus();
    return;
   }
   await api('/carrier-routes/'+encodeURIComponent(route.id)+'/calls','POST',{...payload,id});
   closeModal();
   await showCarrierRoute(route.id);
   toast(payload.nextOn?'Звонок записан. Задача на повторный звонок создана':'Звонок записан');
  });
 if(canSchedule){
  const editor=$('#modal form'), date=editor.elements.nextOn, time=editor.elements.nextTime;
  const update=()=>{
   date.required=editor.elements.result.value==='callback';
   time.disabled=!date.value;
   editor.querySelector('[data-carrier-call-time]').hidden=time.disabled;
  };
  editor.addEventListener('change',update);
 }
}

function bindCarrierInn(editor) {
 const input=editor.elements.carrierInn, select=editor.elements.partnerId;
 const check=editor.querySelector('[data-carrier-inn-check]');
 const status=editor.querySelector('[data-carrier-inn-status]');
 const optionsBefore=[...select.options];
 let timer, sequence=0;
 const readInn=()=>input.value.replace(/\s/g,'');
 const reset=()=>{
  delete editor.dataset.companyToken;
  select.replaceChildren(...optionsBefore);
  select.value='';
  select.disabled=false;
 };
 const lookup=async()=>{
  clearTimeout(timer);
  const inn=readInn();
  if(!validInn(inn)){
   showFieldError(input,'Введи корректный ИНН из 10 или 12 цифр');
   input.focus();
   return;
  }
  const requestId=++sequence;
  check.disabled=true;
  status.textContent='Проверяем ИНН в DaData…';
  try{
   const {company,partnerId,token}=await api('/carrier-routes/lookup','POST',{inn});
   if(!editor.isConnected||requestId!==sequence||inn!==readInn())return;
   reset();
   if(partnerId&&!optionsBefore.some(option=>option.value===partnerId)){
    select.add(new Option(company.name,partnerId));
   }
   if(!partnerId)select.add(new Option(company.name,'dadata'));
   select.value=partnerId||'dadata';
   select.disabled=true;
   editor.dataset.companyToken=token;
   status.textContent=[company.name,company.registryStatus||'Статус в реестре не указан',
    company.kpp?'КПП '+company.kpp:'',company.ogrn?'ОГРН '+company.ogrn:'',company.address,
    partnerId?'Найдена существующая карточка.':'Карточка будет создана при сохранении направления.'].filter(Boolean).join(' · ');
  }catch(error){
   if(editor.isConnected&&requestId===sequence)status.textContent=error.message;
  }finally{
   if(editor.isConnected&&requestId===sequence)check.disabled=false;
  }
 };
 check.onclick=lookup;
 input.addEventListener('input',()=>{
  clearTimeout(timer);
  sequence++;
  const previous=select.value;
  const wasChecked=Boolean(editor.dataset.companyToken);
  reset();
  if(!wasChecked&&!readInn())select.value=previous;
  check.disabled=false;
  status.textContent='';
  if(validInn(readInn()))timer=setTimeout(lookup,650);
 });
}

async function editCarrierRoute(id=''){
 if(!canAct('partners.carriers_edit'))return;
 try{
  const {route} = id ? await api('/carrier-routes/'+encodeURIComponent(id)) : {route:{}};
  const {partners} = id ? {partners:[{id:route.partnerId,name:route.company.name}]} : await api('/carrier-routes/partners');
  const selectField=(key,label,choices,required=false)=>`<label>${label}<select name="${key}" ${required?'required':''}>${options(choices,route[key]||'')}</select></label>`;
  const numberField=(key,label,min,max)=>`<label>${label}<input name="${key}" type="number" min="${min}" max="${max}" value="${esc(route[key]??'')}"></label>`;
  const cityField=(key,label)=>`<label>${label}<input name="${key}" maxlength="150" required ${id?'readonly':''}
    value="${esc(route[key]||carrierFilters[key]||'')}"></label>`;
  coldForm(id?'Направление перевозчика':'Новое направление',
   (id?'':`<label>ИНН перевозчика<input name="carrierInn" inputmode="numeric" maxlength="24"></label>
   <div class="actions"><button type="button" data-carrier-inn-check>Проверить в DaData</button></div>
   <p class="cold-wide" role="status" data-carrier-inn-status></p>`)+
   selectField('partnerId','Перевозчик',[['','Выбери компанию'],...partners.map(p=>[p.id,p.name+(p.inn?' · '+p.inn:'')])],true)+
   cityField('origin','Откуда')+cityField('destination','Куда')+
   selectField('body','Кузов',[['','Выбери кузов'],...carrierBodies.map(x=>[x,x])],true)+
   selectField('fleet','Транспорт',carrierFleet)+selectField('reliability','Надёжность',carrierReliability)+
   field('capacity','Грузоподъёмность, т',route.capacity)+numberField('vehicles','Машин в парке',0,100000)+
   numberField('freeVehicles','Свободно машин',0,100000)+field('availableFrom','Свободны с',route.availableFrom,'date')+
   field('availableUntil','Свободны по',route.availableUntil,'date')+
   field('checkedOn','Дата актуализации',route.checkedOn||today(),'date')+field('reviewOn','Напомнить об актуализации',route.reviewOn,'date')+
   '<h3 class="cold-wide">Новая ставка</h3>'+field('rate','Стоимость рейса, ₽')+
   selectField('rateKind','Тип ставки',carrierRateKinds)+selectField('vat','НДС',carrierVat)+
   field('payment','Условия оплаты',route.payment)+numberField('paymentDays','Отсрочка, дней',0,365)+
   `<label class="cold-wide">История сотрудничества<textarea name="cooperation" maxlength="4000">${esc(route.cooperation)}</textarea></label>`,
   async editor=>{
    const companyToken=editor.dataset.companyToken||'';
    const inn=editor.elements.carrierInn;
    if(inn?.value.trim()&&!companyToken){
     showFieldError(inn,'Дождись проверки в DaData или очисти ИНН, чтобы выбрать карточку вручную');
     inn.focus();
     return;
    }
    if(!companyToken&&!coldFieldCheck(editor,'partnerId','Выбери перевозчика'))return;
    for(const [key,message] of [['origin','Укажи отправление'],
      ['destination','Укажи назначение'],['body','Выбери кузов']]){
     if(!coldFieldCheck(editor,key,message))return;
    }
    await api('/carrier-routes'+(id?'/'+encodeURIComponent(id):''),id?'PUT':'POST',
              {...values(editor),partnerId:editor.elements.partnerId.value==='dadata'?'':editor.elements.partnerId.value,
               companyToken,revision:route.revision});
    closeModal();await loadCarrierRoutes();toast('Направление сохранено');
   });
  if(!id)bindCarrierInn($('#modal form'));
 }catch(error){toast(error.message)}
}
