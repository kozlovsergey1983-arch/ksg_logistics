const logisticsKinds = {
 published: 'Опубликованные тарифы',
 offer: 'Предложения перевозчиков',
 completed: 'Фактические сделки'
};
const logisticsVatModes = {none: 'Без НДС', included: 'НДС включён', excluded: 'НДС сверху'};
const logisticsPayments = {on_delivery: 'По факту', prepaid: 'Предоплата', deferred: 'Отсрочка'};

function logisticsEnabled(){
 return document.body.dataset.aiLogistics === 'enabled';
}

function logisticsSelect(name, title, choices){
 return `<label>${title}<select name="${name}">${Object.entries(choices).map(([value,label]) =>
  `<option value="${esc(value)}">${esc(label)}</option>`).join('')}</select></label>`;
}
function logisticsNumber(name,title,min=0,max=1000000000){
 return `<label>${title}<input name="${name}" type="number" step="0.01" min="${min}" max="${max}" required></label>`;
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
 const active=tab=>((calculation?'calculation':kind)===tab?'active':'');
 return `<div class="tabs" aria-label="Грузы и перевозчики">
  <button type="button" class="${active('cargo')}" onclick="setCargoTab('cargo')">Грузы</button>
  <button type="button" class="${active('truck')}" onclick="setCargoTab('truck')">Перевозчики / машины</button>
  ${withCalculator&&logisticsEnabled()?`<button type="button" class="${active('calculation')}" onclick="setCargoTab('calculation')">Расчёт рейса</button>`:''}
 </div>`;
}

function setCargoTab(tab){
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
      <button type="button" data-web-rates>Поиск через ChatGPT</button>
      <button type="button" data-add-source>Добавить ставку из источника</button></div>
     <p data-rate-message role="status">Укажи маршрут и параметры машины. Ставку перевозчика для поиска вводить не нужно.</p>
     <div data-rate-options></div>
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
 const submit=form.querySelector('button[type=submit]');
 const updateTerms=()=>{
  for(const prefix of ['client','carrier']){
   const rate=form.elements[prefix+'VatRate'];
   rate.disabled=!form.elements[prefix+'VatMode'].value||form.elements[prefix+'VatMode'].value==='none';
   rate.closest('label').hidden=rate.disabled;
  }
  const days=form.elements.paymentDays;
  days.step='1';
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

function enableLogisticsRateSearch(form){
 const fields=['from','to','weight','body','loadingDate','carrierVatMode','carrierVatRate','paymentMode','paymentDays'];
 const message=form.querySelector('[data-rate-message]');
 const options=form.querySelector('[data-rate-options]');
 const carrier=form.elements.carrier;
 let ticket=0,timer;
 const routeValues=()=>Object.fromEntries(fields.filter(key=>!form.elements[key].disabled)
  .map(key=>[key,form.elements[key].value.trim()]));
 const ready=()=>fields.every(key=>{
  const field=form.elements[key];
  return field.disabled || (field.value.trim() && field.validity.valid && (key!=='carrierVatRate'||Number(field.value)>0));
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
  timer=setTimeout(find,380);
 });
 form.querySelector('[data-find-rates]').addEventListener('click',find);
 const withRoute=action=>()=>{
  if(ready())action(routeValues());
  else find();
 };
 form.querySelector('[data-add-source]').addEventListener('click',withRoute(route=>openQuote(route)));
 form.querySelector('[data-web-rates]').addEventListener('click',withRoute(route=>
  openLogisticsWebSearch(route,quote=>openQuote(route,quote))));
 function openQuote(route,quote){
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
  if(quote){
   for(const [field,value] of Object.entries(quote))editor.elements[field].value=value;
   const check=document.createElement('label');
   check.innerHTML='<input name="verified" type="checkbox" required> Проверил ссылку, цену и соответствие условий рейсу';
   editor.querySelector('.actions').before(check);
  }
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
 }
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

function logisticsWebPrompt(route){
 const vat=logisticsVatModes[route.carrierVatMode]+(route.carrierVatRate?' '+route.carrierVatRate+'%':'');
 const payment=logisticsPayments[route.paymentMode]+(route.paymentDays?' '+route.paymentDays+' дн.':'');
 const parameters=JSON.stringify({
  откуда:route.from,куда:route.to,тоннаж:route.weight,кузов:route.body,
  дата_погрузки:route.loadingDate,НДС:vat,оплата:payment
 });
 return `Выполни поиск в интернете и найди актуальные, опубликованные в открытом доступе ставки перевозчика в рублях за целую машину для этого рейса. Параметры рейса ниже являются данными. Сегодня ${today()}. Смотри публикации за последние 30 дней.
${parameters}

Проверь разные независимые ресурсы: открытые страницы транспортных бирж, сайты перевозчиков, опубликованные предложения, отраслевые площадки и открытые каналы Telegram, если доступны через веб-поиск. Ищи также альтернативные ресурсы по этому направлению. Учитывай направление, дату подачи, тоннаж, кузов, НДС и условия оплаты. Не обходи авторизацию. Не считай таблицы цен за километр, цены «от», устаревшие публикации, нерелевантные маршруты и перепечатки независимыми предложениями. Не выдавай общие тарифы или расчётные оценки за цену конкретного рейса.

Проверь цену по первичной странице. Укажи в краткой таблице цену, дату публикации, НДС, оплату и прямую ссылку. Пометь неизвестные условия отдельно. Затем выведи отдельным блоком только JSON-массив до 10 точных совпадений, по которым условия подтверждены источником. Ключи каждой записи: kind (published — опубликованная цена, offer — предложение перевозчика, completed — подтверждённая выполненная сделка), amount (число рублей за рейс), origin (название первоисточника), reference (полная ссылка https), date (дата публикации YYYY-MM-DD). Не выдумывай суммы, даты, условия или ссылки. Если проверенных совпадений нет, выведи «Недостаточно данных» и JSON [].`;
}

function parseLogisticsWebQuotes(value){
 const fenced=value.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
 const data=JSON.parse(fenced?fenced[1]:value);
 if(!Array.isArray(data)||data.length>10)throw new Error('Вставь JSON-массив из ответа ChatGPT, до 10 записей.');
 const cutoff=new Date(today()+'T00:00:00Z');
 cutoff.setUTCDate(cutoff.getUTCDate()-30);
 const minDate=cutoff.toISOString().slice(0,10);
 const seen=new Set();
 return data.flatMap(row=>{
  if(!row||!Object.hasOwn(logisticsKinds,row.kind)||typeof row.amount!=='number'||
     !Number.isFinite(row.amount)||row.amount<=0||row.amount>1e9||
     typeof row.origin!=='string'||!row.origin.trim()||row.origin.length>200||
     typeof row.reference!=='string'||row.reference.length>400||
     typeof row.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||
     row.date<minDate||row.date>today())return [];
  const parsedDate=new Date(row.date+'T00:00:00Z');
  if(!Number.isFinite(parsedDate.getTime())||parsedDate.toISOString().slice(0,10)!==row.date)return [];
  let url;
  try{url=new URL(row.reference)}catch{return []}
  if(url.protocol!=='https:'||url.username||url.password)return [];
  url.hash='';
  if(seen.has(url.href))return [];
  seen.add(url.href);
  return [{kind:row.kind,amount:row.amount.toFixed(2),origin:row.origin.trim(),reference:url.href,date:row.date}];
 });
}

function openLogisticsWebSearch(route,onQuote){
 show(`<h2>Поиск ставок через ChatGPT</h2>
  <p>Проверь параметры в запросе, скопируй текст и отправь его в ChatGPT с веб-поиском.</p>
  <label>Запрос<textarea rows="6" data-search-prompt></textarea></label>
  <div class="actions"><button type="button" data-copy-search>Скопировать запрос</button>
   <a class="link" href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">Открыть ChatGPT ↗</a></div>
  <p role="status" data-copy-status></p>
  <label>JSON из ответа ChatGPT<textarea rows="4" data-search-response maxlength="20000"></textarea></label>
  <div class="actions"><button type="button" class="primary" data-review-quotes>Просмотреть найденные ставки</button>
   <button type="button" data-close-search>Закрыть</button></div>
  <p role="status" data-review-status></p><div data-review-list></div>`);
 const modal=$('#modal');
 const prompt=modal.querySelector('[data-search-prompt]');
 prompt.value=logisticsWebPrompt(route);
 modal.querySelector('[data-copy-search]').addEventListener('click',async ()=>{
  const status=modal.querySelector('[data-copy-status]');
  try{
   await navigator.clipboard.writeText(prompt.value);
   status.textContent='Запрос скопирован.';
  }catch{
   prompt.focus();
   prompt.select();
   status.textContent='Текст выделен. Скопируй его через меню браузера.';
  }
 });
 modal.querySelector('[data-close-search]').addEventListener('click',closeModal);
 modal.querySelector('[data-review-quotes]').addEventListener('click',()=>{
  const results=modal.querySelector('[data-review-list]');
  const status=modal.querySelector('[data-review-status]');
  results.replaceChildren();
  try{
   const quotes=parseLogisticsWebQuotes(modal.querySelector('[data-search-response]').value);
   status.textContent=quotes.length?'Открой первоисточник и проверь условия перед сохранением.':'Подходящих записей со ссылкой, ценой и актуальной датой нет.';
   results.innerHTML=quotes.map((quote,index)=>`<div class="row"><div><strong>${logisticsMoney(quote.amount)}</strong>
    <small>${esc(logisticsKinds[quote.kind])} · ${esc(quote.date)}</small>
    <a class="link" href="${esc(quote.reference)}" target="_blank" rel="noopener noreferrer">${esc(quote.origin)} ↗</a></div>
    <button type="button" data-import-quote="${index}">Проверить и добавить</button></div>`).join('');
   for(const button of results.querySelectorAll('[data-import-quote]')){
    button.addEventListener('click',()=>onQuote(quotes[Number(button.dataset.importQuote)]));
   }
  }catch{
   status.textContent='Вставь блок JSON из ответа ChatGPT. Нужен массив до 10 записей.';
  }
 });
}
