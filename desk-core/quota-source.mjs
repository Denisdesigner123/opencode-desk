import {spawnSync} from 'node:child_process'
import {isAbsolute} from 'node:path'
import {snapshot} from './snapshot.mjs'

const maxBuffer=1024*1024
async function stdin(){
  const chunks=[]
  let bytes=0
  for await(const chunk of process.stdin){
    bytes+=chunk.length
    if(bytes>maxBuffer)throw Error()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function readQuota(fromPipe,cwd){
  const cli=process.env.DESK_QUOTA_CLI
  if(!fromPipe && (!cli || !isAbsolute(cli)))throw Error('Set DESK_QUOTA_CLI to an absolute path or use refresh --stdin')
  const win=process.platform==='win32'
  if(win&&!fromPipe){
    if(/\.ps1$/i.test(cli||''))throw Error('Use a .cmd or .exe path in DESK_QUOTA_CLI, not a .ps1 shim')
    if(/[&|<>^%!]/.test(cli||''))throw Error('Unsupported characters in DESK_QUOTA_CLI path')
  }
  const command=win&&/\s/.test(cli||'')?`"${cli}"`:cli
  const result=fromPipe?null:spawnSync(command,['limits','--json'],{
    cwd,encoding:'utf8',timeout:120000,maxBuffer,stdio:['ignore','pipe','ignore'],
    shell:win
  })
  if(result?.error?.code==='ENOENT')throw Error('Set DESK_QUOTA_CLI or use refresh --stdin. Previous snapshot retained.')
  try{
    const payload=JSON.parse(fromPipe?await stdin():result.stdout)
    if(result && (result.error || !(result.status===0 || (result.status===1 && payload.command==='limits'))))throw Error()
    const data=snapshot(payload)
    if(!data.accounts.some(a=>a.five!==null||a.week!==null))throw Error()
    return data
  }catch{throw Error('Quota unavailable. Previous snapshot retained.')}
}
