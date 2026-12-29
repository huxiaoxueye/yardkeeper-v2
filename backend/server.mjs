import {intents} from './mandate-intents.mjs'
import {homeMandate,readLedger} from './mandate-lifecycle.mjs'
import {dispatchIssueResolution} from './issue-resolution.mjs'
import {dispatchReports} from './report.mjs'
import {dispatchWorkOrder,workorderHomeDecisions} from './workorder-http.mjs'
import {AttachmentError,createAttachmentStore,decodeAttachmentBase64,defaultMediaValidators} from './attachments.mjs'
import {createPillowJpegValidator} from './pillow-jpeg.mjs'
import {inspectionProgress,dispatchObservation,observationHome,lastObservedStatus,fieldToday} from './observation.mjs'
import {dispatchPlanning} from './planning.mjs'
import {dispatchOnboarding,readPublicIntro,serviceAuthorization,serviceScope} from './onboarding.mjs'
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openDb, tx, managerCandidates } from './db.mjs'
import { createRequest, listRequests, detail, parseCommand, command, today } from './lifecycle.mjs'

const VERSION='0.6.4'
const roles = new Set(['owner','manager'])
const workDependencies=()=>({serviceAuthorization,serviceScope,createAttachmentStore,decodeAttachmentBase64,validators:process.env.YK_ENABLE_JPEG==='1'?{...defaultMediaValidators,'image/jpeg':createPillowJpegValidator()}:defaultMediaValidators})
const now=()=>new Date().toISOString()
const digest=t=>createHash('sha256').update(t,'utf8').digest('hex')
class ApiError extends Error { constructor(status,code,message,details){super(message);this.status=status;this.code=code;this.details=details} }
const fail=(status,code,message,details)=>{throw new ApiError(status,code,message,details)}
const hidden=()=>fail(404,'NOT_AVAILABLE','此处暂无可访问的介绍。')
function send(res,status,body) {
  res.writeHead(status,{
    'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
    'Vary':'Authorization, X-Yard-Id, X-Role'
  })
  res.end(JSON.stringify(body))
}
function string(value,label,max,{optional=false,empty=false}={}) {
  if(optional && (value===undefined||value===null)) return null
  if(typeof value!=='string') fail(400,'INVALID_INPUT',label+'格式不正确。')
  const v=value.trim()
  if((!empty&&!v)||[...v].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v)) fail(400,'INVALID_INPUT',label+'不正确或过长。')
  return v
}
function dateOrNull(v) {
  if(v===undefined||v===null||v==='') return null
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)) fail(400,'INVALID_INPUT','日期格式不正确。')
  const d=new Date(v+'T00:00:00.000Z')
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v) fail(400,'INVALID_INPUT','日期无效。')
  return v
}
function bodyObject(o,keys) {
  if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.includes(k))) fail(400,'INVALID_INPUT','提交内容不正确。')
  return o
}
async function json(req,max=16384) {
  if(!(/^application\/json(?:\s*;|$)/i).test(req.headers['content-type']||'')) fail(415,'CONTENT_TYPE','请提交 JSON 格式。')
  let length=0;const chunks=[]
  if(Number(req.headers['content-length'])>max){req.resume();fail(413,'BODY_TOO_LARGE','提交内容过长。')}
  let overflow=false
  for await(const chunk of req){length+=chunk.length;if(length>max)overflow=true;else chunks.push(chunk)}
  if(overflow)fail(413,'BODY_TOO_LARGE','提交内容过长。')
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{fail(400,'BAD_JSON','提交的 JSON 无法读取。')}
}
const activeSql='m.active=1 AND (m.expires_at IS NULL OR m.expires_at>?)'
function identity(db,req,{optional=false}={}) {
  const h=req.headers.authorization
  if(!h && optional) return null
  if(typeof h!=='string'||!/^Bearer [A-Za-z0-9_-]{43}$/.test(h)) fail(401,'LOGIN_REQUIRED','请登录后继续。')
  const tokenHash=digest(h.slice(7))
  const row=db.prepare('SELECT i.id,i.name FROM sessions s JOIN identities i ON i.id=s.identity_id WHERE s.token_hash=? AND s.expires_at>?').get(tokenHash,now())
  if(!row)fail(401,'LOGIN_REQUIRED','登录已失效，请重新登录。')
  return {id:row.id,name:row.name,tokenHash}
}
function memberships(db,id, yardId=null) {
  if(!id)return []
  return db.prepare(`SELECT m.yard_id,m.role,y.name,c.code FROM memberships m JOIN yards y ON y.id=m.yard_id LEFT JOIN scan_codes c ON c.yard_id=y.id AND c.point_id IS NULL AND c.active=1 WHERE m.identity_id=? AND ${activeSql} ${yardId?'AND m.yard_id=?':''} ORDER BY m.yard_id,m.role`).all(id,now(),...(yardId?[yardId]:[]))
}
function allowedYards(db,id) {
  const map=new Map()
  for(const m of memberships(db,id)) {
    if(!map.has(m.yard_id))map.set(m.yard_id,{id:m.yard_id,name:m.name,roles:[],code:m.code??null})
    map.get(m.yard_id).roles.push(m.role)
  }
  return [...map.values()]
}
function context(db,req) {
  const i=identity(db,req)
  const yardId=req.headers['x-yard-id'], role=req.headers['x-role']
  if(typeof yardId!=='string'||!yardId||typeof role!=='string'||!roles.has(role)) fail(400,'CONTEXT_REQUIRED','请选择当前院落及当前身份。')
  const m=memberships(db,i.id,yardId).find(x=>x.role===role)
  if(!m)fail(403,'FORBIDDEN','没有当前院落或身份的权限。')
  return {i,yard:{id:m.yard_id,name:m.name},role}
}
const messageRow=r=>({id:r.id,body:r.body,createdAt:r.created_at,createdBy:r.created_by})
function points(db,yardId) {
  return db.prepare('SELECT p.id,p.yard_id,p.name,p.type,p.status,c.code,d.zone_id,d.short_no FROM points p LEFT JOIN scan_codes c ON c.yard_id=p.yard_id AND c.point_id=p.id AND c.active=1 LEFT JOIN point_details d ON d.yard_id=p.yard_id AND d.id=p.id WHERE p.yard_id=? ORDER BY p.id').all(yardId)
    .map(({id,yard_id,name,type,code,status,zone_id,short_no})=>({id,yardId:yard_id,name,type,code:code??null,status:lastObservedStatus(db,yardId,id,status),zoneId:zone_id,shortNo:short_no}))
}
function publicScan(db,sc) {
  const p=readPublicIntro(db,sc);if(!p)hidden();return p
}
function scan(db,req,code) {
  if(!/^[A-Za-z0-9_-]{20}$/.test(code))hidden()
  const sc=db.prepare('SELECT c.code,c.yard_id,c.point_id,y.name,y.public_enabled FROM scan_codes c JOIN yards y ON y.id=c.yard_id WHERE c.code=? AND c.active=1').get(code)
  if(!sc)hidden()
  const i=identity(db,req,{optional:true})
  const ms=memberships(db,i?.id,sc.yard_id)
  if(!ms.length)return publicScan(db,sc)
  const yard={id:sc.yard_id,name:sc.name}
  const m=ms.find(x=>x.role===req.headers['x-role'])
  if(req.headers['x-yard-id']!==sc.yard_id||!m) return {visibility:'select-context',yard,roles:ms.map(x=>x.role)}
  let point=null
  if(sc.point_id) {
    const p=db.prepare('SELECT id,name,type,status FROM points WHERE yard_id=? AND id=?').get(sc.yard_id,sc.point_id)
    if(!p)hidden()
    point={id:p.id,name:p.name,type:p.type,status:lastObservedStatus(db,sc.yard_id,p.id,p.status)}
  }
  return {visibility:'private',yard,point}
}
function home(db,c) {
  const requests=listRequests(db,c)
  const queued=requests.filter(x=>x.status==='awaiting-reply')
  const assigned=requests.filter(x=>x.assignedManagerId===c.i.id&&x.status==='awaiting-reply')
  const transfers=requests.filter(x=>x.allowedActions.includes('accept-handoff'))
  const assignmentReview=requests.filter(x=>x.needsAssignment&&x.createdBy!==c.i.id)
  const otherTodos=[...assigned,...transfers].filter(x=>!assignmentReview.some(y=>y.id===x.id))
  const todos=[...otherTodos,...assignmentReview].map(x=>({id:x.id,title:x.title,status:x.status,kind:x.needsAssignment?'needs-assignment':'request',overdue:x.overdue,replyDueAt:x.replyDueAt}))
  const field=observationHome(db,c)
  const home={yard:c.yard,role:c.role,risks:c.role==='owner'?requests.filter(x=>x.needsAssignment).map(x=>({id:x.id,title:x.title,status:x.status,message:'责任管家未分配或资格变化，请联系核对'})):[],needsAssignmentCount:requests.filter(x=>x.needsAssignment).length,pending:c.role==='owner'?requests.filter(x=>x.allowedActions.includes('decide-reschedule')).map(x=>({id:x.id,title:x.title,status:x.status,proposalDate:x.proposalDate})):[],recentResults:[],
    nextArrangements:requests.filter(x=>x.scheduledDate).map(x=>({id:x.id,title:x.title,scheduledDate:x.scheduledDate,status:x.status,authorization:false})),
    todos:c.role==='manager'?todos:[],requestCount:queued.length,message:'尚无现场巡查记录；暂无数据不代表现场正常。已确认安排不等于开工或费用授权。',notificationState:'not-configured'}
  return {...home,mandateSummary:homeMandate(db,c),pending:[...home.pending,...workorderHomeDecisions(db,c,workDependencies())],risks:[...field.risks,...home.risks],recentResults:field.recentResults,nextArrangements:[...home.nextArrangements,...field.nextArrangements],todos:[...home.todos,...field.todos],message:field.recentResults.length?'仅显示有记录的实际观察；未查不等于正常。安排不等于开工或费用授权。':home.message}
}
async function dispatch(db,demo,req,res) {
  const method=req.method
  const path=new URL(req.url,'http://localhost').pathname
  if(path==='/api/inspection-progress'){
    if(method!=='GET'){req.resume();fail(405,'READ_ONLY','巡查进度仅供查阅。')}
    const params=new URL(req.url,'http://localhost').searchParams
    db.exec('BEGIN')
    let result
    try{
      result=inspectionProgress(db,context(db,req),params,fail)
      context(db,req)
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
    return send(res,200,result)
  }
  if(path==='/api/mandate-intents'){
    if(!['GET','POST'].includes(method)){req.resume();fail(405,'METHOD','仅可查阅或提交意向。')}
    if(new URL(req.url,'http://localhost').search)fail(400,'INVALID_INPUT','意向仅限当前选院。')
    const body=method==='POST'?await json(req,131072):null
    return send(res,200,tx(db,()=>intents(db,req,body,{context,fail})))
  }
  if(path==='/api/mandate-lifecycle'||path==='/api/mandate-lifecycle/impact'){
    if(method!=='GET'){req.resume();fail(405,'READ_ONLY','台账仅供查阅。')}
    return send(res,200,readLedger(db,req,{context,fail,deps:workDependencies()},path.endsWith('/impact')))
  }
  if(await dispatchIssueResolution(db,demo,req,res,{context,json,send,fail}))return
  if(await dispatchReports(db,demo,req,res,{context,json,send,fail}))return
  if(await dispatchWorkOrder(db,demo,req,res,{context,json,send,fail,...workDependencies()}))return
  if(await dispatchObservation(db,demo,req,res,{context,json,send,fail,jpeg:process.env.YK_ENABLE_JPEG==='1'}))return
  if(await dispatchPlanning(db,demo,req,res,{context,json,send,fail}))return
  if(await dispatchOnboarding(db,demo,req,res,{identity,context,json,send,fail,validators:workDependencies().validators}))return
  if(path==='/api/health'&&method==='GET')return send(res,200,{ok:true,version:VERSION,demo,wechatConfigured:false})
  if(path==='/api/wechat/session'&&method==='POST') {req.resume();fail(503,'WECHAT_NOT_CONFIGURED','真实微信登录和身份绑定尚未配置；不能以演示替代。')}
  if(path==='/api/demo/identities'&&method==='GET') {
    if(!demo)hidden()
    return send(res,200,{identities:db.prepare('SELECT id,name FROM identities ORDER BY id').all()})
  }
  if(path==='/api/demo/session'&&method==='POST') {
    if(!demo){req.resume();hidden()}
    const o=bodyObject(await json(req),['identityId'])
    const iid=string(o.identityId,'演示身份',100)
    const i=db.prepare('SELECT id,name FROM identities WHERE id=?').get(iid)
    if(!i)fail(400,'INVALID_IDENTITY','未知演示身份。')
    const token=randomBytes(32).toString('base64url')
    const expires=new Date(Date.now()+8*3600*1000).toISOString()
    tx(db,()=>{
      db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now())
      db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token),iid,expires)
    })
    return send(res,201,{token,identity:i,identities:db.prepare('SELECT id,name FROM identities ORDER BY id').all(),yards:allowedYards(db,iid)})
  }
  if(path==='/api/logout'&&method==='POST') {
    req.resume()
    const i=identity(db,req)
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(i.tokenHash)
    return send(res,200,{ok:true})
  }
  if(path==='/api/me'&&method==='GET') {
    const i=identity(db,req)
    return send(res,200,{identity:{id:i.id,name:i.name},yards:allowedYards(db,i.id)})
  }
  if(path==='/api/yards'&&method==='GET') {
    const i=identity(db,req)
    return send(res,200,{yards:allowedYards(db,i.id)})
  }
  if(path.startsWith('/api/scan/')&&method==='GET')return send(res,200,scan(db,req,path.slice('/api/scan/'.length)))
  if(path==='/api/home'&&method==='GET')return send(res,200,home(db,context(db,req)))
  if(path==='/api/points'&&method==='GET'){const c=context(db,req);return send(res,200,{yardId:c.yard.id,points:points(db,c.yard.id)})}
  if(path==='/api/requests'&&method==='GET')return send(res,200,{requests:listRequests(db,context(db,req))})
  if(path==='/api/today'&&method==='GET') {
    const i=identity(db,req)
    if(req.headers['x-role']!=='manager')fail(403,'FORBIDDEN','请选择管家身份。')
    const ms=memberships(db,i.id)
    return send(res,200,{...today(db,i,ms,fail),...fieldToday(db,i,ms)})
  }
  if(path==='/api/managers'&&method==='GET') {
    const c=context(db,req)
    if(c.role!=='manager')fail(403,'FORBIDDEN','仅当前院管家可查看接收人员。')
    return send(res,200,{managers:managerCandidates(db,c.yard.id)})
  }
  const requestMatch=path.match(/^\/api\/requests\/([A-Za-z0-9_-]{1,100})(?:\/(reply|withdraw|decide-reschedule|handoff|claim-assignment))?$/)
  if(requestMatch&&method==='GET'&&!requestMatch[2])return send(res,200,detail(db,context(db,req),requestMatch[1],fail))
  const handoffMatch=path.match(/^\/api\/handoffs\/([A-Za-z0-9_-]{1,100})\/accept$/)
  if(method==='POST'&&((requestMatch&&requestMatch[2])||handoffMatch)){
    context(db,req)
    const action=handoffMatch?'accept-handoff':requestMatch[2],id=handoffMatch?handoffMatch[1]:requestMatch[1]
    const input=parseCommand(action,await json(req),{fail,string,dateOrNull,bodyObject})
    const result=tx(db,()=>command(db,context(db,req),action,id,input,fail))
    return send(res,200,result)
  }
  if(path==='/api/requests'&&method==='POST') {
    let c=context(db,req)
    if(c.role!=='owner'){req.resume();fail(403,'FORBIDDEN','仅当前业主身份可发起安排请求。')}
    const o=bodyObject(await json(req),['title','description','pointId','clientRequestId','desiredDate','scanCode'])
    const title=string(o.title,'事项',100)
    const description=string(o.description,'说明',2000,{empty:true,optional:true})??''
    const pointId=string(o.pointId,'点位',100,{optional:true})
    const clientId=string(o.clientRequestId,'提交编号',100)
    const desired=dateOrNull(o.desiredDate)
    const scanCode=string(o.scanCode,'扫码编号',100,{optional:true})
    const result=tx(db,()=>createRequest(db,context(db,req),{title,description,pointId,clientId,desired,scanCode},fail))
    return send(res,result.replayed?200:201,result)
  }
  if(path==='/api/contact'&&method==='GET') {
    const c=context(db,req)
    return send(res,200,{messages:db.prepare('SELECT * FROM contact_messages WHERE yard_id=? ORDER BY created_at,id').all(c.yard.id).map(messageRow)})
  }
  if(path==='/api/contact'&&method==='POST') {
    context(db,req)
    const o=bodyObject(await json(req),['body','clientRequestId'])
    const value=string(o.body,'留言',2000)
    const clientId=string(o.clientRequestId,'提交编号',100)
    const result=tx(db,()=>{
      const c=context(db,req)
      const old=db.prepare('SELECT * FROM contact_messages WHERE yard_id=? AND created_by=? AND client_request_id=?').get(c.yard.id,c.i.id,clientId)
      if(old) {
        if(old.body!==value)fail(409,'IDEMPOTENCY_CONFLICT','同一提交编号已对应其他内容，请查看原回执。')
        return {message:messageRow(old),replayed:true}
      }
      const id=randomUUID()
      db.prepare('INSERT INTO contact_messages VALUES (?,?,?,?,?,?)').run(id,c.yard.id,c.i.id,value,clientId,now())
      return {message:messageRow(db.prepare('SELECT * FROM contact_messages WHERE id=?').get(id)),replayed:false}
    })
    return send(res,result.replayed?200:201,result)
  }
  req.resume()
  fail(404,'NOT_FOUND','未找到该功能。')
}
export function createApp({demo=false,dbPath=':memory:'}={}) {
  if(typeof demo!=='boolean')throw new TypeError('demo must be boolean')
  const db=openDb(dbPath,demo)
  const server=createServer({requestTimeout:15000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
    try{await dispatch(db,demo,req,res)}catch(e){
      if(!res.headersSent) {
        if(e instanceof ApiError||e instanceof AttachmentError)send(res,e.status,{error:{code:e.code,message:e.message,...(e.details??{})}})
        else send(res,500,{error:{code:'INTERNAL_ERROR',message:'服务暂时不可用。'}})
      }else res.end()
      req.resume()
    }
  })
  return {server,db,close:async()=>{if(server.listening)await new Promise((r,j)=>server.close(e=>e?j(e):r()));db.close()}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const demo=process.env.DEMO_MODE==='1'
  if(process.env.DEMO_MODE!==undefined&&!['0','1'].includes(process.env.DEMO_MODE))throw new Error('DEMO_MODE must be 0 or 1.')
  const host=process.env.HOST||'127.0.0.1'
  if(demo&&host!=='127.0.0.1'&&host!=='::1')throw new Error('Demo mode must listen only on loopback.')
  const port=Number(process.env.PORT??8080)
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid PORT.')
  const dbPath=process.env.DB_PATH||resolve('data',demo?'demo.sqlite':'production.sqlite')
  const app=createApp({demo,dbPath})
  app.server.listen(port,host,()=>console.log(JSON.stringify({event:'listening',host,port:app.server.address().port,version:VERSION,demo,wechatConfigured:false})))
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{await app.close();process.exit(0)})
}
