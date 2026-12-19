import {Plugin} from '@opencode/plugin'
import {Rpc} from '@opencode/plugin/rpc'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
const id='opencode-desk-core'
const rpc=Rpc.define({id,methods:{quota:{input:{type:'object',properties:{},additionalProperties:false},output:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}},events:{}} as any)
export default Plugin.define({id,async setup(ctx){
  await (ctx as any).rpc.register(rpc,{quota:async()=>{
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
