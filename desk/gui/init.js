const plugin=require('@opencode/plugin'),ui=require('@opencode/ui')
module.exports=plugin.defineWindow(ctx=>{
  const server=ctx.GetService('Server'),sessions=ctx.GetService('Sessions'),layout=ctx.GetService('Layout')
  const signal=ctx.CreateSignal(),fire=()=>signal.Fire()
  const toast=ctx.GetService('Toast')
  let checking=false,installing=false,offer=null,shown='',laterUntil=0
  async function updateRpc(method,input,timeout){
    const r=await server.RpcAsync('opencode-desk-core',method,input,{server:'local',timeout})
    const value=r.json?.output||r.json?.data?.output||r.json?.data||r.json
    if(!r.ok||!value?.text)throw Error()
    return value.text
  }
  async function apply(revision){
    if(installing||!server.IsLocal()||revision!==shown)return
    installing=true;offer=null;shown=''
    const progress=toast.Show({variant:'loading',title:'Обновляем OpenCode Desk…',persistent:true})
    try{
      const result=await updateRpc('applyUpdate',{revision},135)
      if(result!=='updated')throw Error()
      toast.Show({variant:'success',title:'OpenCode Desk обновлён',description:'Если изменения не видны, выполните /reload.'})
    }catch{
      toast.Show({variant:'error',title:'Не удалось подтвердить обновление Desk',description:'Проверьте подключение и локальные правки. Повторите /desk-update.',duration:12})
    }finally{progress?.Dismiss();installing=false}
  }
  async function check(manual=false){
    if(!toast||checking||installing||!server.IsLocal()||(!manual&&Date.now()<laterUntil))return
    checking=true
    try{
      const result=await updateRpc('checkUpdate',{},50)
      if(!server.IsLocal())return
      if(result==='current'||result==='manual'){
        offer?.Dismiss();offer=null;shown=''
        if(manual)toast.Show({title:result==='current'?'OpenCode Desk уже обновлён':'Для обновления установите Desk из Git через node desk.mjs install'})
        return
      }
      if(!/^[a-f0-9]{40}$/.test(result))throw Error()
      if(!manual&&shown===result)return
      offer?.Dismiss();shown=result
      offer=toast.Show({title:'Доступно обновление OpenCode Desk',description:`GitHub · main · ${result.slice(0,7)}`,persistent:true,actions:[
        {label:'Обновить',variant:'primary',run:()=>apply(result)},
        {label:'Позже',variant:'secondary',run:()=>{laterUntil=Date.now()+86400000;shown='';offer=null}}
      ]})
    }catch{if(manual)toast.Show({variant:'error',title:'Не удалось проверить обновления Desk'})}
    finally{checking=false}
  }
  let tab='limits',data={},busy=false
  const text=(s,p={})=>ui.text(String(s),{size:12,wrap:true,...p})
  const note=s=>text(s,{color:'text-weak',size:11})
  const safe=s=>String(s||'').replace(/\S+@\S+/g,'•••').replace(/[\x00-\x1f]/g,' ').slice(0,90)
  const waiting=s=>['waiting-question','waiting-permission'].includes(s.status)
  function chats(){
    const s=sessions.Routed()
    if(!server.IsLocal()||s?.serverId!=='local'||!s.directory)return []
    return sessions.List({server:'local'}).filter(x=>x.serverId==='local'&&x.directory===s.directory)
  }
  async function load(){
    if(busy||!server.IsLocal())return
    busy=true;fire()
    try{
      const r=await server.RpcAsync('opencode-desk-core','quota',{},{server:'local',timeout:5})
      const raw=r.json?.output||r.json?.data?.output||r.json?.data||r.json
      data=r.ok?JSON.parse(raw.text):{}
    }catch{data={}}finally{busy=false;fire()}
  }
  const rank=a=>a.five===0||a.week===0?2:a.five==null||a.week==null?1:0
  const accounts=()=>Array.isArray(data.accounts)?data.accounts.slice().sort((a,b)=>rank(a)-rank(b)):[]
  function meter(label,n){return ui.row({w:'full',align:'center',gap:8},[
    text(label,{w:52}),ui.progressBar({grow:1,value:n??0,max:100,height:4,tone:n==null?'neutral':n===0?'danger':n<20?'warning':'accent',label}),text(n==null?'—':`${Math.round(n)}%`,{tabular:true,w:42})])}
  function limits(width){
    const rows=accounts()
    return [ui.row({w:'full',gap:8,align:'center'},[
      text(rows.length?`С остатком: ${rows.filter(a=>!rank(a)).length} из ${rows.length}`:'ChatGPT · OAuth',{grow:1,weight:'semibold',size:15}),
      ui.button({text:'Перечитать',size:'small',variant:'ghost',disabled:busy,onPress:load})]),
      ...(data.at?[note(`Снимок ${new Date(data.at).toISOString().slice(0,16).replace('T',' ')} UTC`)]:[]),
      ...(rows.length?[ui.col({w:'full',cols:width>=850?3:width>=540?2:1,gap:8},rows.map(a=>ui.col({w:'full',gap:8,pad:12,radius:10,fill:'surface-1'},[
        text(`Аккаунт ${a.number}`,{weight:'semibold'}),meter('5 ч',a.five),meter('Неделя',a.week)])))]:[]),
      note('В терминале: node desk.mjs login — добавить аккаунт · node desk.mjs refresh — обновить лимиты')]
  }
  function activity(){
    const states={'waiting-question':'Нужен ответ','waiting-permission':'Нужно разрешение',busy:'В работе',idle:'Свободен',error:'Ошибка'}
    return chats().sort((a,b)=>Number(waiting(b))-Number(waiting(a))||(b.updated||0)-(a.updated||0)).map(s=>ui.row({w:'full',gap:8,align:'center',wrap:true},[
      text((s.parentId?'Агент · ':'')+(safe(s.title)||'Без названия'),{grow:1}),ui.badge({text:states[s.status]||'Нет статуса',variant:waiting(s)?'warning':s.status==='error'?'danger':'neutral'})]))
  }
  function economy(){
    const totals=new Map()
    for(const s of chats())if(!s.parentId&&Number.isFinite(s.cost)&&s.cost>=0){const name=safe(s.modelId)||'Без модели';totals.set(name,(totals.get(name)||0)+s.cost)}
    const sum=[...totals.values()].reduce((a,b)=>a+b,0)
    if(!totals.size)return [note('В сессиях нет данных о стоимости.')]
    return [note('API-эквивалент по основным чатам проекта · группировка по текущей модели чата'),text(`$${sum.toFixed(4)}`,{size:26,weight:'bold'}),
      ...[...totals].sort((a,b)=>b[1]-a[1]).map(([name,n])=>ui.col({w:'full',gap:5},[text(`${name} · $${n.toFixed(4)}`),ui.progressBar({w:'full',value:n,max:sum||1,height:4,tone:'accent',label:name})]))]
  }
  function render(view,props){
    signal.Version()
    if(!server.IsLocal())return note('Доступно на локальном сервере.')
    const rows=tab==='limits'?limits(props?.width||480):tab==='chats'?activity():economy()
    return ui.box({w:'full',h:'full',scrollY:true,fill:'bg-base'},[ui.col({w:'full',pad:12,gap:12},[
      ui.tabs({value:tab,variant:'pill',size:'small',items:[{id:'limits',label:'Лимиты'},{id:'chats',label:'Чаты'},{id:'cost',label:'Расход'}],onChange:e=>{tab=e.value;fire()}}),
      ...(rows.length?rows:[note('Откройте локальный проект.')])])])
  }
  const open=()=>{tab=chats().some(waiting)?'chats':'limits';fire();load();layout?.OpenPanel?.('desk')}
  ctx.AddPanel({id:'desk',title:'OpenCode Desk',icon:'settings',width:620,render})
  ctx.AddSettingsPage({id:'opencode-desk',title:'OpenCode Desk',description:'ChatGPT, чаты и расходы',render})
  ctx.AddTitlebarItem({id:'desk',show:()=>{signal.Version();const n=chats().filter(waiting).length;return {icon:'gauge',title:'OpenCode Desk',label:n?`Ждут ${n}`:server.IsLocal()&&data.at?`Desk · ${accounts().filter(a=>!rank(a)).length}/${accounts().length}`:'Desk'}},run:open})
  ctx.AddCommand({id:'desk',title:'OpenCode Desk',slash:{name:'desk'},run:open})
  ctx.AddCommand({id:'desk-update',title:'OpenCode Desk · Проверить обновления',slash:{name:'desk-update'},run:()=>check(true)})
  if(toast){check();setInterval(()=>check(),6*60*60*1000)}
  sessions.Changed?.Connect(fire);sessions.RoutedChanged?.Connect(fire)
  load()
})
