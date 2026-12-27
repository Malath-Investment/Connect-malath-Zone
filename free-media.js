import {randomUUID} from 'node:crypto'
import {Readable} from 'node:stream'
import {mediaStore,byteRange,getJSON,putJSON,deleteJSON} from './free-storage.js'
import {types,maxFile} from './catalog.js'
const prefix=()=>process.env.VERCEL_ENV==='preview'?'preview/':'campaign/'
const valid=file=>typeof file==='string'&&/^[0-9a-f-]{36}\.[a-z0-9]{3,4}$/.test(file)&&types[file.split('.').pop()]
const key=file=>prefix()+'media/'+file
const slotKey=file=>prefix()+'uploads/'+file+'.json'
export const chunkSize=8*1024*1024
export async function startMultipart(type,size){
  const ext=Object.keys(types).find(k=>types[k]===type)
  if(!ext||!Number.isInteger(size)||size<=0||size>maxFile)throw Error('fields')
  const file=randomUUID()+'.'+ext,id=randomUUID()
  await putJSON(slotKey(file),{id,size,type,expires:Date.now()+45*60*1000})
  return {file,multipart:true,uploadId:id,chunkSize}
}
async function slot(file,id){
  if(!valid(file)||typeof id!=='string')throw Error('fields')
  const {data}=await getJSON(slotKey(file))
  if(!data||data.id!==id||data.expires<Date.now())throw Error('fields')
  return data
}
const partKey=(file,part)=>prefix()+'upload-parts/'+file+'/'+part+'.json'
export async function uploadPart(req,file){
  const q=new URL(req.url,'https://local.invalid').searchParams,id=q.get('upload'),part=Number(q.get('part'))
  const data=await slot(file,id),count=Math.ceil(data.size/chunkSize)
  if(!Number.isInteger(part)||part<1||part>count)throw Error('fields')
  const expected=Math.min(chunkSize,data.size-(part-1)*chunkSize),chunks=[]
  let total=0
  for await(const chunk of req){total+=chunk.length;if(total>expected)throw Error('fields');chunks.push(chunk)}
  if(total!==expected)throw Error('fields')
  const token=randomUUID(),storageKey=key(file)+'/'+id+'/'+part+'/'+token
  // Unique part keys avoid KV's same-key write limit and stale negative caches.
  await mediaStore().put(storageKey,Buffer.concat(chunks))
  await putJSON(partKey(file,part),{token,storageKey,size:total})
  return {partNumber:part,etag:token}
}
export async function finishMultipart({file,uploadId,parts}){
  const data=await slot(file,uploadId),count=Math.ceil(data.size/chunkSize)
  if(!Array.isArray(parts)||parts.length!==count||parts.some((p,i)=>p.partNumber!==i+1||typeof p.etag!=='string'||p.etag.length>64))throw Error('fields')
  const saved=[]
  for(const part of parts){
    const {data:record}=await getJSON(partKey(file,part.partNumber))
    if(!record||record.token!==part.etag)throw Error('fields')
    saved.push({key:record.storageKey,size:record.size})
  }
  if(saved.reduce((n,p)=>n+p.size,0)!==data.size)throw Error('fields')
  await putJSON(key(file)+'.meta.json',{size:data.size,type:data.type,parts:saved},{etagDoesNotMatch:'*'})
  await deleteJSON(slotKey(file))
  for(const p of parts)await deleteJSON(partKey(file,p.partNumber))
  return {ok:true}
}
export async function binaryObject(path,range){
  const {data:meta}=await getJSON(path+'.meta.json')
  if(!meta)throw Error('fields')
  const selected=byteRange(range,meta.size)||{offset:0,length:meta.size}
  let cursor=0,index=0,reader,skip=0,remaining=selected.length
  // KV can take up to 60 seconds to propagate a new part to another location.
  // Preflight only the first part. A missing part fails closed; it is never
  // replaced by an empty/corrupt file. Callers can retry once propagation settles.
  while(index<meta.parts.length&&cursor+meta.parts[index].size<=selected.offset){cursor+=meta.parts[index].size;index++}
  skip=selected.offset-cursor
  async function open(){
    if(index>=meta.parts.length)throw Error('Media incomplete')
    const body=await mediaStore().get(meta.parts[index++].key,{type:'stream'})
    if(!body)throw Error('Media is still propagating')
    reader=body.getReader()
  }
  await open()
  const body=new ReadableStream({
    async pull(controller){
      try{
        while(remaining>0){
          const {done,value}=await reader.read()
          if(done){await open();continue}
          if(skip>=value.length){skip-=value.length;continue}
          const output=value.subarray(skip,Math.min(value.length,skip+remaining))
          skip=0;remaining-=output.length
          controller.enqueue(output)
          if(!remaining){await reader.cancel();controller.close()}
          return
        }
      }catch(e){if(reader)await reader.cancel().catch(()=>{});controller.error(e)}
    },
    async cancel(){if(reader)await reader.cancel()}
  })
  return {body,type:meta.type,size:meta.size,length:selected.length,
    partial:range?`bytes ${selected.offset}-${selected.offset+selected.length-1}/${meta.size}`:undefined}
}
export async function readMedia(file,range){
  if(!valid(file))throw Error('fields')
  const item=await binaryObject(key(file),range)
  return {...item,stream:Readable.fromWeb(item.body)}
}
