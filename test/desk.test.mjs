import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import vm from 'node:vm'
import {snapshot} from '../desk-core/snapshot.mjs'

test('native notification defers, checks manually and applies only the displayed revision',async()=>{
  const notices=[],calls=[],commands={},timers=[]
  let local=true
  const revision='b'.repeat(40)
  const server={IsLocal:()=>local,RpcAsync:async(_,method,args)=>{
    calls.push([method,args.revision]);return {ok:true,json:{output:{text:method==='checkUpdate'?revision:method==='applyUpdate'?'updated':'{}'}}}
  }}
  const services={Server:server,Sessions:{},Toast:{Show:s=>{notices.push(s);return {Dismiss(){}}}}}
  const api={GetService:k=>services[k],CreateSignal:()=>({Fire(){}}),AddPanel(){},AddCommand:c=>commands[c.id]=c,AddTitlebarItem(){},AddSettingsPage(){}}
  vm.runInNewContext(readFileSync('desk/gui/init.js','utf8'),{module:{},require:k=>k==='@opencode/ui'?{}:{defineWindow:f=>f(api)},setInterval:f=>timers.push(f)})
  await new Promise(r=>setImmediate(r))
  assert.equal(notices.length,1)
  const offer=notices[0];assert.equal(offer.persistent,true)
  assert.equal(offer.actions[0].label,'Обновить');assert.equal(offer.actions[1].label,'Позже')
  offer.actions[1].run();await timers[0]()
  assert.equal(notices.length,1);assert.ok(!calls.some(([m])=>m==='applyUpdate'))
  await commands['desk-update'].run();assert.equal(notices.length,2)
  await notices[1].actions[0].run()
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
  writeFileSync(join(home,'npm'),`#!/bin/sh\necho '${JSON.stringify(sample)}'\n`,{mode:0o700})
  assert.equal(run('login').status,0);assert.equal(run('refresh').status,0)
  const output=readFileSync(join(home,'opencode-desk/quota.json'),'utf8')
  assert.ok(!output.includes('private'));assert.equal(JSON.parse(output).accounts.length,3)
})
test('partial quota succeeds; a failed refresh preserves the snapshot',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-partial-'))
  const env={...process.env,PATH:home+':'+process.env.PATH,HOME:home,XDG_CACHE_HOME:home}
  const run=()=>spawnSync(process.execPath,['desk.mjs','refresh'],{env,encoding:'utf8'})
  const mock=payload=>writeFileSync(join(home,'npm'),`#!/bin/sh\necho '${JSON.stringify(payload)}'\nexit 1\n`,{mode:0o700})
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
test('isolated install is reversible, idempotent and preserves other entries',()=>{
  const home=mkdtempSync(join(tmpdir(),'desk-test-'))
  const run=cmd=>spawnSync(process.execPath,['desk.mjs',cmd],{env:{...process.env,HOME:home,XDG_CONFIG_HOME:home},encoding:'utf8'})
  const path=join(home,'opencode/opencode.json')
  assert.equal(run('install').status,0);assert.equal(run('install').status,0)
  const config=JSON.parse(readFileSync(path));assert.equal(config.plugins.length,4)
  assert.ok(existsSync(join(home,'opencode/plugins/desk/gui/plugin.toml')))
  config.plugins.push('another');config.theme='keep';writeFileSync(path,JSON.stringify(config))
  assert.equal(run('uninstall').status,0)
  assert.deepEqual(JSON.parse(readFileSync(path)),{plugins:['another'],theme:'keep'})
  writeFileSync(path,'{ broken');assert.notEqual(run('install').status,0);assert.equal(readFileSync(path,'utf8'),'{ broken')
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
