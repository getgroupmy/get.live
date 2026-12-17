import vm from 'node:vm'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const code=fs.readFileSync('app.js','utf8')
for(const [url,role,expected] of [
 ['/','viewer','Shorts'],['/?tab=Series','viewer','All series'],['/?tab=Playlists','viewer','Weekend'],
 ['/watch?id=1','viewer','Add to playlist'],['/admin','admin','Accounts'],['/admin?id=1','admin','Episode'],
 ['/admin',null,'Create Super Admin'],['/admin?ready=1',null,'Username or email'],['/account',null,'Register'],['/admin','creator','Upload video']
]){
 const stub={style:{},addEventListener(){},append(){},insertAdjacentHTML(){},querySelector(){return stub}}
 const data={role,setupRequired:!url.includes('ready'),name:role==='viewer'?'visitor':null,users:[],comments:[],audit:[],follows:[],progress:[],lists:[{list:'Weekend',video:'1'}],
 videos:[{id:'1',format:'episode',series:'Test',title:'<script>',kind:'video',mp4:'/media?id=1',status:'public'}]}
 await vm.runInNewContext(code,{URLSearchParams,location:new URL(url,'https://localhost'),document:{querySelector:()=>stub,createElement:()=>({})},localStorage:{},setInterval(){},fetch:async()=>({json:async()=>data,ok:true})})
 assert(stub.innerHTML?.includes(expected),url)
 assert(!stub.innerHTML.includes('<script>'))
}
console.log('View templates PASS')
