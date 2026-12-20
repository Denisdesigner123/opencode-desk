import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import vm from 'node:vm'
import {snapshot} from '../desk-core/snapshot.mjs'
import {quoteWinArgs} from '../desk-core/win-args.mjs'

test('native notification defers, checks manually and applies only the displayed revision',async()=>{
  const notices=[],calls=[],commands={},timers=[],checks=[]
  let local=true
  let release
  const revision='b'.repeat(40)
  const server={IsLocal:()=>local,RpcAsync:async(_,method,args)=>{
    if(method==='checkUpdate'){
      checks.push(args.manual===true)
      if(!args.manual&&checks.length>1)await new Promise(resolve=>release=resolve)
    }
    calls.push([method,args.revision]);return {ok:true,json:{output:{text:method==='checkUpdate'?revision:method==='applyUpdate'?'updated':'{}'}}}
  }}
  const services={Server:server,Sessions:{},Toast:{Show:s=>{notices.push(s);return {Dismiss(){}}}}}
  const api={GetService:k=>services[k],CreateSignal:()=>({Fire(){}}),AddPanel(){},AddCommand:c=>commands[c.id]=c,AddTitlebarItem(){},AddSettingsPage(){}}
  vm.runInNewContext(readFileSync('desk/gui/init.js','utf8'),{module:{},require:k=>k==='@opencode/ui'?{}:{defineWindow:f=>f(api)},setInterval:f=>timers.push(f)})
  await new Promise(r=>setImmediate(r))
  assert.equal(notices.length,1)
  const background=timers[0]()
  await commands['desk-update'].run()
  release();await background
  assert.deepEqual(checks,[false,false,true])
  assert.equal(notices.length,2)
  const offer=notices[1];assert.equal(offer.persistent,true)
  assert.equal(offer.actions[0].label,'Обновить');assert.equal(offer.actions[1].label,'Позже')
  const pending=timers[0]()
  offer.actions[1].run()
  release();await pending
  assert.equal(notices.length,2,'Позже suppresses a background response already in flight')
  await timers[0]()
  assert.equal(notices.length,2);assert.ok(!calls.some(([m])=>m==='applyUpdate'))
  await commands['desk-update'].run();assert.equal(notices.length,3)
  assert.deepEqual(checks,[false,false,true,false,true])
  await notices[2].actions[0].run()
  assert.deepEqual(calls.at(-1),['applyUpdate',revision]);assert.equal(notices.at(-1).variant,'success')
  local=false;await commands['desk-update'].run();assert.equal(calls.at(-1)[0],'applyUpdate')
})

const sample={accounts:[{email:'private',limits:[{windowMinutes:300,leftPercent:80},{windowMinutes:10080,usedPercent:100}]},{limits:[]},{limits:[{windowMinutes:300,leftPercent:65},{windowMinutes:10080,leftPercent:39}]}]}
test('only allowlisted numbers leave the adapter; unknown is not ready',()=>{
  const rows=snapshot(sample).accounts
  assert.deepEqual(rows.map(a=>a.status),['paused','unknown','ready'])
  assert.equal(rows[0].week,0);assert.ok(!JSON.stringify(rows).includes('private'))
  assert.throws(()=>snapshot({}))
})
test('preserves original account number after quota sorting',()=>{
  assert.equal(snapshot({accounts:[{index:7}]}).accounts[0].number,8)
})
test('login is delegated to the host; refresh saves only sanitized quota fields',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-cli-'))
  const env={...process.env,PATH:home+':'+process.env.PATH,HOME:home,XDG_CACHE_HOME:home}
  const run=cmd=>spawnSync(process.execPath,['desk.mjs',cmd],{env,encoding:'utf8'})
  writeFileSync(join(home,'opencode'),'#!/bin/sh\ntest "$*" = "auth login openai"\n',{mode:0o700})
  env.DESK_QUOTA_CLI=join(home,'provider')
  writeFileSync(env.DESK_QUOTA_CLI,`#!/bin/sh\ntest "$*" = "limits --json" || exit 2\necho '${JSON.stringify(sample)}'\n`,{mode:0o700})
  assert.equal(run('login').status,0);assert.equal(run('refresh').status,0)
  const output=readFileSync(join(home,'opencode-desk/quota.json'),'utf8')
  assert.ok(!output.includes('private'));assert.equal(JSON.parse(output).accounts.length,3)
})
test('partial quota succeeds; a failed refresh preserves the snapshot',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-partial-'))
  const env={...process.env,PATH:home+':'+process.env.PATH,HOME:home,XDG_CACHE_HOME:home}
  const run=()=>spawnSync(process.execPath,['desk.mjs','refresh'],{env,encoding:'utf8'})
  env.DESK_QUOTA_CLI=join(home,'provider')
  const mock=payload=>writeFileSync(env.DESK_QUOTA_CLI,`#!/bin/sh\necho '${JSON.stringify(payload)}'\nexit 1\n`,{mode:0o700})
  const path=join(home,'opencode-desk/quota.json')
  mock({command:'limits',accounts:[{index:3,error:'private'},sample.accounts[2]]})
  assert.equal(run().status,0)
  const saved=readFileSync(path,'utf8')
  assert.doesNotMatch(saved,/private/)
  assert.deepEqual(JSON.parse(saved).accounts.map(a=>a.status),['unknown','ready'])
  mock({command:'limits',accounts:[{error:'private'}]})
  assert.equal(run().status,1)
  assert.equal(readFileSync(path,'utf8'),saved)
})
test('refresh never executes a provider selected by PATH alone',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-path-'))
  writeFileSync(join(home,'oc-codex-multi-auth'),`#!/bin/sh\necho '${JSON.stringify(sample)}'\n`,{mode:0o700})
  const r=spawnSync(process.execPath,['desk.mjs','refresh'],{env:{HOME:home,PATH:home},encoding:'utf8'})
  assert.equal(r.status,1);assert.match(r.stderr,/DESK_QUOTA_CLI/)
  assert.ok(!existsSync(join(home,'.cache/opencode-desk/quota.json')))
})
test('isolated install is reversible, idempotent and preserves other entries',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-test-'))
  const run=cmd=>spawnSync(process.execPath,['desk.mjs',cmd],{env:{...process.env,HOME:home,XDG_CONFIG_HOME:home},encoding:'utf8'})
  const path=join(home,'opencode/opencode.json')
  assert.equal(run('install').status,0);assert.equal(run('install').status,0)
  const config=JSON.parse(readFileSync(path));assert.equal(config.plugins.length,3)
  const receipt=JSON.parse(readFileSync(join(home,'opencode/.opencode-desk-install.json')))
  assert.equal(receipt.node,process.execPath)
  assert.ok(existsSync(join(home,'opencode/plugins/desk/gui/plugin.toml')))
  config.plugins.push('another');config.theme='keep';writeFileSync(path,JSON.stringify(config))
  assert.equal(run('uninstall').status,0)
  assert.deepEqual(JSON.parse(readFileSync(path)),{plugins:['another'],theme:'keep'})
  writeFileSync(path,'{ broken');assert.notEqual(run('install').status,0);assert.equal(readFileSync(path,'utf8'),'{ broken')
})
test('legacy receipt cannot unregister an existing auth provider',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-legacy-'))
  const run=cmd=>spawnSync(process.execPath,['desk.mjs',cmd],{env:{HOME:home,XDG_CONFIG_HOME:home}})
  assert.equal(run('install').status,0)
  const base=join(home,'opencode'),config=join(base,'opencode.json'),receipt=join(base,'.opencode-desk-install.json')
  const old='oc-codex-multi-auth@6.35.0'
  for(const [path,key] of [[config,'plugins'],[receipt,'added']]){
    const data=JSON.parse(readFileSync(path));data[key].push(old);writeFileSync(path,JSON.stringify(data))
  }
  assert.equal(run('uninstall').status,0)
  assert.deepEqual(JSON.parse(readFileSync(config)).plugins,[old])
})
test('native import never runs npm or overwrites good data on invalid input',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-import-'))
  const env={HOME:home,PATH:home,XDG_CACHE_HOME:home}
  const run=input=>spawnSync(process.execPath,['desk.mjs','refresh','--stdin'],{env,input:JSON.stringify(input),encoding:'utf8'})
  const path=join(home,'opencode-desk/quota.json')
  const row={number:8,five:0,week:93,email:'private'}
  assert.equal(run({accounts:[row]}).status,0)
  const saved=readFileSync(path,'utf8')
  assert.deepEqual(JSON.parse(saved).accounts,[{number:8,five:0,week:93,status:'paused'}])
  for(const accounts of [[row,row],[null],[],[{number:1,five:101}],[{limits:[{}]}],[row,{number:9,five:-1,week:2}],[{...row,extra:'x'.repeat(1048576)}]]){
    assert.equal(run({accounts}).status,1)
    assert.equal(readFileSync(path,'utf8'),saved)
  }
})
test('GUI shows quota snapshot and filters out foreign chats',async()=>{
  const ctx={},ui=new Proxy({},{get:(_,type)=>(props,children)=>({type,props,children})})
  const services={Server:{IsLocal:()=>true,RpcAsync:async()=>({ok:true,json:{output:{text:JSON.stringify(snapshot(sample))}}})},Sessions:{Routed:()=>({serverId:'local',directory:'/work'}),List:()=>[{directory:'/work',serverId:'local',title:'Current',status:'waiting-question'},{directory:'/else',serverId:'local',title:'Other'}]}}
  const api={GetService:k=>services[k],CreateSignal:()=>({Fire(){},Version:()=>1}),AddPanel:p=>ctx.panel=p,AddCommand(){},AddTitlebarItem:p=>ctx.top=p,AddSettingsPage(){}}
  vm.runInNewContext(readFileSync('desk/gui/init.js','utf8'),{module:{},require:k=>k==='@opencode/ui'?ui:{defineWindow:f=>f(api)}})
  await new Promise(r=>setImmediate(r));const render=()=>ctx.panel.render({Memo:(_,v,f)=>f()},{width:340})
  assert.match(JSON.stringify(render()),/80%/);assert.match(ctx.top.show().label,/1/)
  ctx.top.run();assert.match(JSON.stringify(render()),/Current/);assert.doesNotMatch(JSON.stringify(render()),/Other/)
})
test('Windows cmd shim args preserve JSON quotes for .cmd fallback',()=>{
  assert.deepEqual(quoteWinArgs(['api','post','/api/rpc/x','--data','{"input":{"index":2}}']),
    ['api','post','/api/rpc/x','--data','"{\\"input\\":{\\"index\\":2}}"'])
  assert.deepEqual(quoteWinArgs(['auth','login','openai']),['auth','login','openai'])
  assert.equal(quoteWinArgs(['a b'])[0],'"a b"')
})
test('CLI accounts and switch use sanitized RPC output for the pool',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-rpc-'))
  const env={...process.env,PATH:home+':'+process.env.PATH,HOME:home}
  const run=(...args)=>spawnSync(process.execPath,['desk.mjs',...args],{env,encoding:'utf8'})
  writeFileSync(join(home,'opencode'),`#!/bin/sh
case "$3" in
  */listAccounts) echo '{"output":[{"index":2,"label":"secret@example.com","active":false,"enabled":true,"fingerprint":"bbbbbbbbbbbbbbbb"},{"index":1,"label":"one@example.com","active":true,"enabled":true,"fingerprint":"aaaaaaaaaaaaaaaa"},{"index":3,"label":"off","active":false,"enabled":false}]}' ;;
  */switchAccount) echo '{"output":{"kind":"ok"}}' ;;
  *) exit 2 ;;
esac
`,{mode:0o700})
  const listed=run('accounts')
  assert.equal(listed.status,0);assert.match(listed.stdout,/#1  активен/);assert.match(listed.stdout,/#2  доступен/);assert.match(listed.stdout,/#3  отключён/)
  assert.doesNotMatch(listed.stdout,/example\.com|secret/)
  const switched=run('switch','2')
  assert.equal(switched.status,0);assert.match(switched.stdout,/Активный аккаунт: #2/)
  assert.notEqual(run('switch','0').status,0)
  assert.notEqual(run('switch','abc').status,0)
})
test('GUI accounts tab lists pool without identities and switches active account',async()=>{
  const ctx={},notices=[],calls=[],ui=new Proxy({},{get:(_,type)=>(props,children)=>({type,props,children})})
  let activeIndex=1
  const pool=()=>[{index:1,active:activeIndex===1,enabled:true,fingerprint:'a'.repeat(16),label:'one@example.com'},
    {index:2,active:activeIndex===2,enabled:true,fingerprint:'b'.repeat(16),label:'two@example.com'},
    {index:3,active:false,enabled:false,fingerprint:'c'.repeat(16),label:'off@example.com'}]
  const server={IsLocal:()=>true,RpcAsync:async(service,method,input)=>{
    if(service==='oc-codex-multi-auth'&&method==='listAccounts')return {ok:true,json:{output:pool()}}
    if(service==='oc-codex-multi-auth'&&method==='switchAccount'){calls.push(input);activeIndex=input.index;return {ok:true,json:{output:{kind:'ok'}}}}
    if(service==='opencode-desk-core'&&method==='quota')return {ok:true,json:{output:{text:'{}'}}}
    return {ok:true,json:{output:{text:'current'}}}
  }}
  const services={Server:server,Sessions:{},Toast:{Show:s=>{notices.push(s);return {Dismiss(){}}}}}
  const api={GetService:k=>services[k],CreateSignal:()=>({Fire(){},Version:()=>1}),AddPanel:p=>ctx.panel=p,AddCommand(){},AddTitlebarItem(){},AddSettingsPage(){}}
  vm.runInNewContext(readFileSync('desk/gui/init.js','utf8'),{module:{},require:k=>k==='@opencode/ui'?ui:{defineWindow:f=>f(api)},setInterval:()=>0})
  await new Promise(r=>setImmediate(r))
  const render=()=>ctx.panel.render({Memo:(_,v,f)=>f()},{width:640})
  const walk=(node,fn)=>{if(!node||typeof node!=='object')return;fn(node);if(Array.isArray(node.children))node.children.forEach(c=>walk(c,fn))}
  let tabs;walk(render(),n=>{if(n.type==='tabs')tabs=n})
  tabs.props.onChange({value:'accounts'})
  await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r))
  const body=render()
  assert.match(JSON.stringify(body),/Аккаунт 1/);assert.match(JSON.stringify(body),/Аккаунт 2/);assert.match(JSON.stringify(body),/отключён/)
  assert.doesNotMatch(JSON.stringify(body),/example\.com/)
  let toggle;walk(body,n=>{if(n.type==='button'&&n.props?.text==='Сделать активным')toggle=n})
  assert.ok(toggle)
  toggle.props.onPress()
  await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r))
  assert.equal(calls.length,1);assert.equal(calls[0].index,2);assert.equal(calls[0].fingerprint,'b'.repeat(16))
  assert.ok(notices.some(n=>n.variant==='success'&&/№|#2/.test(n.title)))
  assert.match(JSON.stringify(render()),/Аккаунт 2/)
})
