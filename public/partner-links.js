const partnerLinkLabels={cargo:'Заявка на груз',truck:'Заявка на машину',deal:'Сделка',contract:'Договор',document:'Документ'};
const partnerDocumentStatuses={approved:'Опубликован',pending:'На подтверждении',rejected:'Отклонён'};

function relatedDialog(){
 let dialog=$('#partnerRelatedDialog');
 if(!dialog){
  dialog=document.createElement('dialog');
  dialog.id='partnerRelatedDialog';
  dialog.className='partner-related-dialog';
  document.body.append(dialog);
 }
 return dialog;
}
function renderRelatedPanel(title,content,dialog=relatedDialog()){
 dialog.innerHTML=`<div class="sectionhead"><h2>${esc(title)}</h2><button type="button" data-related-close aria-label="Закрыть">×</button></div>${content}`;
 dialog.querySelector('[data-related-close]').onclick=()=>dialog.close();
 if(!dialog.open)dialog.showModal();
}
function relatedRows(rows){
 return rows.map((row,index)=>`<div class="row"><div><strong>${partnerLinkLabels[row.kind]} · ${esc(row.name)}</strong>
  ${row.status?`<small>${esc(partnerDocumentStatuses[row.status]||row.status)}</small>`:''}
  ${row.blocks?'<small><span class="badge amber">Блокирует перенос</span></small>':''}</div>
  <button type="button" data-related-open="${index}">Открыть →</button></div>`).join('');
}
function bindRelatedRows(dialog,rows,back){
 for(const button of dialog.querySelectorAll('[data-related-open]')){
  button.onclick=()=>openRelatedRecord(rows[Number(button.dataset.relatedOpen)],back);
 }
}
async function openPartnerRelated(id){
 const actor=currentUser;
 const dialog=relatedDialog();
 renderRelatedPanel('Связанные записи','<p role="status">Загрузка…</p>',dialog);
 const pending=dialog.querySelector('[role=status]');
 try{
  const {name,records,restricted}=await api('/partners/'+encodeURIComponent(id)+'/related');
  if(actor!==currentUser||!dialog.open||!pending.isConnected)return;
  renderRelatedPanel('Связанные записи',`<p>${esc(name)}</p>
   ${records.length?relatedRows(records):'<p>Доступных связанных записей пока нет.</p>'}
   ${restricted?'<p class="help">Перенос также блокируют записи, к которым у вас нет доступа.</p>':''}
   <div class="actions">${canAct('documents.moderate')?'<button type="button" data-related-attach>Привязать документ</button>':''}
   <button type="button" data-related-back>Назад к карточке</button></div>`,dialog);
  bindRelatedRows(dialog,records,()=>openPartnerRelated(id));
  dialog.querySelector('[data-related-back]').onclick=()=>dialog.close();
  const attach=dialog.querySelector('[data-related-attach]');
  if(attach)attach.onclick=()=>linkPartnerDocument(id,records);
 }catch(error){if(pending.isConnected)pending.textContent=error.message}
}
async function linkPartnerDocument(id,records){
 const dialog=relatedDialog();
 renderRelatedPanel('Привязать документ','<p role="status">Загрузка документов…</p>',dialog);
 const pending=dialog.querySelector('[role=status]');
 try{
  const {documents}=await api('/documents');
  if(!dialog.open||!pending.isConnected)return;
  const linked=new Set(records.filter(r=>r.kind==='document').map(r=>r.id));
  const optionsList=documents.filter(doc=>!linked.has(doc.id)).map(doc=>[doc.id,doc.name]);
  renderRelatedPanel('Привязать документ',optionsList.length?`<form><label>Документ<select name="document" required>
   <option value="">Выбери документ</option>${options(optionsList,'')}</select></label>
   <p role="alert"></p><div class="actions"><button type="button" data-related-back>Назад</button>
   <button class="primary">Привязать</button></div></form>`:
   '<p>Все доступные файлы уже привязаны или в разделе «Документы» ещё нет файлов.</p><button data-related-back>Назад</button>',dialog);
  dialog.querySelector('[data-related-back]').onclick=()=>openPartnerRelated(id);
  const form=dialog.querySelector('form');
  if(form)form.onsubmit=async event=>{
   event.preventDefault();
   const button=form.querySelector('button.primary');
   button.disabled=true;
   try{await api('/partners/'+encodeURIComponent(id)+'/related/documents','POST',values(form));await openPartnerRelated(id)}
   catch(error){form.querySelector('[role=alert]').textContent=error.message;button.disabled=false}
  };
 }catch(error){if(pending.isConnected)pending.textContent=error.message}
}
async function openRelatedRecord(record,back){
 const dialog=relatedDialog(), id=encodeURIComponent(record.id);
 const backButton='<div class="actions"><button type="button" data-related-back>К связанным записям</button></div>';
 if(record.kind==='contract'){
  renderRelatedPanel('Договор № '+record.name,`<p>${esc(record.status)}</p><div class="actions">
   <a class="link" href="/api/contracts/${id}/pdf">Открыть PDF</a>
   <a class="link" href="/api/contracts/${id}/docx">Скачать DOCX</a></div>${backButton}`,dialog);
 }else if(record.kind==='document'){
  const src='/api/documents/'+id+'/preview';
  const content=record.preview==='image'?`<img src="${src}" alt="${esc(record.name)}">`:
   record.preview?`<iframe src="${src}" title="${esc(record.name)}"></iframe>`:'<p>Этот файл можно открыть после скачивания.</p>';
  renderRelatedPanel(record.name,`<div class="document-viewer">${content}</div>
   <a class="link" href="/api/documents/${id}/download">Скачать</a>${backButton}`,dialog);
 }else{
  try{await loadState()}catch(error){return toast(error.message)}
  if(!dialog.open)return;
  const isDeal=record.kind==='deal';
  const current=(isDeal?db.deals:db.items).find(row=>row.id===record.id);
  if(!current)return toast('Запись недоступна');
  const route=isDeal?[current.loadingAddress,current.unloadingAddress]:[current.from,current.to];
  renderRelatedPanel(current.name,`<p>${route.filter(Boolean).map(esc).join(' → ')}</p>
   <p>${esc(current.status||current.body||'')}${current.cargo?' · '+esc(current.cargo):''}</p>
   <div class="actions"><button type="button" data-related-card>Открыть карточку ${isDeal?'сделки':'заявки'}</button></div>${backButton}`,dialog);
  dialog.querySelector('[data-related-card]').onclick=async()=>{
   dialog.close();
   const base=$('#modal');
   const previous=base.open?[...base.childNodes]:null;
   if(isDeal)await viewDeal(record.id);else itemForm(record.id);
   const button=document.createElement('button');
   button.type='button';button.textContent='К связанным записям';
   button.onclick=()=>{
    if(previous)base.replaceChildren(...previous);
    else closeModal();
    back();
   };
   base.append(button);
  };
 }
 dialog.querySelector('[data-related-back]').onclick=back;
}

function showPartnerMoveDetails(result){
 const dialog=relatedDialog();
 const rows=[];
 renderRelatedPanel('Перенос в базу обзвона',`<p>Перенесено: ${result.moved.length}. Пропущено: ${result.skipped.length}.</p>
  ${(result.details||[]).map(entry=>{
    const rendered=relatedRows(entry.records).replace(/data-related-open="(\d+)"/g,(_,index)=>`data-related-open="${rows.length+Number(index)}"`);
    rows.push(...entry.records);
    return `<section class="partner-move-detail"><h3>${esc(entry.name||'Карточка недоступна')}</h3>
    <p>${esc(entry.reason)}</p>${rendered}
    ${entry.restricted?'<p class="help">Часть связанных записей недоступна по вашим правам.</p>':''}</section>`;
  }).join('')}`,dialog);
 bindRelatedRows(dialog,rows,()=>showPartnerMoveDetails(result));
}
