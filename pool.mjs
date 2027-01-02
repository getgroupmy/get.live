import fs from 'node:fs'
import {randomUUID,createHmac,timingSafeEqual} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'

const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function publish(file,obj){
 // Each worker owns its heartbeat and result. SMB may refuse to rename
 // over a file being read by the coordinator. Overwrite one padded record
 // without truncating it first. Old compact JSON records fit in this slot.
 if(file.endsWith('.heartbeat')||file.endsWith('.result')){
  const record=Buffer.from(JSON.stringify(obj).padEnd(128))
  if(record.length!==128)throw Error('Worker record too large')
  const {O_WRONLY,O_CREAT,O_NOFOLLOW}=fs.constants
  const fd=fs.openSync(file,O_WRONLY|O_CREAT|O_NOFOLLOW,0o600)
  try{
   if(fs.writeSync(fd,record,0,record.length,0)!==record.length)throw Error('Short worker record write')
  }finally{fs.closeSync(fd)}
  return
 }
 const tmp=file+'.'+randomUUID()
 fs.writeFileSync(tmp,JSON.stringify(obj),{flag:'wx'})
 fs.renameSync(tmp,file)
}
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const workers=['m4-1','m4-2']
const fresh=(beat,now)=>beat&&Math.abs(now-beat.at)<60000
// Workers report over HTTPS, not by creating files. OrbStack on the M6 keeps
// every file it has seen on the SMB share open, so the NAS refused to delete the
// old one-file-per-pulse snapshots. Tens of thousands piled up and listing them
// froze the site. The message is signed with the shared NAS identity.
export const signBeat=(secret,body)=>createHmac('sha256',secret).update('getlive-beat\n'+body).digest('hex')
const snapshots=(base,name)=>{
 const prefix=name+'.pulse-'
 return fs.readdirSync(base).filter(f=>f.startsWith(prefix)&&/^\d{13}$/.test(f.slice(prefix.length))).sort()
}
export function pool(sql,media,secret=process.env.NAS_ID){
 const base=join(media,'.workers')
 fs.mkdirSync(base,{recursive:true})
 const running=new Map(), beats=new Map(), refused=new Map()
 // The fixed heartbeat file is only a fallback. The container may see an old copy.
 const heartbeat=name=>{
  const sent=beats.get(name), file=read(join(base,name+'.heartbeat'))
  return sent&&sent.at>=(file?.at||0)-60000?sent:file
 }
 // Returns false for anything unsigned, malformed, old or replayed.
 function accept(body,signature,now=Date.now()){
  if(!secret||!/^[a-f0-9]{64}$/.test(signature||''))return false
  if(!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(signBeat(secret,body),'hex')))return false
  let beat
  try{beat=JSON.parse(body)}catch{return false}
  const {name,at,key,result}=beat||{}
  if(!workers.includes(name)||!Number.isSafeInteger(at)||Math.abs(now-at)>=60000)return false
  if(key!==null&&!uuid.test(key))return false
  if(result!==null&&!(uuid.test(result?.key)&&typeof result.ok==='boolean'))return false
  if(at<=(beats.get(name)?.sent||0))return false
  beats.set(name,{at:now,sent:at,key,result})
  return true
 }
 const status=()=>workers.map(name=>{
  const beat=heartbeat(name)
  return {name,online:!!fresh(beat,Date.now()),video:running.get(name)?.id||null}
 })
 for(const name of workers)fs.rmSync(join(base,name+'.job'),{force:true})
 function tick(now=Date.now()){
  for(const name of workers){
   const path=join(base,name)
   const current=running.get(name)
   const beat=heartbeat(name)
   if(current){
    const {id,key,started}=current
    const done=beat?.result?.key===key?beat.result:read(path+'.result')
    const valid=sql("SELECT 1 FROM details WHERE video=? AND job='encoding'").get(id)
    const staged=join(base,key)
    if(valid&&done?.key===key&&done.ok&&fs.existsSync(join(staged,'index.m3u8'))){
     fs.rmSync(join(media,id),{recursive:true,force:true})
     fs.renameSync(staged,join(media,id))
     sql("UPDATE details SET job='ready' WHERE video=?").run(id)
     console.log(name,'completed',id)
    }else if(valid){
     if(done?.key!==key&&fresh(beat,now)&&now-started<86400000&&(beat.key===key||now-started<60000))continue
     // Without a local encoder nothing else would ever mark a bad video as
     // failed, and it would go round the Macs forever.
     const bad=done?.key===key&&!done.ok&&process.env.LOCAL_ENCODE==='0'
     if(bad)refused.set(id,(refused.get(id)||0)+1)
     const failed=refused.get(id)>=2
     if(failed)refused.delete(id)
     sql('UPDATE details SET job=? WHERE video=?').run(failed?'failed':'queued',id)
     console.warn(name,failed?'could not convert':'returned job to queue',id)
    }
    fs.rmSync(path+'.job',{force:true})
    running.delete(name)
    continue
   }
   if(!fresh(beat,now)||beat.key)continue
   const id=sql("SELECT video FROM details WHERE job='queued' ORDER BY rowid LIMIT 1").get()?.video
   if(!id||!uuid.test(id))continue
   const job={id,key:randomUUID(),started:now,max:Number(process.env.MAX_HEIGHT||2160)}
   publish(path+'.job',job)
   running.set(name,job)
   sql("UPDATE details SET job='encoding' WHERE video=?").run(id)
  }
 }
 return {tick,status,accept}
}

export async function serve(name,media,encode,ready,once=false,send=null){
 if(!workers.includes(name))throw Error('Choose m4-1 or m4-2')
 const path=join(media,'.workers',name)
 let key=null, result=null, cleanup=0, sending=null, failing=false, last=0
 const report=()=>{
  if(!send||sending)return sending
  last=Math.max(last+1,Date.now())
  sending=Promise.resolve(send({name,at:last,key,result})).then(()=>{
   if(failing)console.log(name,'reporting to GET.live again')
   failing=false
  },e=>{
   if(!failing)console.warn(name,'could not report to GET.live, retrying:',e.message)
   failing=true
  }).finally(()=>{sending=null})
  return sending
 }
 const pulse=()=>{
  if(!ready())throw Error('Storage unavailable')
  const at=Date.now()
  report()
  try{publish(path+'.heartbeat',{at,key})}
  catch(e){
   if(!['EBUSY','EAGAIN','EEXIST'].includes(e.code))throw e
   console.warn(name,'heartbeat busy, retrying on next pulse')
   return false
  }
  tidy(at)
  return true
 }
 // Remove pulse snapshots left by older versions after the heartbeat is out, a bounded batch
 // at a time. The NAS can refuse deletes (EBUSY) while it still holds a
 // dead session's handles; that must never delay the heartbeat, and one
 // summary line replaces a log line per file.
 // Files the NAS refused are skipped for half an hour so newer ones go.
 const stuck=new Set()
 let stuckSince=0
 const tidy=at=>{
  if(at-cleanup<60000)return
  cleanup=at
  if(at-stuckSince>1800000){stuck.clear();stuckSince=at}
  const base=join(media,'.workers')
  let old
  try{old=snapshots(base,name).filter(f=>Number(f.slice(-13))<at-120000&&!stuck.has(f)).slice(0,200)}
  catch(e){console.warn(name,'pulse cleanup',e.code);return}
  // Time only the deletes. A slow listing must not use up the allowance, or
  // nothing is deleted and the listing gets slower still.
  const failed={}, started=Date.now()
  for(const file of old){
   if(Date.now()-started>5000)break
   try{fs.unlinkSync(join(base,file))}catch(e){if(e.code!=='ENOENT'){stuck.add(file);failed[e.code]=(failed[e.code]||0)+1}}
  }
  const codes=Object.entries(failed)
  if(codes.length)console.warn(name,'pulse cleanup skipped',codes.map(([c,n])=>n+' '+c).join(', '))
 }
 const timer=setInterval(pulse,10000)
 try{
  do{
   if(!pulse()){
    if(once)return
    await sleep(4000)
    continue
   }
   const job=read(path+'.job')
   if(job&&uuid.test(job.id)&&uuid.test(job.key)&&read(path+'.result')?.key!==job.key&&Math.abs(Date.now()-job.started)<86400000){
    key=job.key
    pulse()
    const dest=join(media,'.workers',key)
    const valid=()=>ready()&&read(path+'.job')?.key===key
    try{
     await encode(job.id,dest,valid,job.max)
     if(valid()){publish(path+'.result',{key,ok:true});result={key,ok:true}}
    }catch(e){
     console.error(e.message)
     if(valid()){publish(path+'.result',{key,ok:false});result={key,ok:false}}
    }finally{
     if(ready()&&(!valid()||read(path+'.result')?.ok===false))fs.rmSync(dest,{force:true,recursive:true})
     key=null
    }
   }
   if(!once)await sleep(4000)
  }while(!once)
 }finally{clearInterval(timer);await sending}
}
