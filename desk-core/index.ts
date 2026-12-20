import {Plugin} from '@opencode/plugin'
import {Rpc} from '@opencode/plugin/rpc'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const exec=promisify(execFile)
const url='https://github.com/Denisdesigner123/opencode-desk.git'
const revision=/^[a-f0-9]{40}$/
async function updateSource(){
  try{
    const base=join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'opencode')
    const receipt=JSON.parse(await readFile(join(base,'.opencode-desk-install.json'),'utf8'))
    if(!receipt.added?.length||typeof receipt.source!=='string'||!receipt.source)return null
    return {cwd:receipt.source,env:{...process.env,GIT_TERMINAL_PROMPT:'0'},timeout:20000,
      node:typeof receipt.node==='string'&&receipt.node?receipt.node:'node'}
  }catch{return null}
}
const id='opencode-desk-core'
const output={type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}
const empty={input:{type:'object',properties:{},additionalProperties:false},output}
const check={input:{type:'object',properties:{manual:{type:'boolean'}},additionalProperties:false},output}
const rpc=Rpc.define({id,methods:{queue:empty,quota:empty,checkUpdate:check,applyUpdate:{input:{type:'object',properties:{revision:{type:'string',pattern:revision.source}},required:['revision'],additionalProperties:false},output}},events:{}} as any)

// Pace admission only. The host owns transport, credentials, streaming and retries.
type Ticket={at:number,interactive:boolean,release:(error?:Error)=>void}
function admission(){
  const pending:Ticket[]=[]
  let gaveAgedSlot=false,expired=0
  let next=0,until=0,gap=100,sent=0,cancelled=0,throttled=0,waitMs=0
  let timer:ReturnType<typeof setTimeout>|undefined
  function pump(){
    if(timer!==undefined)clearTimeout(timer)
    timer=undefined
    if(!pending.length)return
    const now=Date.now(),delay=Math.max(next,until)-now
    // Tickets stay ordered by arrival even when an interactive one jumps ahead.
    const earliest=now+Math.max(0,delay)
    let count=0
    while(count<pending.length&&earliest-pending[count].at>120000)count++
    expired+=count
    if(count)for(const ticket of pending.splice(0,count))ticket.release(Error('Retry-After exceeds local queue wait budget'))
    if(!pending.length)return
    if(delay>0){timer=setTimeout(pump,Math.min(delay,2147483647));return}
    const priority=pending.findIndex(t=>t.interactive)
    gaveAgedSlot=priority>0&&!gaveAgedSlot&&now-pending[0].at>=5000
    const [ticket]=pending.splice(gaveAgedSlot?0:Math.max(0,priority),1)
    next=now+gap;sent++;waitMs+=Math.max(0,now-ticket.at)
    ticket.release()
    if(pending.length)timer=setTimeout(pump,gap)
  }
  function enter(interactive:boolean,signal?:AbortSignal){
    return new Promise<void>((resolve,reject)=>{
      const ticket={at:Date.now(),interactive,release(error?:Error){signal?.removeEventListener('abort',abort);if(error)reject(error);else resolve()}}
      function abort(){
        const index=pending.indexOf(ticket)
        if(index<0)return
        pending.splice(index,1);cancelled++;reject(signal?.reason??new DOMException('Aborted','AbortError'));pump()
      }
      pending.push(ticket)
      if(signal?.aborted)return abort()
      signal?.addEventListener('abort',abort,{once:true})
      if(timer===undefined)pump()
    })
  }
  function observe(response:Response){
    const now=Date.now(),status=response.status
    if(status===429||status===503){
      const raw=response.headers.get('retry-after')?.trim()||''
      const deadline=/^\d+$/.test(raw)?now+Number(raw)*1000:raw.endsWith(' GMT')?Date.parse(raw):NaN
      gap=Math.min(1000,gap*2);throttled++
      const valid=Number.isSafeInteger(deadline)&&deadline>now
      until=Math.max(until,valid?Math.min(deadline,now+86400000):now+1000)
      pump()
    }else if(status>=200&&status<300&&now>=until)gap=Math.max(100,gap-25)
  }
  return {enter,observe,stats:()=>({pending:pending.length,interactive:pending.filter(t=>t.interactive).length,sent,cancelled,expired,throttled,waitMs,gapMs:gap,cooldownMs:Math.max(0,until-Date.now())})}
}
const gate=admission()

// Retain only a one-shot intent, never prompts or tool output.
async function checkpoints(ctx:any){
  const runs=new Map<string,{armed:boolean,left:number,expires:number}>()
  const controller=new AbortController()
  const dispose=()=>{runs.clear();controller.abort()}
  const types=['session.execution.interrupted','session.execution.failed','session.idle']
  void (async()=>{
    try{
      for await(const e of ctx.event.subscribe({types,signal:controller.signal})){
        if(!types.includes(e.type))continue
        const id=e.data?.sessionID??e.sessionID??e.properties?.sessionID
        if(id)runs.delete(id);else runs.clear()
      }
    }catch{}finally{dispose()}
  })()
  const current=async(sessionID:string)=>{
    try{
      const s=await ctx.session.get({sessionID})
      return s?.id===sessionID&&!s.parentID&&s.model?.providerID==='openai'&&s.model.variant==='persistent'
    }catch{return false}
  }
  await ctx.session.hook('prompt',async({sessionID}:{sessionID:string})=>{
    if(controller.signal.aborted)return
    runs.delete(sessionID)
    if(runs.size>=256)runs.delete(runs.keys().next().value!)
    runs.set(sessionID,{armed:false,left:3,expires:Date.now()+30*60000})
  })
  await ctx.tool.transform((editor:any)=>editor.add({
    name:'desk_checkpoint',options:{codemode:true},
    description:'Only for an explicitly requested ongoing task in Persistent mode. Set pending once before idle if authorized work remains. Set done or blocked to cancel. Never use to bypass a stop, permission, cost limit or question.',
    input:{type:'object',properties:{state:{type:'string',enum:['pending','done','blocked']}},required:['state'],additionalProperties:false},
    async execute({state}:{state:string},{sessionID}:{sessionID:string}){
      const run=runs.get(sessionID)
      if(state!=='pending'){runs.delete(sessionID);return {content:'Checkpoint cleared'}}
      if(!run||!run.left||!await current(sessionID)||runs.get(sessionID)!==run||Date.now()>=run.expires)return {content:'Checkpoint unavailable'}
      run.armed=true
      return {content:'One continuation scheduled on normal idle'}
    }
  }))
  await ctx.session.hook('experimental.idle',async({sessionID,background}:{sessionID:string,background:unknown[]})=>{
    const run=runs.get(sessionID)
    if(!run?.armed||!run.left||!Array.isArray(background)||background.some((b:any)=>!b?.sessionID||b.sessionID===sessionID))return
    run.armed=false
    if(!await current(sessionID)||runs.get(sessionID)!==run||Date.now()>=run.expires)return
    run.left--
    try{
      await ctx.session.synthetic({sessionID,text:'Проверь оставшуюся часть согласованной задачи. Продолжай только если работа ещё нужна и разрешена. При остановке, блокере или необходимости решения заверши без повтора.'})
    }catch{if(runs.get(sessionID)===run)runs.delete(sessionID)}
  })
  return dispose
}

// Windows share a core process, but each setup must record its own offer.
let applying=false,generation=0
let lookup:{cwd:string,head:string,result:Promise<string>,expires?:number}|undefined
function remoteHead(opts:NonNullable<Awaited<ReturnType<typeof updateSource>>>,head:string,manual:boolean){
  if(lookup&&lookup.cwd===opts.cwd&&lookup.head===head&&
    (lookup.expires===undefined||(!manual&&Date.now()<lookup.expires)))return lookup.result
  const result:Promise<string>=exec('git',['ls-remote','--exit-code',url,'refs/heads/main'],opts).then(({stdout})=>{
    const latest=stdout.split(/\s/)[0]
    if(!revision.test(latest))throw Error()
    if(lookup?.result===result)lookup.expires=Date.now()+60000
    return latest
  }).catch(error=>{
    if(lookup?.result===result)lookup=undefined
    throw error
  })
  lookup={cwd:opts.cwd,head,result}
  return result
}
export default Plugin.define({id,async setup(ctx){
  let offered='',offerGeneration=-1
  let modelRequests=0,httpRequests=0
  const enabled=process.env.DESK_HTTP_QUEUE==='1'
  if(enabled){
    await ctx.session.hook('model.request',async e=>{if(e.model.providerID==='openai')modelRequests++})
    await ctx.session.hook('http.request',async e=>{
      if(e.model.providerID!=='openai')return
      httpRequests++
      let interactive=false
      if(e.kind==='primary'){
        const session=await ctx.session.get({sessionID:e.sessionID}).catch(()=>null)
        interactive=!!session&&session.id===e.sessionID&&!session.parentID
      }
      await gate.enter(interactive,e.request.signal)
    })
    await ctx.session.hook('http.response',async e=>{
      if(e.model.providerID==='openai')gate.observe(e.response)
    })
  }
  await (ctx as any).rpc.register(rpc,{
    queue:async()=>({text:JSON.stringify(enabled?{enabled,modelRequests,httpRequests,coverage:httpRequests?'http-observed':modelRequests?'unconfirmed':'idle',...gate.stats()}:{enabled})}),
    checkUpdate:async(input?:{manual?:boolean})=>{
      if(applying)return {text:'error'}
      const start=generation
      try{
        const opts=await updateSource()
        if(!opts)return {text:'manual'}
        const {node,...gitOpts}=opts
        const head=(await exec('git',['rev-parse','HEAD'],{...gitOpts,timeout:10000})).stdout.trim()
        if(start!==generation)return {text:'error'}
        const latest=await remoteHead(gitOpts,head,input?.manual===true)
        if(start!==generation)return {text:'error'}
        if(head!==latest){
          let ancestor=true
          try{await exec('git',['merge-base','--is-ancestor',head,latest],{...gitOpts,timeout:10000})}
          catch(error:any){if(error?.code===1)ancestor=false;else throw error}
          if(!ancestor){offered='';return {text:'current'}}
        }
        offerGeneration=start
        offered=head===latest?'':latest
        return {text:offered||'current'}
      }catch{return {text:'error'}}
    },
    applyUpdate:async(input:{revision:string})=>{
      const target=input?.revision
      if(applying||offerGeneration!==generation||!offered||target!==offered)return {text:'recheck'}
      applying=true
      generation++
      lookup=undefined
      try{
        const opts=await updateSource()
        if(!opts)return {text:'manual'}
        const {node,...gitOpts}=opts
        await exec('git',['diff','--exit-code','HEAD','--','update.mjs'],{...gitOpts,timeout:10000})
        await exec('git',['ls-files','--error-unmatch','update.mjs'],{...gitOpts,timeout:10000})
        const run=command=>exec(command,['./update.mjs',target],{...gitOpts,timeout:120000})
        try{await run(node)}
        catch(error:any){if(node==='node'||error?.code!=='ENOENT')throw error;await run('node')}
        offered=''
        return {text:'updated'}
      }catch{return {text:'error'}}finally{applying=false}
    },
    quota:async()=>{
    try{
      const path=join(process.env.XDG_CACHE_HOME||join(homedir(),'.cache'),'opencode-desk','quota.json')
      const data=JSON.parse(await readFile(path,'utf8'))
      if(!Number.isFinite(data.at)||!Array.isArray(data.accounts))throw Error()
      const valid=(n:any)=>Number.isFinite(n)&&n>=0&&n<=100?n:null
      const accounts=data.accounts.map((a:any,i:number)=>({number:Number.isSafeInteger(a.number)&&a.number>0?a.number:i+1,five:valid(a.five),week:valid(a.week)}))
      return {text:JSON.stringify({at:data.at,accounts})}
    }catch{return {text:'{}'}}
  }})
  if(process.env.DESK_CHECKPOINTS==='1')return await checkpoints(ctx)
}})
