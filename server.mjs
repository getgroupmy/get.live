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
let busy=false

async function upload(req,id){
  check(!busy,409)
  const size=Number(req.headers['content-length'])
  check(size>0 && size<=Number(env.MAX_BYTES||2147483648),413)
  busy=true
  const file=media+'/'+id
  try{
    await pipeline(req,fs.createWriteStream(file+'.tmp',{flags:'wx'}))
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
  const url=new URL(req.url,origin), path=url.pathname, id=url.searchParams.get('id')||''
  const sessionId=req.headers.cookie?.match(/(?:^|; *)live=([a-f0-9-]+)/)?.[1]
  const session=sessions.get(sessionId)
  const role=session?.until>Date.now()?session.role:null
  const admin=role==='admin'
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; frame-src "+(player||"'none'"))
  function json(obj){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(obj))}
  function audit(action,target=id){sql('INSERT INTO audit VALUES(?,?,?,?)').run(Date.now(),role,action,target)}
  const video=sql('SELECT * FROM videos WHERE id=?').get(id)
  const visible=video && (role || video.status==='public')
  if(req.method==='GET'){
    if(['/','/admin','/watch','/app.js'].includes(path)){
      res.setHeader('Content-Type',path==='/app.js'?'text/javascript':'text/html; charset=utf-8')
      return res.end(fs.readFileSync(path==='/app.js'?'app.js':'index.html'))
    }
    if(path==='/api')return json({role,player,videos:sql("SELECT * FROM videos WHERE status='public' OR ? ORDER BY featured DESC,created DESC").all(role?1:0),
      comments:sql('SELECT * FROM comments WHERE (approved=1 AND video=?) OR ? ORDER BY rowid DESC').all(visible?id:'',role?1:0),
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
  check(req.method==='POST' && req.headers.origin===origin,403)
  const key=req.socket.remoteAddress+path
  function limit(n){const count=(limits.get(key)||0)+1; limits.set(key,count);check(count<=n,429)}
  if(path==='/upload'){
    check(role,401)
    const uid=randomUUID()
    await upload(req,uid)
    sql('INSERT INTO videos VALUES(?,?,?,?,?,?,?,?,?,?)').run(uid,'Untitled','GET','General','','draft',0,Date.now(),0,'video')
    audit('upload',uid)
    return json({id:uid})
  }
  let raw=''
  req.setEncoding('utf8')
  for await(const part of req){raw+=part;check(raw.length<=16000,413)}
  const b=JSON.parse(raw||'{}')
  function field(name,max,min=1){const s=b[name]?.trim();check(s?.length>=min&&s.length<=max);return s}
  if(path==='/login'){
    limit(10)
    const user=['admin','editor'].find(r=>env[r.toUpperCase()+'_KEY'] && timingSafeEqual(hash(b.key),hash(env[r.toUpperCase()+'_KEY'])))
    check(user,401)
    const token=randomUUID()
    sessions.set(token,{role:user,until:Date.now()+28800000})
    res.setHeader('Set-Cookie','live='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800'+(origin.startsWith('https:')?'; Secure':''))
  }else if(path==='/view'||path==='/comment'){
    check(visible,404)
    if(path==='/view')sql('UPDATE videos SET views=views+1 WHERE id=?').run(id)
    else {limit(20);sql('INSERT INTO comments VALUES(?,?,?,0)').run(randomUUID(),id,field('body',500))}
  }else{
    check(role,401)
    if(path==='/logout')sessions.delete(sessionId)
    else if(path==='/moderate'){
      check(admin,403)
      sql(b.approve?'UPDATE comments SET approved=1 WHERE id=?':'DELETE FROM comments WHERE id=?').run(id)
      audit(b.approve?'approve':'remove comment')
    }else if(path==='/delete'){
      check(admin && video,403)
      sql('DELETE FROM videos WHERE id=?').run(id)
      audit('delete')
      if(video.kind==='video')for(const ext of ['.jpg','.mp4'])fs.rmSync(media+'/'+id+ext,{force:true})
    }else if(path==='/save'){
      check(['draft','public'].includes(b.status))
      check(admin || (video?.status==='draft' && b.status==='draft' && !b.featured),403)
      const fields=[field('title',120),field('channel',60),field('category',40),field('description',3000,0),b.status,+!!b.featured]
      if(video)sql('UPDATE videos SET title=?,channel=?,category=?,description=?,status=?,featured=? WHERE id=?').run(...fields,id)
      else{
        check(!id && player && admin)
        const uid=randomUUID()
        sql('INSERT INTO videos VALUES(?,?,?,?,?,?,?,?,?,?)').run(uid,...fields,Date.now(),0,'live')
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
