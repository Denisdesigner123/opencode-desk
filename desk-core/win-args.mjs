// Quote one argument for cmd.exe/.cmd shims on Windows when shell:true joins raw args.
export function quoteWinArg(arg){
  const value=String(arg)
  if(!/[\s"]/.test(value))return value
  return '"'+value.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/g,'$1$1')+'"'
}
export function quoteWinArgs(args){return args.map(quoteWinArg)}
