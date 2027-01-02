import {studio} from './studio.mjs'
import {streams} from './streams.mjs'
import {setup,account} from './accounts.mjs'
import {join,basename} from 'node:path'
import http from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {randomUUID, timingSafeEqual,createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {pipeline} from 'node:stream/promises'

const env=process.env, origin=env.ORIGIN || 'https://live.getcdn.link'
const media=env.MEDIA || 'media', data=env.DATA || 'data'
const player=env.PLAYER_ORIGIN ? new URL(env.PLAYER_ORIGIN).origin : null
if(!env.ADMIN_KEY || env.ADMIN_KEY.length<24 || (env.EDITOR_KEY && env.EDITOR_KEY.length<24)) throw Error('Set strong keys of 24+ characters')
function storageReady(){
 if(!env.NAS_ID)return true
 try{
   return [media,env.LIBRARY].every(dir=>fs.readFileSync(join(dir,'.getlive-id'),'utf8')===env.NAS_ID)
 }catch{return false}
}
if(!storageReady())throw Error('GET.live NAS unavailable or mismatched. Remount before starting.')
// Requests and the encoder loop reuse a check made in the last two seconds
// instead of reading two marker files over SMB each time.
let storageAt=0,storageOk=false
function storageCached(){
 const now=Date.now()
 if(now-storageAt>2000){storageOk=storageReady();storageAt=now}
 return storageOk
}
if(env.NAS_ID)setInterval(()=>{
 if(!storageReady()){console.error('GET.live NAS disconnected. Stopping.');process.exit(1)}
},10000).unref()
for(const dir of [media,data]) fs.mkdirSync(dir,{recursive:true})
const db=new DatabaseSync(data+'/live.db')
db.exec(`
CREATE TABLE IF NOT EXISTS videos(id TEXT PRIMARY KEY,title TEXT,channel TEXT,category TEXT,description TEXT,status TEXT,featured INTEGER,created INTEGER,views INTEGER,kind TEXT);
CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,video TEXT REFERENCES videos(id) ON DELETE CASCADE,body TEXT,approved INTEGER);
CREATE TABLE IF NOT EXISTS audit(at INTEGER,role TEXT,action TEXT,target TEXT);
PRAGMA foreign_keys=ON;`)
const sql=q=>db.prepare(q)
const sessions=new Map(), limits=new Map()
setInterval(()=>{limits.clear(); for(const [k,s] of sessions) if(s.until<Date.now()) sessions.delete(k)},60000).unref()
function check(ok,status=400){if(!ok) throw Object.assign(Error(),{status})}
const hash=v=>createHash('sha256').update(String(v)).digest()
const run=promisify(execFile)
setup(db)
const auth=studio(db,sql,check,hash,origin)
function revoke(username){
 for(const [key,s] of sessions)if(s.name===username)sessions.delete(key)
 sql('DELETE FROM remembered WHERE name=?').run(username)
}
const worker=streams(sql,media,check,storageCached)
const catalog='SELECT v.*,d.owner,d.format,d.series,d.season,d.episode,d.job FROM videos v JOIN details d ON d.video=v.id'
let busy=false
function draft(id,title,owner=null,source=null){
 db.exec('BEGIN')
 try{
   sql('INSERT INTO videos VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,title,owner||'GET','General','','draft',0,Date.now(),0,'video')
   sql('INSERT INTO details(video,owner,source) VALUES(?,?,?)').run(id,owner,source)
   db.exec('COMMIT')
 }catch(e){db.exec('ROLLBACK');throw e}
}
let scanning=false
async function scan(){
 if(!storageReady()||scanning||!env.LIBRARY)return
 scanning=true
 try{
   for(const entry of fs.readdirSync(env.LIBRARY,{recursive:true,withFileTypes:true})){
     if(!entry.isFile()||!entry.name.toLowerCase().endsWith('.mp4'))continue
     const file=join(entry.parentPath,entry.name)
     if(sql('SELECT 1 FROM details WHERE source=?').get(file))continue
     if(busy)break
     const uid=randomUUID()
     try{
       await upload({file,headers:{'content-length':fs.statSync(file).size}},uid)
       const title=basename(file).slice(0,-4).slice(0,120)
       draft(uid,title,null,file)
       const match=/^(.+?)[ ._-]+S(\d+)E(\d+)/i.exec(title)
       if(match)sql("UPDATE details SET format='episode',series=?,season=?,episode=? WHERE video=?").run(match[1],+match[2],+match[3],uid)
       else sql("UPDATE details SET format='movie' WHERE video=?").run(uid)
     }catch(e){console.error('Import failed',entry.name,e.message)}
   }
 }catch(e){console.error(e.message)}finally{scanning=false}
}
if(env.LIBRARY){scan();setInterval(scan,300000).unref()}

async function upload(req,id){
  check(storageCached(),503)
  check(!busy,409)
  const size=Number(req.headers['content-length'])
  check(size>0 && size<=Number(env.MAX_BYTES||2147483648),413)
  busy=true
  try{
    await pipeline(req.file?fs.createReadStream(req.file):req,fs.createWriteStream(media+'/'+id+'.tmp',{flags:'wx'}))
    await verify(id)
  }catch(e){
    fs.rmSync(media+'/'+id+'.tmp',{force:true})
    throw e
  }finally{busy=false}
}

// Probe a received <id>.tmp, make its poster and move it into place.
async function verify(id){
  const file=media+'/'+id
  try{
    const opts={timeout:60000}
    const input=['-protocol_whitelist','file','-f','mov','-enable_drefs','0','-i',file+'.tmp']
    const {stdout}=await run('ffprobe',['-v','error',...input,'-show_streams','-of','json'],opts)
    const streams=JSON.parse(stdout).streams
    check(streams.some(s=>s.codec_name==='h264') && streams.every(s=>['h264','aac'].includes(s.codec_name)&&!(s.width*s.height>9000000)),422)
    await run('ffmpeg',['-nostdin','-v','error',...input,'-frames:v','1','-vf','scale=800:-2',file+'.jpg'],opts)
    check(fs.existsSync(file+'.jpg'),422)
    fs.renameSync(file+'.tmp',file+'.mp4')
  }catch(e){
    for(const ext of ['.tmp','.jpg'])fs.rmSync(file+ext,{force:true})
    throw Object.assign(e,{status:e.status||422})
  }
}

// Chunked uploads keep each request under the proxy's body limit
// (100 MB on Cloudflare Free and Pro). The browser sends a file in
// parts; a failed part is resent from the same offset.
const parts=new Map(), PART_MAX=64*1048576
setInterval(()=>{
  for(const [token,u] of parts)if(!u.writing&&Date.now()-u.at>3600000){
    parts.delete(token)
    fs.rmSync(media+'/'+u.id+'.tmp',{force:true})
  }
},60000).unref()
async function chunked(req,url,sessionId){
  const token=url.searchParams.get('upload')
  if(url.searchParams.has('size')){
    const size=Number(url.searchParams.get('size'))
    check(storageCached(),503)
    check(Number.isSafeInteger(size)&&size>0&&size<=Number(env.MAX_BYTES||2147483648),413)
    check(parts.size<4,409)
    const u={id:randomUUID(),session:sessionId,size,received:0,at:Date.now(),writing:false}
    fs.writeFileSync(media+'/'+u.id+'.tmp','',{flag:'wx'})
    const created=randomUUID()
    parts.set(created,u)
    return {upload:created,partSize:PART_MAX}
  }
  const u=parts.get(token)
  check(u&&u.session===sessionId,404)
  check(!u.writing,409)
  u.writing=true
  try{
    check(storageCached(),503)
    const file=media+'/'+u.id+'.tmp'
    if(url.searchParams.has('finish')){
      check(u.received===u.size,400)
      parts.delete(token)
      await verify(u.id)
      return {done:u.id}
    }
    const offset=Number(url.searchParams.get('offset')), length=Number(req.headers['content-length'])
    // A resent part may restart at or before what was already received.
    check(Number.isSafeInteger(offset)&&offset>=0&&offset<=u.received,409)
    check(Number.isSafeInteger(length)&&length>0&&length<=PART_MAX&&offset+length<=u.size,413)
    await fs.promises.truncate(file,offset)
    u.received=offset
    await pipeline(req,fs.createWriteStream(file,{flags:'r+',start:offset}))
    check((await fs.promises.stat(file)).size===offset+length,400)
    u.received=offset+length
    return {received:u.received}
  }finally{u.writing=false;u.at=Date.now()}
}

// Static files live in the image, not on the NAS. Read them once.
const page=fs.readFileSync('index.html'), appScript=fs.readFileSync('app.js')
const hlsFile='node_modules/hls.js/dist/hls.min.js', hlsScript=fs.existsSync(hlsFile)?fs.readFileSync(hlsFile):''
// One asynchronous open per media request. Synchronous stat calls on the
// SMB mount blocked every other request while the NAS answered.
async function openMedia(file){
 let handle
 try{handle=await fs.promises.open(file)}catch(e){throw Object.assign(e,{status:e.code==='ENOENT'?404:503})}
 try{return {handle,size:(await handle.stat()).size}}
 catch(e){await handle.close();throw e}
}
const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,origin), path=url.pathname, segment=/^\/hls\/([a-f0-9-]+)\/((?:index|[0-9]+)\.(?:m3u8|ts))$/.exec(path), id=segment?.[1]||url.searchParams.get('id')||''
  // Worker check-ins are signed and never touch the NAS or a session.
  if(path==='/worker/beat'){
   check(req.method==='POST',405)
   let body=''
   for await(const chunk of req.setEncoding('utf8')){body+=chunk;check(body.length<=1024,413)}
   check(worker.beat(body,req.headers['x-getlive-signature']),403)
   res.statusCode=204
   return res.end()
  }
  if(req.method==='POST'||path==='/v1/catalog')check(storageCached(),503)
  const bearer=req.headers.authorization?.match(/^Bearer ([a-f0-9-]+)$/)?.[1]
  const sessionId=bearer||req.headers.cookie?.match(/(?:^|; *)live=([a-f0-9-]+)/)?.[1]
  const session=sessions.get(sessionId)||(sessionId&&sql("SELECT name,access AS role,until FROM remembered JOIN accounts USING(name) WHERE token=? AND access!='blocked'").get(hash(sessionId)))
  const role=session?.until>Date.now()?session.role:null
  const owner=role==='super'||(role==='admin'&&!session.name), admin=owner||role==='admin',moderate=admin||role==='moderator', staff=admin||role==='editor', name=role?session.name:null
  const creator=role==='creator'
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; frame-src "+(player||"'none'"))
  function json(obj){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(obj))}
  function audit(action,target=id){sql('INSERT INTO audit VALUES(?,?,?,?)').run(Date.now(),name||role,action,target)}
  const video=sql(catalog+' WHERE v.id=?').get(id)
  const visible=video && (staff || (creator&&video.owner===name) || video.status==='public')
  if(path==='/ingest' && req.method==='POST'){
    check(video?.kind==='live' && env.INGEST_KEY?.length>=24 && timingSafeEqual(hash(req.headers.authorization),hash('Bearer '+env.INGEST_KEY)),403)
    await worker.live(id,req)
    return json({ok:true})
  }
  if(req.method==='GET'){
    if(segment){
      check(visible && worker.info(video).hls,404)
      const file=join(media,id,segment[2]), {handle}=await openMedia(file)
      // Finished VOD segments never change. Live playlists must stay fresh.
      if(video.kind!=='live'&&file.endsWith('.ts'))res.setHeader('Cache-Control','private, max-age=86400')
      res.setHeader('Content-Type',file.endsWith('.ts')?'video/mp2t':'application/vnd.apple.mpegurl')
      return await pipeline(handle.createReadStream(),res)
    }
    if(path==='/hls.js'){
      res.setHeader('Content-Type','text/javascript')
      // Pinned library version, about 400 KB: let browsers keep it.
      if(hlsScript)res.setHeader('Cache-Control','public, max-age=604800')
      return res.end(hlsScript)
    }
    if(['/','/admin','/account','/watch','/app.js'].includes(path)){
      res.setHeader('Content-Type',path==='/app.js'?'text/javascript':'text/html; charset=utf-8')
      return res.end(path==='/app.js'?appScript:page)
    }
    // Studio polls worker status. Skip building the full catalog for it.
    if(path==='/api'&&url.searchParams.has('workers'))return json({owner,workers:owner?worker.workers():[],
      jobs:staff||creator?sql(catalog+' WHERE ? OR d.owner=?').all(staff?1:0,creator?name:null).map(v=>({id:v.id,job:worker.info(v).job})):[]})
    if(path==='/api'||path==='/v1/catalog')return json({role,name,player,owner,workers:owner?worker.workers():[],setupRequired:!auth.initialized(),
      profile:name&&auth.find(name)?.email?{full:auth.find(name).full,email:auth.find(name).email,twoFactor:!!auth.find(name).secret,keys:sql('SELECT COUNT(*) AS n FROM credentials WHERE name=?').get(name).n}:null,canLive:!!player||env.INGEST_KEY?.length>=24,
      videos:sql(catalog+" WHERE v.status='public' OR ? OR d.owner=? ORDER BY featured DESC,created DESC").all(staff?1:0,creator?name:null).map(worker.info),
      follows:sql('SELECT channel FROM follows WHERE name=?').all(name).map(x=>x.channel),
      lists:sql("SELECT list,video FROM shelf JOIN videos ON videos.id=video WHERE name=? AND status='public' ORDER BY shelf.rowid").all(name),
      progress:sql("SELECT video,seconds FROM progress JOIN videos ON videos.id=video WHERE name=? AND status='public' ORDER BY progress.rowid DESC").all(name),
      users:admin?sql('SELECT name,access,EXISTS(SELECT 1 FROM profiles WHERE profiles.name=accounts.name) AS managed FROM accounts').all():[],
      library:admin&&!!env.LIBRARY,
      comments:sql('SELECT * FROM comments WHERE (approved=1 AND video=?) OR ? ORDER BY rowid DESC').all(visible?id:'',moderate?1:0),
      audit:owner?sql('SELECT * FROM audit ORDER BY rowid DESC LIMIT 50').all():[]})
    check(visible && video.kind==='video' && ['/media','/poster'].includes(path),404)
    const poster=path==='/poster', file=media+'/'+id+(poster?'.jpg':'.mp4')
    const {handle,size}=await openMedia(file)
    res.setHeader('Cache-Control',video.status==='public'?'private, max-age=3600':'private, no-cache')
    let start=0,end=size-1
    res.setHeader('Accept-Ranges','bytes')
    if(req.headers.range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
      start=match?.[1]?+match[1]:Math.max(0,size-Number(match?.[2]))
      if(match?.[1]&&match[2])end=Math.min(end,+match[2])
      if(!match||!(match[1]||match[2])||!(start<=end)){await handle.close();check(false,416)}
      res.statusCode=206
      res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`)
    }
    res.setHeader('Content-Type',poster?'image/jpeg':'video/mp4')
    res.setHeader('Content-Length',end-start+1)
    return await pipeline(handle.createReadStream({start,end}),res)
  }
  check(req.method==='POST' && (req.headers.origin===origin || (!req.headers.origin && (bearer || path==='/v1/session'))),403)
  const key=req.socket.remoteAddress+path
  function limit(n){const count=(limits.get(key)||0)+1; limits.set(key,count);check(count<=n,429)}
  if(path==='/upload'){
    check(staff||creator,401)
    if(url.searchParams.has('upload')||url.searchParams.has('size')){
      const result=await chunked(req,url,sessionId)
      if(!result.done)return json(result)
      draft(result.done,'Untitled',creator?name:null)
      audit('upload',result.done)
      return json({id:result.done})
    }
    const uid=randomUUID()
    await upload(req,uid)
    draft(uid,'Untitled',creator?name:null)
    audit('upload',uid)
    return json({id:uid})
  }
  let raw=''
  req.setEncoding('utf8')
  for await(const part of req){raw+=part;check(raw.length<=16000,413)}
  const b=JSON.parse(raw||'{}')
  function field(name,max,min=1){const s=b[name]?.trim();check(s?.length>=min&&s.length<=max);return s}
  const log=(action,actor)=>sql('INSERT INTO audit VALUES(?,?,?,?)').run(Date.now(),actor||'anonymous',action,'')
  function issue(user,username,extra={}){
    const token=randomUUID()
    const remember=!!(username&&b.remember&&path!=='/v1/session')
    const seconds=remember?2592000:28800
    const until=Date.now()+seconds*1000
    if(remember)sql('INSERT INTO remembered VALUES(?,?,?)').run(hash(token),username,until)
    else sessions.set(token,{role:user,name:username,until})
    log(username?'Sign in':'Emergency key sign in',username||user)
    if(path==='/v1/session')return json({token,expiresIn:seconds})
    res.setHeader('Set-Cookie','live='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+seconds+(origin.startsWith('https:')?'; Secure':''))
    return json({ok:true,...extra})
  }
  const validKey=()=>typeof b.key==='string'&&timingSafeEqual(hash(b.key),hash(env.ADMIN_KEY))
  if(path==='/setup'||path==='/staff'){
    limit(10)
    const first=path==='/setup'
    if(first){check(validKey(),403);check(!auth.initialized(),409)}
    else check(owner&&auth.initialized()&&['admin','editor','moderator'].includes(b.access),403)
    const result=await auth.create(b,first?'super':b.access)
    if(first){
      log('Created Super Admin',result.name)
      return issue('super',result.name,result)
    }
    audit('Created '+b.access,result.name)
    return json(result)
  }else if(path==='/password'||path==='/recover'){
    limit(8)
    const reset=path==='/recover'
    const row=auth.find(reset?field('name',254).toLowerCase():name)
    check(row&&row.access!=='blocked',401)
    const result=await auth.change(row,b,reset)
    revoke(row.name)
    log(reset?'Password recovered':'Password changed',row.name)
    return json(result)
  }else if(path==='/security'){
    limit(10)
    const result=await auth.security(auth.find(name),b,sessionId)
    if(!result.ticket){audit('Security settings changed',name);revoke(name)}
    return json(result)
  }else if(path==='/passkey'){
    limit(20)
    const result=await auth.passkey(b,auth.find(name),sessionId).catch(e=>{check(false,e.status||401)})
    if(result.user)return issue(result.user.access,result.user.name)
    if(!result.options)audit('Passkey added',name)
    return json(result)
  }else if(['/login','/signup','/v1/session'].includes(path)){
    limit(15)
    try{
      if(path==='/signup'){
        const username=field('name',32).toLowerCase()
        return issue(await account(sql,check,username,field('password',128,12),true),username)
      }
      if(b.name){
        const row=auth.find(field('name',254).toLowerCase())
        await auth.verify(row,field('password',128,12))
        auth.factor(row,b.code)
        return issue(row.access,row.name)
      }
      check(path==='/login',401)
      if(validKey())return issue('admin',null)
      check(env.EDITOR_KEY&&timingSafeEqual(hash(b.key),hash(env.EDITOR_KEY)),401)
      return issue('editor',null)
    }catch(e){log('Failed sign in',typeof b.name==='string'&&/^[a-z0-9_]{3,32}$/.test(b.name)?b.name:null);throw e}
  }else if(path==='/view'||path==='/comment'){
    check(visible,404)
    if(path==='/view')sql('UPDATE videos SET views=views+1 WHERE id=?').run(id)
    else {limit(20);sql('INSERT INTO comments VALUES(?,?,?,0)').run(randomUUID(),id,field('body',500))}
  }else{
    check(role,401)
    if(path==='/logout'){
      sessions.delete(sessionId)
      sql('DELETE FROM remembered WHERE token=?').run(hash(sessionId))
      res.setHeader('Set-Cookie','live=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
      log('Signed out',name||role)
    }
    else if(path==='/access'){
      const target=auth.find(id)
      check(admin&&target&&target.name===id&&target.access!=='super'&&id!==name,403)
      check(target.email?owner&&['admin','editor','moderator','blocked'].includes(b.access):['viewer','creator','blocked'].includes(b.access),403)
      check(sql('UPDATE accounts SET access=? WHERE name=?').run(b.access,id).changes,404)
      revoke(id)
      audit('access '+b.access)
    }else if(path==='/scan'){check(admin&&env.LIBRARY,403);scan()}
    else if(path==='/retry'){
      check(admin&&video?.job==='failed',403)
      sql("UPDATE details SET job='queued' WHERE video=?").run(id)
    }else if(['/follow','/list','/progress'].includes(path)){
      check(name&&video?.status==='public',403)
      if(path==='/follow')sql(b.remove?'DELETE FROM follows WHERE name=? AND channel=?':'INSERT OR IGNORE INTO follows VALUES(?,?)').run(name,video.channel)
      if(path==='/list')sql(b.remove?'DELETE FROM shelf WHERE name=? AND list=? AND video=?':'INSERT OR IGNORE INTO shelf VALUES(?,?,?)').run(name,field('list',60),id)
      if(path==='/progress'){
        check(Number.isFinite(b.seconds)&&b.seconds>=0&&b.seconds<1e7)
        sql('INSERT OR REPLACE INTO progress VALUES(?,?,?)').run(name,id,b.seconds)
      }
    }
    else if(path==='/moderate'){
      check(moderate,403)
      sql(b.approve?'UPDATE comments SET approved=1 WHERE id=?':'DELETE FROM comments WHERE id=?').run(id)
      audit(b.approve?'approve':'remove comment')
    }else if(path==='/delete'){
      check(admin && video,403)
      sql('DELETE FROM videos WHERE id=?').run(id)
      audit('delete'); worker.cancel(id)
      if(video.kind==='video')for(const ext of ['.jpg','.mp4'])fs.rmSync(media+'/'+id+ext,{force:true})
    }else if(path==='/save'){
      check(['draft','public'].includes(b.status))
      check(staff || (creator&&video?.owner===name),403)
      check(admin || (video?.status==='draft' && b.status==='draft' && !b.featured),403)
      const fields=[field('title',120),video?.owner||field('channel',60),field('category',40),field('description',3000,0),b.status,+!!b.featured]
      if(video){
        const format=b.format||video.format, series=String(b.series??video.series).trim()
        const season=Number(b.season??video.season),episode=Number(b.episode??video.episode)
        check(['video','movie','short','episode'].includes(format)&&series.length<=120&&(format!=='episode'||series)&&[season,episode].every(n=>Number.isInteger(n)&&n>=0&&n<=99999))
        sql('UPDATE details SET format=?,series=?,season=?,episode=? WHERE video=?').run(format,series,season,episode,id)
        sql('UPDATE videos SET title=?,channel=?,category=?,description=?,status=?,featured=? WHERE id=?').run(...fields,id)
      }else{
        check(!id && (player||env.INGEST_KEY?.length>=24) && admin)
        const uid=randomUUID()
        sql('INSERT INTO videos VALUES(?,?,?,?,?,?,?,?,?,?)').run(uid,...fields,Date.now(),0,'live')
        sql("INSERT INTO details(video,job) VALUES(?,'offline')").run(uid)
        audit('create live',uid)
        return json({id:uid})
      }
      audit('save '+b.status)
    }else check(false,404)
  }
  json({ok:true})
 }catch(e){
   if(res.headersSent)return res.destroy()
   res.writeHead(e.status|| (e instanceof SyntaxError?400:500)).end()
 }
})
server.requestTimeout=3600000
server.listen(8170,env.BIND||'127.0.0.1')
