import {env} from 'cloudflare:workers'
import {createServer} from 'node:http'
import {httpServerHandler} from 'cloudflare:node'
import campaign from '../api/campaign.js'
import {bindR2,byteRange} from '../r2.js'
import largeAssets from '../.cloudflare/large-assets.json'

bindR2(env.DATA)
const server=createServer((req,res)=>{
  // The adapter keeps the original API validation, signed staff sessions and
  // registration handling. Writes fail closed when no durable store is bound.
  if(!env.DATA){res.writeHead(503);return res.end('Storage not configured')}
  if(process.env.MIGRATION_READ_ONLY==='1'&&req.method==='POST'){
    res.writeHead(503,{'Content-Type':'application/json','Retry-After':'60'})
    return res.end(JSON.stringify({error:'offline'}))
  }
  return campaign(req,res)
})
const api=httpServerHandler(server)
const headers={
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin',
  'X-Frame-Options':'SAMEORIGIN','Permissions-Policy':'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' https:; frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com https://drive.google.com; connect-src 'self' https://vercel.com https://*.blob.vercel-storage.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'"
}
export default {
  async fetch(request,bindings,ctx){
    const url=new URL(request.url)
    let response
    if(url.pathname==='/api/campaign'||url.pathname.startsWith('/q/')){
      response=await api.fetch(request,bindings,ctx)
    }else if(largeAssets[url.pathname]){
      if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405})
      const key=largeAssets[url.pathname].key
      const head=await bindings.DATA?.head(key)
      if(!head)return new Response('Media not migrated yet',{status:503})
      let range
      try{range=byteRange(request.headers.get('Range'),head.size)}
      catch{return new Response(null,{status:416,headers:{'Content-Range':`bytes */${head.size}`}})}
      const item=await bindings.DATA.get(key,range?{range}:{})
      if(!item?.body)return new Response('Not found',{status:404})
      const h=new Headers({'Accept-Ranges':'bytes','Content-Length':String(range?.length??item.size),'Cache-Control':'public, max-age=3600'})
      item.writeHttpMetadata(h)
      h.set('ETag',item.httpEtag)
      if(range)h.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${head.size}`)
      response=new Response(request.method==='HEAD'?null:item.body,{status:range?206:200,headers:h})
    }else{
      const spa=['/','/menu','/discover','/register','/connect','/profile','/projects'].includes(url.pathname.replace(/\/$/,'')||'/')||/^\/(projects|view)\/[a-z0-9-]+$/.test(url.pathname)
      if(spa)url.pathname='/index.html'
      response=await bindings.ASSETS.fetch(new Request(url,request))
    }
    const result=new Response(response.body,response)
    for(const [name,value] of Object.entries(headers))result.headers.set(name,value)
    return result
  }
}
