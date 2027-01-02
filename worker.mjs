import fs from 'node:fs'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {serve,signBeat} from './pool.mjs'
import {encodeFile} from './streams.mjs'
const media=process.env.MEDIA||'/Volumes/GETLIVE/media'
const ready=()=>!!process.env.NAS_ID&&fs.readFileSync(media+'/.getlive-id','utf8')===process.env.NAS_ID
const url=process.env.BEAT_URL||'https://live.getcdn.link/worker/beat'
const send=async beat=>{
 const body=JSON.stringify(beat)
 const res=await fetch(url,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000),
  headers:{'content-type':'application/json','x-getlive-signature':signBeat(process.env.NAS_ID,body)}})
 await res.arrayBuffer()
 if(!res.ok)throw Error('HTTP '+res.status)
}
await serve(process.argv[2],media,(id,dest,valid,max)=>encodeFile(media,id,dest,valid,max,
 (_,args)=>promisify(execFile)('ffmpeg',['-v','error','-nostdin',...args],{timeout:86400000})),ready,false,send)
