import {scrypt,randomUUID,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
const derive=promisify(scrypt)
export function setup(db){
 db.exec(`
 CREATE TABLE IF NOT EXISTS accounts(name TEXT PRIMARY KEY,salt TEXT,digest BLOB,access TEXT);
 CREATE TABLE IF NOT EXISTS details(video TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,owner TEXT,format TEXT DEFAULT 'video',series TEXT DEFAULT '',season INTEGER DEFAULT 1,episode INTEGER DEFAULT 1,job TEXT DEFAULT 'queued',source TEXT UNIQUE);
 INSERT OR IGNORE INTO details(video,job) SELECT id,CASE WHEN kind='live' THEN 'offline' ELSE 'queued' END FROM videos;
 CREATE TABLE IF NOT EXISTS follows(name TEXT,channel TEXT,PRIMARY KEY(name,channel));
 CREATE TABLE IF NOT EXISTS shelf(name TEXT,list TEXT,video TEXT REFERENCES videos(id) ON DELETE CASCADE,PRIMARY KEY(name,list,video));
 CREATE TABLE IF NOT EXISTS progress(name TEXT,video TEXT REFERENCES videos(id) ON DELETE CASCADE,seconds REAL,PRIMARY KEY(name,video));
 `)
}
export async function account(sql,check,name,password,signup){
 check(/^[a-z0-9_]{3,32}$/.test(name)&&password.length>=12)
 const row=sql('SELECT * FROM accounts WHERE name=?').get(name)
 const salt=row?.salt||randomUUID()
 const digest=await derive(password,salt,64)
 if(signup){
   check(sql("INSERT OR IGNORE INTO accounts VALUES(?,?,?,'viewer')").run(name,salt,digest).changes,409)
   return 'viewer'
 }
 check(row&&timingSafeEqual(digest,row.digest)&&row.access!=='blocked',401)
 return row.access
}
