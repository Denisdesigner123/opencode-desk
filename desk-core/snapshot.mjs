const percent=n=>Number.isFinite(n)&&n>=0&&n<=100?n:null
export function snapshot(data){
  if(!Array.isArray(data?.accounts))throw Error('Unknown quota response')
  const seen=new Set()
  const accounts=data.accounts.map((account,i)=>{
    if(!account||typeof account!=='object'||Array.isArray(account))throw Error('Invalid quota row')
    const windows=Array.isArray(account?.limits)?account.limits:[]
    function left(minutes){
      const w=windows.find(x=>x?.windowMinutes===minutes)
      return percent(w?.leftPercent)??(percent(w?.usedPercent)==null?null:100-w.usedPercent)
    }
    const native='number' in account
    if(native && [account.five,account.week].some(n=>n!=null&&percent(n)===null))throw Error('Invalid quota percentage')
    const five=native?percent(account.five):left(300),week=native?percent(account.week):left(10080)
    const number=native?account.number:('index' in account?account.index+1:i+1)
    if(!native && 'index' in account && !Number.isSafeInteger(account.index))throw Error('Invalid index')
    if(!Number.isSafeInteger(number)||number<1||seen.has(number))throw Error('Invalid account number')
    seen.add(number)
    return {number,five,week,status:five===0||week===0?'paused':five==null||week==null?'unknown':'ready'}
  })
  return {at:Date.now(),accounts}
}
