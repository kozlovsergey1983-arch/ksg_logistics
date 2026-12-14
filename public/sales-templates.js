const salesTemplateGroups = [
 ['scripts','Скрипты звонков',['Звонок']],
 ['objections','Возражения',['Возражение']],
 ['messages','Сообщения',['Письмо','Сообщение']],
 ['guide','Памятка сотрудника',['Памятка']]
];
const salesTemplateKinds = salesTemplateGroups.flatMap(([, , kinds])=>kinds);
let salesGroup = 'scripts', salesQuery = '';

function salesTemplateButton(action){
 return canOpen('templates')?`<button type="button" class="sales-script-button" onclick="${action}">Скрипт и возражения</button>`:'';
}
function salesLibrary(root, {quick=false,back=null}={}){
 const actor=currentUser;
 let group=quick?'scripts':salesGroup, query=quick?'':salesQuery;
 root.innerHTML=(quick?'<h2>Скрипт и возражения</h2>':heading('Шаблоны','Скрипты, возражения и сообщения для работы с клиентами.',
  canAct('templates.edit')?addbtn('Создать шаблон','openSalesTemplateEditor()'):''))+
  `<div class="sales-library">
   <div class="chips cold-tabs" role="group" aria-label="Раздел шаблонов">${salesTemplateGroups.map(([key,label])=>
    `<button type="button" data-sales-group="${key}" aria-pressed="${group===key}">${label}</button>`).join('')}</div>
   <label>Поиск<input data-sales-search value="${esc(query)}" placeholder="Например, у вас дорого"></label>
   <div class="sales-library-results" data-sales-results aria-live="polite">Загрузка…</div>
  </div>${quick?'<div class="actions"><button type="button" data-sales-back>Назад</button></div>':''}`;
 const target=root.querySelector('[data-sales-results]');
 const search=root.querySelector('[data-sales-search]');
 const tabs=[...root.querySelectorAll('[data-sales-group]')];
 if(quick)root.querySelector('[data-sales-back]').onclick=back||closeModal;
 let library=[];
 function draw(){
  if(!target.isConnected||actor!==currentUser)return;
  const needle=query.trim().toLocaleLowerCase('ru-RU');
  const kinds=salesTemplateGroups.find(([key])=>key===group)[2];
  const found=library.filter(t=>(needle||kinds.includes(t.type))&&
   (!needle||(t.name+' '+t.text).toLocaleLowerCase('ru-RU').includes(needle)));
  target.innerHTML=found.map((t,index)=>`<details class="sales-template">
    <summary><strong>${esc(t.name)}</strong> <small>${esc(t.type)}</small></summary>
    <div class="sales-template-text">${esc(t.text)}</div>
    <div class="actions"><button type="button" data-sales-copy="${index}">Скопировать</button>
    ${!quick&&canAct('templates.edit')?`<button type="button" data-sales-edit="${index}">Изменить</button>`:''}</div>
   </details>`).join('')||'<p class="help">Шаблонов по этому запросу нет.</p>';
  for(const button of target.querySelectorAll('[data-sales-copy]')){
   button.onclick=()=>copySalesText(found[Number(button.dataset.salesCopy)].text);
  }
  for(const button of target.querySelectorAll('[data-sales-edit]')){
   button.onclick=()=>openSalesTemplateEditor(found[Number(button.dataset.salesEdit)].id);
  }
 }
 search.oninput=()=>{query=search.value;if(!quick)salesQuery=query;draw()};
 for(const tab of tabs)tab.onclick=()=>{
  group=tab.dataset.salesGroup;query='';search.value='';
  if(!quick){salesGroup=group;salesQuery=query;rememberWorkspaceLocation()}
  for(const button of tabs)button.setAttribute('aria-pressed',String(button===tab));
  draw();
 };
 api('/templates').then(({templates})=>{library=templates;draw()})
  .catch(error=>{if(target.isConnected)target.textContent=error.message});
}
function showSalesGuide(back){
 if(!canOpen('templates'))return;
 show('');
 salesLibrary($('#modal'),{quick:true,back});
}
async function copySalesText(text){
 try{
  await navigator.clipboard.writeText(text);
  toast('Текст скопирован');
 }catch{
  const area=document.createElement('textarea');
  area.value=text;area.readOnly=true;
  const target=$('#modal').open?$('#modal'):$('#app');
  target.append(area);area.select();
  toast('Текст выделен для копирования');
  area.addEventListener('blur',()=>area.remove(),{once:true});
 }
}
async function openSalesTemplateEditor(id=''){
 if(!canAct('templates.edit'))return;
 try{
  const actor=currentUser;
  const {templates,revision}=await api('/templates');
  if(actor!==currentUser)return;
  const template=templates.find(t=>t.id===id)||{};
  coldForm(id?'Редактировать шаблон':'Новый шаблон',
   field('name','Название',template.name,'text',true)+
   select('type','Раздел',salesTemplateKinds,template.type||'Звонок')+
   `<label class="cold-wide">Текст <textarea name="text" required rows="12">${esc(template.text)}</textarea></label>`,
   async editor=>{
    if(!coldFieldCheck(editor,'name','Укажи название')||!coldFieldCheck(editor,'text','Введи текст шаблона'))return;
    const value=values(editor);
    try{await api('/templates','PUT',{...value,id,revision})}
    catch(error){
     if(error.status!==409)throw error;
     const latest=await api('/templates');
     const saved=latest.templates.find(t=>t.id===id);
     if(id&&(!saved||saved.name!==template.name||saved.type!==template.type||saved.text!==template.text))throw error;
     await api('/templates','PUT',{...value,id,revision:latest.revision});
    }
    closeModal();await loadState();render();toast('Шаблон сохранён');
   });
 }catch(error){toast(error.message)}
}
