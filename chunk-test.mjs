import assert from 'node:assert/strict'
import fs from 'node:fs'
const base=process.env.ORIGIN
async function post(cookie,route,body,status=200){
 const r=await fetch(base+'/'+route,{method:'POST',headers:{cookie,origin:base},body})
 assert.equal(r.status,status,route)
 return r.ok?{data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]||cookie}:{}
}
// Earlier suites use up the per-minute login allowance; wait for it to reset.
async function login(key){
 for(let i=0;i<40;i++){
  const r=await fetch(base+'/login',{method:'POST',headers:{origin:base},body:JSON.stringify({key})})
  if(r.status!==429){assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0]}
  await new Promise(r=>setTimeout(r,2000))
 }
 throw Error('login still limited')
}
const admin=await login(process.env.ADMIN_KEY), editor=await login(process.env.EDITOR_KEY)
const file=fs.readFileSync('/tmp/test.mp4'), half=Math.floor(file.length/2)
await post('','upload?size='+file.length,undefined,401)
await post(admin,'upload?size='+(Number(process.env.MAX_BYTES||2147483648)+1),undefined,413)
const {data:{upload,partSize}}=await post(admin,'upload?size='+file.length)
assert.equal(partSize,64*1048576)
const part=(offset,body,status)=>post(admin,'upload?upload='+upload+'&offset='+offset,body,status)
await post(editor,'upload?upload='+upload+'&offset=0',file.subarray(0,half),404)
await part(1,file.subarray(1,half),409)
await post(admin,'upload?upload='+upload+'&finish=1',undefined,400)
assert.equal((await part(0,file.subarray(0,half))).data.received,half)
// A part whose response was lost is sent again from the same offset.
assert.equal((await part(0,file.subarray(0,half))).data.received,half)
await part(half,Buffer.concat([file.subarray(half),Buffer.from('x')]),413)
assert.equal((await part(half,file.subarray(half))).data.received,file.length)
const {data:{id}}=await post(admin,'upload?upload='+upload+'&finish=1')
await post(admin,'upload?upload='+upload+'&finish=1',undefined,404)
const media=await fetch(base+'/media?id='+id,{headers:{cookie:admin}})
assert.equal(media.status,200)
assert.deepEqual(Buffer.from(await media.arrayBuffer()),file)
const {data:{upload:bad}}=await post(admin,'upload?size=7')
await post(admin,'upload?upload='+bad+'&offset=0',Buffer.from('invalid'))
await post(admin,'upload?upload='+bad+'&finish=1',undefined,422)
assert.equal(fs.readdirSync(process.env.MEDIA).filter(f=>f.endsWith('.tmp')).length,0)
console.log('Chunked upload PASS')
