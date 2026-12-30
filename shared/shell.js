import {icon} from './icons.js'
const host=window.desktop, tools=document.getElementById('desktopTools')
const safe=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
if(tools&&host){
 tools.innerHTML=`<button id="ir-btn" type="button" aria-label="桌面设置" title="桌面设置">${icon('settings-2')}<span>设置</span></button>`
 const d=document.createElement('dialog')
 d.id='ir-modal';d.setAttribute('aria-label','桌面设置');document.body.append(d)
 const choice=(id,values)=>`<div class="ir-choice"><select id="${id}">${values.map(([k,t])=>`<option value="${safe(k)}">${safe(t)}</option>`).join('')}</select><span class="select-arrow">${icon('chevron-down')}</span></div>`
 async function open(){
   const config=await host.settings()
   const mac=config.platform==='darwin',code=config.product==='code'
   d.innerHTML=`<form id="ir-form">
   <div class="ir-row"><h2>桌面设置</h2><button type="button" aria-label="关闭桌面设置" id="ir-close">${icon('x')}</button></div>
   <label for="ir-keys">选中文字后送入${code?'验收清单':'文稿校对'}</label>
   ${choice('ir-keys',config.shortcuts.map(k=>[k,k?k.replace('CommandOrControl',mac?'Command':'Ctrl'):'不开启全局快捷键']))}
   <p>仅在按键时读取当前选区，不读取剪贴板历史。${mac?'系统可能要求允许辅助功能。':''}应用不支持选区时，请直接粘贴。</p>
   <label class="ir-line"><input type="checkbox" id="ir-tray"> 关闭窗口后在菜单栏或托盘保留本轮</label>
   <p>开启后使用托盘菜单退出。完全退出时，${code?'断开项目并清除本轮记录。':'清除文稿和本轮核对记录。'}</p>
   ${code?'<label class="ir-line"><input type="checkbox" id="ir-alert"> 窗口在后台时提醒新的失败或过期项</label>':''}
   <div class="ir-row"><label for="ir-model">本机语义复核 · 可选</label><button type="button" id="ir-find">查找模型</button></div>
   ${choice('ir-model',[['','仅使用离线规则'],...(config.model?[[config.model,config.model]]:[])])}
   <p>可使用已安装的 Ollama 模型。查找只访问本机 11434 端口。点击${code?'模型拆分时，将本轮输入内容':'语义复核时，将两份文稿和修改要求'}发送给所选服务。请确认本机服务可信、已关闭云端功能。</p>
   <p id="ir-status" role="status"></p>
   <div class="ir-row"><button type="button" id="ir-cancel">取消</button><button type="submit" class="ir-primary">保存设置</button></div></form>`
   const field=n=>d.querySelector('#ir-'+n)
   field('keys').value=config.hotkey;field('tray').checked=config.background;field('model').value=config.model
   if(code)field('alert').checked=config.notifications
   field('close').onclick=field('cancel').onclick=()=>d.close()
   const form=field('form')
   field('find').onclick=async e=>{
     const btn=e.currentTarget;btn.disabled=true;field('status').textContent='正在检查本机服务…'
     const listing=await host.models()
     if(form!==field('form'))return
     btn.disabled=false
     if(!listing.ok){field('status').textContent=listing.error;return}
     const picked=field('model').value
     field('model').replaceChildren(new Option('仅使用离线规则',''),...listing.models.map(name=>new Option(name,name)))
     if(listing.models.includes(picked))field('model').value=picked
     field('status').textContent=listing.models.length?'请选择已有模型，然后保存。':'没有找到可用的本地模型。'
   }
   form.onsubmit=async e=>{
     e.preventDefault()
     const v=await host.configure({hotkey:field('keys').value,background:field('tray').checked,notifications:code&&field('alert').checked,model:field('model').value})
     if(!v.ok){field('status').textContent=v.error;return}
     d.close()
     window.dispatchEvent(new CustomEvent('desktop-settings',{detail:v}))
   }
   d.showModal()
 }
 tools.querySelector('button').addEventListener('click',open)
}

