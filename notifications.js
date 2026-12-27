import nodemailer from 'nodemailer'
import {save,updateLead} from './store.js'

// Only the server selects the destination. Never take headers or addresses from form data.
export const recipient='contact@malathinvestment.com'
function sender(){
  const env=process.env
  if(env.VERCEL_ENV && env.VERCEL_ENV!=='production')return null
  if(env.SMTP2GO_API_KEY)return {from:recipient,smtp2go:env.SMTP2GO_API_KEY};
  const from=env.MAIL_FROM?.trim()
  if(!from||!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(from))return null
  if(env.RESEND_API_KEY)return {from,token:env.RESEND_API_KEY}
  const port=Number(env.SMTP_PORT||587)
  if(!env.SMTP_HOST||!env.SMTP_USER||!env.SMTP_PASS||![465,587].includes(port))return null
  return {from,options:{host:env.SMTP_HOST,port,secure:port===465,requireTLS:true,
    auth:{user:env.SMTP_USER,pass:env.SMTP_PASS},connectionTimeout:5000,greetingTimeout:5000,
    socketTimeout:10000,disableUrlAccess:true,disableFileAccess:true}}
}
export const mailReady=()=>Boolean(sender())

function compose(row){
  const role={investor:'Investor / مستثمر',rider:'Rider / درّاج',club:'Motorcycle club / نادي دراجات نارية'}[row.role]
  const ref=row.id.slice(0,8).toUpperCase()
  const subject='Malath Connect • '+role+' • '+ref
  const text=[
    'طلب تسجيل جديد | New registration',
    'نوع التسجيل / Type — '+role,
    'المشروع / Project — '+(row.projectName||row.project),
    row.code&&'رمز التسجيل / QR — '+row.code,
    'الاسم / Name — '+row.name,
    'البريد الإلكتروني / Email — '+row.email,
    'الهاتف / Phone — '+row.phone,
    row.organization&&'الجهة / Company or club — '+row.organization,
    row.message&&'الرسالة / Message — '+row.message,
    '', 'المرجع / Reference — '+row.id,
    'وقت التسجيل / Registered (UTC) — '+row.created,
    'المصدر / Source — '+row.source+' • '+row.locale
  ].filter(v=>typeof v==='string'&&v.length).join('\n')
  return {subject,text}
}
async function send(row,config){
  const from='Malath Connect <'+config.from+'>'
  const message=compose(row)
    if(config.smtp2go){
    const response=await fetch('https://api.smtp2go.com/v3/email/send',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
      headers:{'Content-Type':'application/json','X-Smtp2go-Api-Key':config.smtp2go},
      body:JSON.stringify({sender:from,to:[recipient],subject:message.subject,text_body:message.text})
    });
    const result=await response.json();
    if(!response.ok||result.data?.succeeded!==1||result.data?.failed!==0||!result.data?.email_id){
      throw Error('SMTP2GO submission failed (HTTP '+response.status+')');
    }
    return;
  }
  if(config.token){
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
      headers:{'Authorization':'Bearer '+config.token,'Content-Type':'application/json','Idempotency-Key':'registration/'+row.id},
      body:JSON.stringify({...message,from,to:[recipient]})
    })
    if(!response.ok||!(await response.json()).id)throw Error('Mail submission failed')
  }else{
    const client=nodemailer.createTransport(config.options)
    try{
      const result=await client.sendMail({...message,from,to:recipient,
        messageId:'<'+row.id+'@'+config.from.split('@')[1]+'>'})
      if(!result.accepted?.includes(recipient))throw Error('SMTP recipient rejected')
    }finally{client.close()}
  }
}

async function deliver(key,row,config){
  let status='accepted'
  try{await send(row,config)}catch(error){status='failed';console.error('MAIL_FAILED',{code:error?.code,detail:String(error?.message||'').replaceAll(process.env.SMTP_PASS||'\u0000','[hidden]').replaceAll(process.env.SMTP_USER||'\u0000','[hidden]').slice(0,240),responseCode:error?.responseCode});}
  await updateLead(key,current=>current.mail?.started===row.mail.started&&current.mail.status==='sending'?
    {...current,mail:{status,updated:Date.now()}}:null)
  return status
}
export async function registerLead(row){
  const key=Date.parse(row.created)+'_'+row.id
  const config=sender()
  row.mail=config?{status:'sending',started:Date.now()}:{status:'pending'}
  await save('leads/'+key,row)
  if(config){
    // A stored registration is successful even during provider outages.
    try{await deliver(key,row,config)}catch{console.warn('Unable to record registration email status')}
  }
}
export async function retryMail(key){
  const config=sender()
  if(!config)return 'pending'
  const claimed=await updateLead(key,row=>{
    if(!row.mail||row.mail.status==='accepted'||(row.mail.status==='sending'&&Date.now()-row.mail.started<120000))return null
    return {...row,mail:{status:'sending',started:Date.now()}}
  })
  return claimed?deliver(key,claimed,config):'unavailable'
}
