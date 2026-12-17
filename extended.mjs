import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
const base=process.env.ORIGIN
assert.equal(base,'http://127.0.0.1:8170')
let cookie=''
async function post(route,body={},status=200,authorization=''){
 const r=await fetch(base+'/'+route,{method:'POST',headers:{cookie,origin:base,authorization},body:Buffer.isBuffer(body)?body:JSON.stringify(body)})
 assert.equal(r.status,status,route)
 cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie
 if(r.ok)return r.json()
}
const catalog=async()=> (await fetch(base+'/v1/catalog',{headers:{cookie}})).json()
const user={name:'artist',password:'test-password-123'}
await post('signup',user)
await post('upload',Buffer.from('a'),401)
await post('login',{key:process.env.ADMIN_KEY})
const admin=cookie
await post('access?id=artist',{access:'creator'})
await post('login',user)
const creator=cookie
const {id}=await post('upload',fs.readFileSync('/tmp/test.mp4'))
const item={title:'Pilot',status:'draft',description:'',channel:'GET',category:'Shows',format:'episode',series:'Demo',season:1,episode:2}
await post('save?id='+id,item)
await post('save?id='+id,{...item,status:'public'},403)
await post('signup',{...user,name:'viewer'})
const viewer=cookie
assert(!(await catalog()).videos.some(v=>v.id===id))
await post('save?id='+id,item,403)
cookie=admin
await post('save?id='+id,{...item,status:'public'})
cookie=viewer
await post('follow?id='+id)
await post('list?id='+id,{list:'Weekend'})
await post('progress?id='+id,{seconds:1})
const {token}=await post('v1/session',user)
const app=await (await fetch(base+'/v1/catalog',{headers:{authorization:'Bearer '+token}})).json()
assert.equal(app.name,'artist')
assert.equal(app.lists.length,0)
let data
for(let i=0;i<150;i++){
 data=await catalog()
 if(data.videos.find(v=>v.id===id)?.hls)break
 await wait(200)
}
assert.deepEqual(data.follows,['artist'])
assert.equal(data.progress[0].seconds,1)
assert.equal(data.lists[0].video,id)
const video=data.videos.find(v=>v.id===id)
assert.equal(video.episode,2)
assert(video.hls,video.job)
const manifest=await (await fetch(base+video.hls)).text()
assert(manifest.includes('360.m3u8'))
assert.equal((await fetch(base+'/hls/'+id+'/3600.ts')).status,200)
cookie=admin
assert((await catalog()).videos.some(v=>v.series==='Library'&&v.episode===3))
await post('save?id='+id,item)
assert.equal((await fetch(base+video.hls)).status,404)
const live=await post('save',{...item,status:'public'})
const route='ingest?id='+live.id
await post(route,{},403)
const ts=execFileSync('ffmpeg',['-v','error','-stream_loop','3','-i','/tmp/test.mp4','-c','copy','-f','mpegts','pipe:1'])
const url=base+'/hls/'+live.id+'/index.m3u8'
let controller
const input=new ReadableStream({start(c){controller=c;c.enqueue(ts)}})
const sending=fetch(base+'/'+route,{method:'POST',headers:{authorization:'Bearer '+process.env.INGEST_KEY},body:input,duplex:'half'})
let res
for(let i=0;i<40;i++){
 await wait(100)
 res=await fetch(url)
 if(res.ok)break
}
controller.close()
assert.equal((await sending).status,200)
assert.match(await res.text(),/#EXTM3U/)
console.log('Accounts, app sessions, library, playback, HLS and live PASS')
