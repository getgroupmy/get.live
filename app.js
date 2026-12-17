const main=document.querySelector('main'), search=document.querySelector('#search')
const params=new URLSearchParams(location.search), id=params.get('id')||''
const studio=location.pathname==='/admin'
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const button=(label,action,target='',cls='')=>`<button class="${cls}" data-action="${action}" data-id="${esc(target)}">${esc(label)}</button>`
async function post(path,body={},target=id){
 const r=await fetch('/'+path+'?id='+encodeURIComponent(target),{method:'POST',body:body instanceof File?body:JSON.stringify(body)})
 if(!r.ok)throw Error(({401:'Sign in with a valid key',403:'Permission denied. Check role and configured origin.',409:'Upload in progress. Try again shortly.',413:'File exceeds the upload limit',422:'Use an H.264 MP4 with optional AAC audio. Check available storage.',429:'Try again in a minute.'})[r.status]||'Request failed. Check fields and connection.')
 return r.json()
}
const card=v=>`<a class="card" href="/watch?id=${v.id}">${v.kind==='live'?'<span class="live">● LIVE</span>':`<img loading="lazy" alt="" src="/poster?id=${v.id}">`}<div><small>${v.featured?'★ FEATURED · ':''}${esc(v.category)}</small><h3>${esc(v.title)}</h3><span class="muted">${esc(v.channel)} · ${v.views} views</span></div></a>`
async function start(){
 const r=await fetch('/api?id='+encodeURIComponent(id))
 const {role,player,videos,comments,audit}=await r.json()
 const admin=role==='admin', current=videos.find(v=>v.id===id)
 let category='',sort='Latest',saved=JSON.parse(localStorage.saved||'[]')
 search.hidden=studio
 search.value=params.get('q')||''
 function home(){
  let list=videos.filter(v=>v.status==='public'&&(!category||v.category===category)&&[v.channel,v.title,v.description,v.category].join(' ').toLowerCase().includes(search.value.toLowerCase()))
  if(sort==='Popular')list.sort((a,b)=>b.views-a.views)
  if(sort==='Saved')list=list.filter(v=>saved.includes(v.id))
  if(sort==='Live')list=list.filter(v=>v.kind==='live')
  main.innerHTML=`${videos.length?'':'<section class="hero"><strong>GET NETWORK</strong><h1>GET.live</h1>New videos and broadcasts will appear here.</section>'}
  <nav>${['Latest','Popular','Live','Saved'].map(s=>button(s,'sort',s,s===sort?'on':'')).join('')}<select aria-label="Category"><option value="">All categories</option>${[...new Set(videos.filter(v=>v.status==='public').map(v=>v.category))].map(c=>`<option ${category===c?'selected':''}>${esc(c)}</option>`).join('')}</select></nav>
  <div class="grid">${list.map(card).join('')|| (videos.length?'No matching videos.':'')}</div>`
  main.querySelector('select').onchange=e=>{category=e.target.value;home()}
 }
 search.oninput=()=>{if(location.pathname==='/')home()}
 search.onkeydown=e=>{if(e.key==='Enter')location.href='/?q='+encodeURIComponent(search.value)}
 if(studio){
  if(!role)main.innerHTML='<form id="login"><h2>GET<b>.live</b> Studio</h2><label>Admin or editor key<input required type="password" name="key"></label><button class="on">Sign in</button></form>'
  else{
   main.innerHTML=`<nav><h2>Studio · ${role}</h2><a class="btn" href="/admin">Library</a>${admin&&player?'<a class="btn" href="/admin?new=1">New live stream</a>':''}${button('Sign out','logout')}</nav>`
   if(current||params.has('new')){
    const v=current||{}
    main.innerHTML+=`<form id="save"><h2>${current?'Edit details':'New live stream'}</h2>${['title','channel','category'].map(k=>`<label>${k}<input required name="${k}" maxlength="${k==='title'?120:k==='channel'?60:40}" value="${esc(v[k])}"></label>`).join('')}
    <label>Description<textarea name="description" maxlength="3000" rows="5">${esc(v.description)}</textarea></label>
    ${admin?'<label>Visibility<select name="status"><option>draft</option><option '+(v.status==='public'?'selected':'')+'>public</option></select></label><label><input type="checkbox" name="featured" '+(v.featured?'checked':'')+'> Feature on homepage</label><br>':''}
    <button class="on">Save changes</button></form>`
   }else{
    main.innerHTML+=`<section class="box"><h2>${videos.length} titles · ${videos.filter(v=>v.status==='draft').length} drafts · ${videos.reduce((a,v)=>a+v.views,0)} views</h2></section>
    <form id="upload"><label>Upload a draft · MP4 (H.264 / AAC)<input name="file" required type="file" accept="video/mp4"></label><button class="on">Upload video</button></form>
    ${videos.map(v=>`<div class="box row"><small>${v.status} · ${v.kind}</small><strong>${esc(v.title)}</strong> ${v.views} views <a class="btn" href="/watch?id=${v.id}">Preview</a>${admin||v.status==='draft'?'<a class="btn" href="/admin?id='+v.id+'">Edit</a>':''}${admin?button('Delete','delete',v.id,'danger'):''}</div>`).join('')}
    ${admin?'<h2>Moderation</h2>'+comments.map(c=>`<div class="box"><b>${esc(videos.find(v=>v.id===c.video)?.title)}</b><p>${esc(c.body)}</p>${c.approved?'':button('Approve','approve',c.id)} ${button('Remove','remove',c.id)}</div>`).join('')+'<details><summary>Recent activity</summary>'+audit.map(a=>`<p>${new Date(a.at).toLocaleString()} · ${a.role} · ${a.action} · ${esc(a.target)}</p>`).join('')+'</details>':''}`
   }
  }
 }else if(location.pathname==='/watch'){
  const v=current
  if(!v){main.textContent='Video unavailable';return}
  document.title=v.title+' | GET.live'
  main.innerHTML=`<div class="watch"><section>${v.kind==='live'?`<iframe allowfullscreen title="Broadcast" src="${player}/${id}/"></iframe>`:`<video controls playsinline preload="metadata" poster="/poster?id=${id}" src="/media?id=${id}"></video>`}
  <h2>${esc(v.title)}</h2><div class="row"><a href="/?q=${encodeURIComponent(v.channel)}"><b>${esc(v.channel)}</b></a> · ${v.views} views ${button(saved.includes(id)?'Saved':'Save','bookmark')} ${button('Copy link','share')}</div>
  <p class="box">${esc(v.description)}</p>
  <form id="comment"><label>Comments<textarea required maxlength="500" name="body" placeholder="Submit for review"></textarea></label><button>Submit</button></form>
  ${comments.filter(c=>c.video===id&&c.approved).map(c=>'<p class="box">'+esc(c.body)+'</p>').join('')}</section><aside><h2>Up next</h2>${videos.filter(x=>x.id!==id&&x.status==='public').slice(0,8).map(card).join('')}</aside></div>`
  const count=()=>post('view').catch(()=>{})
  if(v.status==='public'){
    if(v.kind==='live')count()
    else main.querySelector('video').addEventListener('playing',count,{once:true})
  }
 }else home()
 main.onclick=async e=>{
  const {action,id:target}=e.target.dataset
  try{
   if(action==='sort'){sort=target;home()}
   if(action==='bookmark'){
    saved=saved.includes(id)?saved.filter(x=>x!==id):saved.concat(id)
    localStorage.saved=JSON.stringify(saved)
    e.target.textContent=saved.includes(id)?'Saved':'Save'
   }
   if(action==='share'){await navigator.clipboard.writeText(location.href);e.target.textContent='Copied'}
   if(action==='delete'&&!confirm('Permanently delete this title, its media and comments?'))return
   if(['delete','logout','approve','remove'].includes(action)){
    await post(['approve','remove'].includes(action)?'moderate':action,{approve:action==='approve'},target)
    location.href='/admin'
   }
  }catch(err){alert(err.message)}
 }
 main.onsubmit=async e=>{
  e.preventDefault()
  const form=e.target, fields=Object.fromEntries(new FormData(form)), btn=form.querySelector('button'), old=btn.textContent
  btn.disabled=true;btn.textContent='Working…'
  try{
   if(form.id==='save')fields.status||='draft'
   const result=await post(form.id,fields.file||fields)
   if(form.id==='comment'){form.reset();alert('Submitted for review')}
   else location.href=form.id==='upload'?'/admin?id='+result.id:'/admin'
  }catch(err){alert(err.message)}
  finally{btn.disabled=false;btn.textContent=old}
 }
}
start().catch(()=>main.textContent='Unable to load GET.live. Please refresh.')
