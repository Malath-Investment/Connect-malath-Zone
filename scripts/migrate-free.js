// Local operator tool. Secrets are read from the environment and never printed.
import {createReadStream} from 'node:fs'
import {readFile,lstat,realpath,stat} from 'node:fs/promises'
import {resolve,join,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
const digest=async body=>{const h=createHash('sha256');for await(const bytes of body)h.update(bytes);return h.digest('hex')}
export async function verifiedBackup(directory){
  const root=await realpath(resolve(directory)),project=await realpath(resolve('.'))
  if(root===project||root.startsWith(project+sep))throw Error('Choose a backup outside the repository')
  const records=JSON.parse(await readFile(join(root,'index.json'),'utf8'))
  if(!Array.isArray(records))throw Error('Invalid backup index')
  const seen=new Set()
  for(const row of records){
    if(!/^campaign\/(?:events|leads|settings|history|media)\/[a-zA-Z0-9_.-]+$/.test(row.key)||row.key.includes('..')||seen.has(row.key)||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Invalid backup entry')
    seen.add(row.key)
    const file=join(root,row.key),canonical=await realpath(file)
    if(!canonical.startsWith(root+sep)||!(await lstat(file)).isFile())throw Error('Invalid backup file')
    if(await digest(createReadStream(file))!==row.sha256)throw Error('Backup checksum mismatch')
    row.file=file
  }
  return records
}
async function main(){
  const [mode,directory]=process.argv.slice(2)
  if(!['check','restore-empty','seed-media'].includes(mode))throw Error('Usage: node scripts/migrate-free.js check|restore-empty <backup-directory> OR seed-media')
  const records=mode==='seed-media'?[]:await verifiedBackup(directory)
  if(mode==='check'){console.log('Verified',records.length,'backup files; no remote changes.');return}
  const {CF_ACCOUNT_ID,CF_API_TOKEN,CF_D1_ID,CF_KV_ID}=process.env
  if(!/^[a-f0-9]{32}$/.test(CF_ACCOUNT_ID||'')||!CF_API_TOKEN||!CF_D1_ID||!CF_KV_ID)throw Error('Set CF_ACCOUNT_ID, CF_API_TOKEN, CF_D1_ID and CF_KV_ID privately')
  const api='https://api.cloudflare.com/client/v4/accounts/'+CF_ACCOUNT_ID
  async function request(path,options={}){
    const r=await fetch(api+path,{...options,headers:{Authorization:'Bearer '+CF_API_TOKEN,...options.headers}})
    if(!r.ok)throw Error('Cloudflare request failed with HTTP '+r.status+'; stop and inspect target')
    return r
  }
  async function sql(statement,params=[]){
    const response=await request('/d1/database/'+CF_D1_ID+'/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sql:statement,params})})
    const data=await response.json()
    if(!data.success||!data.result?.[0]?.success)throw Error('D1 query failed; stop and inspect target')
    return data.result[0]
  }
  async function record(key,value){
    const result=await sql('INSERT INTO records (key,value,etag) VALUES (?,?,?) ON CONFLICT(key) DO NOTHING',[key,JSON.stringify(value),randomUUID()])
    if(!result.meta.changes)throw Error('Destination key already exists; overwrite refused')
    const check=await sql('SELECT value FROM records WHERE key=?',[key])
    if(check.results[0]?.value!==JSON.stringify(value))throw Error('D1 verification failed')
  }
  async function binary(row){
    const metaKey=row.key+'.meta.json'
    if((await sql('SELECT key FROM records WHERE key=?',[metaKey])).results.length)throw Error('Media already exists; overwrite refused')
    const version=randomUUID(),parts=[]
    // 8 MiB values are below KV's 25 MiB limit. The metadata is published only
    // after every chunk is uploaded and verified. Existing objects are untouched.
    const source=createReadStream(row.file,{highWaterMark:8*1024*1024})
    let number=0,size=0
    for await(const chunk of source){
      const key=row.key+'/'+version+'/'+(++number)
      const path='/storage/kv/namespaces/'+CF_KV_ID+'/values/'+encodeURIComponent(key)
      await request(path,{method:'PUT',body:chunk,headers:{'Content-Type':'application/octet-stream'}})
      const saved=await request(path)
      if(await digest(saved.body)!==createHash('sha256').update(chunk).digest('hex'))throw Error('Media verification failed; allow KV propagation and inspect target')
      parts.push({key,size:chunk.length});size+=chunk.length
    }
    await record(metaKey,{size,type:row.type||'application/octet-stream',parts})
  }
  if(mode==='restore-empty'){
    const occupied=await sql('SELECT key FROM records WHERE key>=? AND key<? LIMIT 1',['campaign/','campaign/\uffff'])
    if(occupied.results.length)throw Error('Target campaign data is not empty; restore stopped')
    // Check budget before copying: total KV Free storage is 1 GiB/account,
    // shared across namespaces. Account headroom still needs checking in UI.
    let mediaBytes=0
    for(const row of records)if(row.key.startsWith('campaign/media/'))mediaBytes+=(await stat(row.file)).size
    if(mediaBytes>900*1024*1024)throw Error('Backup media exceeds the reserved free storage budget')
    for(const row of records){
      if(row.key.startsWith('campaign/media/'))await binary(row)
      else await record(row.key,JSON.parse(await readFile(row.file,'utf8')))
    }
    console.log('Restored and verified',records.length,'objects. Source data was not modified.')
  }else{
    const manifest=JSON.parse(await readFile('.cloudflare/large-assets.json','utf8'))
    for(const [path,item] of Object.entries(manifest)){
      if(!path.startsWith('/')||path.includes('..')||item.key!=='static'+path)throw Error('Invalid asset manifest')
      await binary({key:item.key,file:join('dist',path.slice(1)),type:path.endsWith('.mp4')?'video/mp4':'application/octet-stream'})
    }
    console.log('Seeded and verified',Object.keys(manifest).length,'large media files.')
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.name+': '+e.message);process.exitCode=1})
