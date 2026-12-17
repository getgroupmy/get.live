import {randomBytes,randomUUID,createHmac,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
const derive=promisify(scrypt)
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function secret(){
 const bits=[...randomBytes(20)].map(n=>n.toString(2).padStart(8,'0')).join('')
 return bits.match(/.{5}/g).map(x=>alphabet[parseInt(x,2)]).join('')
}
export function otp(key,step){
 const bits=[...key].map(c=>alphabet.indexOf(c).toString(2).padStart(5,'0')).join('')
 const counter=Buffer.alloc(8)
 counter.writeBigUInt64BE(BigInt(step))
 const digest=createHmac('sha1',Buffer.from(bits.match(/.{8}/g).map(x=>parseInt(x,2)))).update(counter).digest()
 return String((digest.readUInt32BE(digest[19]&15)&0x7fffffff)%1000000).padStart(6,'0')
}
export function studio(db,sql,check,hash,origin){
 db.exec(`
 CREATE TABLE IF NOT EXISTS profiles(name TEXT PRIMARY KEY REFERENCES accounts(name),full TEXT,email TEXT UNIQUE,recovery BLOB,secret TEXT,last INTEGER DEFAULT -1);
 CREATE TABLE IF NOT EXISTS credentials(id TEXT PRIMARY KEY,name TEXT,rp TEXT,pub BLOB,counter INTEGER);
 CREATE TABLE IF NOT EXISTS remembered(token BLOB PRIMARY KEY,name TEXT,until INTEGER);
 CREATE UNIQUE INDEX IF NOT EXISTS sole_owner ON accounts(access) WHERE access='super';
 `)
 const pending=new Map()
 setInterval(()=>{
  for(const [key,x] of pending)if(x.until<Date.now())pending.delete(key)
  sql('DELETE FROM remembered WHERE until<=?').run(Date.now())
 },60000).unref()
 function save(data){
  const key=randomUUID()
  pending.set(key,{...data,until:Date.now()+300000})
  return key
 }
 function take(key,type){
  const x=pending.get(key)
  pending.delete(key)
  check(x?.until>Date.now()&&x.type===type,401)
  return x
 }
 const initialized=()=>!!sql("SELECT 1 FROM accounts WHERE access='super'").get()
 const find=id=>sql('SELECT accounts.*,full,email,recovery,secret,last FROM accounts LEFT JOIN profiles USING(name) WHERE name=? OR email=?').get(id,id)
 function password(b){
  check(typeof b.password==='string'&&b.password.length>=12&&b.password.length<=128&&b.password===b.confirm&&b.password===b.password.trim())
  return b.password
 }
 async function create(b,access){
  const name=b.name?.toLowerCase().trim(),email=b.email?.toLowerCase().trim(),full=b.full?.trim()
  check(/^[a-z0-9_]{3,32}$/.test(name)&&full&&full.length<=100&&email?.length<=254&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
  const salt=randomUUID(),digest=await derive(password(b),salt,64)
  const recovery=randomBytes(24).toString('hex')
  db.exec('BEGIN IMMEDIATE')
  try{
   check(access!=='super'||!initialized(),409)
   check(!find(name)&&!find(email),409)
   sql('INSERT INTO accounts VALUES(?,?,?,?)').run(name,salt,digest,access)
   sql('INSERT INTO profiles(name,full,email,recovery) VALUES(?,?,?,?)').run(name,full,email,hash(recovery))
   db.exec('COMMIT')
  }catch(e){db.exec('ROLLBACK');throw e}
  return {name,recovery}
 }
 function factor(row,code){
  if(!row.secret)return
  const now=Math.floor(Date.now()/30000)
  const step=[now-1,now,now+1].find(i=>otp(row.secret,i)===code)
  check(step&&sql('UPDATE profiles SET last=? WHERE name=? AND secret=? AND last<?').run(step,row.name,row.secret,step).changes,401)
 }
 async function verify(row,value){
  const digest=await derive(value,row?.salt||randomUUID(),64)
  check(row&&row.access!=='blocked'&&timingSafeEqual(row.digest,digest)&&find(row.name)?.salt===row.salt&&find(row.name)?.access===row.access,401)
 }
 async function change(row,b,reset){
  if(reset)check(row?.recovery&&timingSafeEqual(hash(b.recovery),row.recovery),401)
  else{await verify(row,b.current||'');factor(row,b.code)}
  const salt=randomUUID(),digest=await derive(password(b),salt,64)
  check(sql('UPDATE accounts SET salt=?,digest=? WHERE name=? AND salt=?').run(salt,digest,row.name,row.salt).changes,409)
  if(reset){
   sql('DELETE FROM credentials WHERE name=?').run(row.name)
   sql('UPDATE profiles SET secret=NULL,last=-1 WHERE name=?').run(row.name)
  }
  if(!row.email)return {}
  const recovery=randomBytes(24).toString('hex')
  sql('UPDATE profiles SET recovery=? WHERE name=?').run(hash(recovery),row.name)
  return {recovery}
 }
 async function security(row,b,sessionId){
  check(row?.email,403)
  if(b.action==='confirm'){
   const x=take(b.ticket,'otp')
   check(x.sessionId===sessionId,403)
   const step=Math.floor(Date.now()/30000)
   check(otp(x.secret,step)===b.code,401)
   sql('UPDATE profiles SET secret=?,last=? WHERE name=?').run(x.secret,step,row.name)
   return {}
  }
  await verify(row,b.current||'')
  factor(row,b.code)
  if(b.action==='enable'){
   check(!row.secret,409)
   const key=secret()
   return {secret:key,ticket:save({type:'otp',secret:key,sessionId})}
  }
  if(b.action==='disable')sql('UPDATE profiles SET secret=NULL,last=-1 WHERE name=?').run(row.name)
  else if(b.action==='clear')sql('DELETE FROM credentials WHERE name=?').run(row.name)
  else check(false)
  return {}
 }
 const rpID=new URL(origin).hostname
 async function passkey(b,row,sessionId){
  const lib=await import('@simplewebauthn/server')
  const common={expectedOrigin:origin,expectedRPID:rpID,requireUserVerification:true}
  if(b.action==='register'){
   check(row?.email,403)
   await verify(row,b.current||'')
   factor(row,b.code)
   const options=await lib.generateRegistrationOptions({rpName:'GET.live',rpID,userID:hash(row.name),userName:row.name,authenticatorSelection:{residentKey:'required',userVerification:'required'}})
   return {options,ticket:save({type:'register',sessionId,challenge:options.challenge})}
  }
  if(b.action==='begin'){
   const options=await lib.generateAuthenticationOptions({rpID,userVerification:'required'})
   return {options,ticket:save({type:'login',challenge:options.challenge})}
  }
  const response=b.response
  if(b.action==='finishRegister'){
   const x=take(b.ticket,'register')
   check(row?.email&&x.sessionId===sessionId,403)
   const result=await lib.verifyRegistrationResponse({...common,response,expectedChallenge:x.challenge})
   check(result.verified&&find(row.name)?.salt===row.salt,401)
   const c=result.registrationInfo.credential
   sql('INSERT INTO credentials VALUES(?,?,?,?,?)').run(c.id,row.name,rpID,c.publicKey,c.counter)
   return {}
  }
  const x=take(b.ticket,'login')
  const c=sql('SELECT * FROM credentials WHERE id=? AND rp=?').get(response.id,rpID)
  check(c,401)
  const result=await lib.verifyAuthenticationResponse({...common,response,expectedChallenge:x.challenge,credential:{id:c.id,publicKey:c.pub,counter:c.counter}})
  check(result.verified&&sql('UPDATE credentials SET counter=? WHERE id=? AND counter=?').run(result.authenticationInfo.newCounter,c.id,c.counter).changes,401)
  const user=find(c.name)
  check(user&&user.access!=='blocked',401)
  factor(user,b.code)
  return {user}
 }
 return {initialized,find,create,verify,factor,change,security,passkey}
}
