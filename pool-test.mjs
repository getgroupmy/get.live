import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync,spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {pool} from './pool.mjs'
const dir=fs.mkdtempSync('/tmp/get-pool-')
const db=new DatabaseSync(dir+'/live.db')
const sql=q=>db.prepare(q)
const children=[]
try{
 db.exec('CREATE TABLE details(video TEXT,job TEXT)')
 const ids=[randomUUID(),randomUUID()]
 execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=640x360','-t','1','-c:v','libx264',dir+'/'+ids[0]+'.mp4'])
 fs.copyFileSync(dir+'/'+ids[0]+'.mp4',dir+'/'+ids[1]+'.mp4')
 fs.writeFileSync(dir+'/.getlive-id','test')
 const p=pool(sql,dir)
 for(const name of ['m4-1','m4-2'])children.push(spawn(process.execPath,['worker.mjs',name],{env:{...process.env,NAS_ID:'test',MEDIA:dir},stdio:'inherit'}))
 for(let i=0;i<50&&!p.status().every(x=>x.online);i++)await sleep(100)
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
 const id=randomUUID()
 sql("INSERT INTO details VALUES(?,'queued')").run(id)
 for(const name of ['m4-1','m4-2'])fs.writeFileSync(dir+'/.workers/'+name+'.heartbeat',JSON.stringify({at:Date.now()}))
 p.tick()
 assert.equal(p.status()[0].video,id)
 p.tick(Date.now()+70000)
 assert.equal(sql('SELECT job FROM details WHERE video=?').get(id).job,'queued')
 console.log('Two workers, stale lease recovery and database restoration PASS')
}finally{for(const child of children)child.kill();db.close();fs.rmSync(dir,{recursive:true,force:true})}
