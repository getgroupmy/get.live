import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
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
// SMB clients may retain an older version of the fixed heartbeat.
// Also publish immutable snapshots with new names, keeping two minutes.
function snapshots(base,name){
 const prefix=name+'.pulse-'
 return fs.readdirSync(base).filter(f=>f.startsWith(prefix)&&/^\d{13}$/.test(f.slice(prefix.length))).sort().reverse()
}
export function heartbeat(base,name){
 const fixed=read(join(base,name+'.heartbeat'))
 try{
  for(const file of snapshots(base,name)){
   const at=Number(file.slice(-13))
   if(at<=(fixed?.at||0))break
   const shot=read(join(base,file))
   if(shot?.at===at)return shot
  }
 }catch{}
 return fixed
}
export function pool(sql,media){
 const base=join(media,'.workers')
 fs.mkdirSync(base,{recursive:true})
 const running=new Map()
 const status=()=>workers.map(name=>{
  const beat=heartbeat(base,name)
  return {name,online:!!fresh(beat,Date.now()),video:running.get(name)?.id||null}
 })
 for(const name of workers)fs.rmSync(join(base,name+'.job'),{force:true})
 function tick(now=Date.now()){
  for(const name of workers){
   const path=join(base,name)
   const current=running.get(name)
   const beat=heartbeat(base,name)
   if(current){
    const {id,key,started}=current
    const done=read(path+'.result')
    const valid=sql("SELECT 1 FROM details WHERE video=? AND job='encoding'").get(id)
    const staged=join(base,key)
    if(valid&&done?.key===key&&done.ok&&fs.existsSync(join(staged,'index.m3u8'))){
     fs.rmSync(join(media,id),{recursive:true,force:true})
     fs.renameSync(staged,join(media,id))
     sql("UPDATE details SET job='ready' WHERE video=?").run(id)
     console.log(name,'completed',id)
    }else if(valid){
     if(done?.key!==key&&fresh(beat,now)&&now-started<86400000&&(beat.key===key||now-started<60000))continue
     sql("UPDATE details SET job='queued' WHERE video=?").run(id)
     console.warn(name,'returned job to local queue',id)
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
 return {tick,status}
}

export async function serve(name,media,encode,ready,once=false){
 if(!workers.includes(name))throw Error('Choose m4-1 or m4-2')
 const path=join(media,'.workers',name)
 let key=null
 let previous=0,previousKey,cleanup=0
 const pulse=()=>{
  if(!ready())throw Error('Storage unavailable')
  const at=Date.now()
  try{
   if(at-previous>=8000||previousKey!==key){
    const stamp=Math.max(previous+1,at)
    fs.writeFileSync(path+'.pulse-'+stamp,JSON.stringify({at:stamp,key}),{flag:'wx'})
    previous=stamp
    previousKey=key
   }
   publish(path+'.heartbeat',{at,key})
  }
  catch(e){
   if(!['EBUSY','EAGAIN','EEXIST'].includes(e.code))throw e
   console.warn(name,'heartbeat busy, retrying on next pulse')
   return false
  }
  tidy(at)
  return true
 }
 // Remove old pulse snapshots after the heartbeat is out, a bounded batch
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
  try{old=snapshots(base,name).filter(f=>Number(f.slice(-13))<at-120000&&!stuck.has(f)).reverse().slice(0,200)}
  catch(e){console.warn(name,'pulse cleanup',e.code);return}
  const failed={}
  for(const file of old){
   if(Date.now()-at>5000)break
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
     if(valid())publish(path+'.result',{key,ok:true})
    }catch(e){
     console.error(e.message)
     if(valid())publish(path+'.result',{key,ok:false})
    }finally{
     if(ready()&&(!valid()||read(path+'.result')?.ok===false))fs.rmSync(dest,{force:true,recursive:true})
     key=null
    }
   }
   if(!once)await sleep(4000)
  }while(!once)
 }finally{clearInterval(timer)}
}
