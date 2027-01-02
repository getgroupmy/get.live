import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync,spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import http from 'node:http'
import {pool,signBeat} from './pool.mjs'
const dir=fs.mkdtempSync('/tmp/get-pool-')
const db=new DatabaseSync(dir+'/live.db')
const sql=q=>db.prepare(q)
const children=[], secret='test'
let web
try{
 db.exec('CREATE TABLE details(video TEXT,job TEXT)')
 const ids=[randomUUID(),randomUUID()]
 execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=640x360','-t','1','-c:v','libx264',dir+'/'+ids[0]+'.mp4'])
 fs.copyFileSync(dir+'/'+ids[0]+'.mp4',dir+'/'+ids[1]+'.mp4')
 fs.writeFileSync(dir+'/.getlive-id','test')
 const p=pool(sql,dir,secret)
 let accepted=0
 web=http.createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c
  const ok=p.accept(body,req.headers['x-getlive-signature'])
  if(ok)accepted++
  res.statusCode=ok?204:403;res.end()
 })
 await new Promise(r=>web.listen(0,'127.0.0.1',r))
 const BEAT_URL='http://127.0.0.1:'+web.address().port+'/worker/beat'
 for(const name of ['m4-1','m4-2'])children.push(spawn(process.execPath,['worker.mjs',name],{env:{...process.env,NAS_ID:secret,MEDIA:dir,BEAT_URL},stdio:'inherit'}))
 for(let i=0;i<50&&!p.status().every(x=>x.online);i++)await sleep(100)
 assert(accepted>=2,'workers did not report over HTTP')
 for(const id of ids)sql("INSERT INTO details VALUES(?,'queued')").run(id)
 p.tick()
 assert.deepEqual(p.status().map(w=>w.video),ids)
 for(let i=0;i<100&&p.status().some(x=>x.video);i++){await sleep(150);p.tick()}
 for(const id of ids)assert(fs.existsSync(dir+'/'+id+'/index.m3u8'))
 assert.equal(sql("SELECT count(*) n FROM details WHERE job='ready'").get().n,2)
 const snapshot=execFileSync(process.execPath,['snapshot.mjs'],{env:{...process.env,DATA:dir}})
 fs.writeFileSync(dir+'/test.db',snapshot)
 const restored=new DatabaseSync(dir+'/test.db')
 assert.equal(restored.prepare('SELECT count(*) n FROM details').get().n,2)
 restored.close()
 for(const child of children)child.kill()
 assert.deepEqual(fs.readdirSync(dir+'/.workers').filter(f=>f.includes('.pulse-')),[])
 // Reports: signed, fresh, well formed, never replayed. A result in a report
 // completes a job even when the container sees an old copy of the files.
 {
  const q=pool(sql,dir,secret), now=Date.now(), make=o=>JSON.stringify({name:'m4-1',at:now,key:null,result:null,...o})
  const send=(body,key=secret)=>q.accept(body,signBeat(key,body),now)
  assert(!q.accept(make({}),undefined,now)&&!q.accept(make({}),'00',now)&&!send(make({}),'wrong'))
  assert(!send('null')&&!send('{')&&!send(make({name:'m4-9'}))&&!send(make({at:now-60000}))&&!send(make({key:'../x'}))&&!send(make({result:{key:'x',ok:true}})))
  assert(send(make({at:now-10}))&&!send(make({at:now-10}))&&send(make({})))
  assert(!pool(sql,dir,'').accept(make({}),signBeat('',make({})),now))
  for(const n of ['m4-1','m4-2'])for(const e of ['.heartbeat','.result'])fs.rmSync(dir+'/.workers/'+n+e,{force:true})
  const video=randomUUID()
  sql("INSERT INTO details VALUES(?,'queued')").run(video)
  q.tick(now)
  const {key}=JSON.parse(fs.readFileSync(dir+'/.workers/m4-1.job'))
  fs.mkdirSync(dir+'/.workers/'+key);fs.writeFileSync(dir+'/.workers/'+key+'/index.m3u8','x')
  assert(send(make({at:now+1,result:{key,ok:true}})))
  q.tick(now+2)
  assert.equal(sql('SELECT job FROM details WHERE video=?').get(video).job,'ready')
  assert(fs.existsSync(dir+'/'+video+'/index.m3u8'))
 }
 // With no local encoder, a video both Macs refuse ends as failed.
 {
  process.env.LOCAL_ENCODE='0'
  for(const n of ['m4-1','m4-2'])for(const e of ['.heartbeat','.result'])fs.rmSync(dir+'/.workers/'+n+e,{force:true})
  const q=pool(sql,dir,secret), video=randomUUID(), state=()=>sql('SELECT job FROM details WHERE video=?').get(video).job
  let at=Date.now()
  const send=o=>{const body=JSON.stringify({name:'m4-1',at:++at,key:null,result:null,...o});assert(q.accept(body,signBeat(secret,body)))}
  sql("INSERT INTO details VALUES(?,'queued')").run(video)
  for(const after of ['queued','failed']){
   send({});q.tick();assert.equal(state(),'encoding')
   const {key}=JSON.parse(fs.readFileSync(dir+'/.workers/m4-1.job'))
   send({result:{key,ok:false}});q.tick();assert.equal(state(),after)
  }
  delete process.env.LOCAL_ENCODE
 }
 const id=randomUUID()
 sql("INSERT INTO details VALUES(?,'queued')").run(id)
 const f=pool(sql,dir,secret) // no reports yet: falls back to the heartbeat files
 for(const name of ['m4-1','m4-2'])fs.writeFileSync(dir+'/.workers/'+name+'.heartbeat',JSON.stringify({at:Date.now()}))
 f.tick()
 assert.equal(f.status()[0].video,id)
 f.tick(Date.now()+70000)
 assert.equal(sql('SELECT job FROM details WHERE video=?').get(id).job,'queued')
 console.log('Two workers, stale lease recovery and database restoration PASS')
}finally{web?.close();for(const child of children)child.kill();db.close();fs.rmSync(dir,{recursive:true,force:true})}
