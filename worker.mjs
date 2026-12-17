import fs from 'node:fs'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {serve} from './pool.mjs'
import {encodeFile} from './streams.mjs'
const media=process.env.MEDIA||'/Volumes/GETLIVE/media'
const ready=()=>!!process.env.NAS_ID&&fs.readFileSync(media+'/.getlive-id','utf8')===process.env.NAS_ID
await serve(process.argv[2],media,(id,dest,valid,max)=>encodeFile(media,id,dest,valid,max,
 (_,args)=>promisify(execFile)('ffmpeg',['-v','error','-nostdin',...args],{timeout:86400000})),ready)
