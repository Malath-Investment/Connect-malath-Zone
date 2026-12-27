import {randomUUID} from 'node:crypto'
let database,media
export const freeMode=process.env.STORAGE_BACKEND==='d1-kv'
export function bindFreeStorage(db,kv){database=db;media=kv}
export function db(){if(!database)throw Error('D1 binding missing');return database}
export function mediaStore(){if(!media)throw Error('KV binding missing');return media}
export function objectPath(key){
  if(!/^(?:campaign|preview|static)\/[a-zA-Z0-9_./-]+$/.test(key)||key.includes('..'))throw Error('Invalid storage path')
  return key
}
export async function getJSON(key){
  const row=await db().prepare('SELECT value,etag FROM records WHERE key=?').bind(objectPath(key)).first()
  return row?{data:JSON.parse(row.value),etag:row.etag}:{}
}
export async function putJSON(key,data,condition){
  const path=objectPath(key),value=JSON.stringify(data),etag=randomUUID()
  if(Buffer.byteLength(value)>1500000)throw Error('Record too large for free storage')
  let result
  if(condition?.etagMatches){
    result=await db().prepare('UPDATE records SET value=?,etag=? WHERE key=? AND etag=?').bind(value,etag,path,condition.etagMatches).run()
  }else if(condition?.etagDoesNotMatch==='*'){
    result=await db().prepare('INSERT INTO records (key,value,etag) VALUES (?,?,?) ON CONFLICT(key) DO NOTHING').bind(path,value,etag).run()
  }else{
    result=await db().prepare('INSERT INTO records (key,value,etag) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,etag=excluded.etag').bind(path,value,etag).run()
  }
  if(!result.meta.changes)throw Error('conflict')
  return {etag}
}
export async function deleteJSON(key){await db().prepare('DELETE FROM records WHERE key=?').bind(objectPath(key)).run()}
export async function listKeys(prefix){
  const start=objectPath(prefix),names=[]
  let offset=0
  for(;;){
    const {results}=await db().prepare('SELECT key FROM records WHERE key>=? AND key<? ORDER BY key LIMIT 1000 OFFSET ?').bind(start,start+'\uffff',offset).all()
    names.push(...results.map(row=>row.key))
    if(results.length<1000)break
    offset+=1000
  }
  return names
}
export function byteRange(value,size){
  if(!value)return null
  const m=/^bytes=(\d*)-(\d*)$/.exec(value)
  if(!m||(!m[1]&&!m[2])||!size)throw Error('range')
  const offset=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]))
  const end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1
  if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(end)||offset<0||offset>end||offset>=size)throw Error('range')
  return {offset,length:end-offset+1}
}
