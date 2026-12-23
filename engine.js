import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {readHistory,readSource} from './history.js'
import {automatic,blockedSessions,short,freshBill,labels,messageKey,cleanTitle,unsafe} from './organize.js'
import {routes,probe} from './deepseek.js'
import {registerQuery} from './query.js'

export const home=join(homedir(),'.dsh','cognitive-bill2','desktop')
const file='ledger.json'
export function empty(ws,now=Date.now()){
 return {version:1,rev:0,number:0,gaps:[],reauthorized:[],start:now,cursor:now,begin:Object.fromEntries(ws.map(w=>[w.id,now])),prefs:{memory:false,run:true,time:'22:00',scope:ws.map(w=>w.id),dark:false,model:'',query:false},bills:[],ignored:[],blocked:[],log:[]}
}
export async function persist(dir,s,initial=false){
 await mkdir(dir,{recursive:true,mode:0o700})
 const dest=join(dir,file),tmp=dest+'.'+randomUUID()
 if(initial)return writeFile(dest,JSON.stringify(s),{flag:'wx',mode:0o600,flush:true})
 try{await writeFile(tmp,JSON.stringify(s),{flag:'wx',mode:0o600,flush:true});await rename(tmp,dest)}
 finally{await unlink(tmp).catch(()=>{})}
}
function visible(s,id){return !id||s.prefs.scope.includes(id)}
function workspaceList(ctx){
 return ctx.workspaceRegistry.list().map(w=>({id:w.id,title:w.title==='default-workspace'?'默认工作区':cleanTitle(w.title)}))
}
function selection(ctx){
 try{const v=ctx.agentDefaultModel.currentSelection();return v?.provider&&v?.model?v.provider+' / '+v.model:''}catch{return ''}
}
function safeString(v,n){
 if(typeof v!=='string'||!v.trim()||v.length>n)throw Error('请检查输入长度')
 return v.trim()
}
export function present(s,ws,model=''){
 const titles=new Map(ws.map(w=>[w.id,w.title]))
 return {build:"0.1.0-beta.5",prefs:s.prefs,rev:s.rev,workspaces:ws,model,start:s.start,cursor:s.cursor,log:s.log.slice(-8),bills:s.bills.filter(b=>visible(s,b.workspaceId)&&(!b.workspaceId||titles.has(b.workspaceId))).map(b=>({
 id:b.id,title:b.title,code:b.code,icon:b.icon,primary:b.primary,category:b.category,group:b.group,pinned:b.pinned,parent:b.parent,aliases:b.aliases,aim:b.aim,brief:b.brief,why:b.why,summary:b.summary,where:b.where,review:b.review,attempts:b.attempts,ws:titles.get(b.workspaceId)||'手记',workspaceId:b.workspaceId,entries:b.entries.map(e=>({id:e.id,time:e.time,attempt:e.attempt,originalCode:e.originalCode,seq:e.seq,text:e.text,label:e.label,via:e.via,session:e.session,source:e.sessionId}))}))}
}
export function edit(s,p,now=Date.now()){
 let b=s.bills.find(v=>v.id===p.billId)
 if(p.billId&&(!b||!visible(s,b.workspaceId)))throw Error('事件已变更')
 if(p.action==='note'){
  const text=safeString(p.text,480)
  if(!b){b=freshBill(s,'',short(text));b.category='idea'}
  b.entries.push({id:randomUUID(),time:now,label:'手记',via:'note',text});return b.id
 }
 if(!b)throw Error('没有选中账单')
 const e=b.entries.find(t=>t.id===p.entryId)
 if(p.action==='pin'){b.pinned=!b.pinned;return b.id}
 if(p.action==='revise'){
  const title=safeString(p.title,50)
  if(!['goal','project','trial','idea','pending'].includes(p.category))throw Error('请选择分类')
  if(p.parent&&!s.bills.some(x=>x!==b&&x.id===p.parent&&x.category==='goal'&&x.workspaceId===b.workspaceId&&p.category!=='goal'))throw Error('请选择本工作区内的长期目标')
  if(p.category!==b.category&&b.category==='goal')for(const x of s.bills)if(x.parent===b.id)delete x.parent
  if(b.title!==title){b.renamed=true;b.title=title}
  if(b.category!==p.category){delete b.group;delete b.why;delete b.where;delete b.summary}
  b.category=p.category;b.custom=true;b.parent=p.parent||undefined
  b.aim=p.aim?safeString(p.aim,150):''
  if(p.detach)delete b.group
  return b.id
 }
 if(p.action==='rename'){b.title=safeString(p.title,50);b.renamed=true;return b.id}
 if(p.action==='merge'){
  const t=s.bills.find(v=>v.id===p.to&&v.workspaceId===b.workspaceId&&v!==b)
  if(!t)throw Error('请选择同一工作区的另一笔账单')
  if(b.attempts)t.attempts=[...(t.attempts||[]),...b.attempts.filter(a=>!t.attempts?.some(x=>x.title===a.title))]
  for(const x of s.bills)if(x.parent===b.id)x.parent=t.category==='goal'&&x!==t?t.id:undefined
  delete t.summary;delete t.where;delete t.review;delete t.why
  t.entries.push(...b.entries);t.entries.sort((a,b)=>a.time-b.time)
  s.bills=s.bills.filter(x=>x!==b);return t.id
 }
 if(!e&&p.action!=='delete')throw Error('找不到对应摘录')
 if(['split','omit','label','attempt'].includes(p.action)){
  delete b.summary;delete b.where;delete b.review;delete b.why
  const a=b.attempts?.find(a=>a.title===e.attempt)
  if(a){delete a.desc;delete a.state;delete a.extraDesc;delete a.extraState}
 }
 if(p.action==='label'&&e?.sessionId&&labels.includes(p.label)){e.label=p.label;e.corrected=true;return b.id}
 if(p.action==='attempt'&&e){e.attempt=p.title?safeString(p.title,60):'';e.corrected=true;return b.id}
 if(p.action==='split'&&b.entries.length>1){
  b.entries=b.entries.filter(x=>x!==e)
  const t=freshBill(s,b.workspaceId,short(e.text));t.entries=[e];t.detached=true;t.category='pending';delete e.attempt;return t.id
 }
 if(['omit','delete'].includes(p.action)){
  const removed=p.action==='delete'?b.entries:[e]
  for(const t of removed)if(t.sessionId)s.ignored.push(messageKey({...t,workspaceId:b.workspaceId}))
  s.ignored=[...new Set(s.ignored)]
  b.entries=b.entries.filter(x=>!removed.includes(x))
  if(!b.entries.length){s.bills=s.bills.filter(x=>x!==b);for(const x of s.bills)if(x.parent===b.id)delete x.parent}
  return b.entries.length?b.id:null
 }
 throw Error('此操作不可用')
}
export function due(s,now){
 if(!s.prefs.run||!s.prefs.scope.length)return false
 const [h,m]=s.prefs.time.split(':').map(Number),at=new Date(now)
 at.setHours(h,m,0,0)
 if(at.getTime()>now)at.setDate(at.getDate()-1)
 return s.cursor<at.getTime()
}
function configure(s,p,ws,model,now){
 const pref=s.prefs
 if(typeof p.run==='boolean'&&pref.run!==p.run){pref.run=p.run
  if(!p.run)s.pauseAt=now
  else if(s.pauseAt!=null){s.gaps.push([s.pauseAt,now]);delete s.pauseAt}}
 if(typeof p.time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(p.time))pref.time=p.time
 if(typeof p.dark==='boolean')pref.dark=p.dark
 if(typeof p.query==='boolean')pref.query=p.query
 if(typeof p.memory==='boolean'&&!!pref.memory!==p.memory){pref.memory=p.memory;s.consentAt=now}
 if(p.model!==undefined){
  if(p.model!==''&&(!model||p.model!==model))throw Error('请确认当前可用模型')
  if(!p.model)pref.memory=false
  if(pref.model!==p.model){pref.model=p.model;if(p.model)s.consentAt=now}
 }
 if(Array.isArray(p.scope)){
  const scope=ws.map(x=>x.id).filter(id=>p.scope.includes(id))
  for(const id of scope)if(!pref.scope.includes(id)){
   if(id in s.begin&&!s.reauthorized.includes(id))s.reauthorized.push(id)
   s.begin[id]=now
  }
  pref.scope=scope
 }
}
export function createEngine(ctx,opt={}){
 const dir=opt.dir||home,clock=opt.clock||Date.now
 let state,stop=false,disposeQuery=null,lastError='',active=null,cooldown=0,period,first
 const adjust=()=>{
  if(state.prefs.query&&!disposeQuery)disposeQuery=registerQuery(ctx,()=>state)
  if(!state.prefs.query&&disposeQuery){disposeQuery();disposeQuery=null}
 }
 async function init(){
  if(state)return
  let s
  try{s=JSON.parse(await readFile(join(dir,file),'utf8'))}
  catch(err){if(err.code!=='ENOENT')throw Error('本地账本无法读取，已停止写入')
   s=empty(workspaceList(ctx),clock());await persist(dir,s,true)}
  if(s.version!==1||!s.prefs||!Array.isArray(s.bills)||!Array.isArray(s.log)||!Number.isSafeInteger(s.cursor))throw Error('账本版本异常，已停止写入')
  state=s;adjust()
 }
 async function commit(next){
  if(stop)throw Error('插件已停止')
  next.rev=state.rev+1
  await persist(dir,next)
  state=next;adjust()
 }
 const view=()=>({...present(state,workspaceList(ctx),selection(ctx)),error:lastError})
 async function sync(s,now,backfill,signal){
  if(!s.prefs.run||!s.prefs.scope.length)throw Error('请先开启整理并选择工作区')
  const d=new Date(now);d.setDate(d.getDate()-6);d.setHours(0,0,0,0)
  const since=backfill?Math.min(s.cursor,d.getTime()):s.cursor
  if(now<=since)return
  const scan=await readHistory(ctx,{since,until:now,allowed:s.prefs.scope,signal})
  if(scan.errors)throw Error('有 '+scan.errors+' 个会话无法读取，进度保持不变')
  if(scan.workspaces.every(w=>!s.prefs.scope.includes(w.id)))throw Error('允许的工作区不可用')
  const messages=scan.messages.filter(m=>!s.blocked.includes(m.sessionId)&&
   !s.gaps.some(([a,b])=>m.time>=a&&m.time<b)&&
   (m.time>=s.begin[m.workspaceId]||backfill&&m.time<s.start&&!s.reauthorized.includes(m.workspaceId)))
  // A re-read cannot send earlier history through the model or overwrite the reviewed first import.
  s.blocked=[...new Set(s.blocked.concat([...blockedSessions(messages)]))]
  const incoming=messages.filter(m=>!s.blocked.includes(m.sessionId)&&(m.time>=s.cursor||backfill&&m.time<s.start))
  let added=0,calls=0,usage,localCount=0
  const local=incoming.filter(m=>s.prefs.model&&(m.time<s.cursor||m.time<s.begin[m.workspaceId]||m.time<(s.consentAt??now)))
  const llm=incoming.filter(m=>!s.prefs.model||!local.includes(m))
  for(const [ms,method] of [[local,''],[llm,s.prefs.model]]){
   if(!ms.length)continue
   const out=await automatic(ctx,{...s,prefs:{...s.prefs,model:method},get number(){return s.number},set number(x){s.number=x}},ms,signal)
   added+=out.added;calls+=out.calls||0;usage=out.usage||usage;localCount+=out.localCount||0
   s.blocked=[...new Set(s.blocked.concat(out.blocked))]
  }
  if(signal.aborted)throw Error('本次整理已停止')
  s.cursor=now;s.gaps=[]
  if(backfill)s.start=Math.min(s.start,since)
  s.log.push({since,until:now,count:messages.length,sessions:new Set(messages.map(m=>m.sessionId)).size,added,calls,usage,localCount,mode:s.prefs.model&&llm.length?'model':'local'})
  s.log=s.log.slice(-60);lastError=''
 }
 async function doCall(method,p){
  if(stop)throw Error('插件已停止')
  await init()
  if(method==='list')return view()
  if(method==='routes')return routes(ctx)
  if(method==='probe'){
   active=new AbortController()
   try{return await probe(ctx,{provider:p.provider,model:p.model},active.signal)}
   finally{active=null}
  }
  if(method==='source'||method==='locate'){
   const b=state.bills.find(x=>x.id===p.billId&&visible(state,x.workspaceId))
   const e=b?.entries.find(x=>x.id===p.entryId&&x.messageId)
   if(!e)return null
   const m=await readSource(ctx,{...e,workspaceId:b.workspaceId},state.prefs.scope)
   if(!m||m.text.slice(e.start,e.start+e.text.length)!==e.text)return null
   if(method==='locate')return e.sessionId
   const l=m.text.slice(0,e.start).slice(-110),r=m.text.slice(e.start+e.text.length,e.start+e.text.length+110)
   return {before:unsafe(l)?'':(e.start>110?'…':'')+l,after:unsafe(r)?'':r+(e.start+e.text.length+110<m.text.length?'…':''),seq:e.seq}
  }
  const now=clock()
  if(method==='tick'&&(!due(state,now)||cooldown>now))return
  if(method==='tick')method='sync'
  let s=structuredClone(state),focus
  if(method==='sync'){
   active=new AbortController()
   try{await sync(s,now,!!p.week,active.signal)}
   catch(err){cooldown=clock()+30*60000;lastError=/^[\u3400-\u9fff ，。\d]+$/.test(err.message)?err.message:'整理中断，进度保持不变';throw Error(lastError)}
   finally{active=null}
  }else if(method==='edit')focus=edit(s,p,now)
  else if(method==='settings'){
   let chosen=selection(ctx)
   if(p.model&&/^deepseek-(?:account|official) \/ /.test(p.model)){
    const list=await routes(ctx)
    if(!list.some(x=>x.provider+' / '+x.model===p.model))throw Error('未找到指定的模型，请重新读取')
    chosen=p.model
   }
   configure(s,p,workspaceList(ctx),chosen,now)
  }
  else if(method==='clear'&&p.confirm==='clear-local'){
   s=empty([],now);s.prefs.run=false;lastError=''
  }else throw Error('未知请求')
  await commit(s)
  return {...view(),focus}
 }
 let tail=Promise.resolve()
 function call(method,p={}){
  if(method==='clear'||method==='settings'&&(p.run===false||p.scope||p.memory!==undefined||p.model!==undefined))active?.abort()
  const op=tail.then(()=>doCall(method,p))
  tail=op.catch(()=>{})
  return op
 }
 if(!opt.noTimer){
  const tick=()=>call('tick').catch(()=>{})
  first=setTimeout(tick,3500);first.unref?.()
  period=setInterval(tick,60000);period.unref?.()
 }
 return {call,dispose(){stop=true;active?.abort();clearTimeout(first);clearInterval(period);disposeQuery?.()}}
}
