#!/usr/bin/env node
import {copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname,join} from 'node:path'
import {execFileSync,spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const source=dirname(fileURLToPath(import.meta.url))
const url='https://github.com/Denisdesigner123/opencode-desk.git'
const files=['desk/package.json','desk/gui/plugin.toml','desk/gui/init.js','desk-core/package.json','desk-core/index.ts','desk-footer/plugin.toml','desk-footer/init.js']
const dirs=['desk','desk-core','desk-footer']
const base=join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'opencode')
const state=join(process.env.XDG_STATE_HOME||join(homedir(),'.local','state'),'opencode-desk')
const root=join(base,'plugins')
const target=process.argv[2]
const argsOk=process.argv.length<=3&&(target===undefined||/^[a-f0-9]{40}$/.test(target))
const env={...process.env,GIT_TERMINAL_PROMPT:'0'}

function fail(message){throw Error(message)}
function git(args,options={}){
  return execFileSync('git',args,{cwd:source,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],...options})
}
function gitQuiet(args){
  return spawnSync('git',args,{cwd:source,env,encoding:'utf8'})
}
function cleanCheck(){
  const status=git(['status','--porcelain','--untracked-files=all'])
  if(status) fail('Local checkout changes; stopping')
}
function same(a,b){return readFileSync(a).equals(readFileSync(b))}
function verifyFile(path){
  const stat=lstatSync(path,{throwIfNoEntry:false})
  if(!stat||stat.isSymbolicLink()||!stat.isFile())fail('Unexpected plugin directory')
}
function verifyInstalled(){
  for(const dir of ['','desk','desk-core','desk-footer']){
    const path=dir?join(root,dir):root
    const stat=lstatSync(path,{throwIfNoEntry:false})
    if(!stat||stat.isSymbolicLink()||!stat.isDirectory())fail('Unexpected plugin directory')
  }
  for(const file of files){
    const dest=join(root,file),src=join(source,file.replace(/^desk-footer\//,'footer/'))
    verifyFile(dest)
    if(!same(src,dest))fail(`Local plugin changes: ${file}`)
  }
}
function restore(backup,changed){
  for(const file of [...changed].reverse()){
    try{copyFileSync(join(backup,file),join(root,file))}
    catch{console.error(`Restore manually: ${join(backup,file)}`)}
  }
}

let locked=false,backup=null,cleaned=false
const changed=[]
const lock=join(state,'update.lock')
function cleanup(){
  if(cleaned)return
  cleaned=true
  if(backup&&changed.length)restore(backup,changed)
  if(locked){try{rmdirSync(lock)}catch{}}
}
for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>{cleanup();process.exit(1)})
try{
  if(!argsOk)fail('Unexpected arguments')
  try{
    const receipt=JSON.parse(readFileSync(join(base,'.opencode-desk-install.json'),'utf8'))
    const config=JSON.parse(readFileSync(join(base,'opencode.json'),'utf8'))
    if(!Array.isArray(receipt.added)||!receipt.added.length||!Array.isArray(config.plugins)||
      !dirs.every(d=>config.plugins.includes('./plugins/'+d)))fail('Desk inactive; update skipped')
  }catch(error){fail(error.message==='Desk inactive; update skipped'?error.message:'Desk inactive; update skipped')}
  if(git(['branch','--show-current']).trim()!=='main'||git(['rev-parse','--show-prefix']).trim()!=='')
    fail('Run from the root of the main checkout')
  mkdirSync(join(state,'backups'),{recursive:true,mode:0o700})
  try{mkdirSync(lock,{mode:0o700});locked=true}
  catch{fail(`Update locked: ${lock}. If no update is running, remove this directory.`)}
  cleanCheck()
  const old=git(['rev-parse','HEAD']).trim()
  git(['fetch','--no-tags','--no-recurse-submodules',url,'refs/heads/main'],{timeout:60000})
  const next=git(['rev-parse','--verify','FETCH_HEAD^{commit}']).trim()
  if(target!==undefined&&target!==next)fail('New revision available; check again before updating')
  const ancestor=gitQuiet(['merge-base','--is-ancestor',old,next])
  if(ancestor.status!==0)fail('History diverged; stopping')
  if(old===next){console.log('Already current');process.exitCode=0}
  else{
    verifyInstalled()
    // Verify every source path is a regular blob in the target tree.
    for(const file of files){
      const src=file.replace(/^desk-footer\//,'footer/')
      const tree=git(['ls-tree',next,'--',src])
      if(!tree.startsWith('100644 blob '))fail(`Manual upgrade required: ${src}`)
    }
    backup=mkdtempSync(join(state,'backups',old+'.'))
    console.log(`Backup: ${backup}`)
    for(const file of files){
      const dest=join(root,file),saved=join(backup,file)
      mkdirSync(dirname(saved),{recursive:true,mode:0o700})
      copyFileSync(dest,saved)
      if(!same(dest,saved))fail('Backup verification failed')
    }
    cleanCheck()
    if(git(['rev-parse','HEAD']).trim()!==old)fail('Checkout changed')
    for(const file of files){
      const srcPath=file.replace(/^desk-footer\//,'footer/')
      const diff=gitQuiet(['diff','--quiet',old,next,'--',srcPath])
      if(diff.status===0)continue
      if(diff.status!==1)git(['diff','--quiet',old,next,'--',srcPath])
      const src=join(source,srcPath),dest=join(root,file)
      // Recheck right before replacement so a concurrent local edit is never overwritten.
      verifyFile(dest)
      if(!same(src,dest))fail(`Local plugin changes: ${file}`)
      const content=git(['show',`${next}:${srcPath}`],{encoding:null,maxBuffer:16*1024*1024})
      const tmp=join(dirname(dest),`.${file.split('/').pop()}.${process.pid}.new`)
      try{
        writeFileSync(tmp,content,{flag:'wx',mode:0o600})
        try{renameSync(tmp,dest)}catch(error){try{unlinkSync(tmp)}catch{}throw error}
        changed.push(file)
        if(!readFileSync(dest).equals(content))fail(`Update verification failed: ${file}`)
      }finally{
        if(existsSync(tmp)){try{unlinkSync(tmp)}catch{}}
      }
    }
    git(['merge','--ff-only',next])
    changed.length=0
    console.log(`Desk updated: ${next}`)
  }
}catch(error){
  cleanup()
  console.error(error.message||String(error))
  process.exitCode=1
}finally{
  cleanup()
}
