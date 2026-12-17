import {DatabaseSync,backup} from 'node:sqlite'
import {mkdtempSync,rmSync,createReadStream} from 'node:fs'
import {pipeline} from 'node:stream/promises'
const tmp=mkdtempSync('/tmp/live-snapshot-')
try{
 const db=new DatabaseSync(process.env.DATA+'/live.db',{readOnly:true})
 const file=tmp+'/verified.db'
 await backup(db,file)
 db.close()
 const copy=new DatabaseSync(file,{readOnly:true})
 if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Backup integrity check failed')
 copy.close()
 await pipeline(createReadStream(file),process.stdout)
}finally{rmSync(tmp,{recursive:true,force:true})}
