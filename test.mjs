import assert from 'node:assert/strict'
import fs from 'node:fs'
const base=process.env.ORIGIN
assert.equal(base,'http://127.0.0.1:8170')
let cookie=''
async function post(route,body={},expected=200,origin=base){
 const r=await fetch(base+'/'+route,{method:'POST',headers:{cookie,origin},body:Buffer.isBuffer(body)?body:JSON.stringify(body)})
 assert.equal(r.status,expected,route)
 cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie
 if(r.ok)return r.json()
}
const api=async()=> (await fetch(base+'/api',{headers:{cookie}})).json()
await post('login',{key:process.env.ADMIN_KEY})
await post('upload',Buffer.from('invalid'),422)
const {id}=await post('upload',fs.readFileSync('/tmp/test.mp4'))
const admin=cookie
cookie=''
const media=base+'/media?id='+id
assert.equal((await fetch(media)).status,404)
await post('delete?id='+id,{},401)
await post('login',{key:process.env.EDITOR_KEY})
const item={title:'Test',channel:'GET',description:'',category:'Test',status:'public'}
await post('save?id='+id,item,403)
cookie=admin
await post('delete?id='+id,{},403,'https://example.org')
await post('save?id='+id,item)
cookie=''
const r=await fetch(media,{headers:{range:'bytes=0-5'}})
assert.equal(r.status,206)
assert.equal((await r.arrayBuffer()).byteLength,6)
assert.equal((await fetch(base+'/poster?id='+id)).status,200)
await post('comment?id='+id,{body:'Hello'})
const comments=async()=> (await (await fetch(base+'/api?id='+id)).json()).comments
assert.equal((await comments()).length,0)
cookie=admin
await post('moderate?id='+(await api()).comments[0].id,{approve:true})
assert.equal((await comments()).length,1)
await post('delete?id='+id)
assert.equal((await fetch(media)).status,404)
console.log('PASS')
