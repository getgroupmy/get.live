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
const worker=streams(sql,media,check)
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
 if(scanning||!env.LIBRARY)return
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
  check(!busy,409)
  const size=Number(req.headers['content-length'])
  check(size>0 && size<=Number(env.MAX_BYTES||2147483648),413)
  busy=true
  const file=media+'/'+id
  try{
    await pipeline(req.file?fs.createReadStream(req.file):req,fs.createWriteStream(file+'.tmp',{flags:'wx'}))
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
  }finally{busy=false}
}

const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,origin), path=url.pathname, segment=/^\/hls\/([a-f0-9-]+)\/((?:index|[0-9]+)\.(?:m3u8|ts))$/.exec(path), id=segment?.[1]||url.searchParams.get('id')||''
  const bearer=req.headers.authorization?.match(/^Bearer ([a-f0-9-]+)$/)?.[1]
  const sessionId=bearer||req.headers.cookie?.match(/(?:^|; *)live=([a-f0-9-]+)/)?.[1]
  const session=sessions.get(sessionId)
  const role=session?.until>Date.now()?session.role:null
  const admin=role==='admin', staff=admin||role==='editor', name=role?session.name:null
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
      const file=join(media,id,segment[2])
      check(fs.existsSync(file),404)
      res.setHeader('Content-Type',file.endsWith('.ts')?'video/mp2t':'application/vnd.apple.mpegurl')
      return await pipeline(fs.createReadStream(file),res)
    }
    if(path==='/hls.js'){
      res.setHeader('Content-Type','text/javascript')
      const file='node_modules/hls.js/dist/hls.min.js'
      return res.end(fs.existsSync(file)?fs.readFileSync(file):'')
    }
    if(['/','/admin','/account','/watch','/app.js'].includes(path)){
      res.setHeader('Content-Type',path==='/app.js'?'text/javascript':'text/html; charset=utf-8')
      return res.end(fs.readFileSync(path==='/app.js'?'app.js':'index.html'))
    }
    if(path==='/api'||path==='/v1/catalog')return json({role,name,player,canLive:!!player||env.INGEST_KEY?.length>=24,
      videos:sql(catalog+" WHERE v.status='public' OR ? OR d.owner=? ORDER BY featured DESC,created DESC").all(staff?1:0,creator?name:null).map(worker.info),
      follows:sql('SELECT channel FROM follows WHERE name=?').all(name).map(x=>x.channel),
      lists:sql("SELECT list,video FROM shelf JOIN videos ON videos.id=video WHERE name=? AND status='public' ORDER BY shelf.rowid").all(name),
      progress:sql("SELECT video,seconds FROM progress JOIN videos ON videos.id=video WHERE name=? AND status='public' ORDER BY progress.rowid DESC").all(name),
      users:admin?sql('SELECT name,access FROM accounts').all():[],
      library:admin&&!!env.LIBRARY,
      comments:sql('SELECT * FROM comments WHERE (approved=1 AND video=?) OR ? ORDER BY rowid DESC').all(visible?id:'',staff?1:0),
      audit:admin?sql('SELECT * FROM audit ORDER BY rowid DESC LIMIT 50').all():[]})
    check(visible && video.kind==='video' && ['/media','/poster'].includes(path),404)
    const poster=path==='/poster', file=media+'/'+id+(poster?'.jpg':'.mp4')
    const size=fs.statSync(file).size
    let start=0,end=size-1
    res.setHeader('Accept-Ranges','bytes')
    if(req.headers.range){
      const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
      check(match && (match[1]||match[2]),416)
      start=match[1]?+match[1]:Math.max(0,size-Number(match[2]))
      if(match[1]&&match[2])end=Math.min(end,+match[2])
      check(start<=end,416)
      res.statusCode=206
      res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`)
    }
    res.setHeader('Content-Type',poster?'image/jpeg':'video/mp4')
    res.setHeader('Content-Length',end-start+1)
    return await pipeline(fs.createReadStream(file,{start,end}),res)
  }
  check(req.method==='POST' && (req.headers.origin===origin || (!req.headers.origin && (bearer || path==='/v1/session'))),403)
  const key=req.socket.remoteAddress+path
  function limit(n){const count=(limits.get(key)||0)+1; limits.set(key,count);check(count<=n,429)}
  if(path==='/upload'){
    check(staff||creator,401)
    const uid=randomUUID()
    await upload(req,uid)
    draft(uid,'Untitled',name||null)
    audit('upload',uid)
    return json({id:uid})
  }
  let raw=''
  req.setEncoding('utf8')
  for await(const part of req){raw+=part;check(raw.length<=16000,413)}
  const b=JSON.parse(raw||'{}')
  function field(name,max,min=1){const s=b[name]?.trim();check(s?.length>=min&&s.length<=max);return s}
  if(['/login','/signup','/v1/session'].includes(path)){
    limit(10)
    const username=b.name?field('name',32).toLowerCase():null
    const user=username?await account(sql,check,username,field('password',128,12),path==='/signup'):path==='/login'&&['admin','editor'].find(r=>env[r.toUpperCase()+'_KEY'] && timingSafeEqual(hash(b.key),hash(env[r.toUpperCase()+'_KEY'])))
    check(user,401)
    const token=randomUUID()
    sessions.set(token,{role:user,name:username,until:Date.now()+28800000})
    if(path==='/v1/session')return json({token,expiresIn:28800})
    res.setHeader('Set-Cookie','live='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800'+(origin.startsWith('https:')?'; Secure':''))
  }else if(path==='/view'||path==='/comment'){
    check(visible,404)
    if(path==='/view')sql('UPDATE videos SET views=views+1 WHERE id=?').run(id)
    else {limit(20);sql('INSERT INTO comments VALUES(?,?,?,0)').run(randomUUID(),id,field('body',500))}
  }else{
    check(role,401)
    if(path==='/logout')sessions.delete(sessionId)
    else if(path==='/access'){
      check(admin && ['viewer','creator','blocked'].includes(b.access),403)
      check(sql('UPDATE accounts SET access=? WHERE name=?').run(b.access,id).changes,404)
      for(const [token,s] of sessions)if(s.name===id)sessions.delete(token)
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
      check(admin,403)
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
