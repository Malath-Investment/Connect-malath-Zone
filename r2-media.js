import {randomUUID} from 'node:crypto'
import {Readable} from 'node:stream'
import {bucket,byteRange,getJSON,putJSON} from './r2.js'
import {types,maxFile} from './catalog.js'

const prefix=()=>process.env.VERCEL_ENV==='preview'?'preview/':'campaign/'
const valid=file=>typeof file==='string'&&/^[0-9a-f-]{36}\.[a-z0-9]{3,4}$/.test(file)&&types[file.split('.').pop()]
const key=file=>prefix()+'media/'+file
const slotKey=file=>prefix()+'uploads/'+file+'.json'
export const chunkSize=8*1024*1024
export async function startMultipart(type,size){
  const ext=Object.keys(types).find(k=>types[k]===type)
  if(!ext||!Number.isInteger(size)||size<=0||size>maxFile)throw Error('fields')
  const file=randomUUID()+'.'+ext
  const upload=await bucket().createMultipartUpload(key(file),{httpMetadata:{contentType:type}})
  try{await putJSON(slotKey(file),{id:upload.uploadId,size,type,expires:Date.now()+45*60*1000})}
  catch(e){await upload.abort();throw e}
  return {file,multipart:true,uploadId:upload.uploadId,chunkSize}
}
async function slot(file,id){
  if(!valid(file)||typeof id!=='string')throw Error('fields')
  const {data}=await getJSON(slotKey(file))
  if(!data||data.id!==id||data.expires<Date.now())throw Error('fields')
  return data
}
export async function uploadPart(req,file){
  const q=new URL(req.url,'https://local.invalid').searchParams
  const id=q.get('upload'),part=Number(q.get('part'))
  const data=await slot(file,id)
  const count=Math.ceil(data.size/chunkSize)
  if(!Number.isInteger(part)||part<1||part>count)throw Error('fields')
  const expected=Math.min(chunkSize,data.size-(part-1)*chunkSize)
  // Each request is bounded even when Content-Length is missing or dishonest.
  const chunks=[]
  let total=0
  for await(const chunk of req){
    total+=chunk.length
    if(total>expected)throw Error('fields')
    chunks.push(chunk)
  }
  if(total!==expected)throw Error('fields')
  const upload=bucket().resumeMultipartUpload(key(file),id)
  return upload.uploadPart(part,Buffer.concat(chunks))
}
export async function finishMultipart({file,uploadId,parts}){
  const data=await slot(file,uploadId)
  const count=Math.ceil(data.size/chunkSize)
  if(!Array.isArray(parts)||parts.length!==count||parts.some((p,i)=>p.partNumber!==i+1||typeof p.etag!=='string'||!p.etag||p.etag.length>512))throw Error('fields')
  await bucket().resumeMultipartUpload(key(file),uploadId).complete(parts)
  const item=await bucket().head(key(file))
  if(item?.size!==data.size){await bucket().delete(key(file));throw Error('fields')}
  await bucket().delete(slotKey(file))
  return {ok:true}
}
export async function readMedia(file,range){
  if(!valid(file))throw Error('fields')
  const head=await bucket().head(key(file))
  if(!head)throw Error('fields')
  const selection=byteRange(range,head.size)
  const item=await bucket().get(key(file),selection?{range:selection}:{})
  if(!item?.body)throw Error('fields')
  return {stream:Readable.fromWeb(item.body),length:selection?.length??head.size,
    partial:selection?`bytes ${selection.offset}-${selection.offset+selection.length-1}/${head.size}`:undefined}
}
