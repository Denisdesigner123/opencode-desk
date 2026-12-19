const test=require('node:test'), assert=require('node:assert/strict')
const vm=require('node:vm'), fs=require('node:fs')
let slot
const ui={button:props=>({text:props.text,props}),text:(text,props)=>({text,props}),icon:()=>({icon:true}),row:(props,children)=>({props,children})}
vm.runInNewContext(fs.readFileSync(__dirname+'/init.js','utf8'),{module:{},require:k=>k==='@opencode/ui'?ui:{defineWindow:f=>f({CreateSignal:()=>({Fire(){},Version(){return 1}}),AddSlot:s=>slot=s})}})
const render=p=>slot.render({Memo:(_,v,f)=>f()},{completed:true,messageId:'a',provider:'openai',...p})
test('footer is quiet, does not repeat names and does not render for streaming turns',()=>{
  assert.equal(render({completed:false}),null)
  assert.equal(render({}).children.filter(c=>c.text==='OpenAI').length,1)
  assert.ok(render({}).children.every(c=>!c.icon&&c.text))
})
test('cost precedes token details and cache reads and writes stay distinct',()=>{
  const data={model:'astra',inputTokens:1234,outputTokens:20,cacheReadTokens:45,cacheWriteTokens:12,cost:0.125}
  const toggle=render(data).children.find(c=>c.props.onPress)
  assert.ok(toggle)
  assert.doesNotMatch(render(data).children.map(c=>c.text).join(' '),/кэш/)
  toggle.props.onPress()
  assert.doesNotMatch(render({...data,messageId:'b'}).children.map(c=>c.text).join(' '),/кэш/)
  const line=render(data).children.map(c=>c.text).join(' ')
  assert.match(line,/astra.*API-экв. \$0.1250.*вх 1.2K.*вых 20.*кэш 45.*запись 12/)
})
