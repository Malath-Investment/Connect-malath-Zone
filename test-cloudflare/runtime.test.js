import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {byteRange} from '../free-storage.js'
import {createHash} from 'node:crypto'
import {verifiedBackup} from '../scripts/migrate-free.js'
let worker,base,directory,log=''
const key='cloudflare-runtime-test-key-at-least-32-characters'
const request=(op,body,cookie='')=>fetch(base+'/api/campaign?op='+op,{
  method:body?'POST':'GET',headers:{'X-Helmet-Zone':'1','Content-Type':'application/json',cookie},body:body?JSON.stringify(body):undefined
})
const login=async password=>{
  const r=await request('login',{key:password})
  assert.equal(r.status,200,await r.clone().text())
  return r.headers.get('set-cookie').split(';')[0]
}
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'malath-cf-'))
  const socket=createServer()
  await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve))
  const port=socket.address().port
  await new Promise(resolve=>socket.close(resolve))
  base='http://127.0.0.1:'+port
  const migration=spawn(process.execPath,['node_modules/wrangler/bin/wrangler.js','d1','migrations','apply','malath-connect-preview','--local','--persist-to',directory],{env:{...process.env,WRANGLER_SEND_METRICS:'false'},stdio:['ignore','pipe','pipe']})
  let migrationLog=''
  migration.stdout.on('data',s=>migrationLog+=s);migration.stderr.on('data',s=>migrationLog+=s)
  assert.equal(await new Promise(r=>migration.once('exit',r)),0,migrationLog)
  worker=spawn(process.execPath,['node_modules/wrangler/bin/wrangler.js','dev','--local','--ip','127.0.0.1','--inspector-port','0','--port',String(port),'--persist-to',directory,'--var','ADMIN_KEY:'+key],{env:{...process.env,WRANGLER_SEND_METRICS:'false'},stdio:['ignore','pipe','pipe']})
  worker.stdout.on('data',s=>log+=s)
  worker.stderr.on('data',s=>log+=s)
  let ready=false
  for(let n=0;n<60;n++){
    try{const r=await fetch(base+'/api/campaign?op=info');if(r.ok){ready=true;break}}
    catch{}
    if(worker.exitCode!==null)break
    await new Promise(r=>setTimeout(r,500))
  }
  assert.ok(ready,'Worker did not start: '+log)
}, {timeout:40000})
after(async()=>{if(worker){worker.kill('SIGTERM');await new Promise(r=>worker.exitCode!==null?r():worker.once('exit',r))}if(directory)await rm(directory,{recursive:true,force:true})})
test('Worker serves the app, security headers, API and printed QR paths',async()=>{
  const home=await fetch(base+'/projects/test-project')
  assert.equal(home.status,200)
  assert.match(home.headers.get('content-security-policy'),/frame-ancestors 'self'/)
  const info=await (await request('info')).json()
  assert.equal(info.connected,true);assert.equal(info.preview,true);assert.equal(info.admin,false)
  assert.equal((await request('leads')).status,401)
  const scan=await fetch(base+'/q/hub',{redirect:'manual'})
  assert.equal(scan.status,302);assert.equal(scan.headers.get('location'),'/?from=qr')
  assert.equal((await fetch(base+'/store.js')).status,404)
  assert.equal((await fetch(base+'/Malath-Film.mp4')).status,503)
})
test('Registrations persist in D1 and remain staff-only',async()=>{
  const data={type:'investors',role:'investor',name:'Test Visitor',email:'test@example.org',phone:'+971500000000',source:'qr',locale:'en',consent:true}
  assert.equal((await request('register',{...data,consent:false})).status,422)
  assert.equal((await request('register',data)).status,201)
  const cookie=await login(key)
  const leads=await (await request('leads',null,cookie)).json()
  assert.equal(leads.total,1);assert.equal(leads.rows[0].email,data.email)
  assert.equal(leads.rows[0].mail.status,'pending')
})
test('D1 settings reject stale edits rather than overwriting changes',async()=>{
  const cookie=await login(key)
  const {revision}=await (await request('info',null,cookie)).json()
  const body={revision,en:'Test project',ar:'مشروع تجريبي'}
  const results=await Promise.all([request('project',body,cookie),request('project',body,cookie)])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
})
test('Staff upload uses KV chunks, validates publication and supports ranges',async()=>{
  const cookie=await login(key)
  const bytes=Buffer.alloc(8*1024*1024+32,32)
  bytes.write('%PDF-1.7\nMalath test document\n%%EOF')
  assert.equal((await request('start',{type:'application/pdf',size:bytes.length})).status,401)
  const slot=await (await request('start',{type:'application/pdf',size:bytes.length},cookie)).json()
  assert.equal(slot.multipart,true)
  const parts=[]
  for(let offset=0;offset<bytes.length;offset+=slot.chunkSize){
    const upload=await fetch(base+'/api/campaign?op=upload&key='+slot.file+'&upload='+encodeURIComponent(slot.uploadId)+'&part='+(parts.length+1),{method:'POST',body:bytes.subarray(offset,offset+slot.chunkSize),headers:{'X-Helmet-Zone':'1',cookie}})
    assert.equal(upload.status,201,await upload.clone().text())
    parts.push(await upload.json())
  }
  assert.equal(parts.length,2)
  const finished=await request('finish',{file:slot.file,uploadId:slot.uploadId,parts},cookie)
  assert.equal(finished.status,200,JSON.stringify({slot,parts,body:await finished.text()}))
  const url=base+'/api/campaign?op=file&key='+slot.file
  assert.equal((await fetch(url)).status,404)
  const {revision}=await (await request('info',null,cookie)).json()
  assert.equal((await request('profile',{file:slot.file,revision},cookie)).status,200)
  const read=await fetch(url,{headers:{range:'bytes=0-3'}})
  assert.equal(read.status,206);assert.equal(await read.text(),'%PDF')
  const boundary=slot.chunkSize-3
  const across=await fetch(url,{headers:{range:'bytes='+boundary+'-'+(boundary+7)}})
  assert.equal(across.status,206)
  assert.deepEqual(Buffer.from(await across.arrayBuffer()),bytes.subarray(boundary,boundary+8))
  assert.equal((await fetch(url,{headers:{range:'bytes=999999999-'}})).status,416)
})
test('Existing scrypt password format works and rotation invalidates old sessions',async()=>{
  const cookie=await login(key)
  const password='Cloudflare test password 1234!'
  assert.equal((await request('password',{current:key,next:password},cookie)).status,200)
  assert.equal((await request('leads',null,cookie)).status,401)
  await login(password)
})
test('Range validation handles suffix and rejects invalid ranges',()=>{
  assert.deepEqual(byteRange('bytes=-3',10),{offset:7,length:3})
  for(const value of ['bytes=-0','bytes=10-','bytes=8-4','bytes=0-1,4-5','bytes=-'])assert.throws(()=>byteRange(value,10))
})
test('Migration validates all backup hashes and paths before remote writes',async()=>{
  const root=await mkdtemp(join(tmpdir(),'malath-backup-'))
  try{
    await mkdir(join(root,'campaign/settings'),{recursive:true})
    const body='{"revision":1}'
    await writeFile(join(root,'campaign/settings/links.json'),body)
    const record={key:'campaign/settings/links.json',sha256:createHash('sha256').update(body).digest('hex')}
    await writeFile(join(root,'index.json'),JSON.stringify([record]))
    assert.equal((await verifiedBackup(root)).length,1)
    await writeFile(join(root,'campaign/settings/links.json'),'corrupted')
    await assert.rejects(verifiedBackup(root),/checksum/)
    await writeFile(join(root,'index.json'),JSON.stringify([{...record,key:'campaign/../../private'}]))
    await assert.rejects(verifiedBackup(root),/entry/)
  }finally{await rm(root,{recursive:true,force:true})}
})
