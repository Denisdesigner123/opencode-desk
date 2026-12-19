const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const names = {openai:'OpenAI','opencode-go':'OpenCode Go',opencode:'OpenCode',openrouter:'OpenRouter'}

function fmtTokens(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—"
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B"
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M"
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K"
  return String(Math.round(n))
}

function fmtMoney(value) {
  const v = Number(value || 0)
  if (v >= 1) return "$" + v.toFixed(2)
  if (v > 0) return "$" + v.toFixed(4)
  return "$0.00"
}

function providerCostText(provider, costValue) {
  const cost = Number(costValue || 0)
  if (provider === "openai") return cost > 0 ? `API-экв. ${fmtMoney(cost)}` : ""
  if (cost > 0) return fmtMoney(cost)
  if (provider === "opencode-go") return "подписка"
  if (provider === "opencode") return "бесплатно"
  return ""
}

module.exports = plugin.defineWindow((ctx) => {
  const changed = ctx.CreateSignal()
  let expanded = null
  // Per-answer economics footer under every completed assistant turn.
  ctx.AddSlot({
    id: "message-footer",
    at: "session.message.footer",
    order: 20,
    render: (view, props) => {
      const p = props || {}
      if (!p.completed || !p.messageId) return null
      const version = [
        p.messageId,
        p.provider,
        p.model,
        p.inputTokens,
        p.outputTokens,
        p.reasoningTokens,
        p.cacheReadTokens,
        p.cacheWriteTokens,
        p.cost,
        p.steps,
        changed.Version(),
        expanded === p.messageId,
      ].join(":")
      return view.Memo("limits-footer:" + String(p.messageId), version, () => {
        const inp = Number(p.inputTokens || 0)
        const outp = Number(p.outputTokens || 0)
        const rsn = Number(p.reasoningTokens || 0)
        const cacheR = Number(p.cacheReadTokens || 0)
        const tokenParts = []
        if (inp) tokenParts.push(`вх ${fmtTokens(inp)}`)
        if (outp) tokenParts.push(`вых ${fmtTokens(outp)}`)
        if (rsn) tokenParts.push(`рассуждение ${fmtTokens(rsn)}`)
        if (cacheR) tokenParts.push(`кэш ${fmtTokens(cacheR)}`)
        if (p.cacheWriteTokens) tokenParts.push(`запись ${fmtTokens(p.cacheWriteTokens)}`)
        const costText = providerCostText(p.provider, p.cost)
        const provider = names[p.provider] || p.provider
        const identity = [provider, p.model !== provider && p.model !== p.provider ? p.model : null].filter(Boolean).join(' / ')
        if (p.steps > 1) tokenParts.push(`шагов: ${p.steps}`)
        const open = expanded === p.messageId
        const children = [identity,costText].filter(Boolean).map(value=>
          ui.text(value,{size:11,color:value===costText?'text-base':'text-weak',tabular:true,wrap:true}))
        if (tokenParts.length) {
          const summary = [inp && `вх ${fmtTokens(inp)}`,outp && `вых ${fmtTokens(outp)}`].filter(Boolean).join(' · ')
          children.push(ui.button({key:'usage-'+p.messageId, variant:'ghost',size:'small',
            text:open?'Свернуть':summary || 'Детали',
            onPress:()=>{expanded=expanded===p.messageId?null:p.messageId;changed.Fire()}}))
          if (open) children.push(ui.text(tokenParts.join(' · '),{size:11,color:'text-weak',tabular:true,wrap:true}))
        }
        if (!children.length) return null
        return ui.row(
          {
            key: "limits-footer-" + String(p.messageId),
            w: "full",
            wrap: true,
            align: "center",
            gap: 6,
            mt: 2,
          },
          children
        )
      })
    },
  })
})
