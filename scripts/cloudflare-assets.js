// Keep files over Workers' 25 MiB limit in private Workers KV, served at the same URL.
import {readdir,mkdir,rm,copyFile,stat,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
const output='dist-cloudflare', manifest={}
await rm(output,{recursive:true,force:true})
await mkdir(output,{recursive:true})
async function copy(dir=''){
  for(const entry of await readdir(join('dist',dir),{withFileTypes:true})){
    const relative=join(dir,entry.name)
    if(entry.isDirectory()){await mkdir(join(output,relative),{recursive:true});await copy(relative);continue}
    const info=await stat(join('dist',relative))
    if(info.size>25*1024*1024){
      const path=relative.replaceAll('\\','/')
      manifest['/'+path]={key:'static/'+path,size:info.size}
    }else await copyFile(join('dist',relative),join(output,relative))
  }
}
await copy()
await mkdir('.cloudflare',{recursive:true})
await writeFile('.cloudflare/large-assets.json',JSON.stringify(manifest,null,2)+'\n')
console.log('Cloudflare assets prepared;',Object.keys(manifest).length,'large files must be seeded into Workers KV before cutover.')
