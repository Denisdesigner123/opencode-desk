import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

test('update advances clean installs, backs up originals and stops on local changes or uninstall',{skip:!existsSync('.git')},()=>{
  const home=mkdtempSync(join(tmpdir(),'desk update ')),repo=join(home,'remote'),client=join(home,'client')
  const env={...process.env,HOME:home,XDG_CONFIG_HOME:home,XDG_STATE_HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'}
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim()
  git(home,'clone','-q',resolve('.'),repo)
  git(repo,'branch','-M','main')
  git(home,'clone','-q',repo,client)
  git(client,'config',`url.${repo}.insteadOf`,'https://github.com/Denisdesigner123/opencode-desk.git')
  execFileSync(process.execPath,['desk.mjs','install'],{cwd:client,env})
  const run=(...args)=>spawnSync('bash',[resolve('update.sh'),...args],{cwd:client,env,encoding:'utf8'})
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
  assert.equal(run().status,0);assert.equal(readdirSync(dir).length,1)
  push(old+'\n// next')
  writeFileSync(installed,'local');assert.notEqual(run().status,0);assert.equal(readFileSync(installed,'utf8'),'local')
  writeFileSync(installed,old+'\n// updated')
  writeFileSync(join(client,'local.txt'),'keep');assert.notEqual(run().status,0)
  git(client,'add','local.txt');git(client,'-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','local')
  assert.notEqual(run().status,0)
  execFileSync(process.execPath,['desk.mjs','uninstall'],{cwd:client,env})
  assert.match(run().stderr,/inactive/)
})
