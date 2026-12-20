#!/usr/bin/env node
import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync,lstatSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readQuota} from './desk-core/quota-source.mjs'
import {quoteWinArgs} from './desk-core/win-args.mjs'

const home=homedir(),base=join(process.env.XDG_CONFIG_HOME||join(home,'.config'),'opencode')
const cache=join(process.env.XDG_CACHE_HOME||join(home,'.cache'),'opencode-desk')
const config=join(base,'opencode.json'), receipt=join(base,'.opencode-desk-install.json')
const files=['desk/package.json','desk/gui/plugin.toml','desk/gui/init.js','desk-core/package.json','desk-core/index.ts','desk-footer/plugin.toml','desk-footer/init.js']
const dirs=['desk','desk-core','desk-footer']
const usage='Usage: node desk.mjs install | uninstall | login | accounts | switch <N> | refresh [--stdin]'
function save(path,value){
  mkdirSync(dirname(path),{recursive:true,mode:0o700})
  const tmp=path+'.tmp-'+process.pid
  writeFileSync(tmp,value,{flag:'wx',mode:0o600});renameSync(tmp,path)
  if(!readFileSync(path).equals(Buffer.from(value)))throw Error('Verification failed')
}
function configure(remove){
  if(existsSync(config+'c')||existsSync(join(base,'config.json')))throw Error('Alternate config detected. See README for manual registration.')
  if(existsSync(config)&&!lstatSync(config).isFile())throw Error('Expected regular opencode.json')
  const raw=existsSync(config)?readFileSync(config,'utf8'):null
  let cfg
  try{cfg=JSON.parse(raw??'{}')}catch{throw Error('Invalid JSON; no changes made')}
  if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)||'plugin' in cfg||('plugins' in cfg&&!Array.isArray(cfg.plugins)))throw Error('Expected OpenCode V2 plugins array')
  const before=cfg.plugins||[], owned=existsSync(receipt)?JSON.parse(readFileSync(receipt)):null
  const entries=dirs.map(d=>'./plugins/'+d)
  if(remove){
    if(!owned)return
    cfg.plugins=before.filter(v=>!owned.added.includes(v)||!entries.includes(v))
  }else{
    if(before.some(v=>/plugins\/(control-center|limits-panel)(\/|$)/.test(String(v))))throw Error('Existing custom GUI detected; use manual registration')
    for(const dir of dirs){
      const path=join(base,'plugins',dir)
      if(existsSync(path)&&(!owned||!lstatSync(path).isDirectory()))throw Error('Existing plugin directory; refusing overwrite')
    }
    const staged=files.map(file=>{
      const path=join(base,'plugins',file),data=readFileSync(new URL(file.replace(/^desk-footer\//,'footer/'),import.meta.url))
      if(existsSync(path)&&!readFileSync(path).equals(data))throw Error('Installed files differ; preserve local edits before upgrading')
      return {path,data}
    })
    cfg.plugins=[...before,...entries.filter(v=>!before.includes(v))]
    const added=entries.filter(v=>!before.includes(v)||owned?.added?.includes(v))
    for(const {path,data} of staged)if(!existsSync(path))save(path,data)
    const source=dirname(fileURLToPath(import.meta.url))
    save(receipt,JSON.stringify({added,source:existsSync(join(source,'.git'))?source:null,node:process.execPath}))
  }
  if(JSON.stringify(before)!==JSON.stringify(cfg.plugins)){
    if(raw!==null){
      if(readFileSync(config,'utf8')!==raw)throw Error('Config changed; retry')
      writeFileSync(config+'.desk-backup-'+Date.now(),raw,{flag:'wx',mode:0o600})
    }
    save(config,JSON.stringify(cfg,null,2)+'\n')
  }
  if(remove)save(receipt,JSON.stringify({added:[]}))
  console.log(remove?'Desk unregistered. Installed files and account data retained.':'Desk registered. Next: node desk.mjs login')
}
function host(args,options={}){
  const result=spawnSync('opencode',args,{encoding:'utf8',...options})
  if(process.platform==='win32'&&['ENOENT','EINVAL'].includes(result.error?.code))
    return spawnSync('opencode',quoteWinArgs(args),{encoding:'utf8',...options,shell:true})
  return result
}
function accountsRpc(method,input){
  const r=host(['api','post','/api/rpc/oc-codex-multi-auth/'+method,'--data',JSON.stringify({input})],{timeout:15000})
  if(r.error||r.status!==0)throw Error('OpenCode API unavailable or oc-codex-multi-auth inactive')
  let parsed
  try{parsed=JSON.parse(r.stdout)}catch{throw Error('Invalid RPC response')}
  return parsed?.output??parsed?.data?.output??parsed?.data??parsed
}
function listAccounts(){
  const raw=accountsRpc('listAccounts',{})
  if(!Array.isArray(raw))throw Error('Invalid account list')
  const rows=raw.map(item=>{
    if(!item||typeof item!=='object'||!Number.isSafeInteger(item.index)||item.index<1)return null
    return {index:item.index,active:item.active===true,enabled:item.enabled!==false}
  }).filter(Boolean).sort((a,b)=>a.index-b.index)
  if(!rows.length){console.log('Аккаунты не найдены. Добавить: node desk.mjs login');return}
  console.log('Аккаунты ChatGPT:')
  for(const row of rows)console.log(`#${row.index}  ${row.active?'активен':row.enabled?'доступен':'отключён'}`)
}
function switchAccount(index){
  const result=accountsRpc('switchAccount',{index})
  const kind=result?.kind
  if(kind==='ok'){console.log(`Активный аккаунт: #${index}`);return}
  const messages={
    invalid:`Аккаунт #${index} не найден`,
    disabled:`Аккаунт #${index} отключён`,
    'saved-disabled':`Аккаунт #${index} сохранён как отключённый`,
    changed:'Список аккаунтов изменился; повторите',
    'save-failed':'Не удалось сохранить выбор'
  }
  throw Error(messages[kind]||'Не удалось переключить аккаунт')
}
async function main(cmd,...args){
  if(cmd==='install'||cmd==='uninstall'||cmd==='login'){
    if(args.length)throw Error('Unexpected arguments')
    if(cmd==='login'){
      const r=host(['auth','login','openai'],{stdio:'inherit'})
      if(r.status!==0)throw Error('OpenCode login unavailable or cancelled')
      return
    }
    return configure(cmd==='uninstall')
  }
  if(cmd==='accounts'){
    if(args.length)throw Error('Unexpected arguments')
    return listAccounts()
  }
  if(cmd==='switch'){
    if(args.length!==1||!/^[1-9]\d{0,5}$/.test(args[0]))throw Error('Usage: node desk.mjs switch <N>')
    return switchAccount(Number(args[0]))
  }
  if(cmd==='refresh'){
    if(args.length>1||(args.length===1&&args[0]!=='--stdin'))throw Error('Unexpected arguments')
    mkdirSync(cache,{recursive:true,mode:0o700})
    const data=await readQuota(args[0]==='--stdin',cache)
    save(join(cache,'quota.json'),JSON.stringify(data));console.log(`Snapshot updated: ${data.accounts.length} accounts`);return
  }
  if(cmd==='help'||cmd==='--help'||cmd==='-h'){console.log(usage);return}
  throw Error(usage)
}
try{await main(...process.argv.slice(2))}catch(e){console.error(e instanceof SyntaxError?'Invalid metadata':e.message);process.exitCode=1}
