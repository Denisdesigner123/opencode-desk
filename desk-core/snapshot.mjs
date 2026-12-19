const percent=n=>Number.isFinite(n)&&n>=0&&n<=100?n:null
export function snapshot(data){
  if(!Array.isArray(data?.accounts))throw Error('Unknown quota response')
  const accounts=data.accounts.map((account,i)=>{
    const windows=Array.isArray(account?.limits)?account.limits:[]
    function left(minutes){
      const w=windows.find(x=>x?.windowMinutes===minutes)
      return percent(w?.leftPercent)??(percent(w?.usedPercent)==null?null:100-w.usedPercent)
    }
    const five=left(300),week=left(10080)
    const number=Number.isSafeInteger(account?.index)&&account.index>=0?account.index+1:i+1
    return {number,five,week,status:five===0||week===0?'paused':five==null||week==null?'unknown':'ready'}
  })
  return {at:Date.now(),accounts}
}
