// Run locally using credentials in the environment; never upload backup data to Git.
import {S3Client,ListObjectsV2Command,PutObjectCommand,GetObjectCommand} from '@aws-sdk/client-s3'
import {createReadStream} from 'node:fs'
import {readFile,lstat,realpath} from 'node:fs/promises'
import {resolve,join,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
const digest=async body=>{
  const hash=createHash('sha256')
  for await(const bytes of body)hash.update(bytes)
  return hash.digest('hex')
}
export async function verifiedBackup(directory){
  const root=await realpath(resolve(directory))
  const project=await realpath(resolve('.'))
  if(root===project||root.startsWith(project+sep))throw Error('Choose a backup outside the repository')
  const records=JSON.parse(await readFile(join(root,'index.json'),'utf8'))
  if(!Array.isArray(records))throw Error('Invalid backup index')
  const seen=new Set()
  for(const row of records){
    if(!/^campaign\/(?:events|leads|settings|history|media)\/[a-zA-Z0-9_.-]+$/.test(row.key)||row.key.includes('..')||seen.has(row.key)||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Invalid backup entry')
    seen.add(row.key)
    const file=join(root,row.key)
    const canonical=await realpath(file)
    if(!canonical.startsWith(root+sep)||!(await lstat(file)).isFile())throw Error('Invalid backup file')
    if(await digest(createReadStream(file))!==row.sha256)throw Error('Backup checksum mismatch')
    row.file=file
  }
  return records
}
async function main(){
  const [mode,directory]=process.argv.slice(2)
  if(!['check','restore-empty','seed-media'].includes(mode))throw Error('Usage: node scripts/migrate-r2.js check|restore-empty <backup-directory> OR seed-media')
  const records=mode==='seed-media'?[]:await verifiedBackup(directory)
  if(mode==='check'){console.log('Verified',records.length,'backup files; no remote changes.');return}
  const {CF_ACCOUNT_ID,R2_ACCESS_KEY_ID,R2_SECRET_ACCESS_KEY,R2_BUCKET}=process.env
  if(!/^[a-f0-9]{32}$/.test(CF_ACCOUNT_ID||'')||!R2_ACCESS_KEY_ID||!R2_SECRET_ACCESS_KEY||!R2_BUCKET)throw Error('Set CF_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET privately')
  const client=new S3Client({region:'auto',endpoint:`https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com`,credentials:{accessKeyId:R2_ACCESS_KEY_ID,secretAccessKey:R2_SECRET_ACCESS_KEY}})
  async function upload(row){
    await client.send(new PutObjectCommand({Bucket:R2_BUCKET,Key:row.key,Body:createReadStream(row.file),ContentType:row.type||'application/octet-stream',IfNoneMatch:'*'}))
    const saved=await client.send(new GetObjectCommand({Bucket:R2_BUCKET,Key:row.key}))
    if(await digest(saved.Body)!==row.sha256)throw Error('Remote verification failed; stop and inspect the target')
  }
  try{
    if(mode==='restore-empty'){
      if((await client.send(new ListObjectsV2Command({Bucket:R2_BUCKET,Prefix:'campaign/',MaxKeys:1}))).Contents?.length)throw Error('Target campaign prefix is not empty; restore stopped')
      for(const row of records)await upload(row)
      console.log('Restored and verified',records.length,'objects. Source storage was not modified.')
    }else{
      const manifest=JSON.parse(await readFile('.cloudflare/large-assets.json','utf8'))
      for(const [path,item] of Object.entries(manifest)){
        if(!path.startsWith('/')||path.includes('..')||item.key!=='static'+path)throw Error('Invalid asset manifest')
        const file=join('dist',path.slice(1))
        await upload({key:item.key,file,type:path.endsWith('.mp4')?'video/mp4':'application/octet-stream',sha256:await digest(createReadStream(file))})
      }
      console.log('Seeded and verified',Object.keys(manifest).length,'large media files.')
    }
  }finally{client.destroy()}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.name+': '+e.message);process.exitCode=1})
