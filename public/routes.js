const routeEstimates=new Map(),routePending=new Map(),routeErrors=new Map();
let routeQueue=[],routeQueueActive=false,routeFormTimer=null,routeFormTicket=0;
function routeKey(item){return [String(item.from||'').trim().toLowerCase().replace(/\s+/g,' '),String(item.to||'').trim().toLowerCase().replace(/\s+/g,' '),item.fromLocation||'',item.toLocation||''].join('\n')}
function routeDistanceText(item){
 if(!hasSelectedCities(item))return 'Выбери адреса с координатами';
 const value=routeEstimates.get(routeKey(item))?.distanceKm??item.distanceKm;
 return value===undefined||value===null||value===''?'Расчёт расстояния…':Number(value).toLocaleString('ru-RU',{maximumFractionDigits:1})+' км по дороге';
}
function itemRouteInfo(item){
 if(!hasSelectedCities(item)){
  const distance=item.distanceKm===''||item.distanceKm==null?'':Number(item.distanceKm).toLocaleString('ru-RU',{maximumFractionDigits:1})+' км';
  return {text:distance||'Нужно уточнить адреса',
   actions:`<button type="button" class="route-map-button" onclick="itemForm('${item.id}')">Уточнить адреса</button>`};
 }
 const error=routeErrors.get(routeKey(item));
 return {text:error?'Не удалось рассчитать расстояние':routeDistanceText(item),
  actions:`<button type="button" class="route-map-button" onclick="showItemRoute('${item.id}')">Карта</button>${error?` <button type="button" class="route-map-button" onclick="retryItemRoute('${item.id}')">Повторить расчёт</button>`:''}`};
}
async function estimateRoute(item){
 if(!hasSelectedCities(item))throw Error('Выбери оба адреса с координатами');
 const key=routeKey(item);if(routeEstimates.has(key))return routeEstimates.get(key);
 if(routePending.has(key))return routePending.get(key);
 const pending=api('/routes/estimate','POST',{from:item.from,to:item.to,fromLocation:item.fromLocation,toLocation:item.toLocation}).then(result=>{routeEstimates.set(key,result);routeErrors.delete(key);return result}).finally(()=>routePending.delete(key));
 routePending.set(key,pending);return pending;
}
function queueRouteEstimates(items){
 for(const item of items){const key=routeKey(item);if(hasSelectedCities(item)&&!routeEstimates.has(key)&&!routeErrors.has(key)&&!routeQueue.some(i=>routeKey(i)===key))routeQueue.push({...item})}
 if(!routeQueueActive)processRouteQueue();
}
async function processRouteQueue(){
 if(!currentUser||!['Обзор','Грузы и перевозчики'].includes(page)){routeQueue=[];routeQueueActive=false;return}
 const item=routeQueue.shift();if(!item){routeQueueActive=false;return}routeQueueActive=true;
 try{await estimateRoute(item)}catch(e){if(e.status===429){routeQueue.unshift(item)}else routeErrors.set(routeKey(item),e.message)}
 if(currentUser&&['Обзор','Грузы и перевозчики'].includes(page))rows();
 setTimeout(processRouteQueue,2200);
}
function retryItemRoute(id){const item=db.items.find(i=>i.id===id);if(!item)return;routeErrors.delete(routeKey(item));queueRouteEstimates([item]);rows()}
function hasSelectedCities(item){return !!(item.fromLocation&&item.toLocation)}
function formRoute(form){return {from:form.elements.from.value,to:form.elements.to.value,fromLocation:form.elements.fromLocation.value,toLocation:form.elements.toLocation.value}}
function prepareRouteForm(item={}){
 const form=$('#modal form');if(!form)return;
 clearTimeout(routeFormTimer);routeFormTicket++;
 form.elements.distanceKm.readOnly=true;
 form.querySelector('#routeEstimateStatus').setAttribute('role','status');
 for(const name of ['from','to'])setupCityPicker(form,name,item[name+'Location']||'');
 form.dataset.routeKey=form.elements.distanceKm.value?routeKey(formRoute(form)):'';
 if(hasSelectedCities(formRoute(form))&&!form.dataset.routeKey)calculateFormRoute(form);
 else if(form.dataset.routeKey)form.querySelector('#routeEstimateStatus').textContent='Сохранённое расстояние по маршруту.';
 else form.querySelector('#routeEstimateStatus').textContent='Выбери адреса из подсказок для расчёта расстояния или введи их вручную.';
}
function setupCityPicker(form,name,token){
 const hidden=document.createElement('input');
 hidden.type='hidden';hidden.name=name+'Location';hidden.value=token;form.append(hidden);
 const reset=()=>{
  routeFormTicket++;clearTimeout(routeFormTimer);form.dataset.routeKey='';
  form.elements.distanceKm.value='';
  form.querySelector('#routeEstimateStatus').textContent='Выбери адреса с координатами для расчёта или сохрани заявку с адресами вручную.';
 };
 setupAddressPicker(form,name,option=>{
  hidden.value=option.token||'';
  reset();
  if(hasSelectedCities(formRoute(form)))calculateFormRoute(form);
 },()=>{hidden.value='';reset();},true);
}

function setupAddressPicker(form,name,onChoose=()=>{},onEdit=()=>{},cityFallback=false,matchExact=false){
 const input=form.elements.namedItem(name),label=input.parentElement;
 label.classList.add('city-picker');
 const list=document.createElement('div');list.id='address-list-'+name;list.className='city-options';list.setAttribute('role','listbox');list.hidden=true;label.append(list);
 input.dataset.address='';input.autocomplete='off';input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-controls',list.id);input.setAttribute('aria-expanded','false');
 let timer=null,ticket=0,options=[],active=-1;
 const close=()=>{list.hidden=true;input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');active=-1};
 const message=text=>{list.replaceChildren();const p=document.createElement('div');p.className='city-message';p.textContent=text;list.append(p);list.hidden=false;input.setAttribute('aria-expanded','true')};
 const choose=option=>{ticket++;clearTimeout(timer);input.value=option.label;showFieldError(input,'');close();onChoose(option);};
 const search=async(value,version)=>{
  if(!form.isConnected||(form.closest('dialog')&&!form.closest('dialog').open)||version!==ticket)return;
  message('Поиск адресов…');
  try{let result;
   try{result=await api('/address-lookup','POST',{query:value});result.attribution='DaData';}
   catch(error){
    if(!cityFallback||![502,503].includes(error.status))throw error;
    result=await api('/places?query='+encodeURIComponent(value));
   }
   if(cityFallback&&result.attribution==='DaData'&&!result.suggestions.length){
    result=await api('/places?query='+encodeURIComponent(value));
   }
   if(version!==ticket||input.value.trim()!==value||!form.isConnected||(form.closest('dialog')&&!form.closest('dialog').open))return;
   options=result.suggestions;active=-1;list.replaceChildren();
   if(matchExact){
    const normalize=text=>text.trim().toLowerCase().replace(/\s+/g,' ');
    const exact=options.filter(option=>option.token&&normalize(option.label)===normalize(value));
    if(exact.length===1){choose(exact[0]);return;}
   }
   if(!options.length)return message('Адреса не найдены. Уточни запрос или введи адрес вручную.');
   options.forEach((option,index)=>{const button=document.createElement('button');button.type='button';button.id=list.id+'-'+index;button.setAttribute('role','option');button.setAttribute('aria-selected','false');button.textContent=option.label;button.addEventListener('mousedown',event=>event.preventDefault());button.addEventListener('click',()=>choose(option));list.append(button)});
   const credit=document.createElement('small');credit.className='city-credit';credit.textContent=result.attribution||'DaData';list.append(credit);list.hidden=false;input.setAttribute('aria-expanded','true');
  }catch(e){if(version!==ticket||!form.isConnected)return;message(e.status===429?'Поиск выполняется…':e.message);if(e.status===429)timer=setTimeout(()=>search(value,version),1300)}
 };
 input.addEventListener('input',()=>{clearTimeout(timer);ticket++;options=[];close();onEdit();const value=input.value.trim();if(value.length<3)return;const version=ticket;timer=setTimeout(()=>search(value,version),480)});
 input.addEventListener('focus',()=>{if(input.value.trim().length>=3){clearTimeout(timer);const version=++ticket;timer=setTimeout(()=>search(input.value.trim(),version),300)}});
 input.addEventListener('blur',()=>{clearTimeout(timer);ticket++;setTimeout(close,150)});
 input.addEventListener('keydown',event=>{
  if(event.key==='Escape'){ticket++;clearTimeout(timer);close();event.preventDefault();return}
  if(list.hidden||!options.length)return;
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();active=active<0?(event.key==='ArrowDown'?0:options.length-1):(active+(event.key==='ArrowDown'?1:-1)+options.length)%options.length;const buttons=list.querySelectorAll('[role=option]');buttons.forEach((button,index)=>button.setAttribute('aria-selected',String(index===active)));input.setAttribute('aria-activedescendant',buttons[active].id);buttons[active].scrollIntoView({block:'nearest'})}
  if(event.key==='Enter'){event.preventDefault();if(active>=0)choose(options[active])}
 });
}
async function calculateFormRoute(form){
 const ticket=++routeFormTicket,item=formRoute(form),key=routeKey(item);
 if(!hasSelectedCities(item))return null;
 const status=form.querySelector('#routeEstimateStatus');status.textContent='Рассчитываем дорожный маршрут…';
 try{const result=await estimateRoute(item);if(ticket!==routeFormTicket||!form.isConnected||key!==routeKey(formRoute(form)))return null;
  form.elements.distanceKm.value=result.distanceKm;form.dataset.routeKey=key;status.textContent=`${result.start.label} → ${result.finish.label}. Расстояние ориентировочное; ограничения грузовиков не учтены.`;return result;
 }catch(e){if(ticket===routeFormTicket&&form.isConnected){form.elements.distanceKm.value='';status.textContent=e.status===429?'Расчёт выполняется, подождите…':e.message;if(e.status===429){clearTimeout(routeFormTimer);routeFormTimer=setTimeout(()=>{if(form.isConnected)calculateFormRoute(form)},2300)}}return null}
}
async function saveRoutedItem(form,id,createDeal=false){
 if(busy)return toast('Дождись завершения сохранения');
 if(!validateFormFields(form))return;
 const button=form.querySelector('button.primary');if(button.disabled)return;
 button.disabled=true;clearTimeout(routeFormTimer);
 try{
  const original=values(form);
  if(![original.name,original.partner,original.carrier].some(value=>value?.trim())){
   const company=form.elements.name||form.elements.carrier;
   showFieldError(company,'Укажи компанию или контакт');
   company.focus();
   return;
  }
  showFieldError(form.elements.name||form.elements.carrier,'');
  if(hasSelectedCities(original)&&form.dataset.routeKey!==routeKey(original))await calculateFormRoute(form);
  if(!form.isConnected)return;
  const v=values(form);if(form.dataset.routeKey!==routeKey(v))v.distanceKm='';
  const saved={...db.items.find(i=>i.id===id),...v,name:(v.name||'').trim()||(v.partner||'').trim()||(v.carrier||'').trim(),id:id||uid(),kind:v.kind==='Груз'?'cargo':'truck'};
  if(!saved.distanceKm&&saved.distanceKm!==0)toast('Заявка сохранится без расстояния. Для расчёта выбери адреса с координатами');
  if(await put('items',saved)&&createDeal){go('Сделки');dealForm('',saved.id);}
 }finally{button.disabled=false}
}
let leafletReady;
function loadLeaflet(){
 if(leafletReady)return leafletReady;
 const base='https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/';
 const assets=[
  Object.assign(document.createElement('link'),{rel:'stylesheet',href:base+'leaflet.css',integrity:'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='}),
  Object.assign(document.createElement('script'),{src:base+'leaflet.js',integrity:'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='}),
 ];
 leafletReady=Promise.all(assets.map(asset=>new Promise((resolve,reject)=>{
  asset.crossOrigin='anonymous';
  asset.onload=resolve;
  asset.onerror=reject;
  document.head.append(asset);
 }))).then(()=>window.L).catch(()=>{
  for(const asset of assets)asset.remove();
  leafletReady=null;
  throw Error('Карта временно недоступна. Маршрут можно открыть в Яндекс Картах.');
 });
 return leafletReady;
}

async function showItemRoute(id){
 const item=db.items.find(item=>item.id===id);
 if(!item)return;
 if(!hasSelectedCities(item)){itemForm(id);return}
 let result;
 try{result=await estimateRoute(item)}catch(error){return toast(error.message)}
 const {start,finish}=result;
 const query='rtext='+encodeURIComponent(`${start.lat},${start.lon}~${finish.lat},${finish.lon}`)+'&rtt=auto';
 show(`<div class="route-viewer"><h2>${esc(item.from)} → ${esc(item.to)}</h2>
  <p>${esc(routeDistanceText(item))}. Расстояние ориентировочное; ограничения грузовиков не учтены.</p>
  <div class="route-map" aria-label="Интерактивная карта маршрута" hidden></div>
  <p class="route-map-status" role="status">Загружаем карту…</p>
  <div class="actions"><a class="link" href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener noreferrer">Сообщить об ошибке карты</a>
   <a class="link" href="https://yandex.ru/maps/?${query}" target="_blank" rel="noopener noreferrer">Открыть в Яндекс Картах ↗</a>
   <button type="button" onclick="closeModal()">Закрыть</button></div></div>`);
 const modal=$('#modal'),container=modal.querySelector('.route-map'),status=modal.querySelector('.route-map-status');
 try{
  const L=await loadLeaflet();
  if(!container.isConnected||!modal.open)return;
  container.hidden=false;
  const map=L.map(container);
  modal.addEventListener('close',()=>map.remove(),{once:true});
  const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
   maxZoom:19,referrerPolicy:'origin',
   attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  }).addTo(map);
  let tileLoaded=false;
  tiles.on('tileload',()=>{tileLoaded=true;status.textContent=result.coordinates?.length?'':'Линия маршрута недоступна. На карте показаны точки погрузки и выгрузки.';});
  tiles.on('tileerror',()=>{if(!tileLoaded)status.textContent='Подложка временно недоступна. Маршрут можно открыть в Яндекс Картах.';});
  const bounds=L.latLngBounds([start.lat,start.lon],[finish.lat,finish.lon]);
  if(result.coordinates?.length){
   const line=L.polyline(result.coordinates.map(([lon,lat])=>[lat,lon]),{color:'#087f69',weight:5}).addTo(map);
   bounds.extend(line.getBounds());
  }
  for(const [point,title,color] of [[start,'Погрузка','#087f69'],[finish,'Выгрузка','#aa4b22']]){
   const label=document.createElement('span');
   label.textContent=title+': '+point.label;
   L.circleMarker([point.lat,point.lon],{radius:7,color,fillOpacity:1}).addTo(map).bindTooltip(label);
  }
  map.fitBounds(bounds,{padding:[28,28],maxZoom:15});
 }catch(error){
  if(container.isConnected){container.hidden=true;status.textContent='Карта временно недоступна. Маршрут можно открыть в Яндекс Картах.';}
 }
}
