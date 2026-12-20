/**
 * dsh-connect-loomy 的 Web 客户端：设置页卡片 + 输入框积分胶囊 + 模型徽章。
 *
 * 外壳必须是 window.__ModuleLoader__.load 的工厂形状；react / react-dom 由宿主
 * 的模块加载器提供，绝不打包。只 inject 两代设置面都有的服务（slots / locale），
 * 其余服务用 ctx.get() 软探测，避免 Cordis 依赖闸门让 apply 永不运行。
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-loomy',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    let react = require('react')
    let react_jsx_runtime = require('react/jsx-runtime')

    const h = react.createElement
    const NS = 'dsh-connect-loomy'
    const SECTION_ID = 'dsh-connect-loomy'
    const USAGE_PATH = '/plugins/dsh-connect-loomy/usage'
    const REFRESH_PATH = '/plugins/dsh-connect-loomy/refresh'
    const PROBE_PATH = '/plugins/dsh-connect-loomy/probe'
    const PROVIDER = 'loomy'

    const inject = ['slots', 'locale']
    const name = 'dsh-connect-loomy'

    const zh = {
      'nav.panel': 'Loomy · 讯飞',
      'card.title': 'Loomy · 讯飞',
      'card.subtitle': '本机登录态自动读取，模型与积分实时展示',
      'card.account': '账号',
      'card.points': '积分',
      'card.balance': '总余额',
      'card.daily': '每日剩余',
      'card.available': '可用合计',
      'card.auth': '登录态',
      'card.authSource': '来源',
      'card.expires': '有效期至',
      'card.models': '模型目录',
      'card.model': '模型',
      'card.multiplier': '倍率',
      'card.context': '上下文',
      'card.retry': '429 重试策略',
      'card.refresh': '刷新',
      'card.refreshing': '刷新中…',
      'card.failed': '读取失败',
      'card.unavailable': '暂不可用',
      'card.vision': '支持图片',
      'card.auto': '自动路由',
      'card.health': '模型连通性',
      'card.probe': '检测',
      'card.probing': '检测中…',
      'card.probeOk': '可用',
      'card.probeBusy': '繁忙',
      'card.probeError': '异常',
      'card.latency': '延迟',
      'pill.label': '积分',
      'pill.title': 'Loomy 积分余额',
    }

    const en = {
      'nav.panel': 'Loomy · iFlytek',
      'card.title': 'Loomy · iFlytek',
      'card.subtitle': 'Local sign-in is read automatically; models and credits update live',
      'card.account': 'Account',
      'card.points': 'Credits',
      'card.balance': 'Balance',
      'card.daily': 'Daily left',
      'card.available': 'Available',
      'card.auth': 'Sign-in',
      'card.authSource': 'Source',
      'card.expires': 'Expires',
      'card.models': 'Models',
      'card.model': 'Model',
      'card.multiplier': 'Rate',
      'card.context': 'Context',
      'card.retry': '429 retry policy',
      'card.refresh': 'Refresh',
      'card.refreshing': 'Refreshing…',
      'card.failed': 'Read failed',
      'card.unavailable': 'Unavailable',
      'card.vision': 'Image input',
      'card.auto': 'Auto route',
      'card.health': 'Model health',
      'card.probe': 'Check',
      'card.probing': 'Checking…',
      'card.probeOk': 'Ready',
      'card.probeBusy': 'Busy',
      'card.probeError': 'Error',
      'card.latency': 'Latency',
      'pill.label': 'Credits',
      'pill.title': 'Loomy credit balance',
    }

    /** 子路径部署安全：把逻辑路径解析成 origin 相对路径 */
    function resolveRequestUrl(logical, base) {
      const documentBase = base === undefined ? (typeof document === 'undefined' ? undefined : document.baseURI) : base
      if (documentBase === undefined) return logical
      try {
        const url = new URL(logical.replace(/^\/+/u, ''), documentBase)
        return url.pathname + url.search
      } catch {
        return logical
      }
    }

    async function readUsage() {
      const response = await fetch(resolveRequestUrl(USAGE_PATH), { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error('usage HTTP ' + response.status)
      return await response.json()
    }

    async function triggerRefresh() {
      const response = await fetch(resolveRequestUrl(REFRESH_PATH), { method: 'POST', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error('refresh HTTP ' + response.status)
      return await response.json()
    }

    async function triggerProbe() {
      const response = await fetch(resolveRequestUrl(PROBE_PATH), { method: 'POST', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error('probe HTTP ' + response.status)
      return await response.json()
    }

    /** 读取宿主对某个 slot 的形态声明；宿主不支持 spec() 时返回 undefined。 */
    function slotKindOf(slots, key) {
      if (slots === undefined || typeof slots.spec !== 'function') return undefined
      let spec
      try { spec = slots.spec(key) } catch { return undefined }
      const kind = spec?.kind
      if (kind === 'single' || kind === 'list' || kind === 'keyed' || kind === 'chain') return kind
      return undefined
    }

    function selectedProviderOf(projection) {
      const provider = (projection?.next ?? projection?.lastUsed)?.provider
      if (typeof provider !== 'string' || provider === '') return undefined
      return provider.endsWith('-vision') ? provider.slice(0, -7) : provider
    }

    function formatNumber(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return value.toLocaleString('zh-CN')
    }

    function formatTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
      try {
        return new Date(ms).toLocaleString()
      } catch {
        return '—'
      }
    }

    function formatContext(tokens) {
      if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '—'
      if (tokens >= 1000000) return (tokens / 1000000).toFixed(2).replace(/\.0+$/u, '') + 'M'
      if (tokens >= 1000) return Math.round(tokens / 1000) + 'K'
      return String(tokens)
    }

    /** 共用的 usage 轮询钩子：mounted 时取一次，其后每 interval 秒重取 */
    function useUsage(intervalMs) {
      const [state, setState] = react.useState({ status: 'loading', data: undefined, error: undefined })
      const reload = react.useCallback((force) => {
        let cancelled = false
        setState((current) => (current.status === 'ready' ? current : { status: 'loading', data: current.data, error: undefined }))
        const run = force === true ? triggerRefresh() : readUsage()
        run.then((data) => {
          if (!cancelled) setState({ status: 'ready', data, error: undefined })
        }).catch((error) => {
          if (!cancelled) setState((current) => ({ status: 'error', data: current.data, error: String(error?.message ?? error) }))
        })
        return () => { cancelled = true }
      }, [])
      react.useEffect(() => {
        let cancel = reload(false)
        const timer = setInterval(() => { cancel = reload(false) }, intervalMs)
        return () => { clearInterval(timer); cancel() }
      }, [reload, intervalMs])
      return { state, reload }
    }

    const styles = {
      card: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 2px' },
      header: { display: 'flex', flexDirection: 'column', gap: '4px' },
      title: { fontSize: '16px', fontWeight: 600 },
      subtitle: { fontSize: '12px', opacity: 0.65 },
      row: { display: 'flex', gap: '12px', flexWrap: 'wrap' },
      tile: { flex: '1 1 140px', minWidth: '140px', border: '1px solid rgba(128,128,128,0.25)', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '4px' },
      tileLabel: { fontSize: '11px', opacity: 0.6, letterSpacing: '0.04em' },
      tileValue: { fontSize: '18px', fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
      meta: { fontSize: '12px', opacity: 0.7, display: 'flex', flexDirection: 'column', gap: '3px' },
      sectionTitle: { fontSize: '12px', fontWeight: 600, opacity: 0.75, letterSpacing: '0.04em' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: '12px' },
      th: { textAlign: 'left', fontWeight: 600, opacity: 0.6, padding: '4px 8px 4px 0', borderBottom: '1px solid rgba(128,128,128,0.25)' },
      td: { padding: '5px 8px 5px 0', borderBottom: '1px solid rgba(128,128,128,0.12)' },
      tag: { display: 'inline-block', padding: '0 6px', borderRadius: '999px', fontSize: '10px', lineHeight: '16px', background: 'rgba(128,128,128,0.18)', marginLeft: '6px' },
      button: { alignSelf: 'flex-start', padding: '6px 14px', borderRadius: '8px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', cursor: 'pointer', fontSize: '12px' },
      error: { fontSize: '12px', color: '#d9534f' },
      pill: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px', borderRadius: '999px', border: '1px solid rgba(128,128,128,0.3)', fontSize: '11px', fontVariantNumeric: 'tabular-nums', cursor: 'pointer', background: 'transparent' },
    }

    const HEALTH_COLORS = {
      ok: 'rgba(46,160,67,0.16)',
      busy: 'rgba(210,153,34,0.18)',
      error: 'rgba(217,83,79,0.16)',
    }

    function healthLabel(t, status) {
      if (status === 'ok') return t('card.probeOk')
      if (status === 'busy') return t('card.probeBusy')
      if (status === 'error') return t('card.probeError')
      return '—'
    }

    function ModelTable(props) {
      const { t, models, probe } = props
      const rows = Array.isArray(models) ? models.filter((model) => model.chat !== false) : []
      if (rows.length === 0) return h('div', { style: styles.meta }, t('card.unavailable'))
      const byModel = new Map()
      for (const result of Array.isArray(probe?.results) ? probe.results : []) byModel.set(result.model, result)
      return h('table', { style: styles.table },
        h('thead', null,
          h('tr', null,
            h('th', { style: styles.th }, t('card.model')),
            h('th', { style: styles.th }, t('card.multiplier')),
            h('th', { style: styles.th }, t('card.context')),
            h('th', { style: styles.th }, t('card.health')),
          ),
        ),
        h('tbody', null, rows.map((model) => {
          const result = byModel.get(model.id)
          const status = result?.status
          return h('tr', { key: model.id },
            h('td', { style: styles.td },
              model.name,
              model.vision === true ? h('span', { style: styles.tag }, 'IMG') : null,
              model.id === 'auto' ? h('span', { style: styles.tag }, t('card.auto')) : null,
            ),
            h('td', { style: styles.td }, typeof model.multiplier === 'number' ? 'x' + model.multiplier : '—'),
            h('td', { style: styles.td }, formatContext(model.contextLength)),
            h('td', { style: styles.td },
              h('span', {
                style: Object.assign({}, styles.tag, {
                  marginLeft: 0,
                  background: HEALTH_COLORS[status] ?? 'rgba(128,128,128,0.14)',
                }),
                title: result?.message ?? (typeof result?.latencyMs === 'number' ? result.latencyMs + 'ms' : ''),
              }, healthLabel(t, status) + (typeof result?.latencyMs === 'number' && status === 'ok' ? ' ' + Math.round(result.latencyMs / 100) / 10 + 's' : '')),
            ),
          )
        })),
      )
    }

    function LoomyCard(props) {
      const { t } = props
      const { state, reload } = useUsage(30000)
      const [busy, setBusy] = react.useState(false)
      const [probing, setProbing] = react.useState(false)
      const onProbe = () => {
        setProbing(true)
        triggerProbe().then(() => reload(false)).catch(() => {}).then(() => setProbing(false))
      }
      const data = state.data
      const points = data?.points
      const account = data?.account ?? {}
      const auth = data?.auth
      const onRefresh = () => {
        setBusy(true)
        reload(true)
        setTimeout(() => setBusy(false), 1200)
      }
      return h('div', { style: styles.card },
        h('div', { style: styles.header },
          h('div', { style: styles.title }, t('card.title')),
          h('div', { style: styles.subtitle }, t('card.subtitle')),
        ),
        h('div', { style: styles.row },
          h('div', { style: styles.tile },
            h('div', { style: styles.tileLabel }, t('card.balance')),
            h('div', { style: styles.tileValue }, formatNumber(points?.balance)),
          ),
          h('div', { style: styles.tile },
            h('div', { style: styles.tileLabel }, t('card.daily')),
            h('div', { style: styles.tileValue }, formatNumber(points?.dailyBalance)),
          ),
          h('div', { style: styles.tile },
            h('div', { style: styles.tileLabel }, t('card.available')),
            h('div', { style: styles.tileValue }, formatNumber(points?.availableBalance)),
          ),
        ),
        h('div', { style: styles.meta },
          h('div', null, t('card.account') + ': ' + (account.nickname ?? account.userId ?? '—') + (account.maskedPhone === undefined ? '' : ' · ' + account.maskedPhone)),
          h('div', null, t('card.authSource') + ': ' + (auth?.source ?? '—') + (auth?.expiresAt === undefined ? '' : ' · ' + t('card.expires') + ' ' + formatTime(auth.expiresAt))),
          h('div', null, t('card.retry') + ': ' + (data?.retry === undefined ? '—' : 'max ' + data.retry.maxRetries + ' · ' + data.retry.initialDelayMs + '→' + data.retry.maxDelayMs + 'ms')),
        ),
        state.error === undefined && data?.pointsError === undefined
          ? null
          : h('div', { style: styles.error }, t('card.failed') + ': ' + (state.error ?? data?.pointsError)),
        h('div', { style: styles.sectionTitle }, t('card.models')),
        h(ModelTable, { t, models: data?.models, probe: data?.probe }),
        h('div', { style: styles.row },
          h('button', { style: styles.button, onClick: onRefresh, disabled: busy }, busy ? t('card.refreshing') : t('card.refresh')),
          h('button', { style: styles.button, onClick: onProbe, disabled: probing }, probing ? t('card.probing') : t('card.probe')),
        ),
      )
    }

    function LoomyIcon(iconProps) {
      const edge = typeof iconProps?.size === 'number' ? iconProps.size : 16
      return h('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 16 16',
        'aria-hidden': 'true',
        style: { display: 'block', borderRadius: '4px', opacity: iconProps?.active === false ? 0.75 : 1 },
      },
        h('circle', { cx: 8, cy: 8, r: 7, fill: 'rgba(64,140,255,0.18)' }),
        h('path', { d: 'M4 11V5.5l4 4 4-4V11', stroke: 'currentColor', strokeWidth: 1.4, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    /** 输入框右侧积分胶囊：只在本 provider 被选中时出现 */
    function ComposerCredits(props) {
      const { t, useProjection } = props
      const projection = useProjection === undefined ? undefined : useProjection('modelSelection')
      const provider = selectedProviderOf(projection)
      const mine = provider === PROVIDER
      const { state, reload } = useUsage(mine ? 30000 : 600000)
      if (!mine) return null
      const points = state.data?.points
      const label = points === undefined ? '…' : formatNumber(points.availableBalance)
      return h('button', {
        type: 'button',
        style: styles.pill,
        title: t('pill.title') + (points === undefined ? '' : ': ' + formatNumber(points.balance) + ' / ' + formatNumber(points.dailyBalance)),
        onClick: () => { reload(false) },
      }, t('pill.label') + ' ' + label)
    }

    /** 模型选择器里的徽章：single slot，必须同时兼容别人的 provider */
    function LoomyModelLabel(props) {
      const { provider, model } = props
      const modelName = typeof model?.name === 'string' ? model.name : ''
      const id = model?.id ?? ''
      if (provider?.id !== PROVIDER && provider !== PROVIDER) return h('span', null, modelName)
      return h('span', null,
        modelName,
        id === 'auto' ? h('span', { style: styles.tag }, 'AUTO') : null,
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-connect-loomy: locale')
      const t = ctx.locale.bind(NS)

      ctx.slots.inject('settings.section', () => {
        const disposers = []
        disposers.push(ctx.slots.register({
          name: 'settings.section',
          id: SECTION_ID,
          order: 36,
          label: () => t('nav.panel'),
          locale: NS,
          inject: () => ({ t, surface: 'settings' }),
        }, LoomyCard))
        try {
          disposers.push(ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
            name: 'settings.section.icon',
            id: SECTION_ID,
            locale: NS,
          }, LoomyIcon)))
        } catch (error) {
          console.error('[dsh-connect-loomy] settings icon 注册失败', error)
        }
        return () => {
          for (const dispose of disposers) {
            try { dispose() } catch { /* 忽略 */ }
          }
        }
      })

      try {
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: 'dsh-connect-loomy-composer-credits',
          order: 5,
          locale: NS,
          inject: () => ({ t, position: 'composer' }),
        }, ComposerCredits))
      } catch (error) {
        console.error('[dsh-connect-loomy] 积分胶囊注册失败', error)
      }

      /*
       * 模型徽章只在 keyed 形态下注册（key = 本 provider）。
       * single 形态只能有一个占位者，WorkBuddy 在 -105 已经占住并且会把别人的行
       * 渲染成目录名，本插件再抢会把它的徽章整体挤掉，得不偿失 —— 因此直接让位。
       */
      try {
        const kind = slotKindOf(ctx.slots, 'conversation.input.model.label')
        if (kind === 'keyed') {
          ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
            name: 'conversation.input.model.label',
            key: PROVIDER,
            priority: -0.5,
            locale: NS,
          }, LoomyModelLabel))
        }
      } catch (error) {
        console.error('[dsh-connect-loomy] 模型徽章注册失败', error)
      }
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = name
    return module.exports
  },
})
