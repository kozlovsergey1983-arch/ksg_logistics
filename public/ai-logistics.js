const logisticsKinds = {
 published: 'Опубликованные тарифы',
 offer: 'Предложения перевозчиков',
 completed: 'Фактические сделки'
};
const logisticsVatModes = {none: 'Без НДС', included: 'НДС включён', excluded: 'НДС сверху'};
const logisticsPayments = {on_delivery: 'По факту', prepaid: 'Предоплата', deferred: 'Отсрочка'};

function logisticsEnabled(){
 return canOpen('calculation')&&document.body.dataset.aiLogistics === 'enabled';
}

function logisticsSelect(name, title, choices){
 return `<label>${title}<select name="${name}">${Object.entries(choices).map(([value,label]) =>
  `<option value="${esc(value)}">${esc(label)}</option>`).join('')}</select></label>`;
}
function logisticsNumber(name,title,min=0,max=1000000000,required=true){
 return `<label>${title}<input name="${name}" data-decimal inputmode="decimal" step="0.01" min="${min}" max="${max}" ${required?'required':''}></label>`;
}
function logisticsVat(prefix){
 return logisticsSelect(prefix+'VatMode','НДС',logisticsVatModes)+logisticsNumber(prefix+'VatRate','Ставка НДС, %',0,100);
}
function logisticsMoney(value){
 return Number(value).toLocaleString('ru-RU',{style:'currency',currency:'RUB'});
}

let cargoCalculation=false;

function cargoTabs(withCalculator){
 const calculation=withCalculator&&logisticsEnabled()&&cargoCalculation;
 const active=tab=>((viewingLeads?'leads':calculation?'calculation':kind)===tab?'active':'');
 if(withCalculator)queueMicrotask(refreshLeadCount);
 return `<div class="tabs" aria-label="Грузы и перевозчики">
  ${canOpen('cargo')?`<button type="button" data-cargo-tab="cargo" class="${active('cargo')}" onclick="setCargoTab('cargo')">Грузы</button>
  <button type="button" data-cargo-tab="truck" class="${active('truck')}" onclick="setCargoTab('truck')">Перевозчики / машины</button>`:''}
  ${withCalculator&&logisticsEnabled()?`<button type="button" data-cargo-tab="calculation" class="${active('calculation')}" onclick="setCargoTab('calculation')">Расчёт рейса</button>`:''}
  ${withCalculator&&canOpen('leads')?`<button type="button" data-cargo-tab="leads" class="${active('leads')}" onclick="openLeadQueue()">Входящие заявки <span class="lead-tab-count" id="leadTabCount" hidden></span></button>`:''}
 </div>`;
}

function setCargoTab(tab){
 viewingLeads=false;
 cargoCalculation=tab==='calculation';
 if(!cargoCalculation)kind=tab;
 render();
}

function openCargoRate(id){
 const item=db.items.find(item=>item.id===id&&item.kind==='cargo'&&!item.deletionRequested);
 const panel=$('#cargoRatePanel');
 if(!logisticsEnabled()||!item||!panel)return;
 panel.hidden=false;
 panel.innerHTML=`<header class="cargo-rate-header"><h2>Расчёт рейса</h2>
  <button type="button" aria-label="Закрыть расчёт" data-close-rate>×</button></header><div data-cargo-calculation></div>`;
 panel.querySelector('[data-close-rate]').addEventListener('click',()=>{
  panel.hidden=true;
  panel.replaceChildren();
 });
 renderAiLogistics(panel.querySelector('[data-cargo-calculation]'),item);
 if(matchMedia('(max-width: 1250px)').matches)panel.scrollIntoView({block:'start'});
}

function renderAiLogistics(app,item){
 app.innerHTML=
  `<div class="ai-logistics">
   <form id="logisticsForm" class="panel">
    <h2>Параметры рейса</h2>
    <div class="formgrid">
     <label>Откуда<input name="from" maxlength="200" required></label>
     <label>Куда<input name="to" maxlength="200" required></label>
     ${logisticsNumber('weight','Тоннаж, т',0.01,200)}
     ${logisticsSelect('body','Тип кузова',Object.fromEntries(['Тент','Изотерм','Рефрижератор','Открытый','Контейнер','Другой'].map(v=>[v,v])))}
     <label>Дата загрузки<input name="loadingDate" type="date" required></label>
     ${logisticsNumber('extras','Дополнительные расходы, ₽')}
    </div>
    <fieldset><legend>Заказчик</legend><div class="formgrid">
     ${logisticsNumber('client','Ставка заказчика, ₽',0.01)}${logisticsVat('client')}
    </div></fieldset>
    <fieldset><legend>Перевозчик</legend><div class="formgrid">
     ${logisticsNumber('carrier','Ставка перевозчика, ₽',0.01)}${logisticsVat('carrier')}
     ${logisticsSelect('paymentMode','Оплата перевозчику',logisticsPayments)}
     ${logisticsNumber('paymentDays','Срок отсрочки, дней',1,365)}
    </div>
    <div class="ai-carrier-rates">
     <div class="actions"><button type="button" data-find-rates>Подобрать ставку</button>
      ${document.body.dataset.aiWebSearch==='enabled'?'<button type="button" data-yandex-rates>Найти тарифы в Яндексе</button>':document.body.dataset.aiPublicTariffs==='enabled'?'<button type="button" data-public-rates>Проверить опубликованные тарифы</button>':''}
      ${document.body.dataset.aiPaidSearch==='enabled'?'<button type="button" data-paid-rates>Найти тарифы в Яндексе</button><small data-paid-quota role="status"></small>':''}
      <button type="button" data-add-source>Добавить ставку из источника</button></div>
     <p data-rate-message role="status">Укажи маршрут и параметры машины. Ставку перевозчика для поиска вводить не нужно.</p>
     <div data-rate-options></div><div data-yandex-results></div>
    </div></fieldset>
    <label>Условия оплаты и комментарий<input name="payment" maxlength="500"></label>
    <div class="actions"><button type="submit" class="primary">Рассчитать и сохранить</button>
     <span data-form-status role="status"></span></div>
   </form>
   <div id="logisticsResult"></div>
   <section class="panel"><h2>История анализов</h2><div id="logisticsHistory" aria-live="polite">Загрузка…</div></section>
  </div>`;
 const form=app.querySelector('#logisticsForm');
 form.elements.loadingDate.value=today();
 form.elements.extras.value='0';
 if(item){
  for(const [key,value] of Object.entries({
   from:item.from,to:item.to,weight:item.weight,loadingDate:item.date,client:Number(item.rate)>0?item.rate:'',
  }))if(value!=null&&value!=='')form.elements[key].value=value;
  if(item.body)form.elements.body.value=item.body;
  if(!form.elements.body.value)form.elements.body.value='Другой';
  if(item.vat==='С НДС')form.elements.clientVatMode.value='included';
  else if(item.vat!=='Без НДС'){
   const vat=form.elements.clientVatMode;
   vat.prepend(new Option('Уточни НДС заказчика',''));
   vat.value='';
   vat.required=true;
  }
 }
 for(const name of ['from','to']){
  setupAddressPicker(form,name,()=>form.elements[name].dispatchEvent(new Event('change',{bubbles:true})),undefined,true);
 }
 const submit=form.querySelector('button[type=submit]');
 const updateTerms=()=>{
  for(const prefix of ['client','carrier']){
   const rate=form.elements[prefix+'VatRate'];
   rate.disabled=!form.elements[prefix+'VatMode'].value||form.elements[prefix+'VatMode'].value==='none';
   rate.closest('label').hidden=rate.disabled;
  }
  const days=form.elements.paymentDays;
  days.setAttribute('step','1');
  days.disabled=form.elements.paymentMode.value!=='deferred';
  days.closest('label').hidden=days.disabled;
 };
 form.addEventListener('change',updateTerms);
 updateTerms();
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  const status=form.querySelector('[data-form-status]');
  const button=submit;
  button.disabled=true;
  status.textContent='Сохраняем расчёт…';
  try{
   const response=await api('/ai-logistics/analysis','POST',Object.fromEntries(new FormData(form)));
   if(!form.isConnected)return;
   renderLogisticsResult(response);
   status.textContent='Расчёт сохранён';
   loadLogisticsHistory();
  }catch(error){status.textContent=error.message}
  finally{button.disabled=false}
 });
 const findRates=enableLogisticsRateSearch(form);
 if(item)findRates();
 loadLogisticsHistory();
}

function renderRouteBrief(result, route, market) {
 const groups=[['Свежие ставки перевозчиков',market?.offer],['Фактические ставки из CRM',market?.completed]];
 const evidence=groups.map(([label,group])=>{
  if(!group?.observations?.length)return '';
  const range=group.rangeMinor;
  const amount=range.length===2?(range[0]===range[1]?logisticsMoney(range[0]/100):
   `${logisticsMoney(range[0]/100)} – ${logisticsMoney(range[1]/100)}`):'Отдельные наблюдения';
  return `<li><strong>${label} · ${amount}</strong><ul>${group.observations.slice(0,3).map(row=>
   `<li>${esc(row.origin)} · ${logisticsMoney(row.amount_minor/100)} · ${esc(row.observation_date)}</li>`).join('')}</ul></li>`;
 }).join('');
 const listed=result.tariffs.filter(row=>!row.snippet);
 const numbered=listed.length ? `${listed.length} опубликованных цен за рейс` : 'Опубликованных цен за рейс не найдено';
 return `<div><h3>Сводка по рейсу</h3><strong>${esc(route.from)} → ${esc(route.to)} · ${esc(route.weight)} т · ${esc(route.body)}</strong>
 ${evidence?`<ul>${evidence}</ul>`:''}<p>${numbered}</p>
 <small>Перед заказом уточни доступность машины, НДС, время погрузки, пробег и доплаты.</small></div>`;
}

const freightSourceKinds={
 tariff:'Опубликованный тариф',truck:'Предложение машины',load:'Заявка на перевозку',aggregator:'Агрегатор тарифов'
};
const freightPriority=[
 ['ATI.SU',/ati\.su/i],['ТК «Ирса»',/tk-irsa\.ru|тк ирса/i],
 ['MainTransport',/maintransport/i],['ЛогистБиржа',/логист\s*биржа|logistbir/i]
];
function freightSource(row){
 const index=freightPriority.findIndex(([,pattern])=>pattern.test(new URL(row.url).hostname+' '+(row.title||row.origin||'')));
 return {name:index<0?(row.origin||row.title):freightPriority[index][0],rank:index<0?freightPriority.length:index};
}
function renderFreightLinks(result){
 const priced=new Set(result.tariffs.map(row=>row.url));
 const links=result.links.filter(link=>!priced.has(link.url)).map(link=>({...link,...freightSource(link)}));
 if(!links.length)return '';
 links.sort((a,b)=>a.rank-b.rank);
 return '<h3>Источники без подтверждённой цены</h3>'+links.map(link=>{
  const meta=result.sourceMetadata?.[link.url];
  return `<div class="ai-tariff-row"><a class="link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.name)}</a>
   <small>${esc(freightSourceKinds[meta?.kind]||'Страница из поиска')}</small></div>`;
 }).join('');
}

function enableLogisticsRateSearch(form){
 const fields=['from','to','weight','body','loadingDate','carrierVatMode','carrierVatRate','paymentMode','paymentDays'];
 const message=form.querySelector('[data-rate-message]');
 const options=form.querySelector('[data-rate-options]');
 const carrier=form.elements.carrier;
 const webResults=form.querySelector('[data-yandex-results]');
 let ticket=0,timer;
 const routeValues=()=>Object.fromEntries(fields.filter(key=>!form.elements[key].disabled)
  .map(key=>[key,form.elements[key].hasAttribute('data-decimal')?decimalValue(form.elements[key].value):form.elements[key].value.trim()]));
 const ready=()=>fields.every(key=>{
  const field=form.elements[key];
  return field.disabled || (field.value.trim() && (field.hasAttribute('data-decimal')?!decimalError(field,decimalValue(field.value)):field.validity.valid) && (key!=='carrierVatRate'||Number(decimalValue(field.value))>0));
 });
 function display({market,crm},route){
  const query=new URLSearchParams({text:`грузоперевозки ${route.from} ${route.to} ${route.weight} т ${route.body} ставка`});
  message.textContent='Выбери вариант, чтобы подставить цену. Условия предложения можно уточнить перед расчётом.';
  const group=(title,rows)=>rows.length?`<div class="ai-rate-choice"><h3>${esc(title)}</h3>
   ${rows.map(([amount,source])=>`<div class="row"><small>${esc(source)}</small><button type="button" data-set-rate="${amount}">${logisticsMoney(amount/100)}</button></div>`).join('')}</div>`:'';
  options.innerHTML=group('Машины в CRM · условия оплаты уточнить',crm.map(row=>
    [row.amount_minor,`${row.name} · подача ${row.date} · ${row.capacity} т`]))+
   Object.entries(logisticsKinds).map(([kind,label])=>group(label,market[kind].observations.map(row=>
    [row.amount_minor,`${row.origin} · ${row.observation_date} · ${row.reference}`]))).join('');
  if(!options.firstElementChild)message.textContent='Подходящие ставки пока не найдены. Можно добавить цену из открытого источника или предложения перевозчика.';
  options.insertAdjacentHTML('beforeend',`<p><a class="link" target="_blank" rel="noopener noreferrer" href="https://yandex.ru/search/?${esc(query)}">Поискать тарифы по маршруту в интернете ↗</a></p>`);
  for(const button of options.querySelectorAll('[data-set-rate]')){
   button.addEventListener('click',()=>{
    carrier.value=(Number(button.dataset.setRate)/100).toFixed(2);
    message.textContent='Ставка подставлена. Проверь условия перевозчика перед сохранением.';
   });
  }
 }
 async function find(){
  clearTimeout(timer);
  const run=++ticket;
  if(!ready()){
   message.textContent='Для поиска заполни маршрут, тоннаж, дату и параметры ставки.';
   options.replaceChildren();
   return;
  }
  const route=routeValues();
  message.textContent='Ищем ставки в CRM и сохранённых источниках…';
  try{
   const result=await api('/ai-logistics/suggest','POST',route);
   if(run===ticket&&form.isConnected)display(result,route);
  }catch(error){if(run===ticket&&form.isConnected)message.textContent=error.message}
 }
 form.addEventListener('input',event=>{
  if(!fields.includes(event.target.name))return;
  clearTimeout(timer);
  ticket++;
  options.replaceChildren();
  webResults.replaceChildren();
  timer=setTimeout(find,380);
 });
 form.addEventListener('change',event=>{if(['from','to'].includes(event.target.name))find();});
 form.querySelector('[data-find-rates]').addEventListener('click',find);
 const webButton=form.querySelector('[data-yandex-rates]');
 const publicButton=form.querySelector('[data-public-rates]');
 const paidButton=form.querySelector('[data-paid-rates]');
 publicButton?.addEventListener('click',()=>ready()?runWebSearch(routeValues(),undefined,publicButton):find());
 const quota=form.querySelector('[data-paid-quota]');
 async function updateQuota(remaining){
  if(!quota)return;
  try{
   if(remaining==null)remaining=(await api('/ai-logistics/web-search/quota')).remaining;
   quota.textContent=`Осталось сегодня: ${remaining} из 100`;
  }catch{quota.textContent='Не удалось проверить лимит'}
 }
 if(quota)updateQuota();
 paidButton?.addEventListener('click',()=>{
  if(!ready()){find();return}
  runWebSearch(routeValues(),undefined,paidButton);
 });
 webButton?.addEventListener('click',()=>{
  if(!ready()){find();return}
  const route=routeValues();
  show(`<h2>Поиск тарифов в Яндексе</h2>
   <form data-yandex-test autocomplete="off">
    <label>API-ключ для одного запроса<input name="trialKey" type="password" maxlength="300" required autocomplete="off" spellcheck="false"></label>
    <p>Один запрос стоит около 0,49 ₽ по обсуждённому тарифу. Ключ используется только для этого запроса.</p>
    <div class="actions"><button type="submit" class="primary">Запустить тест</button>
     <button type="button" data-replay>Посмотреть сохранённую выдачу</button>
     <button type="button" data-cancel-search>Отмена</button></div>
   </form>`);
  const editor=$('#modal [data-yandex-test]');
  editor.addEventListener('submit',event=>{
   event.preventDefault();
   if(!window.isSecureContext){editor.reset();toast('Для ввода ключа открой тестовую CRM по HTTPS');return}
   const key=editor.elements.trialKey.value.trim();
   editor.reset();
   closeModal();
   runWebSearch(route,key);
  });
  editor.querySelector('[data-replay]').addEventListener('click',()=>{
   editor.reset();
   closeModal();
   runWebSearch(route);
  });
  editor.querySelector('[data-cancel-search]').addEventListener('click',()=>{
   editor.reset();
   closeModal();
  });
 });
 const budgetFields=['client','clientVatMode','clientVatRate','extras'];
 const budgetValues=()=>Object.fromEntries(budgetFields.filter(name=>!form.elements[name].disabled)
  .map(name=>[name,(form.elements[name].hasAttribute('data-decimal')?decimalValue(form.elements[name].value):form.elements[name].value.trim())||(name==='extras'?'0':'')]));
 for(const name of budgetFields){
  form.elements[name].addEventListener('input',()=>webResults.replaceChildren());
 }
 async function runWebSearch(route,key,button=webButton){
  if([webButton,publicButton,paidButton].some(control=>control?.disabled))return;
  const terms=budgetValues();
  const original=JSON.stringify({...route,...terms});
  const isCurrent=()=>form.isConnected&&original===JSON.stringify({...routeValues(),...budgetValues()});
  button.disabled=true;
  webResults.textContent='Ищем опубликованные тарифы…';
  try{
   const result=button===publicButton
    ?await api('/ai-logistics/public-tariffs','POST',{...route,...terms})
    :await api('/ai-logistics/web-search','POST',{...route,...terms,confirmed:true,...(key?{trialKey:key}:button===webButton?{replay:true}:{})});
   if(button===paidButton)updateQuota(result.remaining);
   if(!isCurrent())return;
   const prices=result.tariffs.map(row=>Number(row.amount));
   const spread=prices.length>=2?Math.max(...prices)/Math.min(...prices):0;
   const ratesConflict=spread>=2;
   const budget=result.carrierBudget;
   const searchTime=value=>new Date(value).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
   const earlier=result.history?.length?`<details><summary>Ранее по этому маршруту · ${result.history.length}</summary>
    ${result.history.map(search=>`<section class="ai-search-history"><strong>${searchTime(search.at)} МСК</strong>
    <p>${esc(search.terms.body)} · ${esc(Number(search.terms.weight))} т</p>
    ${search.briefMarket?renderRouteBrief(search,search.terms,search.briefMarket):''}
    ${search.tariffs.length?`<ul>${search.tariffs.map(row=>`<li><a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">${esc(row.origin)} ↗</a>
       · ${row.minimum?'от ':''}${logisticsMoney(row.amount)}${row.checkedAt?` · проверено ${searchTime(row.checkedAt)} МСК`:''}</li>`).join('')}</ul>`:'<p>Подходящих цен в тот раз не нашлось.</p>'}
    ${search.links.length?`<details><summary>Ссылки из выдачи</summary><ul>${search.links.map(link=>
     `<li><a href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.title)} ↗</a></li>`).join('')}</ul></details>`:''}
    </section>`).join('')}</details>`:'';
   const sorted=result.tariffs.map((row,index)=>({row,index,...freightSource(row)})).sort((a,b)=>a.rank-b.rank);
   webResults.innerHTML=`<section class="ai-web-tariffs">${renderRouteBrief(result,route,result.briefMarket)}${budget?`<div>
    <strong>${Number(budget.target)>0?`Бюджет по заявке · до ${logisticsMoney(budget.target)}`:'При этих условиях нет бюджета на машину с целевой прибылью'}</strong>
    <small>Расчётный ориентир на весь рейс с учётом НДС перевозчика. Цель — прибыль 10% выручки без НДС после расходов и оценочного АУСН.</small>
    <small>Предел без убытка: ${logisticsMoney(budget.ceiling)}</small></div>`:
    '<p>Укажи ставку заказчика, чтобы получить рекомендованный бюджет на машину.</p>'}
    <h3>Цены по источникам</h3>
    ${result.searchedAt?`<p>${result.cached?'Сохранённый поиск':result.direct?'Тарифы с сайтов перевозчиков · лимит не потрачен':'Новый поиск Яндекса'} · ${searchTime(result.searchedAt)} МСК</p>`:''}
    ${result.gptStatus==='unavailable'?'<p>GPT временно недоступен. Показаны результаты обычного поиска.</p>':''}
    <p>${result.replay?'Поиск по сохранённой выдаче теста. ':''}Актуальность цены, НДС и условия оплаты уточняй по первоисточнику.</p>
    ${ratesConflict?`<aside class="ai-tariff-warning" role="status"><strong>Цены расходятся в ${spread.toLocaleString('ru-RU',{maximumFractionDigits:1})} раза</strong>
    <p>Перед расчётом запроси итоговую цену за весь рейс. Подтверждённую сумму можно внести через «Добавить ставку из источника».</p></aside>`:''}
    ${sorted.map(({row,index,name})=>{
     const meta=result.sourceMetadata?.[row.url];
     const details=[freightSourceKinds[meta?.kind],meta?.vat,meta?.payment].filter(Boolean).join(' · ');
     return `<div class="ai-tariff-row"><a class="link" target="_blank" rel="noopener noreferrer" href="${esc(row.url)}">${esc(name)}</a>
     <strong>${row.minimum?'от ':''}${logisticsMoney(row.amount)}</strong>
     ${details?`<small>Из выдачи · ${esc(details)}</small>`:''}
     <small>${row.checkedAt?`Проверено на сайте · ${searchTime(row.checkedAt)} МСК`:row.snippet?'Из фрагмента Яндекса · сверь с сайтом':row.date?esc(row.date):'Дата тарифа не указана'}</small>
     ${ratesConflict||row.snippet||row.minimum?'<small>Уточнить итоговую цену у перевозчика</small>':
       `<button type="button" data-web-quote="${index}">Примерить к расчёту</button>`}</div>`}).join('')||
     '<p>Для этих параметров опубликованных цен за рейс не найдено.</p>'}
    ${result.tariffs.length===1?'<p>Найдена одна опубликованная цена за рейс.</p>':''}
    ${renderFreightLinks(result)}
    <details><summary>Посчитать по времени и пробегу</summary>
     <div data-trip-tariff><div class="formgrid">
      ${logisticsNumber('trip_base','Цена за смену, ₽',0,1000000000,false)}
      ${logisticsNumber('trip_hours','Оплачиваемые часы сверх смены',0,1000000000,false)}
      ${logisticsNumber('trip_hourRate','Цена часа, ₽',0,1000000000,false)}
      ${logisticsNumber('trip_km','Оплачиваемый пробег, км',0,1000000000,false)}
      ${logisticsNumber('trip_kmRate','Цена километра, ₽',0,1000000000,false)}
      ${logisticsNumber('trip_extras','Доплаты, ₽',0,1000000000,false)}
     </div><button type="button">Рассчитать тариф</button><output aria-live="polite"></output>
     <p>Укажи оплачиваемый пробег с учётом обратного пути, если перевозчик его выставляет.</p></div>
    </details>${earlier}</section>`;
   const tariff=webResults.querySelector('[data-trip-tariff]');
   tariff.querySelector('button').onclick=()=>{
    const fields=[...tariff.querySelectorAll('input')];
    if(!fields.every(field=>field.reportValidity()))return;
    const [base,hours,hourRate,km,kmRate,extras]=fields.map(field=>Number(field.value||0));
    tariff.querySelector('output').textContent=
     ` ${logisticsMoney(base)} + ${hours} ч × ${logisticsMoney(hourRate)} + ${km} км × ${logisticsMoney(kmRate)} + ${logisticsMoney(extras)} = ${logisticsMoney(base+hours*hourRate+km*kmRate+extras)}`;
   };
   for(const button of webResults.querySelectorAll('[data-web-quote]')){
    button.addEventListener('click',()=>{
     const rate=result.tariffs[Number(button.dataset.webQuote)];
     if(!confirm('Подставить публичный тариф как сценарий? Проверь НДС и условия оплаты.'))return;
     carrier.value=rate.amount;
     message.textContent='Публичный тариф подставлен для сценария. Уточни НДС и оплату перед расчётом.';
    });
   }
  }catch(error){if(button===paidButton)updateQuota();if(isCurrent())webResults.textContent=error.message}
  finally{button.disabled=false}
 }
 form.querySelector('[data-add-source]').addEventListener('click',()=>{
  if(!ready()){find();return}
  const route=routeValues();
  show(`<h2>Ставка из источника</h2><p>${esc(route.from)} → ${esc(route.to)} · ${esc(route.weight)} т · ${esc(route.body)}. Укажи цену на условиях НДС и оплаты из формы рейса.</p>
   <form data-new-quote><div class="formgrid">
    ${logisticsSelect('kind','Тип данных',logisticsKinds)}
    ${logisticsNumber('amount','Ставка, ₽',0.01)}
    <label>Первоисточник<input name="origin" maxlength="200" required></label>
    <label>Ссылка или номер записи<input name="reference" maxlength="400" required></label>
    <label>Дата наблюдения<input name="date" type="date" value="${today()}" max="${today()}" required></label>
    </div><div class="actions"><button type="button" data-close-quote>Отмена</button>
    <button class="primary" type="submit">Сохранить ставку</button></div><p role="status"></p></form>`);
  const editor=$('#modal [data-new-quote]');
  editor.querySelector('[data-close-quote]').addEventListener('click',closeModal);
  editor.addEventListener('submit',async event=>{
   event.preventDefault();
   const button=editor.querySelector('[type=submit]');
   button.disabled=true;
   try{
    await api('/ai-logistics/observations','POST',{route,observation:Object.fromEntries(new FormData(editor))});
    if(editor.isConnected)closeModal();
    if(form.isConnected)await find();
   }catch(error){editor.querySelector('[role=status]').textContent=error.message}
   finally{button.disabled=false}
  });
 });
 return find;
}

async function loadLogisticsHistory(){
 const list=$('#logisticsHistory');
 try{
  const {history}=await api('/ai-logistics/history');
  if(!list.isConnected)return;
  list.innerHTML=history.length?history.map(entry=>`<div class="row"><div><strong>${esc(entry.data.from)} → ${esc(entry.data.to)}</strong>
   <small>${esc(entry.data.loadingDate)} · ${logisticsMoney(entry.result.profit)}${entry.dealId?' · Перенесено в сделки':''}</small></div>
   <button type="button" data-analysis="${esc(entry.id)}">Открыть</button></div>`).join(''):'Анализов пока нет.';
  for(const button of list.querySelectorAll('button')){
   button.addEventListener('click',async ()=>{
    button.disabled=true;
    try{
     const response=await api('/ai-logistics/analysis/'+encodeURIComponent(button.dataset.analysis));
     if(list.isConnected)renderLogisticsResult(response);
    }catch(error){toast(error.message)}
    finally{button.disabled=false}
   });
  }
 }catch(error){if(list.isConnected)list.textContent=error.message}
}

function logisticsMarket(rates){
 return Object.entries(logisticsKinds).map(([kind,label])=>{
  const group=rates[kind];
  const range=group.rangeMinor.map(n=>logisticsMoney(n/100)).join(' — ');
  return `<div class="ai-market-group"><h3>${label}</h3>
   <strong>${range||'Недостаточно данных'}</strong>
   <p>${group.count} наблюдений · ${group.sources} первоисточников${group.latest?' · Последнее: '+esc(group.latest):''}${range?' · Достоверность: предварительная':''}</p>
   ${group.observations.length?`<details><summary>Посмотреть источники</summary><ul>${group.observations.map(row=>
    `<li>${esc(row.origin)} · ${esc(row.reference)} · ${esc(row.observation_date)} · ${logisticsMoney(row.amount_minor/100)}</li>`).join('')}</ul></details>`:''}</div>`;
 }).join('');
}

function renderLogisticsResult({analysis,market}){
 const target=$('#logisticsResult');
 const result=analysis.result;
 const data=analysis.data;
 const path='/ai-logistics/analysis/'+encodeURIComponent(analysis.id);
 const vat=logisticsVatModes[data.carrierVatMode]+(data.carrierVatMode==='none'?'':' '+data.carrierVatRate+'%');
 const pay=logisticsPayments[data.paymentMode]+(data.paymentDays?' '+data.paymentDays+' дн.':'');
 target.innerHTML=`<section class="panel">
   <div class="sectionhead"><div><h2>Экономика рейса</h2><p>${esc(data.from)} → ${esc(data.to)} · ${esc(data.loadingDate)}</p></div>
    <div class="ai-profit ${Number(result.profit)<0?'ai-negative':''}"><small>Потенциальная прибыль</small><strong>${logisticsMoney(result.profit)}</strong></div>
   </div>
   <div class="trip-rate-cards">
    <div><small>Ставка заказчика</small><strong>${logisticsMoney(data.client)}</strong></div>
    <div><small>Ставка перевозчика</small><strong>${logisticsMoney(data.carrier)}</strong></div>
    <div><small>Маржа до расходов</small><strong>${logisticsMoney(result.margin)}</strong></div>
   </div>
   <dl class="ai-breakdown">${Object.entries({
    revenue:'Выручка без НДС',carrierCost:'Затраты на перевозчика',margin:'Маржа до расходов',
    extras:'Дополнительные расходы',beforeTax:'Результат до налога',tax20:'АУСН 20%',
    minimumTax:'Минимальный налог 3% выручки',tax:'Оценочный налог'
   }).map(([key,label])=>`<div><dt>${label}</dt><dd>${logisticsMoney(result[key])}</dd></div>`).join('')}</dl>
   <p class="muted">Маржа ${esc(result.marginPercent)}%. НДС перевозчика учтён в затратах без вычета. Налог рассчитан для рейса. Фактический АУСН определяется по итогам налогового периода и зависит от признания расходов.</p>
   <div class="actions">${analysis.dealId?'<button type="button" data-open-deals>Открыть сделки</button>':'<button type="button" class="primary" data-transfer>Перенести в сделку</button>'}</div>
  </section>
  <section class="panel">
   <h2>Рыночные ставки</h2><p>${esc(data.body)} · ${esc(data.weight)} т · ${esc(vat)} · ${esc(pay)}. Сопоставимые ручные наблюдения за последние 30 дней.</p>
   <div class="ai-market" data-market>${logisticsMarket(market)}</div>
   <details class="ai-rate-entry"><summary>Добавить наблюдение</summary>
    <form class="ai-observation">
     <div class="formgrid">
      ${logisticsSelect('kind','Тип данных',logisticsKinds)}
      ${logisticsNumber('amount','Ставка, ₽',0.01)}
      <label>Первоисточник<input name="origin" maxlength="200" required placeholder="Кто опубликовал исходную ставку"></label>
      <label>Номер записи или ссылка<input name="reference" maxlength="400" required></label>
      <label>Дата наблюдения<input name="date" type="date" required value="${today()}" max="${today()}"></label>
     </div>
     <div class="actions"><button type="submit">Добавить ставку</button><span data-rate-status role="status"></span></div>
    </form>
   </details>
  </section>`;
 target.querySelector('[data-open-deals]')?.addEventListener('click',()=>go('Сделки'));
 target.querySelector('[data-transfer]')?.addEventListener('click',()=>{
  show(`<h2>Создать сделку?</h2><p>${esc(data.from)} → ${esc(data.to)}. В разделе «Сделки» появится новая запись с введёнными ставками.</p>
   <div class="actions"><button type="button" data-cancel>Отмена</button><button type="button" class="primary" data-confirm>Создать сделку</button></div><p role="status" data-transfer-status></p>`);
  const modal=$('#modal');
  modal.querySelector('[data-cancel]').addEventListener('click',closeModal);
  const confirmButton=modal.querySelector('[data-confirm]');
  const status=modal.querySelector('[data-transfer-status]');
  confirmButton.addEventListener('click',async ()=>{
   confirmButton.disabled=true;
   try{
    await api(path+'/deal','POST',{confirmed:true});
    await loadState();
    if(status.isConnected)closeModal();
    go('Сделки');
    toast('Сделка создана');
   }catch(error){status.textContent=error.message}
   finally{confirmButton.disabled=false}
  });
 });
 const observation=target.querySelector('.ai-observation');
 observation.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=observation.querySelector('button');
  const status=observation.querySelector('[data-rate-status]');
  button.disabled=true;
  try{
   const {market:next}=await api(path+'/observations','POST',Object.fromEntries(new FormData(observation)));
   if(!observation.isConnected)return;
   target.querySelector('[data-market]').innerHTML=logisticsMarket(next);
   observation.reset();
   status.textContent='Ставка добавлена';
  }catch(error){status.textContent=error.message}
  finally{button.disabled=false}
 });
}
