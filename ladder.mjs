import {streams} from './streams.mjs'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
const dir=fs.mkdtempSync('/tmp/ladder-')
try{
 const db=new DatabaseSync(':memory:')
 db.exec("CREATE TABLE videos(id);CREATE TABLE details(video,job);INSERT INTO videos VALUES('test');INSERT INTO details VALUES('test','queued')")
 execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:size=3840x2160:rate=5','-t','1','-c:v','libx264','-threads','2',dir+'/test.mp4'])
 streams(q=>db.prepare(q),dir)
 for(let i=0;i<300&&db.prepare('SELECT job FROM details').get().job!=='ready';i++)await wait(200)
 for(const h of [360,480,720,1080,1440,2160]){
  const out=execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=height','-of','json',dir+'/test/'+h+'.m3u8'])
  assert.equal(JSON.parse(out).streams[0].height,h)
 }
 console.log('360p through 2160p PASS')
}finally{fs.rmSync(dir,{recursive:true,force:true})}
