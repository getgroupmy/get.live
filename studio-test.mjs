import {writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {otp} from './studio.mjs'
const origin='http://127.0.0.1:8170'
assert.equal(origin,process.env.ORIGIN)
assert.equal(otp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',1),'287082')
let cookie=''
const api=async()=> (await fetch(origin+'/api',{headers:{cookie}})).json()
async function post(path,b,status=200){
 const r=await fetch(origin+'/'+path,{method:'POST',body:JSON.stringify(b),headers:{origin,cookie}})
 assert.equal(r.status,status,path)
 cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie
 if(r.ok)return r.json()
}
const password='sample password 123'
const user={name:'chief',password,confirm:password,email:'chief@example.test',full:'Test Admin',key:process.env.ADMIN_KEY}
assert((await api()).setupRequired)
await post('setup',{...user,key:'wrong'},403)
const {recovery}=await post('setup',user)
assert.equal((await api()).role,'super')
await post('setup',user,409)
await post('access?id=chief',{access:'blocked'},403)
await post('staff',{...user,name:'manager',email:'other@example.test',access:'admin'})
await post('staff',{...user,name:'moderator',email:'mod@example.test',access:'moderator'})
const owner=cookie
await post('login',{name:'manager',password})
await post('access?id=chief',{access:'blocked'},403)
await post('staff',user,403)
await post('login',{name:'moderator',password})
await post('delete?id=1',{},403)
assert.equal((await api()).users.length,0)
await post('login',{name:user.email,password,remember:true})
const remembered=cookie
assert.equal((await api()).role,'super')
await post('recover',{...user,recovery:'bad'},401)
const fresh='another password 1234'
await post('recover',{...user,recovery,password:fresh,confirm:fresh})
await post('recover',{...user,recovery},401)
for(cookie of [owner,remembered])assert.equal((await api()).role,null)
await post('login',{name:user.name,password},401)
await post('login',{name:user.name,password:fresh})
await post('password',{current:fresh,password,confirm:password})
await post('login',{name:user.name,password})
const {secret,ticket}=await post('security',{action:'enable',current:password})
const code=otp(secret,Math.floor(Date.now()/30000))
await post('security',{action:'confirm',ticket,code})
await post('login',{name:'chief',password},401)
await post('login',{name:'chief',password,code},401)
await post('login',{name:'chief',password,code:otp(secret,Math.floor(Date.now()/30000)+1)})
assert.equal((await api()).profile.twoFactor,true)
console.log('Studio setup, staff boundaries, recovery, revocation and TOTP PASS')
await post('login',{name:'manager',password,remember:true})
writeFileSync(process.env.DATA+'/test-cookie',cookie,{mode:0o600})
