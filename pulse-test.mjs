import fs from 'node:fs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {serve} from './pool.mjs'
// Older versions left one file per pulse. A worker must report promptly, add no
// new pulse files, and still clear the old ones when listing them is slow and
// the NAS refuses to delete some (EBUSY).
const media=fs.mkdtempSync('/tmp/get-pulse-'), base=join(media,'.workers')
const {unlinkSync:unlink,readdirSync:readdir}=fs, warn=console.warn, clock=Date.now
try{
 fs.mkdirSync(base)
 const now=clock(), busy=new Set()
 for(let i=0;i<3000;i++){
  const file='m4-1.pulse-'+String(now-86400000+i*1000)
  fs.writeFileSync(join(base,file),'{}')
  if(i<50)busy.add(file)
 }
 let attempts=0, skew=0
 Date.now=()=>clock()+skew
 fs.readdirSync=(...a)=>{skew+=15000;return readdir(...a)}
 fs.unlinkSync=file=>{
  attempts++
  if(busy.has(String(file).split('/').pop()))throw Object.assign(Error('busy'),{code:'EBUSY'})
  return unlink(file)
 }
 const warnings=[], sent=[]
 console.warn=(...a)=>warnings.push(a.join(' '))
 const started=clock()
 await serve('m4-1',media,async()=>{},()=>true,true,async beat=>{sent.push(beat);throw Error('offline')})
 console.warn=warn;fs.readdirSync=readdir;fs.unlinkSync=unlink;Date.now=clock
 assert(clock()-started<5000,'pulse took too long')
 assert.equal(sent.length,1)
 assert(Math.abs(sent[0].at-started)<5000,'report not fresh')
 assert.equal(attempts,200,'cleanup must run after a slow listing, in bounded batches')
 assert.equal(readdir(base).filter(f=>f.startsWith('m4-1.pulse-')).length,2850,'old pulses not cleared or new ones added')
 assert.equal(warnings.filter(w=>/50 EBUSY/.test(w)).length,1)
 assert.equal(warnings.filter(w=>/could not report/.test(w)).length,1)
 console.log('Bounded pulse cleanup after a slow listing, no new pulse files PASS')
}finally{fs.unlinkSync=unlink;fs.readdirSync=readdir;Date.now=clock;console.warn=warn;fs.rmSync(media,{recursive:true,force:true})}
