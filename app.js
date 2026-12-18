const main=document.querySelector('main'), search=document.querySelector('#search')
const params=new URLSearchParams(location.search), id=params.get('id')||''
const studio=location.pathname==='/admin'
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const button=(label,action,target='',cls='')=>`<button class="${cls}" data-action="${action}" data-id="${esc(target)}">${esc(label)}</button>`
async function post(path,body={},target=id){
 const r=await fetch('/'+path+'?id='+encodeURIComponent(target),{method:'POST',body:body instanceof File?body:JSON.stringify(body)})
 if(!r.ok)throw Error(({400:'Check all fields and password confirmation.',401:'Check your credentials and use a fresh authenticator code if enabled.',403:'Permission denied. Check role and configured origin.',409:'Name already taken or resource busy.',413:'File exceeds the upload limit',422:'Use an H.264 MP4 with optional AAC audio. Check available storage.',429:'Try again in a minute.'})[r.status]||'Request failed. Check fields and connection.')
 return r.json()
}
// Find the video codec in an MP4's moov box without uploading it.
async function codec(file){
 const read=async(at,n)=>new Uint8Array(await file.slice(at,at+n).arrayBuffer())
 for(let at=0;at+8<=file.size;){
  const head=await read(at,16), view=new DataView(head.buffer)
  let size=view.getUint32(0)
  const type=String.fromCharCode(...head.subarray(4,8))
  if(size===1&&head.length>=16)size=Number(view.getBigUint64(8))
  else if(size===0)size=file.size-at
  if(size<8)return null
  if(type==='moov'){
   if(size>64*1048576)return null
   const text=new TextDecoder('latin1').decode(await read(at,size))
   return /hvc1|hev1/.test(text)?'hevc':/avc1|avc3/.test(text)?'h264':'other'
  }
  at+=size
 }
 return null
}
const uploadErrors={401:'Sign in again to upload.',409:'Too many uploads in progress. Try again shortly.',413:'File exceeds the upload limit',422:'Use an H.264 MP4 with optional AAC audio. Check available storage.',503:'Storage unavailable. Try again shortly.'}
function send(query,body,onProgress){
 return new Promise((resolve,reject)=>{
  const x=new XMLHttpRequest()
  x.open('POST','/upload?'+query)
  x.responseType='json'
  if(onProgress)x.upload.onprogress=e=>onProgress(e.loaded)
  x.onload=()=>x.status===200?resolve(x.response):reject(Object.assign(Error(uploadErrors[x.status]||'Upload failed. Check your connection.'),{status:x.status}))
  x.onerror=()=>reject(Object.assign(Error('Upload failed. Check your connection.'),{status:0}))
  x.send(body)
 })
}
const mb=n=>(n/1e6).toFixed(n<1e8?1:0)
// Send a file in parts so each request stays under the proxy's body
// limit. A failed part is retried from the same offset.
async function upload(file,show){
 show({text:'Checking file…'})
 const kind=await codec(file).catch(()=>null)
 if(kind==='hevc')throw Error('This video is H.265 (HEVC). Convert it to H.264 first, or set iPhone Settings → Camera → Formats → Most Compatible.')
 if(kind==='other')throw Error('This MP4 is not H.264. Convert it to H.264 with optional AAC audio first.')
 const {upload:token,partSize}=await send('size='+file.size)
 const began=Date.now()
 const report=sent=>{
  const seconds=(Date.now()-began)/1000, rate=seconds>1?sent/seconds:0
  const left=rate?Math.ceil((file.size-sent)/rate):null
  show({sent,total:file.size,text:'Uploading '+mb(sent)+' of '+mb(file.size)+' MB'+(rate?' · '+mb(rate)+' MB/s':'')+(left!==null?' · about '+(left>90?Math.ceil(left/60)+' min':left+' s')+' left':'')})
 }
 for(let offset=0;offset<file.size;){
  const end=Math.min(file.size,offset+partSize)
  for(let attempt=1;;attempt++){
   try{await send('upload='+token+'&offset='+offset,file.slice(offset,end),loaded=>report(offset+loaded));break}
   catch(e){
    if(attempt>=5||[401,404,413,422].includes(e.status))throw e
    for(let wait=2*attempt;wait>0;wait--){
     show({sent:offset,total:file.size,text:'Connection lost. Retrying in '+wait+' s (attempt '+(attempt+1)+' of 5)'})
     await new Promise(r=>setTimeout(r,1000))
    }
   }
  }
  offset=end
  report(offset)
 }
 show({text:'Upload complete. Checking video and making the poster…'})
 return send('upload='+token+'&finish=1')
}
const jobLabel=job=>({queued:'waiting to encode',encoding:'encoding…',ready:'ready',failed:'encoding failed',offline:'offline',broadcasting:'live now'})[job]||job
const card=v=>`<a class="card" href="/watch?id=${v.id}">${v.kind==='live'?'<span class="live">● LIVE</span>':`<img loading="lazy" alt="" src="/poster?id=${v.id}">`}<div><small>${v.featured?'★ FEATURED · ':''}${esc(v.category)}</small><h3>${v.format==='episode'?esc(v.series)+' · S'+v.season+' E'+v.episode+' · ':''}${esc(v.title)}</h3><span class="muted">${esc(v.channel)} · ${v.views} views</span></div></a>`
async function start(){
 const r=await fetch('/api?id='+encodeURIComponent(id))
 const {role,owner,workers=[],setupRequired,profile,canLive,player,videos,comments,audit,name,users,lists,follows,progress,library}=await r.json()
 const admin=role==='admin'||role==='super', current=videos.find(v=>v.id===id)
 let category='',sort=params.get('tab')||'Latest',group=params.get('series')||'',saved=JSON.parse(localStorage.saved||'[]')
 search.hidden=studio
 const accountLink=document.createElement('a')
 accountLink.href='/account'
 accountLink.textContent=name||role||'Sign in'
 document.querySelector('header').append(accountLink)
 search.value=params.get('q')||''
 function home(){
  let list=videos.filter(v=>v.status==='public'&&(!category||v.category===category)&&[v.series,v.channel,v.title,v.description,v.category].join(' ').toLowerCase().includes(search.value.toLowerCase()))
  let picker=''
  const options=(items,label)=>'<select id="group" aria-label="'+label+'"><option value="">'+label+'</option>'+[...new Set(items)].map(x=>'<option value="'+esc(x)+'" '+(x===group?'selected':'')+'>'+esc(x)+'</option>').join('')+'</select>'
  if(sort==='Series'){
   list=list.filter(v=>v.format==='episode')
   picker=options(list.map(x=>x.series),'All series')
   list=list.filter(x=>!group||x.series===group).sort((a,b)=>a.series.localeCompare(b.series)||a.season-b.season||a.episode-b.episode)
  }
  if(sort==='Shorts')list=list.filter(v=>v.format==='short')
  if(sort==='Movies')list=list.filter(v=>v.format==='movie')
  if(sort==='Subscriptions')list=list.filter(v=>follows.includes(v.channel))
  if(sort==='Playlists'){
   picker=options(lists.map(x=>x.list),'All playlists')
   list=lists.filter(x=>!group||x.list===group).map(x=>list.find(v=>v.id===x.video)).filter(Boolean)
  }
  if(sort==='Continue')list=progress.filter(x=>x.seconds>0).map(x=>list.find(v=>v.id===x.video)).filter(Boolean)
  if(sort==='Popular')list.sort((a,b)=>b.views-a.views)
  if(sort==='Saved')list=list.filter(v=>saved.includes(v.id))
  if(sort==='Live')list=list.filter(v=>v.kind==='live')
  main.innerHTML=`${videos.length?'':'<section class="hero"><strong>GET NETWORK</strong><h1>GET.live</h1>New videos and broadcasts will appear here.</section>'}
  <nav>${['Latest','Popular','Live','Movies','Series','Shorts','Saved',...(name?['Subscriptions','Playlists','Continue']:[])].map(s=>button(s,'sort',s,s===sort?'on':'')).join('')}<select aria-label="Category"><option value="">All categories</option>${[...new Set(videos.filter(v=>v.status==='public').map(v=>v.category))].map(c=>`<option ${category===c?'selected':''}>${esc(c)}</option>`).join('')}</select>${picker}</nav>
  <div class="grid">${list.map(card).join('')|| (videos.length?'No matching videos.':'')}</div>`
  const select=main.querySelector('#group')
  if(select)select.onchange=e=>{group=e.target.value;home()}
  main.querySelector('select').onchange=e=>{category=e.target.value;home()}
 }
 search.oninput=()=>{if(location.pathname==='/')home()}
 search.onkeydown=e=>{if(e.key==='Enter')location.href='/?q='+encodeURIComponent(search.value)}
 const password='<label>Password<input name="password" type="password" autocomplete="new-password" required minlength="12" maxlength="128" placeholder="At least 12 characters"></label><label>Confirm password<input name="confirm" type="password" autocomplete="new-password" required></label>'
 const identity='<label>Full name<input name="full" required maxlength="100" autocomplete="name"></label><label>Email address<input name="email" type="email" autocomplete="email" required maxlength="254"></label><label>Username<input name="name" required autocomplete="username" pattern="[a-z0-9_]{3,32}" placeholder="3–32 lowercase letters, digits or underscores"></label>'
 const identifier='<label>Username or email<input name="name" autocomplete="username" required maxlength="254"></label>'
 const code='<label>Authenticator code<input name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" placeholder="Only if two-factor authentication is enabled"></label>'
 const currentPassword='<label>Current password<input name="current" type="password" required autocomplete="current-password"></label>'+(profile?.twoFactor?code:'')
 const login=`<form id="login"><h2>Sign in</h2>${identifier}<label>Password<input name="password" type="password" required autocomplete="current-password"></label>${code}<label><input name="remember" type="checkbox"> Remember me for 30 days</label><br><button class="on">Sign in</button> <button type="button" data-action="passkey">Use passkey</button></form>
 <details><summary>Forgot password?</summary><form id="recover">${identifier}<label>One-time recovery code<input name="recovery" type="password" required></label><p>This also removes your passkeys and authenticator.</p>${password}<button>Reset password</button></form></details>`
 const key='<label>Administrator key<input name="key" type="password" autocomplete="off" required></label>'
 const setup=`<form id="setup"><small>GET.LIVE STUDIO</small><h2>Create Super Admin</h2><p>Use the key from your Mac mini to set up the first administrator.</p>${key}${identity}${password}<button class="on">Create Super Admin</button></form>`
 const staffForm=`<details><summary>Add staff account</summary><form id="staff">${identity}<label>Role<select name="access"><option>admin</option><option>editor</option><option>moderator</option></select></label>${password}<button>Create staff account</button></form></details>`
 const security=`<form id="password"><h2>Change password</h2>${currentPassword}${password}<button>Update password</button></form>`+(profile?`<form id="security"><h2>Account security</h2><p>${esc(profile.full)} · ${esc(profile.email)}</p><p>Two-factor authentication is ${profile.twoFactor?'on':'off'} · ${profile.keys} passkeys</p>${currentPassword}<select name="action"><option value="${profile.twoFactor?'disable':'enable'}">${profile.twoFactor?'Disable':'Enable'} authenticator</option><option value="register">Add passkey</option><option value="clear">Remove all passkeys</option></select><button>Continue</button></form>`:'')
 async function useKey(fields,register){
   if(!window.PublicKeyCredential||!PublicKeyCredential.parseRequestOptionsFromJSON||!PublicKeyCredential.prototype.toJSON)throw Error('Use an updated browser on HTTPS or localhost for passkeys.')
   const {options,ticket}=await post('passkey',{...fields,action:register?'register':'begin'})
   const credential=register?await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)}):await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)})
   await post('passkey',{ticket,response:credential.toJSON(),action:register?'finishRegister':'finish',remember:fields.remember,code:fields.code})
   location.href=register?'/account':'/admin'
 }
 if(location.pathname==='/account'||(studio&&role==='viewer')){
  const fields='<label>Username<input required pattern="[a-z0-9_]{3,32}" name="name" placeholder="3–32 lowercase letters, numbers or underscores"></label><label>Password<input required minlength="12" type="password" name="password" placeholder="At least 12 characters"></label>'
  main.innerHTML=role?'<section class="box"><h2>'+esc(name||role)+'</h2><p>'+role+'</p>'+(role==='viewer'?'<p>A Studio administrator can grant creator access.</p>':'<a href="/admin" class="btn">Open Studio</a> ')+button('Sign out','logout')+'</section>'+(name?security:''):login+'<form id="signup"><h2>Create viewer account</h2>'+fields+'<button>Register</button></form>'
 }else if(studio){
  if(!role)main.innerHTML='<section class="auth">'+(setupRequired?setup:'<h2>GET<b>.live</b> Studio</h2>'+login)+'<details><summary>Emergency or editor key</summary><form id="loginKey">'+key+'<button>Use key</button></form></details></section>'
  else if(role==='moderator')main.innerHTML='<h2>Moderation</h2>'+button('Sign out','logout')+comments.map(c=>'<div class="box"><p>'+esc(c.body)+'</p>'+(c.approved?'':button('Approve','approve',c.id))+button('Remove','remove',c.id)+'</div>').join('')
  else{
   main.innerHTML=`<nav><h2>Studio · ${role==='super'?'Super Admin':role}</h2><a class="btn" href="/admin">Library</a>${admin&&canLive?'<a class="btn" href="/admin?new=1">New live stream</a>':''}${button('Sign out','logout')}</nav>`
   if(owner)main.innerHTML+=setupRequired?setup:staffForm
   const titleOf=id=>videos.find(v=>v.id===id)?.title
   const summary=list=>list.map(w=>w.name+' · '+(w.online?(w.video?'Encoding '+(titleOf(w.video)||'a title'):'Idle'):'Offline')).join(' | ')
   if(owner&&workers.length)main.innerHTML+='<section class="box row"><b>Encoding workers</b> <span id="workerStatus" role="status">'+esc(summary(workers))+'</span></section>'
   // Keep worker and per-title encoding states current without a reload.
   // Poll every 5 seconds while anything is queued or encoding.
   let busyJobs=videos.some(v=>['queued','encoding'].includes(v.job)),timer
   async function refreshStatus(){
    clearTimeout(timer)
    if(!document.hidden)try{
     const response=await fetch('/api?workers=1',{cache:'no-store',signal:AbortSignal.timeout(10000)})
     if(!response.ok)throw Error()
     const data=await response.json()
     const panel=document.getElementById('workerStatus')
     if(panel)panel.textContent=data.workers?.length?summary(data.workers):'Status unavailable · retrying'
     for(const {id,job} of data.jobs||[]){
      const label=document.querySelector('[data-job="'+id+'"]')
      if(label)label.textContent=jobLabel(job)
     }
     busyJobs=(data.jobs||[]).some(j=>['queued','encoding'].includes(j.job))
    }catch{
     const panel=document.getElementById('workerStatus')
     if(panel)panel.textContent='Status unavailable · retrying'
    }
    timer=setTimeout(refreshStatus,busyJobs?5000:15000)
   }
   timer=setTimeout(refreshStatus,busyJobs?5000:15000)
   document.addEventListener('visibilitychange',refreshStatus)
   if(current||params.has('new')){
    const v=current||{}
    main.innerHTML+=`<form id="save"><h2>${current?'Edit details':'New live stream'}</h2>${['title','channel','category'].map(k=>`<label>${k}<input required name="${k}" maxlength="${k==='title'?120:k==='channel'?60:40}" value="${esc(v[k])}"></label>`).join('')}
    ${v.kind==='video'?'<label>Type<select name="format">'+['video','movie','episode','short'].map(t=>'<option '+(v.format===t?'selected':'')+'>'+t+'</option>').join('')+'</select></label><label>Series name<input name="series" maxlength="120" value="'+esc(v.series)+'"></label><label>Season<input name="season" type="number" min="0" value="'+v.season+'"></label><label>Episode<input name="episode" type="number" min="0" value="'+v.episode+'"></label>':''}
    <label>Description<textarea name="description" maxlength="3000" rows="5">${esc(v.description)}</textarea></label>
    ${admin?'<label>Visibility<select name="status"><option>draft</option><option '+(v.status==='public'?'selected':'')+'>public</option></select></label><label><input type="checkbox" name="featured" '+(v.featured?'checked':'')+'> Feature on homepage</label><br>':''}
    <button class="on">Save changes</button></form>`
   }else{
    main.innerHTML+=`<section class="box"><h2>${videos.length} titles · ${videos.filter(v=>v.status==='draft').length} drafts · ${videos.reduce((a,v)=>a+v.views,0)} views</h2></section>
    <form id="upload"><label>Upload a draft · MP4 (H.264 / AAC)<input name="file" required type="file" accept="video/mp4"></label><button class="on">Upload video</button><progress id="uploadBar" hidden max="1" value="0"></progress><p id="uploadStatus" class="muted" role="status" aria-live="polite"></p></form>
    ${videos.filter(v=>role!=='creator'||v.owner===name).map(v=>`<div class="box row"><small>${v.status} · ${v.kind} · <span data-job="${v.id}">${jobLabel(v.job)}</span></small><strong>${esc(v.title)}</strong> ${v.views} views <a class="btn" href="/watch?id=${v.id}">Preview</a>${admin||v.status==='draft'?'<a class="btn" href="/admin?id='+v.id+'">Edit</a>':''}${admin&&v.job==='failed'?button('Retry','retry',v.id):''}${admin&&v.kind==='live'?'<code>/ingest?id='+v.id+'</code>':''}${admin?button('Delete','delete',v.id,'danger'):''}</div>`).join('')}
    ${admin?'<h2>Accounts</h2>'+(library?button('Scan library','scan'):'')+users.map(u=>'<div class="box row">'+esc(u.name)+' · '+u.access+' '+(u.access==='super'||u.name===name?[]:u.managed?(owner?['admin','editor','moderator','blocked']:[]):['viewer','creator','blocked']).filter(x=>x!==u.access).map(x=>button(x,'access',u.name)).join('')+'</div>').join(''):''}
    ${admin?'<h2>Moderation</h2>'+comments.map(c=>`<div class="box"><b>${esc(videos.find(v=>v.id===c.video)?.title)}</b><p>${esc(c.body)}</p>${c.approved?'':button('Approve','approve',c.id)} ${button('Remove','remove',c.id)}</div>`).join('')+'<details><summary>Recent activity</summary>'+audit.map(a=>`<p>${new Date(a.at).toLocaleString()} · ${a.role} · ${a.action} · ${esc(a.target)}</p>`).join('')+'</details>':''}`
   }
  }
 }else if(location.pathname==='/watch'){
  const v=current
  if(!v){main.textContent='Video unavailable';return}
  document.title=v.title+' | GET.live'
  main.innerHTML=`<div class="watch"><section>${v.kind==='live'&&!v.hls?player?`<iframe allowfullscreen title="Broadcast" src="${player}/${id}/"></iframe>`:'<div class="live">Offline · Refresh when live</div>':`<video controls playsinline preload="metadata" ${v.kind==='video'?'poster="/poster?id='+id+'"':''}></video>`}
  <h2>${esc(v.title)}</h2><div class="row"><a href="/?q=${encodeURIComponent(v.channel)}"><b>${esc(v.channel)}</b></a> · ${v.views} views ${button(saved.includes(id)?'Saved':'Save','bookmark')} ${button('Copy link','share')}</div>
  ${v.format==='episode'?'<a class="btn" href="/?tab=Series&series='+encodeURIComponent(v.series)+'">'+esc(v.series)+' · S'+v.season+' E'+v.episode+'</a>':''}
  ${name&&v.status==='public'?button(follows.includes(v.channel)?'Unsubscribe':'Subscribe','follow')+button('Add to playlist','add')+lists.filter(x=>x.video===id).map(x=>button('Remove from '+x.list,'removeList',x.list)).join(''):''}
  <p class="box">${esc(v.description)}</p>
  <form id="comment"><label>Comments<textarea required maxlength="500" name="body" placeholder="Submit for review"></textarea></label><button>Submit</button></form>
  ${comments.filter(c=>c.video===id&&c.approved).map(c=>'<p class="box">'+esc(c.body)+'</p>').join('')}</section><aside><h2>Up next</h2>${videos.filter(x=>x.id!==id&&x.status==='public').slice(0,8).map(card).join('')}</aside></div>`
  const el=main.querySelector('video')
  if(el){
   if(v.hls&&el.canPlayType('application/vnd.apple.mpegurl'))el.src=v.hls
   else if(v.hls&&window.Hls?.isSupported()){
    const h=new Hls()
    h.loadSource(v.hls)
    h.attachMedia(el)
    h.on(Hls.Events.ERROR,(_,err)=>{if(err.fatal&&v.mp4){h.destroy();el.src=v.mp4}})
   }else if(v.mp4)el.src=v.mp4
   else el.replaceWith('This browser needs HLS support. Check the player installation.')
   if(v.format==='short'){
    el.style.aspectRatio='9 / 16'
    el.style.maxWidth='410px'
    el.style.margin='auto'
    const shorts=videos.filter(x=>x.format==='short'&&x.status==='public')
    const next=shorts[(shorts.indexOf(v)+1)%shorts.length]
    if(next&&next!==v){
     el.insertAdjacentHTML('afterend','<a class="btn" href="/watch?id='+next.id+'">Next short →</a>')
     el.onended=()=>location.href='/watch?id='+next.id
    }
   }
   if(name&&v.status==='public'&&v.mp4){
    el.onloadedmetadata=()=>{const at=progress.find(x=>x.video===id)?.seconds;if(at&&at<el.duration)el.currentTime=at}
    const sync=()=>post('progress',{seconds:el.ended?0:el.currentTime}).catch(()=>{})
    el.onpause=sync
    el.addEventListener('ended',sync)
    setInterval(()=>{if(!el.paused)sync()},10000)
   }
  }
  const count=()=>post('view').catch(()=>{})
  if(v.status==='public'){
    if(v.kind==='live'){if(v.hls||player)count()}
    else main.querySelector('video').addEventListener('playing',count,{once:true})
  }
 }else home()
 main.onclick=async e=>{
  const {action,id:target}=e.target.dataset
  try{
   if(action==='passkey'){const f=new FormData(e.target.form);await useKey({remember:f.get('remember'),code:f.get('code')},false);return}
   if(action==='access'){await post('access',{access:e.target.textContent},target);location.reload()}
   if(action==='retry'||action==='scan'){await post(action,{},target);location.reload()}
   if(action==='follow'){await post('follow',{remove:follows.includes(current.channel)});location.reload()}
   if(action==='add'||action==='removeList'){
    const list=target||prompt('Playlist name')
    if(list){await post('list',{list,remove:!!target});location.reload()}
   }
   if(action==='sort'){sort=target;group='';home()}
   if(action==='bookmark'){
    saved=saved.includes(id)?saved.filter(x=>x!==id):saved.concat(id)
    localStorage.saved=JSON.stringify(saved)
    e.target.textContent=saved.includes(id)?'Saved':'Save'
   }
   if(action==='share'){await navigator.clipboard.writeText(location.href);e.target.textContent='Copied'}
   if(action==='delete'&&!confirm('Permanently delete this title, its media and comments?'))return
   if(['delete','logout','approve','remove'].includes(action)){
    await post(['approve','remove'].includes(action)?'moderate':action,{approve:action==='approve'},target)
    location.href=action==='logout'?'/':'/admin'
   }
  }catch(err){alert(err.message)}
 }
 main.onsubmit=async e=>{
  e.preventDefault()
  const form=e.target, fields=Object.fromEntries(new FormData(form)), btn=form.querySelector('button'), old=btn.textContent
  btn.disabled=true;btn.textContent='Working…'
  try{
   if(form.id==='save')fields.status||='draft'
   if(fields.confirm!==undefined&&fields.password!==fields.confirm)throw Error('Passwords must match.')
   if(fields.action==='register'){await useKey(fields,true);return}
   const status=document.getElementById('uploadStatus'), bar=document.getElementById('uploadBar')
   const show=({text,sent,total})=>{
    status.textContent=text
    bar.hidden=false
    if(total){bar.max=total;bar.value=sent}else bar.removeAttribute('value')
   }
   if(form.id==='upload')btn.textContent='Uploading…'
   const result=form.id==='upload'?await upload(fields.file,show).catch(e=>{bar.hidden=true;status.textContent='';throw e}):await post(form.id==='loginKey'?'login':form.id,fields.file||fields)
   if(result.recovery){
    main.innerHTML=`<section class="box auth"><h2>Save the recovery code</h2><p>Store this one-time code in a password manager. It replaces any previous code for this account.</p><p><code>${esc(result.recovery)}</code></p><br><a class="btn on" href="/admin">Continue to Studio</a></section>`
    return
   }
   if(result.secret){
    main.innerHTML=`<form id="security"><h2>Connect your authenticator</h2><p>Enter this setup key manually as a time-based account in your authenticator.</p><p><code>${result.secret}</code></p><input type="hidden" name="ticket" value="${result.ticket}"><input type="hidden" name="action" value="confirm">${code}<button>Confirm and sign out</button></form>`
    return
   }
   if(['password','security','recover'].includes(form.id)){location.href='/account';return}
   if(form.id==='comment'){form.reset();alert('Submitted for review')}
   else if(location.pathname==='/account')location.href='/'
   else location.href=form.id==='upload'?'/admin?id='+result.id:'/admin'
  }catch(err){alert(err.message)}
  finally{btn.disabled=false;btn.textContent=old}
 }
}
start().catch(()=>main.textContent='Unable to load GET.live. Please refresh.')
