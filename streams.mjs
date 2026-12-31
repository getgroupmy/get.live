import {pool} from './pool.mjs'
import {join} from 'node:path'
import {spawn,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs'
import {pipeline} from 'node:stream/promises'
const run=promisify(execFile)
export function streams(sql,media,check,storageReady=()=>true){
 const active=new Map(), playlists=new Map()
 const dir=id=>media+'/'+id
 const remove=id=>{playlists.delete(id);fs.rmSync(dir(id),{recursive:true,force:true})}
 const exists=id=>sql('SELECT id FROM videos WHERE id=?').get(id)
 const state=(id,value)=>sql('UPDATE details SET job=? WHERE video=?').run(value,id)
 const launch=(id,args,input)=>{
   const child=spawn('ffmpeg',['-nostdin','-loglevel','error',...args],{stdio:['pipe','ignore','inherit']})
   active.set(id,child)
   if(input)pipeline(input,child.stdin).catch(()=>child.kill())
   else child.stdin.end()
   return new Promise((resolve,reject)=>{
     child.on('error',reject)
     child.on('close',code=>code===0?resolve():reject(Error('FFmpeg failed')))
   }).finally(()=>active.delete(id))
 }
 const remote=process.env.WORKER_POOL==='1'&&process.env.NAS_ID?pool(sql,media):null
 let nextPoll=0
 let working=false
 sql("UPDATE details SET job='queued' WHERE job='encoding'").run()
 async function tick(){
   if(remote&&Date.now()<nextPoll)return
   if(remote){
     nextPoll=Date.now()+4000
     try{if(storageReady())remote.tick()}catch(e){console.error('Pool error',e.message)}
   }
   // On the NAS every conversion waits for a Mac.
   if(remote&&process.env.LOCAL_ENCODE==='0')return
   if(working)return
   const id=sql("SELECT video FROM details WHERE job='queued' ORDER BY rowid LIMIT 1").get()?.video
   if(!id||!storageReady())return
   working=true
   state(id,'encoding')
   try{await encodeFile(media,id,dir(id),()=>storageReady()&&exists(id),Number(process.env.MAX_HEIGHT||2160),launch);state(id,'ready')}
   catch(e){console.error(id,e.message);state(id,'failed')}
   finally{working=false}
 }
 setInterval(tick,500).unref()
 return {
   workers:()=>remote?.status()||[],
   beat:(body,signature)=>!!remote?.accept(body,signature),
   cancel(id){active.get(id)?.kill();remove(id)},
   async live(id,req){
     check(!active.has(id),409)
     remove(id)
     fs.mkdirSync(dir(id))
     try{
       await launch(id,['-protocol_whitelist','pipe','-f','mpegts','-i','pipe:0','-map','0:v:0','-map','0:a:0?','-c','copy','-f','hls','-hls_time','2','-hls_list_size','8','-hls_flags','delete_segments+temp_file',dir(id)+'/index.m3u8'],req)
       check(fs.existsSync(dir(id)+'/index.m3u8'),422)
     }finally{state(id,'offline')}
   },
   info(v){
     const online=active.has(v.id)&&v.kind==='live'
     // Each existsSync is a blocking round trip to the NAS. Remember the
     // answer for finished VOD titles until their job state changes.
     let hls=false
     if(online)hls=fs.existsSync(dir(v.id)+'/index.m3u8')
     else if(v.job==='ready'){
       const known=playlists.get(v.id)
       if(known?.job===v.job)hls=known.hls
       else{hls=fs.existsSync(dir(v.id)+'/index.m3u8');playlists.set(v.id,{job:v.job,hls})}
     }else playlists.delete(v.id)
     return {...v,job:online?'broadcasting':v.job,hls:hls?'/hls/'+v.id+'/index.m3u8':null,mp4:v.kind==='video'?'/media?id='+v.id:null}
   }
 }
}

 export async function encodeFile(media,id,dest,valid,max,launch){
   const file=join(media,id)+'.mp4'
   const input=['-protocol_whitelist','file','-f','mov','-enable_drefs','0','-i',file]
   const probe=await run('ffprobe',['-v','error',...input,'-select_streams','v:0','-show_entries','stream=width,height','-of','json'],{timeout:30000})
   const {width,height}=JSON.parse(probe.stdout).streams[0]
   const short=Math.min(width,height)
   const sizes=[360,480,720,1080,1440,2160].filter(h=>h<=Math.min(short,max))
   if(!sizes.length)sizes.push(Math.min(short,360)&~1)
   if(!valid())throw Error("Job cancelled")
   fs.rmSync(dest,{recursive:true,force:true})
   fs.mkdirSync(dest)
   let master='#EXTM3U\n#EXT-X-VERSION:3\n'
   for(const h of sizes){
     if(!valid())throw Error("Storage unavailable")
     const rate=({360:800,480:1400,720:2800,1080:5200,1440:9500,2160:18000})[h]||600
     const scale=width>=height?'-2:'+h:h+':-2'
     await launch(id,[...input,'-map','0:v:0','-map','0:a:0?','-vf','scale='+scale+',format=yuv420p','-c:v','libx264','-preset','veryfast','-threads','2','-b:v',rate+'k','-maxrate',rate+'k','-bufsize',rate*2+'k','-force_key_frames','expr:gte(t,n_forced*4)','-c:a','aac','-b:a','128k','-f','hls','-hls_time','4','-hls_playlist_type','vod',dest+'/'+h+'.m3u8'])
     if(!valid())throw Error("Job cancelled")
     master+='#EXT-X-STREAM-INF:BANDWIDTH='+((rate+200)*1200)+'\n'+h+'.m3u8\n'
     fs.writeFileSync(dest+'/index.m3u8',master)
   }
 }
