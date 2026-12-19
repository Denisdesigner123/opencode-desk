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
  const base=join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'opencode')
  const receipt=JSON.parse(await readFile(join(base,'.opencode-desk-install.json'),'utf8'))
  if(!receipt.added?.length||!receipt.source)return null
  return {cwd:receipt.source,env:{...process.env,GIT_TERMINAL_PROMPT:'0'},timeout:20000}
}
const id='opencode-desk-core'
const output={type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}
const empty={input:{type:'object',properties:{},additionalProperties:false},output}
const rpc=Rpc.define({id,methods:{quota:empty,checkUpdate:empty,applyUpdate:{input:{type:'object',properties:{revision:{type:'string',pattern:revision.source}},required:['revision'],additionalProperties:false},output}},events:{}} as any)
export default Plugin.define({id,async setup(ctx){
  let offered='',applying=false
  await (ctx as any).rpc.register(rpc,{
    checkUpdate:async()=>{
      try{
        const opts=await updateSource()
        if(!opts)return {text:'manual'}
        const head=(await exec('git',['rev-parse','HEAD'],opts)).stdout.trim()
        const latest=(await exec('git',['ls-remote','--exit-code',url,'refs/heads/main'],opts)).stdout.split(/\s/)[0]
        if(!revision.test(latest))throw Error()
        offered=head===latest?'':latest
        return {text:offered||'current'}
      }catch{return {text:'error'}}
    },
    applyUpdate:async(input:{revision:string})=>{
      const target=input?.revision
      if(applying||!offered||target!==offered)return {text:'recheck'}
      applying=true
      try{
        const opts=await updateSource()
        if(!opts)return {text:'manual'}
        await exec('git',['diff','--exit-code','HEAD','--','update.sh'],opts)
        await exec('git',['ls-files','--error-unmatch','update.sh'],opts)
        await exec('bash',['./update.sh',target],{...opts,timeout:120000})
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
}})
