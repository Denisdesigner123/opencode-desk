#!/usr/bin/env node
import {existsSync,readFileSync,writeFileSync,mkdirSync,renameSync,lstatSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {snapshot} from './desk-core/snapshot.mjs'

const home=homedir(),base=join(process.env.XDG_CONFIG_HOME||join(home,'.config'),'opencode')
const cache=join(process.env.XDG_CACHE_HOME||join(home,'.cache'),'opencode-desk')
const config=join(base,'opencode.json'), receipt=join(base,'.opencode-desk-install.json')
const oauth='oc-codex-multi-auth@6.35.0'
const files=['desk/package.json','desk/gui/plugin.toml','desk/gui/init.js','desk-core/package.json','desk-core/index.ts','desk-footer/plugin.toml','desk-footer/init.js']
const dirs=['desk','desk-core','desk-footer']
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
    cfg.plugins=before.filter(v=>!owned.added.includes(v)||![oauth,...entries].includes(v))
  }else{
    if(before.some(v=>/plugins\/(control-center|limits-panel)(\/|$)/.test(String(v))))throw Error('Existing custom GUI detected; use manual registration')
    if(!before.some(v=>/^oc-codex-multi-auth(@|$)/.test(String(Array.isArray(v)?v[0]:v))))entries.push(oauth)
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
    const added=[...new Set([...(owned?.added||[]),...entries.filter(v=>!before.includes(v))])]
    for(const {path,data} of staged)if(!existsSync(path))save(path,data)
    const source=dirname(fileURLToPath(import.meta.url))
    save(receipt,JSON.stringify({added,source:existsSync(join(source,'.git'))?source:null}))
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
function main(cmd){
  if(cmd==='install'||cmd==='uninstall')return configure(cmd==='uninstall')
  if(cmd==='login'){
    const r=spawnSync('opencode',['auth','login','openai'],{stdio:'inherit'})
    if(r.status!==0)throw Error('OpenCode login unavailable or cancelled')
    return
  }
  if(cmd==='refresh'){
    mkdirSync(cache,{recursive:true,mode:0o700})
    const r=spawnSync('npm',['exec','--yes','--package='+oauth,'--','oc-codex-multi-auth','limits','--json'],{cwd:cache,encoding:'utf8',timeout:120000})
    let data
    try{
      const payload=JSON.parse(r.stdout)
      if(r.status!==0&&!(r.status===1&&payload.command==='limits'&&payload.accounts?.some(a=>a.limits?.length)))throw Error()
      data=snapshot(payload)
    }catch{throw Error('Quota unavailable. Previous snapshot retained.')}
    save(join(cache,'quota.json'),JSON.stringify(data));console.log(`Snapshot updated: ${data.accounts.length} accounts`);return
  }
  throw Error('Usage: node desk.mjs install | login | refresh | uninstall')
}
try{main(process.argv[2])}catch(e){console.error(e instanceof SyntaxError?'Invalid metadata':e.message);process.exitCode=1}
