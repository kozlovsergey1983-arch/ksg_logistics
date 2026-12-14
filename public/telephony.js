async function renderTelephony(root) {
 const actor=currentUser;
 root.innerHTML=heading('Телефония','Подключение оператора и номера сотрудников')
  +'<section class="panel" data-telephony><p role="status">Загрузка настроек…</p></section>';
 const panel=root.querySelector('[data-telephony]');
 try {
  const settings=await api('/telephony/settings');
  if(!panel.isConnected||actor!==currentUser)return;
  panel.innerHTML=`<form>
   <div class="sectionhead"><h2>Подключение</h2><span class="badge gray">Выключена</span></div>
   <label><input type="checkbox" disabled> Разрешить звонки через CRM</label>
   <p class="help">Переключатель станет доступен после подключения оператора.</p>
   <div class="formgrid"><label>Оператор<input name="provider" maxlength="120" value="${esc(settings.provider)}" placeholder="Название оператора"></label></div>
   <h2>Сотрудники и номера</h2><div class="formgrid">
   ${settings.staff.map(user=>`<label>${esc(user.name)}<input type="tel" inputmode="tel" name="number:${esc(user.id)}"
    maxlength="32" value="${esc(user.number)}" placeholder="Мобильный или внутренний номер"></label>`).join('')}
   </div><p data-telephony-error role="alert"></p>
   <div class="actions"><button type="submit" class="primary">Сохранить настройки</button></div>
  </form>`;
  const form=panel.querySelector('form');
  form.onsubmit=async event=>{
   event.preventDefault();
   const button=form.querySelector('button');
   if(button.disabled)return;
   button.disabled=true;
   const error=form.querySelector('[data-telephony-error]');
   error.textContent='';
   try{
    const numbers=Object.fromEntries(settings.staff.map(user=>[user.id,form.elements.namedItem('number:'+user.id).value]));
    const result=await api('/telephony/settings','PUT',{provider:form.elements.provider.value,numbers,revision:settings.revision});
    settings.revision=result.revision;
    if(panel.isConnected)toast('Настройки сохранены');
   }catch(e){if(panel.isConnected)error.textContent=e.message}
   finally{button.disabled=false}
  };
 }catch(error){if(panel.isConnected)panel.textContent=error.message}
}
