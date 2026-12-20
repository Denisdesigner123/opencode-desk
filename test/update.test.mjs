import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {on} from 'node:events'
import {EventEmitter} from 'node:events'
delete process.env.DESK_HTTP_QUEUE
delete process.env.DESK_CHECKPOINTS

async function loadCore(){
  const home=mkdtempSync(join(tmpdir(),'desk-check-'))
  const source=readFileSync('desk-core/index.ts','utf8')
    .replace(/^import \{(Plugin|Rpc)\} from '@opencode\/plugin.*$/gm,'const $1={define:x=>x}')
    .replace("import {readFile} from 'node:fs/promises'",`const readFile=async()=>JSON.stringify({added:['desk'],source:'.'})`)
    .replace('const exec=promisify(execFile)','export let exec; export function setExec(fn){exec=fn}')
  const file=join(home,'core.mts')
  writeFileSync(file,source)
  return import(file)
}
test('HTTP pacing prioritizes interactive work, honors cooldown and drops cancelled requests',{skip:!process.features.typescript},async t=>{
  const core=await loadCore(),hooks={},sent=[]
  let rpc
  const ctx={rpc:{register:(_,handlers)=>rpc=handlers},session:{hook:(key,handler)=>hooks[key]=handler,get:async({sessionID:id})=>({id,parentID:id==='child'?'main':undefined})}}
  const old=process.env.DESK_HTTP_QUEUE
  t.after(()=>{if(old===undefined)delete process.env.DESK_HTTP_QUEUE;else process.env.DESK_HTTP_QUEUE=old})
  delete process.env.DESK_HTTP_QUEUE
  await core.default.setup(ctx);assert.deepEqual(hooks,{})
  process.env.DESK_HTTP_QUEUE='1'
  await core.default.setup(ctx)
  assert.equal(typeof hooks['http.request'],'function')
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const model={providerID:'openai',id:'example'}
  await hooks['model.request']({model})
  assert.equal(JSON.parse((await rpc.queue()).text).coverage,'unconfirmed')
  const run=(sessionID,kind='primary',signal,provider=model)=>hooks['http.request']({sessionID,kind,request:{signal},model:provider}).then(()=>sent.push(sessionID))
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r))}
  await run('first')
  assert.equal(JSON.parse((await rpc.queue()).text).coverage,'http-observed')
  const child=run('child'),main=run('main'),c=new AbortController()
  const cancelled=assert.rejects(run('private','title',c.signal),{name:'AbortError'})
  await tick(0);c.abort();await cancelled
  await run('other','primary',null,{providerID:'other'})
  assert.deepEqual(sent,['first','other'])
  await hooks['http.response']({model,response:{status:429,headers:new Headers({'retry-after':'2'})}})
  await tick(1999);assert.equal(sent.length,2)
  await tick(1);await main;assert.equal(sent.at(-1),'main')
  await tick(1000);await child;assert.equal(sent.at(-1),'child')
  const stats=JSON.parse((await rpc.queue()).text)
  assert.equal(stats.pending,0);assert.equal(stats.cancelled,1);assert.equal(stats.sent,3)
  assert.doesNotMatch(JSON.stringify(stats),/private|child|main/)
  await hooks['http.response']({model,response:{status:503,headers:new Headers({'retry-after':new Date(110000).toUTCString()})}})
  const second={}
  await core.default.setup({...ctx,session:{...ctx.session,hook:(key,handler)=>second[key]=handler}})
  const burst=Array.from({length:10},(_,i)=>run('job'+i,'generate'))
  await tick(0)
  const urgent=second['http.request']({sessionID:'urgent',model,kind:'primary',request:{}}).then(()=>sent.push('urgent'))
  await tick(6999);assert.equal(sent.length,4)
  assert.equal(JSON.parse((await rpc.queue()).text).pending,11)
  await tick(1);assert.equal(sent.at(-1),'job0')
  await tick(400);assert.equal(sent.at(-1),'urgent','aged background work must not block all interactive traffic')
  for(let i=0;i<9;i++)await tick(400)
  await Promise.all([...burst,urgent]);assert.equal(new Set(sent).size,15)
  const pause=()=>hooks['http.response']({model,response:{status:503,headers:new Headers({'retry-after':'90'})}})
  await pause()
  const expired=assert.rejects(run('old','generate'),/wait budget/)
  await tick(60000);await pause()
  const recent=run('recent','generate')
  await tick(90000);await Promise.all([expired,recent])
  assert.equal(sent.at(-1),'recent')
  assert.equal(JSON.parse((await rpc.queue()).text).expired,1)
  assert.equal(JSON.parse((await rpc.queue()).text).pending,0)
  await hooks['http.response']({model,response:{status:429,headers:new Headers({'retry-after':'99999999999'})}})
  await assert.rejects(run('too-long'),/Retry-After/)
  assert.equal(JSON.parse((await rpc.queue()).text).pending,0)
})
test('persistent checkpoints are bounded, session-local and cancelled by new input',{skip:!process.features.typescript},async t=>{
  const core=await loadCore(),hooks={},sent=[]
  let checkpoint
  const old=process.env.DESK_CHECKPOINTS
  t.after(()=>{if(old===undefined)delete process.env.DESK_CHECKPOINTS;else process.env.DESK_CHECKPOINTS=old})
  process.env.DESK_CHECKPOINTS='1'
  const session={hook:(name,f)=>hooks[name]=f,get:async({sessionID:id})=>({id,parentID:id==='child'?'a':null,model:{providerID:'openai',variant:id==='normal'?'default':'persistent'}}),synthetic:async e=>sent.push(e.sessionID)}
  const bus=new EventEmitter()
  const event={async *subscribe({signal}){for await(const [e] of on(bus,'event',{signal}))yield e}}
  const dispose=await core.default.setup({event,rpc:{register(){}},session,tool:{transform:f=>f({add:t=>checkpoint=t})}})
  assert.equal(checkpoint?.name,'desk_checkpoint')
  const arm=(sessionID,state='pending')=>checkpoint.execute({state},{sessionID})
  const idle=(sessionID,background=[])=>hooks['experimental.idle']({sessionID,background})
  for(const sessionID of ['a','b','child','normal']){await hooks.prompt({sessionID});await arm(sessionID)}
  await idle('child');await idle('normal');await idle('a',[{kind:'shell',sessionID:'a'}]);await hooks.prompt({sessionID:'b'});await idle('b')
  assert.deepEqual(sent,[])
  await Promise.all([idle('a'),idle('a')]);await idle('a');assert.deepEqual(sent,['a'])
  for(let i=0;i<5;i++){await arm('a');await idle('a')}
  assert.deepEqual(sent,['a','a','a'])
  await hooks.prompt({sessionID:'a'});await arm('a');await arm('a','done');await idle('a');assert.equal(sent.length,3)
  for(const type of ['session.execution.interrupted','session.execution.failed','session.idle']){
    await hooks.prompt({sessionID:'a'});await arm('a')
    bus.emit('event',{type,data:{sessionID:'a'}});await new Promise(r=>setImmediate(r));await idle('a');assert.equal(sent.length,3)
  }
  await hooks.prompt({sessionID:'a'});await arm('a');await idle('a',[{kind:'shell',sessionID:'child'}]);assert.equal(sent.length,4)
  await arm('a');dispose();await idle('a');assert.equal(sent.length,4)
})
test('windows share remote checks, manual refresh bypasses TTL and install invalidates it',{skip:!process.features.typescript},async t=>{
  const core=await loadCore()
  let calls=0,head='a'.repeat(40),remote='b'.repeat(40),now=100000
  t.mock.method(Date,'now',()=>now)
  core.setExec(async(cmd,args)=>{
    if(cmd==='bash'||args[0]==='./update.mjs')head=args[1]
    if(args[0]==='ls-remote'){
      calls++
      await new Promise(resolve=>setImmediate(resolve))
      return {stdout:remote}
    }
    return {stdout:head}
  })
  const windows=[]
  for(let i=0;i<2;i++)await core.default.setup({rpc:{register:(_,handlers)=>windows.push(handlers)}})
  const [a,b]=windows
  assert.deepEqual(await Promise.all(windows.map(w=>w.checkUpdate())),[{text:remote},{text:remote}])
  assert.equal(calls,1)
  remote='c'.repeat(40)
  assert.equal((await b.checkUpdate({})).text,'b'.repeat(40))
  assert.equal((await a.checkUpdate({manual:true})).text,remote)
  assert.equal((await b.checkUpdate()).text,remote)
  assert.equal(calls,2)
  assert.equal((await b.applyUpdate({revision:remote})).text,'updated')
  assert.equal((await a.applyUpdate({revision:remote})).text,'recheck')
  assert.equal((await a.checkUpdate()).text,'current')
  assert.equal(calls,3)
  now+=60001
  remote='invalid'
  assert.equal((await a.checkUpdate()).text,'error')
  remote='d'.repeat(40)
  assert.equal((await b.checkUpdate()).text,remote)
  assert.equal(calls,5)
})

test('update advances clean installs, backs up originals and stops on local changes or uninstall',{skip:!existsSync('.git')},()=>{
  const home=mkdtempSync(join(tmpdir(),'desk update ')),repo=join(home,'remote'),client=join(home,'client')
  const env={...process.env,HOME:home,XDG_CONFIG_HOME:home,XDG_STATE_HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'}
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim()
  git(home,'clone','-q',resolve('.'),repo)
  git(repo,'branch','-M','main')
  git(home,'clone','-q',repo,client)
  git(client,'config',`url.${repo}.insteadOf`,'https://github.com/Denisdesigner123/opencode-desk.git')
  execFileSync(process.execPath,['desk.mjs','install'],{cwd:client,env})
  const run=(...args)=>spawnSync('bash',['update.sh',...args],{cwd:client,env,encoding:'utf8'})
  const file='desk/gui/init.js',installed=join(home,'opencode/plugins',file),old=readFileSync(installed,'utf8')
  const push=value=>{
    writeFileSync(join(repo,file),value)
    git(repo,'-c','user.name=Test','-c','user.email=test@localhost','commit','-qam','change')
  }
  push(old+'\n// updated')
  assert.notEqual(run('a'.repeat(40)).status,0)
  assert.equal(readFileSync(installed,'utf8'),old)
  if(process.features.typescript){
    const source=readFileSync('desk-core/index.ts','utf8').replace(/^import \{(Plugin|Rpc)\} from '@opencode\/plugin.*$/gm,'const $1={define:x=>x}')
    writeFileSync(join(home,'core.mts'),source)
    writeFileSync(join(home,'rpc.mjs'),`import plugin from './core.mts'
      import assert from 'node:assert/strict'
      let rpc
      await plugin.setup({rpc:{register:(_,handlers)=>rpc=handlers}})
      const {text:revision}=await rpc.checkUpdate()
      assert.match(revision,/^[0-9a-f]{40}$/)
      assert.equal((await rpc.applyUpdate({revision:'0'.repeat(40)})).text,'recheck')
      assert.equal((await rpc.applyUpdate({revision})).text,'updated')
      assert.equal((await rpc.checkUpdate()).text,'current')`)
    execFileSync(process.execPath,['rpc.mjs'],{cwd:home,env})
  }else{
    const result=run();assert.equal(result.status,0,result.stderr)
  }
  assert.equal(readFileSync(installed,'utf8'),old+'\n// updated')
  const dir=join(home,'opencode-desk/backups')
  assert.equal(readFileSync(join(dir,readdirSync(dir)[0],file),'utf8'),old)
  const again=run();assert.equal(again.status,0,again.stderr);assert.equal(readdirSync(dir).length,1)
  push(old+'\n// next')
  writeFileSync(installed,'local');assert.notEqual(run().status,0);assert.equal(readFileSync(installed,'utf8'),'local')
  assert.ok(!existsSync(join(home,'opencode-desk/update.lock')),'failed update releases lock')
  writeFileSync(installed,old+'\n// updated')
  writeFileSync(join(client,'local.txt'),'keep');assert.notEqual(run().status,0)
  git(client,'add','local.txt');git(client,'-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','local')
  assert.notEqual(run().status,0)
  execFileSync(process.execPath,['desk.mjs','uninstall'],{cwd:client,env})
  assert.match(run().stderr,/inactive/)
})
