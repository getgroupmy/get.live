import fs from 'node:fs'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {serve,heartbeat} from './pool.mjs'
// A worker must publish its heartbeat promptly even when thousands of old
// pulse snapshots are left and the NAS refuses to delete some (EBUSY).
const media=fs.mkdtempSync('/tmp/get-pulse-'), base=join(media,'.workers'), unlink=fs.unlinkSync, warn=console.warn
try{
 fs.mkdirSync(base)
 const now=Date.now(), busy=new Set()
 for(let i=0;i<3000;i++){
  const file='m4-1.pulse-'+String(now-86400000+i*1000)
  fs.writeFileSync(join(base,file),'{}')
  if(i<500)busy.add(file)
 }
 let attempts=0
 fs.unlinkSync=file=>{
  attempts++
  if(busy.has(String(file).split('/').pop()))throw Object.assign(Error('busy'),{code:'EBUSY'})
  return unlink(file)
 }
 const warnings=[]
 console.warn=(...a)=>warnings.push(a.join(' '))
 const started=Date.now()
 await serve('m4-1',media,async()=>{},()=>true,true)
 console.warn=warn
 assert(Date.now()-started<5000,'pulse took too long')
 const beat=heartbeat(base,'m4-1')
 assert(beat&&Math.abs(Date.now()-beat.at)<5000,'heartbeat not fresh')
 assert(attempts<=200,'cleanup not bounded: '+attempts)
 assert.equal(warnings.filter(w=>w.includes('cleanup')).length,1)
 assert.match(warnings.find(w=>w.includes('cleanup')),/200 EBUSY/)
 fs.unlinkSync=unlink
 console.log('Heartbeat before bounded pulse cleanup with busy files PASS')
}finally{fs.unlinkSync=unlink;console.warn=warn;fs.rmSync(media,{recursive:true,force:true})}
