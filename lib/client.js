/**
 * dsh-connect-loomy 的 Web 客户端：设置页卡片 + 输入框积分胶囊 + 模型徽章。
 *
 * 外壳必须是 window.__ModuleLoader__.load 的工厂形状；react / react-dom 由宿主的模块
 * 加载器提供，绝不打包。只 inject 两代设置面都有的服务（slots / locale），其余服务用
 * ctx.get() 软探测，避免 Cordis 依赖闸门让 apply 永不运行。
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-loomy',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    let react = require('react')

    const h = react.createElement
    const NS = 'dsh-connect-loomy'
    const SECTION_ID = 'dsh-connect-loomy'
    const USAGE_PATH = '/plugins/dsh-connect-loomy/usage'
    const REFRESH_PATH = '/plugins/dsh-connect-loomy/refresh'
    const PROBE_PATH = '/plugins/dsh-connect-loomy/probe'
    const SAVE_PATH = '/plugins/dsh-connect-loomy/save'
    const PROVIDER = 'loomy'

    const inject = ['slots', 'locale']
    const name = 'dsh-connect-loomy'

    const zh = {
      'nav.panel': 'Loomy · 讯飞',
      'card.title': 'Loomy · 讯飞',
      'card.subtitle': '本机登录态自动读取，账号池、模型与积分实时展示',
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
      'card.output': '最大输出',
      'card.effort': '思考强度',
      'card.enabled': '启用',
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
      'pool.title': '账号池',
      'pool.subtitle': '登录多个 Loomy 账号，主账号失败时自动切到下一个可用账号',
      'pool.enable': '启用自动切换',
      'pool.active': '当前',
      'pool.switch': '切换',
      'pool.add': '添加账号',
      'pool.remove': '移除',
      'pool.label': '备注名',
      'pool.dir': 'Loomy 用户目录',
      'pool.dirHint': '留空表示使用默认目录（~/.loomy）',
      'pool.authFile': 'auth-session.json（可选）',
      'pool.ready': '已登录',
      'pool.notReady': '未登录',
      'pool.single': '只有一个账号时不会切换',
      'pool.saved': '已保存',
      'pool.saveFailed': '保存失败',
      'models.subtitle': '勾选决定会话页可选的模型；数值可覆盖上游默认值',
      'models.reset': '恢复默认',
      'models.all': '全选',
      'models.none': '全不选',
      'models.effortDefault': '跟随模型默认',
      'models.custom': '已改',
    }

    const en = {
      'nav.panel': 'Loomy · iFlytek',
      'card.title': 'Loomy · iFlytek',
      'card.subtitle': 'Local sign-in is read automatically; accounts, models and credits update live',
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
      'card.output': 'Max output',
      'card.effort': 'Reasoning',
      'card.enabled': 'On',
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
      'pool.title': 'Account pool',
      'pool.subtitle': 'Sign in to several Loomy accounts; when one fails, the next ready one takes over',
      'pool.enable': 'Enable auto switch',
      'pool.active': 'Active',
      'pool.switch': 'Use',
      'pool.add': 'Add account',
      'pool.remove': 'Remove',
      'pool.label': 'Label',
      'pool.dir': 'Loomy user dir',
      'pool.dirHint': 'Leave empty to use the default (~/.loomy)',
      'pool.authFile': 'auth-session.json (optional)',
      'pool.ready': 'Signed in',
      'pool.notReady': 'Not signed in',
      'pool.single': 'Nothing to switch with a single account',
      'pool.saved': 'Saved',
      'pool.saveFailed': 'Save failed',
      'models.subtitle': 'Ticks decide which models the composer offers; values override upstream defaults',
      'models.reset': 'Reset',
      'models.all': 'All',
      'models.none': 'None',
      'models.effortDefault': 'Model default',
      'models.custom': 'edited',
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

    /** 把一项偏好写回宿主配置（volatile 字段，落盘到 profile 的 cordis.patch.yml） */
    async function saveField(field, value) {
      const response = await fetch(resolveRequestUrl(SAVE_PATH), {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ field, value }),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload?.error ?? 'save HTTP ' + response.status)
      return payload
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
      try { return new Date(ms).toLocaleString() } catch { return '—' }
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
      td: { padding: '5px 8px 5px 0', borderBottom: '1px solid rgba(128,128,128,0.12)', verticalAlign: 'middle' },
      tag: { display: 'inline-block', padding: '0 6px', borderRadius: '999px', fontSize: '10px', lineHeight: '16px', background: 'rgba(128,128,128,0.18)', marginLeft: '6px' },
      button: { alignSelf: 'flex-start', padding: '6px 14px', borderRadius: '8px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', cursor: 'pointer', fontSize: '12px' },
      buttonSmall: { padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', cursor: 'pointer', fontSize: '11px' },
      buttonDanger: { padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(217,83,79,0.5)', color: '#d9534f', background: 'transparent', cursor: 'pointer', fontSize: '11px' },
      input: { padding: '4px 8px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', fontSize: '12px', color: 'inherit', width: '100%', boxSizing: 'border-box' },
      inputNarrow: { padding: '4px 8px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', fontSize: '12px', color: 'inherit', width: '110px', boxSizing: 'border-box' },
      select: { padding: '4px 6px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', fontSize: '12px', color: 'inherit' },
      error: { fontSize: '12px', color: '#d9534f' },
      ok: { fontSize: '12px', color: '#2ea043' },
      pill: { display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px', borderRadius: '999px', border: '1px solid rgba(128,128,128,0.3)', fontSize: '11px', fontVariantNumeric: 'tabular-nums', cursor: 'pointer', background: 'transparent' },
      poolRow: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', border: '1px solid rgba(128,128,128,0.25)', borderRadius: '8px' },
      poolRowActive: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', border: '1px solid rgba(64,140,255,0.55)', borderRadius: '8px', background: 'rgba(64,140,255,0.07)' },
      field: { display: 'flex', flexDirection: 'column', gap: '3px', flex: '1 1 200px', minWidth: '160px' },
      fieldLabel: { fontSize: '11px', opacity: 0.6 },
      checkbox: { width: '15px', height: '15px', cursor: 'pointer', accentColor: '#408cff' },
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

    /** 一个受控输入：本地值 + 失焦/回车提交，避免每敲一个字就打一次网络 */
    function NumberCell(props) {
      const { value, onCommit, style, placeholder, min } = props
      const [draft, setDraft] = react.useState(value === undefined ? '' : String(value))
      react.useEffect(() => { setDraft(value === undefined ? '' : String(value)) }, [value])
      const commit = () => {
        const trimmed = draft.trim()
        if (trimmed === '') return onCommit(undefined)
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed) || parsed <= 0) { setDraft(value === undefined ? '' : String(value)); return }
        const next = Math.max(min ?? 1, Math.round(parsed))
        setDraft(String(next))
        onCommit(next)
      }
      return h('input', {
        type: 'number',
        style: style ?? styles.inputNarrow,
        value: draft,
        placeholder,
        onChange: (event) => setDraft(event.target.value),
        onBlur: commit,
        onKeyDown: (event) => { if (event.key === 'Enter') event.currentTarget.blur() },
      })
    }
    /**
     * 模型目录表：勾选控制会话页可见性，上下文/输出/思考强度可直接改。
     * 未配置的模型走宿主默认值，改动后才写入 modelConfigs。
     */
    function ModelTable(props) {
      const { t, models, probe, enabledModelIds, modelConfigs, onSave } = props
      const rows = Array.isArray(models) ? models.filter((model) => model.chat !== false) : []
      if (rows.length === 0) return h('div', { style: styles.meta }, t('card.unavailable'))
      const byModel = new Map()
      for (const result of Array.isArray(probe?.results) ? probe.results : []) byModel.set(result.model, result)
      const configOf = new Map()
      for (const entry of Array.isArray(modelConfigs) ? modelConfigs : []) if (entry?.id) configOf.set(entry.id, entry)
      const allIds = rows.map((model) => model.id)
      const enabledIds = Array.isArray(enabledModelIds) ? enabledModelIds.filter((id) => allIds.includes(id)) : []
      const isEnabled = (id) => enabledIds.length === 0 || enabledIds.includes(id)

      /** 空数组表示「全部启用」，因此勾满时也要写空数组，保持语义一致 */
      const setEnabled = (id, next) => {
        const current = enabledIds.length === 0 ? allIds.slice() : enabledIds.slice()
        const without = current.filter((item) => item !== id)
        const result = next ? without.concat([id]) : without
        if (result.length === allIds.length) return onSave('enabledModelIds', [])
        return onSave('enabledModelIds', result)
      }
      const setAll = (next) => onSave('enabledModelIds', next ? [] : [allIds[0]])

      const writeConfig = (id, patch) => {
        const previous = configOf.get(id) ?? { id }
        const merged = { ...previous, ...patch }
        const cleaned = { id }
        if (typeof merged.contextWindow === 'number' && merged.contextWindow > 0) cleaned.contextWindow = merged.contextWindow
        if (typeof merged.maxTokens === 'number' && merged.maxTokens > 0) cleaned.maxTokens = merged.maxTokens
        if (typeof merged.reasoningEffort === 'string' && merged.reasoningEffort !== '') cleaned.reasoningEffort = merged.reasoningEffort
        const rest = (Array.isArray(modelConfigs) ? modelConfigs : []).filter((entry) => entry?.id !== id)
        const next = Object.keys(cleaned).length > 1 ? rest.concat([cleaned]) : rest
        return onSave('modelConfigs', next)
      }

      const header = h('tr', null,
        h('th', { style: { ...styles.th, width: '34px' } }, t('card.enabled')),
        h('th', { style: styles.th }, t('card.model')),
        h('th', { style: styles.th }, t('card.multiplier')),
        h('th', { style: styles.th }, t('card.context')),
        h('th', { style: styles.th }, t('card.output')),
        h('th', { style: styles.th }, t('card.effort')),
        h('th', { style: styles.th }, t('card.health')),
      )

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        h('table', { style: styles.table },
          h('thead', null, header),
          h('tbody', null, rows.map((model) => {
            const result = byModel.get(model.id)
            const status = result?.status
            const cfg = configOf.get(model.id) ?? {}
            const efforts = Array.isArray(model.efforts) ? model.efforts : []
            const contextValue = typeof cfg.contextWindow === 'number' ? cfg.contextWindow : model.contextLength
            const outputValue = typeof cfg.maxTokens === 'number' ? cfg.maxTokens : model.maxOutput
            return h('tr', { key: model.id },
              h('td', { style: styles.td },
                h('input', {
                  type: 'checkbox',
                  style: styles.checkbox,
                  checked: isEnabled(model.id),
                  onChange: (event) => { void setEnabled(model.id, event.target.checked) },
                }),
              ),
              h('td', { style: styles.td },
                model.baseName ?? model.name,
                model.vision === true ? h('span', { style: styles.tag }, 'IMG') : null,
                model.id === 'auto' ? h('span', { style: styles.tag }, t('card.auto')) : null,
                typeof cfg.contextWindow === 'number' || typeof cfg.maxTokens === 'number' || typeof cfg.reasoningEffort === 'string'
                  ? h('span', { style: { ...styles.tag, background: 'rgba(64,140,255,0.18)' } }, t('models.custom'))
                  : null,
              ),
              h('td', { style: styles.td }, typeof model.multiplier === 'number' ? 'x' + model.multiplier : '—'),
              h('td', { style: styles.td },
                h(NumberCell, {
                  value: contextValue,
                  min: 1,
                  onCommit: (next) => { void writeConfig(model.id, { contextWindow: next }) },
                }),
              ),
              h('td', { style: styles.td },
                h(NumberCell, {
                  value: outputValue,
                  min: 1,
                  onCommit: (next) => { void writeConfig(model.id, { maxTokens: next }) },
                }),
              ),
              h('td', { style: styles.td },
                efforts.length === 0
                  ? h('span', { style: styles.meta }, '—')
                  : h('select', {
                      style: styles.select,
                      value: typeof cfg.reasoningEffort === 'string' ? cfg.reasoningEffort : '',
                      onChange: (event) => { void writeConfig(model.id, { reasoningEffort: event.target.value }) },
                    },
                    h('option', { value: '' }, t('models.effortDefault')),
                    efforts.map((effort) => h('option', { key: effort, value: effort }, effort)),
                  ),
              ),
              h('td', { style: styles.td },
                h('span', {
                  style: { ...styles.tag, marginLeft: 0, background: HEALTH_COLORS[status] ?? 'rgba(128,128,128,0.14)' },
                  title: result?.message ?? (typeof result?.latencyMs === 'number' ? result.latencyMs + 'ms' : ''),
                }, healthLabel(t, status) + (typeof result?.latencyMs === 'number' && status === 'ok' ? ' ' + Math.round(result.latencyMs / 100) / 10 + 's' : '')),
              ),
            )
          })),
        ),
        h('div', { style: { display: 'flex', gap: '8px' } },
          h('button', { style: styles.buttonSmall, onClick: () => { void setAll(true) } }, t('models.all')),
          h('button', { style: styles.buttonSmall, onClick: () => { void setAll(false) } }, t('models.none')),
          h('button', { style: styles.buttonSmall, onClick: () => { void onSave('modelConfigs', []) } }, t('models.reset')),
        ),
      )
    }
    /** 账号池：列出每个账号的登录态、积分与用途；可切换、增删、启停自动切号 */
    function AccountPool(props) {
      const { t, data, onSave } = props
      const accounts = Array.isArray(data?.accounts) ? data.accounts : []
      const activeId = data?.activeAccountId
      const poolEnabled = data?.poolEnabled === true

      /** 把当前账号数组写回配置；只保留 id/label/profileDir/authFile 四个字段 */
      const persist = (list) => onSave('accounts', list.map((entry) => {
        const item = { id: String(entry.id) }
        if (typeof entry.label === 'string' && entry.label !== '') item.label = entry.label
        if (typeof entry.profileDir === 'string' && entry.profileDir !== '') item.profileDir = entry.profileDir
        if (typeof entry.authFile === 'string' && entry.authFile !== '') item.authFile = entry.authFile
        return item
      }))

      const addAccount = () => {
        const taken = new Set(accounts.map((entry) => entry.id))
        let index = accounts.length + 1
        while (taken.has('account-' + index)) index += 1
        persist(accounts.concat([{ id: 'account-' + index, label: t('card.account') + ' ' + index }]))
      }
      const removeAccount = (id) => persist(accounts.filter((entry) => entry.id !== id))
      const patchAccount = (id, patch) => persist(accounts.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('div', { style: styles.sectionTitle }, t('pool.title')),
        h('div', { style: styles.meta }, t('pool.subtitle')),
        h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '12px', cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            style: styles.checkbox,
            checked: poolEnabled,
            onChange: (event) => { void onSave('poolEnabled', event.target.checked) },
          }),
          t('pool.enable'),
          accounts.length < 2 ? h('span', { style: { opacity: 0.55 } }, '（' + t('pool.single') + '）') : null,
        ),
        accounts.map((entry) => {
          const active = entry.id === activeId
          const ready = entry.ready === true
          return h('div', { key: entry.id, style: active ? styles.poolRowActive : styles.poolRow },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '150px' } },
              h('div', { style: { fontSize: '13px', fontWeight: 600 } },
                entry.label ?? entry.id,
                active ? h('span', { style: { ...styles.tag, background: 'rgba(64,140,255,0.2)' } }, t('pool.active')) : null,
              ),
              h('div', { style: { fontSize: '11px', opacity: 0.65 } },
                (ready ? (entry.nickname ?? entry.userId ?? t('pool.ready')) : (entry.authError ?? t('pool.notReady'))),
              ),
              entry.points === undefined
                ? null
                : h('div', { style: { fontSize: '11px', opacity: 0.65 } },
                    t('card.available') + ' ' + formatNumber(entry.points.availableBalance)),
            ),
            h('div', { style: styles.field },
              h('div', { style: styles.fieldLabel }, t('pool.label')),
              h('input', {
                style: styles.input,
                defaultValue: entry.label ?? '',
                onBlur: (event) => { if (event.target.value !== (entry.label ?? '')) void patchAccount(entry.id, { label: event.target.value }) },
              }),
            ),
            h('div', { style: styles.field },
              h('div', { style: styles.fieldLabel }, t('pool.dir')),
              h('input', {
                style: styles.input,
                defaultValue: entry.profileDir ?? '',
                placeholder: t('pool.dirHint'),
                onBlur: (event) => { if (event.target.value !== (entry.profileDir ?? '')) void patchAccount(entry.id, { profileDir: event.target.value }) },
              }),
            ),
            h('div', { style: { display: 'flex', gap: '6px', alignItems: 'flex-end' } },
              active
                ? null
                : h('button', {
                    style: styles.buttonSmall,
                    onClick: () => { void onSave('activeAccountId', entry.id) },
                  }, t('pool.switch')),
              accounts.length <= 1
                ? null
                : h('button', { style: styles.buttonDanger, onClick: () => { void removeAccount(entry.id) } }, t('pool.remove')),
            ),
          )
        }),
        h('button', { style: styles.buttonSmall, onClick: addAccount }, t('pool.add')),
      )
    }
    function LoomyCard(props) {
      const { t } = props
      const { state, reload } = useUsage(30000)
      const [busy, setBusy] = react.useState(false)
      const [probing, setProbing] = react.useState(false)
      const [notice, setNotice] = react.useState(undefined)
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
      /** 所有写操作共用一条通道：成功静默重取，失败把原因显示在卡片上 */
      const onSave = (field, value) => {
        setNotice(undefined)
        return saveField(field, value)
          .then(() => { setNotice({ kind: 'ok', text: t('pool.saved') }); reload(false) })
          .catch((error) => { setNotice({ kind: 'error', text: t('pool.saveFailed') + ': ' + String(error?.message ?? error) }) })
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
        notice === undefined ? null : h('div', { style: notice.kind === 'ok' ? styles.ok : styles.error }, notice.text),
        h(AccountPool, { t, data, onSave }),
        h('div', { style: styles.sectionTitle }, t('card.models')),
        h('div', { style: styles.meta }, t('models.subtitle')),
        h(ModelTable, {
          t,
          models: data?.models,
          probe: data?.probe,
          enabledModelIds: data?.enabledModelIds,
          modelConfigs: data?.modelConfigs,
          onSave,
        }),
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
      const accounts = Array.isArray(state.data?.accounts) ? state.data.accounts : []
      const active = accounts.find((entry) => entry.active === true)
      const label = points === undefined ? '…' : formatNumber(points.availableBalance)
      const who = active?.nickname ?? active?.userId
      return h('button', {
        type: 'button',
        style: styles.pill,
        title: t('pill.title') + (points === undefined ? '' : ': ' + formatNumber(points.balance) + ' / ' + formatNumber(points.dailyBalance)) + (who === undefined ? '' : ' · ' + who),
        onClick: () => { reload(false) },
      }, t('pill.label') + ' ' + label + (accounts.length > 1 ? ' · ' + accounts.length : ''))
    }

    /** 模型选择器里的徽章：keyed slot，只负责本 provider 的行 */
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