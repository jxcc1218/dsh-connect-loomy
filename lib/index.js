/**
 * dsh-connect-loomy — 把本机登录的讯飞 Loomy 模型接入 DeepSeek Harness。
 *
 * 设计要点：
 *   - 登录态自动获取：优先解 Loomy 2.x 的 Chromium v10 加密 session.enc
 *     （key 从 Local State 的 os_crypt.encrypted_key 经 DPAPI 解出），
 *     失败再回落 auth-session.json（1.x 明文）。解出的 session 带 baseUrl 与 expiresAt。
 *   - 上游是标准 OpenAI 兼容网关，chat 端点直接吃 Authorization: Bearer。
 *   - 模型目录从 /api/v1/models 拉取，只保留 output_modalities 含 text 的对话模型
 *     （图片/视频模型走 /chat/completions 会 404，不能进选择器）。
 *   - 倍率（display_multiplier）只在桌面端缓存 models.json 里，按 id 合并用于展示。
 *   - 429 缓解：给 profile 传自定义 retryPolicy（更长的指数退避、更多次数）。
 *   - 宿主侧暴露 /plugins/dsh-connect-loomy/usage 与 /refresh，供设置卡片与积分胶囊读取。
 *
 * 所有宿主包都是 bare import（由 DSH 运行时注入），本插件不打包依赖。
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import z from '@deepseek-ai/schemastery'
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveRetryPolicy, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-connect-loomy'
export const inject = ['llm']

const PROVIDER = 'loomy'
const DISPLAY = 'Loomy · 讯飞'
const IDENTITY = 'loomy'
const DEFAULT_BASE_URL = 'https://loomyad.xunfei.cn/api/v1'
const NS = 'dsh-connect-loomy'
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const DEFAULT_CONTEXT = 262144
const DEFAULT_MAX_TOKENS = 32000
const REFRESH_MS = 5 * 60 * 1000
const POINTS_MS = 60 * 1000
const PROBE_MS = 3 * 60 * 1000
const USAGE_PATH = '/plugins/dsh-connect-loomy/usage'
const REFRESH_PATH = '/plugins/dsh-connect-loomy/refresh'
const DIAG_PATH = '/plugins/dsh-connect-loomy/diag'
const PROBE_PATH = '/plugins/dsh-connect-loomy/probe'
const PROBE_TIMEOUT_MS = 25000
const PROBE_GAP_MS = 400

const REQUEST_IMAGE_BUDGETS = {
  maxRequestImages: 1e6,
  imageOffloadCountQuantum: 1e6,
  maxRequestImageBytes: 20971520,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
  maxImageBytes: 1048576,
  requestImageBudgetCount: 14,
}

const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** 静态兜底：上游拉不到目录时至少能对话 */
const FALLBACK_MODELS = [
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214 · x2', contextLength: 1000000, maxOutput: 393216, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: true, isDefault: true, multiplier: 2 },
  { id: 'spark-x2.6', name: 'Spark X2.6 · x1', contextLength: 1048576, maxOutput: 131072, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: false, isSmall: true, multiplier: 1 },
  { id: 'Hy4-Flash', name: 'Hy4 Flash · x0.5', contextLength: 1000000, maxOutput: 64000, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: true, multiplier: 0.5 },
  { id: 'GLM-5.3-Flash', name: 'GLM 5.3 Flash · x0.8', contextLength: 1048576, maxOutput: 131072, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: true, multiplier: 0.8 },
  { id: 'qwen3.8-flash', name: 'Qwen 3.8 Flash · x1', contextLength: 1000000, maxOutput: 131072, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: true, multiplier: 1 },
  { id: 'auto', name: '自动 · 均衡 · x1', contextLength: DEFAULT_CONTEXT, maxOutput: DEFAULT_MAX_TOKENS, efforts: [], vision: false, multiplier: 1 },
]

function settingsNamespaceOf(ctx) {
  const id = ctx?.fiber?.entry?.options?.id
  return typeof id === 'string' && id !== '' ? id : NS
}

/* ------------------------------------------------------------------ */
/* 登录态：session.enc（v10 AES-GCM + DPAPI）→ auth-session.json 回落    */
/* ------------------------------------------------------------------ */

const keyCache = { key: undefined, at: 0 }

function execPwsh(script, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`pwsh 调用失败: ${String(stderr || error.message).slice(0, 300)}`))
        return
      }
      resolve(String(stdout || '').trim())
    })
  })
}

/** 从 Chromium Local State 解出 32 字节 AES key（DPAPI 包裹），带 1 小时内存缓存 */
async function chromiumKey(profileDir) {
  if (keyCache.key !== undefined && Date.now() - keyCache.at < 3600e3) return keyCache.key
  const raw = await fs.readFile(path.join(profileDir, 'Local State'), 'utf8')
  const encryptedKey = JSON.parse(raw)?.os_crypt?.encrypted_key
  if (typeof encryptedKey !== 'string' || encryptedKey === '') throw new Error('Local State 缺少 os_crypt.encrypted_key')
  const blob = Buffer.from(encryptedKey, 'base64')
  if (blob.subarray(0, 5).toString('latin1') !== 'DPAPI') throw new Error('os_crypt.encrypted_key 不是 DPAPI 包裹格式')
  const b64 = blob.subarray(5).toString('base64')
  const script = [
    'Add-Type -AssemblyName System.Security',
    `$b=[Convert]::FromBase64String('${b64}')`,
    "$k=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')",
    '[Convert]::ToBase64String($k)',
  ].join('; ')
  const out = await execPwsh(script)
  const key = Buffer.from(out, 'base64')
  if (key.length !== 32) throw new Error(`DPAPI 解出的 key 长度异常: ${key.length}`)
  keyCache.key = key
  keyCache.at = Date.now()
  return key
}

/** 解 Chromium v10 密文：3 字节前缀 + 12 字节 nonce + 密文 + 16 字节 tag */
function decryptV10(buf, key) {
  if (buf.subarray(0, 3).toString('latin1') !== 'v10') throw new Error('session.enc 不是 v10 格式')
  const nonce = buf.subarray(3, 15)
  const tag = buf.subarray(buf.length - 16)
  const data = buf.subarray(15, buf.length - 16)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

/** 候选 Loomy 用户目录（home 下的 .loomy 是 2.x 的真实位置） */
function candidateProfileDirs(config) {
  const dirs = []
  if (typeof config?.profileDir === 'string' && config.profileDir !== '') dirs.push(config.profileDir)
  try { dirs.push(path.join(os.homedir(), '.loomy')) } catch { /* 忽略 */ }
  if (typeof process.env.LOCALAPPDATA === 'string') dirs.push(path.join(process.env.LOCALAPPDATA, 'Loomy'))
  return dirs
}

/** 从 session.enc 读权威登录态：{ session, baseUrl, expiresAt, userId, source } */
async function readSessionEnc(config) {
  let lastError
  for (const dir of candidateProfileDirs(config)) {
    try {
      const key = await chromiumKey(dir)
      const cipher = await fs.readFile(path.join(dir, 'Cache', 'official-models', 'session.enc'))
      const parsed = JSON.parse(decryptV10(cipher, key))
      const value = parsed?.value ?? {}
      const session = value.session
      if (typeof session !== 'string' || session === '') throw new Error('session.enc 缺少 session 字段')
      return {
        session,
        baseUrl: typeof value.baseUrl === 'string' && value.baseUrl !== '' ? value.baseUrl : DEFAULT_BASE_URL,
        expiresAt: Number(value.expiresAt) || undefined,
        userId: typeof value.userId === 'string' ? value.userId : parsed?.account?.userId,
        source: 'session.enc',
        profileDir: dir,
      }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('找不到 Loomy session.enc')
}

/** 明文 auth-session.json（1.x / 2.x 副产物） */
async function readSessionJson(config) {
  const candidates = []
  if (typeof config?.authFile === 'string' && config.authFile !== '') candidates.push(config.authFile)
  const publicRoot = path.join(process.env.PUBLIC || process.env.PUBLIC_DIR || path.join(path.dirname(os.homedir()), 'Public'), 'Loomy')
  try {
    for (const entry of await fs.readdir(publicRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(publicRoot, entry.name, 'userData', 'auth-session.json'))
    }
  } catch { /* 目录不存在 */ }
  for (const file of candidates) {
    try {
      const json = JSON.parse(await fs.readFile(file, 'utf8'))
      const session = json?.session
      if (typeof session === 'string' && session !== '') {
        return { session, baseUrl: DEFAULT_BASE_URL, source: 'auth-session.json', authFile: file }
      }
    } catch { /* 换下一个 */ }
  }
  throw new Error('找不到 Loomy 登录态（session.enc 与 auth-session.json 均不可用）')
}

async function readAuth(config) {
  try {
    return await readSessionEnc(config)
  } catch (error) {
    const fallback = await readSessionJson(config)
    return { ...fallback, note: String(error?.message ?? error).slice(0, 200) }
  }
}

/** 账号档案：昵称 / 掩码手机号（纯展示） */
async function readProfile(config) {
  for (const dir of candidateProfileDirs(config)) {
    try {
      const json = JSON.parse(await fs.readFile(path.join(dir, 'Cache', 'auth', 'profile.json'), 'utf8'))
      return {
        userId: json?.account?.userId,
        nickname: json?.profile?.nickname,
        maskedPhone: json?.identity?.maskedPhone,
      }
    } catch { /* 继续 */ }
  }
  return {}
}

/** 桌面端模型目录缓存：只有它带 display_multiplier / token_pricing */
async function readDesktopCatalog(config) {
  for (const dir of candidateProfileDirs(config)) {
    try {
      const json = JSON.parse(await fs.readFile(path.join(dir, 'Cache', 'official-models', 'models.json'), 'utf8'))
      const rows = Array.isArray(json?.value) ? json.value : []
      const map = new Map()
      for (const row of rows) {
        if (typeof row?.id === 'string') map.set(row.id, row)
      }
      if (map.size > 0) return { map, checkedAt: Number(json?.checkedAt) || undefined }
    } catch { /* 继续 */ }
  }
  return { map: new Map() }
}

/* ------------------------------------------------------------------ */
/* 上游目录与积分                                                      */
/* ------------------------------------------------------------------ */

function fromUpstreamModel(m, extras) {
  const caps = m?.capabilities ?? {}
  const input = Array.isArray(caps.input_modalities) ? caps.input_modalities : []
  const output = Array.isArray(caps.output_modalities) ? caps.output_modalities : ['text']
  const efforts = Array.isArray(m?.reasoning_efforts) ? m.reasoning_efforts : []
  const baseName = String(m?.name ?? m?.id ?? '')
  const multiplier = extras?.multiplier
  const suffix = typeof multiplier === 'number' ? ` · x${multiplier}` : ''
  return {
    id: String(m.id),
    baseName,
    name: `${baseName}${suffix}`,
    contextLength: Number(m?.context_length) || DEFAULT_CONTEXT,
    maxOutput: Number(m?.max_output_tokens) || DEFAULT_MAX_TOKENS,
    efforts,
    vision: input.includes('image'),
    isDefault: m?.is_default_model === true,
    isSmall: m?.is_default_small_model === true,
    multiplier,
    chat: output.includes('text'),
  }
}

async function fetchCatalog(auth, config, signal) {
  const resp = await fetch(`${auth.baseUrl || DEFAULT_BASE_URL}/models`, {
    headers: { token: auth.session, accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  if (!resp.ok) throw new Error(`模型目录请求失败: HTTP ${resp.status}`)
  const json = await resp.json()
  if (json?.code && json.code !== '000000' && json.code !== 0) throw new Error(`模型目录返回错误: ${json.code} ${json.desc ?? ''}`)
  const rows = Array.isArray(json?.data) ? json.data : []
  if (rows.length === 0) throw new Error('模型目录为空')
  const desktop = await readDesktopCatalog(config)
  return rows.map((row) => {
    const cached = desktop.map.get(row.id)
    return fromUpstreamModel(row, { multiplier: Number(cached?.display_multiplier) })
  })
}

/* 单模型连通性探测：429 说明该模型上游饱和，与本地并发无关。 */
async function probeModel(auth, modelId) {
  const started = Date.now()
  try {
    const resp = await fetch(`${auth.baseUrl || DEFAULT_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.session}`,
        'Content-Type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    const latencyMs = Date.now() - started
    if (resp.ok) return { model: modelId, status: 'ok', latencyMs, at: Date.now() }
    let message = `HTTP ${resp.status}`
    try {
      const body = await resp.json()
      const text = body?.error?.message ?? body?.message
      if (typeof text === 'string' && text !== '') message = text
    } catch { /* 保留状态码文案 */ }
    return {
      model: modelId,
      status: resp.status === 429 ? 'busy' : 'error',
      httpStatus: resp.status,
      latencyMs,
      message: message.slice(0, 160),
      at: Date.now(),
    }
  } catch (error) {
    return {
      model: modelId,
      status: 'error',
      latencyMs: Date.now() - started,
      message: String(error?.message ?? error).slice(0, 160),
      at: Date.now(),
    }
  }
}

async function fetchPoints(auth) {
  const resp = await fetch(`${auth.baseUrl || DEFAULT_BASE_URL}/points/balance`, {
    headers: { token: auth.session, accept: 'application/json' },
  })
  if (!resp.ok) throw new Error(`积分接口 HTTP ${resp.status}`)
  const json = await resp.json()
  if (json?.code && json.code !== '000000' && json.code !== 0) throw new Error(`积分接口 ${json.code}`)
  const data = json?.data ?? {}
  return {
    balance: Number(data.balance) || 0,
    dailyBalance: Number(data.dailyBalance) || 0,
    availableBalance: Number(data.availableBalance) || 0,
    checkedAt: Date.now(),
  }
}

/* ------------------------------------------------------------------ */
/* pi-ai 映射                                                          */
/* ------------------------------------------------------------------ */

function thinkingLevelMap(efforts) {
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const set = new Set(efforts)
  const map = {}
  let any = false
  for (const level of LEVELS) {
    if (set.has(level)) { map[level] = level; any = true } else { map[level] = null }
  }
  if (set.has('none')) { map.off = 'off'; any = true } else { map.off = null }
  return any ? map : undefined
}

function toPiModel(info, baseUrl) {
  const tlm = thinkingLevelMap(info.efforts)
  return {
    id: info.id,
    name: info.name,
    api: 'openai-completions',
    provider: IDENTITY,
    baseUrl,
    input: info.vision ? ['text', 'image'] : ['text'],
    cost: NO_COST,
    contextWindow: info.contextLength,
    maxTokens: info.maxOutput,
    reasoning: tlm !== undefined,
    ...(tlm === undefined ? {} : { thinkingLevelMap: tlm }),
    compat: { supportsReasoningEffort: tlm !== undefined },
  }
}

function toDiscovered(info) {
  return {
    id: info.id,
    name: info.name,
    contextWindow: info.contextLength,
    maxTokens: info.maxOutput,
    inputModalities: info.vision ? ['text', 'image'] : ['text'],
  }
}

const INERT_AUTH = {
  credentials: {
    async read() { return undefined },
    async list() { return [] },
    async modify() { throw new Error('Loomy 凭据只读') },
    async delete() {},
  },
  authContext: {
    async env() { return undefined },
    async fileExists() { return false },
  },
}

export const Config = z.object({
  profileDir: z.string().description('Loomy 用户目录（默认 ~/.loomy）'),
  authFile: z.string().description('auth-session.json 路径（session.enc 不可用时的回落）'),
  refreshIntervalMs: z.number().description('模型目录刷新间隔（毫秒）'),
  maxRetries: z.number().description('429 等可重试错误的最大重试次数'),
  initialDelayMs: z.number().description('重试首次退避毫秒'),
  maxDelayMs: z.number().description('重试退避上限毫秒'),
})

/* ------------------------------------------------------------------ */
/* 宿主 apply                                                          */
/* ------------------------------------------------------------------ */

export function apply(ctx, config) {
  const state = {
    catalog: FALLBACK_MODELS.slice(),
    catalogAt: undefined,
    catalogSource: 'fallback',
    catalogError: undefined,
    auth: undefined,
    authAt: 0,
    account: {},
    points: undefined,
    pointsAt: 0,
    pointsError: undefined,
    probe: { at: 0, results: [], running: false },
    profiles: undefined,
    provider: undefined,
  }

  const baseUrl = () => state.auth?.baseUrl || DEFAULT_BASE_URL

  /** 重建 provider 与 profiles：Map 换新对象，PiAiAdapter 才会重建 snapshot 看到新目录 */
  const rebuild = () => {
    const chatModels = state.catalog.filter((m) => m.chat !== false)
    const piModels = chatModels.map((m) => toPiModel(m, baseUrl()))
    const provider = createProvider({
      id: PROVIDER,
      name: DISPLAY,
      auth: {
        apiKey: {
          name: 'Loomy 登录态 session',
          async resolve({ credential }) {
            const key = credential?.key
            return key === undefined || key.length === 0 ? undefined : { auth: { apiKey: key }, source: 'Loomy' }
          },
        },
      },
      models: piModels,
      api: openAICompletionsApi(),
    })
    const profile = {
      provider: PROVIDER,
      displayName: DISPLAY,
      streamIdleTimeoutMs: 300000,
      retryPolicy: resolveRetryPolicy({
        mode: 'normal',
        maxRetries: Number(config?.maxRetries) || 8,
        backoff: {
          initialDelayMs: Number(config?.initialDelayMs) || 2000,
          maxDelayMs: Number(config?.maxDelayMs) || 30000,
          jitterRatio: 0.3,
        },
      }, 'dsh-connect-loomy.retryPolicy'),
      configuredMaxTokens: new Map(),
      modelErrors: new Map(),
      reasoning: 'high',
      ...REQUEST_IMAGE_BUDGETS,
      piProvider: provider,
    }
    state.provider = provider
    state.profiles = new Map([[PROVIDER, profile]])
  }

  const getAuth = async (force = false) => {
    const fresh = state.auth !== undefined && !force
    if (fresh && Date.now() - state.authAt < 10 * 60 * 1000) {
      const expiresAt = state.auth.expiresAt
      if (expiresAt === undefined || Date.now() < expiresAt - 60000) return state.auth
    }
    state.auth = await readAuth(config)
    state.authAt = Date.now()
    const profile = await readProfile(config)
    state.account = { ...profile, userId: state.auth.userId ?? profile.userId }
    return state.auth
  }

  const refreshCatalog = async () => {
    try {
      const auth = await getAuth()
      const next = await fetchCatalog(auth, config)
      const chat = next.filter((m) => m.chat)
      if (chat.length === 0) throw new Error('目录里没有可对话模型')
      const changed = chat.map((m) => m.id).join(',') !== state.catalog.map((m) => m.id).join(',')
      state.catalog = next
      state.catalogAt = Date.now()
      state.catalogSource = 'live'
      state.catalogError = undefined
      if (changed || state.profiles === undefined) rebuild()
    } catch (error) {
      state.catalogError = String(error?.message ?? error).slice(0, 300)
      if (state.profiles === undefined) rebuild()
    }
  }

  const refreshPoints = async (force = false) => {
    if (!force && state.points !== undefined && Date.now() - state.pointsAt < POINTS_MS) return state.points
    try {
      state.points = await fetchPoints(await getAuth())
      state.pointsAt = Date.now()
      state.pointsError = undefined
    } catch (error) {
      state.pointsError = String(error?.message ?? error).slice(0, 300)
    }
    return state.points
  }

  /** 逐个串行探测对话模型，记录 200/429；429 是按模型的上游容量，不是本地限流。 */
  const runProbe = async (force = false) => {
    const fresh = state.probe.at !== 0 && Date.now() - state.probe.at < PROBE_MS
    if (!force && fresh) return state.probe
    if (state.probe.running) return state.probe
    state.probe.running = true
    const results = []
    try {
      const auth = await getAuth()
      for (const model of state.catalog.filter((m) => m.chat !== false)) {
        results.push(await probeModel(auth, model.id))
        await new Promise((resolve) => setTimeout(resolve, PROBE_GAP_MS))
      }
      state.probe = { at: Date.now(), results, running: false }
    } catch (error) {
      state.probe = { at: Date.now(), results, running: false, error: String(error?.message ?? error).slice(0, 200) }
    }
    return state.probe
  }

  const adapter = new PiAiAdapter({
    profiles: () => state.profiles,
    auth: INERT_AUTH,
    resolveApiKey: async () => (await getAuth()).session,
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, (hostPath) => ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
  })

  rebuild()

  const settingsNs = settingsNamespaceOf(ctx)
  const releaseAdapter = ctx.llm.registerAdapter([PROVIDER], adapter)
  const releaseDirectory = ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: DISPLAY, settingsNs, settingsPath: [], declared: false },
  ])
  ctx.llm.registerModelDiscovery(settingsNs, async (request) => {
    if (request?.provider && request.provider !== PROVIDER) return []
    return state.catalog.filter((m) => m.chat).map(toDiscovered)
  })

  /* ---------------- 宿主 HTTP 路由（设置卡片 / 积分胶囊） ---------------- */

  const json = (res, status, body) => {
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
    })
    res.end(payload)
  }

  const usagePayload = async () => {
    await refreshPoints()
    return {
      ok: state.catalogError === undefined,
      provider: PROVIDER,
      displayName: DISPLAY,
      baseUrl: baseUrl(),
      account: state.account ?? {},
      auth: state.auth === undefined ? undefined : {
        source: state.auth.source,
        expiresAt: state.auth.expiresAt,
        note: state.auth.note,
      },
      points: state.points,
      pointsError: state.pointsError,
      catalog: { checkedAt: state.catalogAt, source: state.catalogSource, error: state.catalogError },
      models: state.catalog.map((m) => ({
        id: m.id,
        name: m.name,
        baseName: m.baseName,
        multiplier: m.multiplier,
        contextLength: m.contextLength,
        maxOutput: m.maxOutput,
        vision: m.vision === true,
        reasoning: Array.isArray(m.efforts) && m.efforts.length > 0,
        chat: m.chat !== false,
        isDefault: m.isDefault === true,
        probe: state.probe.results.find((r) => r.model === m.id)?.status,
      })),
      probe: { at: state.probe.at === 0 ? undefined : state.probe.at, running: state.probe.running === true, results: state.probe.results },
      client: (() => {
        const cm = ctx.get('clientModules')
        if (cm === undefined || typeof cm.graph !== 'function') return { available: false }
        try {
          const graph = cm.graph()
          const row = (graph?.entries ?? []).find((entry) => entry.id === 'dsh-connect-loomy')
          return { available: true, registered: row !== undefined, rev: row?.rev, url: row?.url }
        } catch (error) { return { available: true, registered: false, error: String(error?.message ?? error).slice(0, 200) } }
      })(),
      retry: {
        maxRetries: Number(config?.maxRetries) || 8,
        initialDelayMs: Number(config?.initialDelayMs) || 2000,
        maxDelayMs: Number(config?.maxDelayMs) || 30000,
      },
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx?.webServer ?? ctx.webServer
    if (server === undefined) {
      ctx.logger?.warn?.('[dsh-connect-loomy] webServer 服务不可用，跳过 HTTP 路由')
      return
    }
    const disposers = []
    const route = (entry) => {
      try { disposers.push(webCtx.effect(() => server.register(entry))) } catch (error) {
        ctx.logger?.warn?.(`[dsh-connect-loomy] 路由 ${entry.path} 注册失败: ${String(error?.message ?? error)}`)
      }
    }
    route({
      kind: 'exact',
      path: USAGE_PATH,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' })
        try { json(res, 200, await usagePayload()) } catch (error) { json(res, 500, { error: String(error?.message ?? error).slice(0, 300) }) }
      },
    })
    route({
      kind: 'exact',
      path: REFRESH_PATH,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        try {
          await getAuth(true)
          await refreshCatalog()
          await refreshPoints(true)
          json(res, 200, await usagePayload())
        } catch (error) {
          json(res, 500, { error: String(error?.message ?? error).slice(0, 300) })
        }
      },
    })
    route({
      kind: 'exact',
      path: PROBE_PATH,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        try {
          const result = await runProbe(req.method === 'POST')
          json(res, 200, { at: result.at, running: result.running, error: result.error, results: result.results })
        } catch (error) { json(res, 500, { error: String(error?.message ?? error).slice(0, 300) }) }
      },
    })
    route({
      kind: 'exact',
      path: DIAG_PATH,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' })
        const cm = ctx.get('clientModules')
        const out = { hasService: cm !== undefined }
        const query = String(req.url ?? '').split('?')[1] ?? ''
        const wantRebuild = query.includes('rebuild=1')
        if (wantRebuild && typeof cm?.rebuilt === 'function') {
          try { out.rebuilt = cm.rebuilt('dsh-connect-loomy') } catch (error) { out.rebuiltError = String(error?.message ?? error).slice(0, 200) }
        }
        try {
          const graph = cm?.graph?.()
          const entries = graph?.entries ?? []
          out.entryIds = entries.map((e) => e.id)
          const mine = entries.find((e) => e.id === 'dsh-connect-loomy')
          out.mine = mine === undefined ? null : { rev: mine.rev, url: mine.url, inject: mine.inject, immediately: mine.immediately === true }
          out.clientPath = cm?.clientPath?.('dsh-connect-loomy')
          if (mine !== undefined) {
            const url = mine.url.startsWith('/') ? mine.url : '/' + mine.url
            const responses = cm.responses
            out.bundle = { url, responsesKnown: responses !== undefined && typeof responses.has === 'function' }
            if (out.bundle.responsesKnown) {
              out.bundle.responsesSize = responses.size
              out.bundle.hit = responses.has(url)
              const hit = responses.get(url)
              out.bundle.hitKeys = hit === undefined ? null : Object.keys(hit)
              out.bundle.hitCtor = hit === undefined ? null : (hit.constructor?.name ?? null)
              const body = hit?.body
              out.bundle.bodyType = typeof body
            }
          }
        } catch (error) { out.error = String(error?.message ?? error).slice(0, 300) }
        json(res, 200, out)
      },
    })
    ctx.logger?.info?.('[dsh-connect-loomy] HTTP 路由已注册: ' + USAGE_PATH + ', ' + REFRESH_PATH + ', ' + PROBE_PATH)
    webCtx.effect(() => () => { for (const dispose of disposers) { try { dispose() } catch { /* 忽略 */ } } })
  })

  /* ---------------- 后台轮询 ---------------- */

  let stopped = false
  const timers = []
  const loop = (fn, ms) => {
    const timer = setInterval(() => { if (!stopped) void fn() }, ms)
    if (timer.unref) timer.unref()
    timers.push(timer)
  }
  void refreshCatalog()
  void refreshPoints(true)
  loop(refreshCatalog, Number(config?.refreshIntervalMs) || REFRESH_MS)
  loop(() => refreshPoints(true), POINTS_MS)

  const dispose = () => {
    stopped = true
    for (const timer of timers) clearInterval(timer)
    try { releaseAdapter?.() } catch { /* 忽略 */ }
    try { releaseDirectory?.() } catch { /* 忽略 */ }
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
  else if (typeof ctx.on === 'function') ctx.on('dispose', dispose)

  ctx.logger?.info?.(`[dsh-connect-loomy] provider ${PROVIDER} 已注册（${state.catalog.filter((m) => m.chat !== false).length} 个对话模型）`)
}
