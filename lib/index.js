/**
 * dsh-connect-loomy — 把本机登录的讯飞 Loomy 模型接入 DeepSeek Harness。
 *
 * 设计要点：
 *   - 登录态自动获取：优先解 Loomy 2.x 的 Chromium v10 加密 session.enc
 *     （key 从 Local State 的 os_crypt.encrypted_key 经 DPAPI 解出），
 *     失败再回落 auth-session.json（1.x 明文）。解出的 session 带 baseUrl 与 expiresAt。
 *   - 多账号池：config.accounts 声明多个账号，每个账号可有自己的 profileDir/authFile；
 *     出问题（429/5xx/超时/网络）时自动切到下一个账号重试。
 *   - 模型勾选：config.enabledModelIds 控制会话页供应商模型显示，留空=全部启用。
 *   - 模型配置：config.modelConfigs 按模型覆盖上下文窗口、最大输出、思考强度。
 *   - 上游是标准 OpenAI 兼容网关，chat 端点直接吃 Authorization: Bearer。
 *   - 模型目录从 /api/v1/models 拉取，只保留 output_modalities 含 text 的对话模型。
 *   - 倍率（display_multiplier）只在桌面端缓存 models.json 里，按 id 合并用于展示。
 *   - 429 缓解：给 profile 传自定义 retryPolicy（更长的指数退避、更多次数）。
 *   - 宿主侧暴露 /usage、/refresh、/probe、/save、/diag，供设置卡片与积分胶囊读取。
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
import { resolveRetryPolicy, resolveImageAttachmentAccess, ReasoningEffortId } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-connect-loomy'
export const inject = ['llm', 'settings']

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
const SAVE_PATH = '/plugins/dsh-connect-loomy/save'
const PROBE_TIMEOUT_MS = 25000
const PROBE_GAP_MS = 400
const FAILOVER_GAP_MS = 300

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
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214 · x2', contextLength: 1000000, maxOutput: 393216, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: true, multiplier: 2, isDefault: true },
  { id: 'spark-x2.6', name: 'Spark X2.6 · x1', contextLength: 1048576, maxOutput: 131072, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], vision: false, multiplier: 1, isSmall: true },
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
    `$k=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')`,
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

/** 候选 Loomy 用户目录（账号自带的 profileDir 优先，其次 home 下的 .loomy） */
/** 候选目录：账号显式指定 profileDir 时只用它（多账号必须隔离），否则探测默认位置。 */
function candidateProfileDirs(account) {
  const explicit = typeof account?.profileDir === 'string' ? account.profileDir.trim() : ''
  if (explicit !== '') return [explicit]
  const dirs = []
  try { dirs.push(path.join(os.homedir(), '.loomy')) } catch { /* 忽略 */ }
  if (typeof process.env.LOCALAPPDATA === 'string') dirs.push(path.join(process.env.LOCALAPPDATA, 'Loomy'))
  return dirs
}

/** 从 session.enc 读权威登录态：{ session, baseUrl, expiresAt, userId, source } */
async function readSessionEnc(account) {
  let lastError
  for (const dir of candidateProfileDirs(account)) {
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
async function readSessionJson(account) {
  const candidates = []
  const explicitAuth = typeof account?.authFile === 'string' ? account.authFile.trim() : ''
  if (explicitAuth !== '') candidates.push(explicitAuth)
  const explicitDir = typeof account?.profileDir === 'string' ? account.profileDir.trim() : ''
  if (explicitDir !== '') {
    candidates.push(path.join(explicitDir, 'auth-session.json'))
    candidates.push(path.join(explicitDir, 'userData', 'auth-session.json'))
  }
  // 只有未显式指定目录的默认账号才扫描 Public\Loomy（多账号必须隔离）
  if (explicitDir === '' && explicitAuth === '') {
    const publicRoot = path.join(process.env.PUBLIC || process.env.PUBLIC_DIR || path.join(path.dirname(os.homedir()), 'Public'), 'Loomy')
    try {
      for (const entry of await fs.readdir(publicRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) candidates.push(path.join(publicRoot, entry.name, 'userData', 'auth-session.json'))
      }
    } catch { /* 目录不存在 */ }
  }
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

async function readAuth(account) {
  try {
    return await readSessionEnc(account)
  } catch (error) {
    const fallback = await readSessionJson(account)
    return { ...fallback, note: String(error?.message ?? error).slice(0, 200) }
  }
}

/** 账号档案：昵称 / 掩码手机号（纯展示） */
async function readProfile(account) {
  for (const dir of candidateProfileDirs(account)) {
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
async function readDesktopCatalog(account) {
  for (const dir of candidateProfileDirs(account)) {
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

async function fetchCatalog(auth, account, signal) {
  const resp = await fetch(`${auth.baseUrl || DEFAULT_BASE_URL}/models`, {
    headers: { token: auth.session, accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  })
  if (!resp.ok) throw new Error(`模型目录请求失败: HTTP ${resp.status}`)
  const json = await resp.json()
  if (json?.code && json.code !== '000000' && json.code !== 0) throw new Error(`模型目录返回错误: ${json.code} ${json.desc ?? ''}`)
  const rows = Array.isArray(json?.data) ? json.data : []
  if (rows.length === 0) throw new Error('模型目录为空')
  const desktop = await readDesktopCatalog(account)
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

/** 把单模型配置覆盖进 pi-ai 模型描述（上下文/输出）。 */
function toPiModel(info, baseUrl, cfg) {
  const tlm = thinkingLevelMap(info.efforts)
  return {
    id: info.id,
    name: info.name,
    api: 'openai-completions',
    provider: IDENTITY,
    baseUrl,
    input: info.vision ? ['text', 'image'] : ['text'],
    cost: NO_COST,
    contextWindow: cfg?.contextWindow ?? info.contextLength,
    maxTokens: cfg?.maxTokens ?? info.maxOutput,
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

/* ------------------------------------------------------------------ */
/* 配置 schema                                                         */
/* ------------------------------------------------------------------ */

/** 单个模型的可编辑配置。 */
const ModelConfig = z.object({
  id: z.string().required(),
  contextWindow: z.number().step(1).min(1),
  maxTokens: z.number().step(1).min(1),
  reasoningEffort: z.string(),
})

/** 账号池成员。 */
const AccountEntry = z.object({
  id: z.string().required(),
  label: z.string(),
  profileDir: z.string(),
  authFile: z.string(),
})

export const Config = z.object({
  profileDir: z.string().description('Loomy 用户目录（默认 ~/.loomy）'),
  authFile: z.string().description('auth-session.json 路径（session.enc 不可用时的回落）'),
  refreshIntervalMs: z.number().description('模型目录刷新间隔（毫秒）'),
  maxRetries: z.number().description('429 等可重试错误的最大重试次数'),
  initialDelayMs: z.number().description('重试首次退避毫秒'),
  maxDelayMs: z.number().description('重试退避上限毫秒'),
  poolEnabled: z.boolean().default(false).description('启用账号池：请求失败时自动切换到下一个账号').volatile(),
  accounts: z.array(AccountEntry).default([]).description('账号池成员，每个账号可有独立 profileDir/authFile').volatile(),
  enabledModelIds: z.array(z.string()).default([]).description('勾选启用的模型 id；留空表示全部启用').volatile(),
  modelConfigs: z.array(ModelConfig).default([]).description('按模型覆盖上下文窗口、最大输出、思考强度').volatile(),
  activeAccountId: z.string().default('').description('当前使用的账号 id（账号池切换用）').volatile(),
})

/* ------------------------------------------------------------------ */
/* 切号判定：这些错误值得换账号重试                                    */
/* ------------------------------------------------------------------ */

/**
 * 是否值得换账号重试。
 *
 * 判定采用「排除法」而不是「包含法」：请求还没吐出任何内容就失败，几乎都是账号级问题
 * （登录态失效、积分不足、该账号被限流、上游 5xx、网络不通），换一个账号很可能就好了。
 * 只有那些**换账号也不会变**的错误才不重试——用户主动取消、模型不支持该内容类型、
 * 不支持的选项或思考档位，这些重试只会浪费时间和积分。
 */
const NON_FAILOVER_CODES = new Set(['ABORTED', 'UNSUPPORTED_CONTENT', 'UNSUPPORTED_OPTION', 'UNSUPPORTED_REASONING_EFFORT', 'CONTEXT_WINDOW_EXCEEDED'])
function isFailoverWorthy(error) {
  const code = error?.code
  if (typeof code === 'string' && NON_FAILOVER_CODES.has(code)) return false
  const msg = String(error?.message ?? error ?? '')
  if (/aborted by caller|user aborted/i.test(msg)) return false
  if (/does not support (?:image input|reasoning effort)/i.test(msg)) return false
  return true
}
/* ------------------------------------------------------------------ */
/* 宿主 apply                                                          */
/* ------------------------------------------------------------------ */

export function apply(ctx, config) {
  let liveConfig = config

  const state = {
    catalog: FALLBACK_MODELS.slice(),
    catalogAt: undefined,
    catalogSource: 'fallback',
    catalogError: undefined,
    accounts: [],
    activeIndex: 0,
    account: {},
    auth: undefined,
    authAt: 0,
    points: undefined,
    pointsAt: 0,
    pointsError: undefined,
    probe: { at: 0, results: [], running: false },
    profiles: undefined,
    provider: undefined,
    modelConfigMap: new Map(),
  }

  const baseUrl = () => state.auth?.baseUrl || DEFAULT_BASE_URL

  /** 初始化账号池：config.accounts 为空时用顶层 profileDir/authFile 造一个默认账号。 */
  const initAccounts = () => {
    const list = Array.isArray(liveConfig?.accounts) ? liveConfig.accounts : []
    if (list.length === 0) {
      const keptDefault = state.accounts.find((a) => a.id === 'default')
      const profileDir = liveConfig?.profileDir
      const authFile = liveConfig?.authFile
      state.accounts = [keptDefault !== undefined && keptDefault.profileDir === profileDir && keptDefault.authFile === authFile
        ? keptDefault
        : { id: 'default', label: '默认账号', profileDir, authFile, auth: undefined, authAt: 0, account: {}, points: undefined, pointsAt: 0, pointsError: undefined }]
    } else {
      /*
       * 同 id 的账号沿用旧对象，保留已读到的登录态与积分缓存——
       * 否则用户只要改一下模型勾选，账号就要重新解密一次 session.enc。
       */
      const previous = new Map(state.accounts.map((a) => [a.id, a]))
      state.accounts = list.map((entry, i) => {
        const id = String(entry?.id ?? `account-${i}`)
        const kept = previous.get(id)
        const profileDir = typeof entry?.profileDir === 'string' ? entry.profileDir : liveConfig?.profileDir
        const authFile = typeof entry?.authFile === 'string' ? entry.authFile : liveConfig?.authFile
        if (kept !== undefined && kept.profileDir === profileDir && kept.authFile === authFile) {
          kept.label = typeof entry?.label === 'string' ? entry.label : (entry?.id ?? `账号 ${i + 1}`)
          return kept
        }
        return {
          id,
          label: typeof entry?.label === 'string' ? entry.label : (entry?.id ?? `账号 ${i + 1}`),
          profileDir,
          authFile,
          auth: undefined,
          authAt: 0,
          account: {},
          points: undefined,
          pointsAt: 0,
          pointsError: undefined,
        }
      })
    }
    if (state.activeIndex >= state.accounts.length) state.activeIndex = 0
    const wanted = typeof liveConfig?.activeAccountId === 'string' ? liveConfig.activeAccountId : ''
    if (wanted !== '') {
      const idx = state.accounts.findIndex((a) => a.id === wanted)
      if (idx >= 0) state.activeIndex = idx
    }
  }

  /** 模型配置 Map：id → { contextWindow, maxTokens, reasoningEffort } */
  const rebuildModelConfigMap = () => {
    const map = new Map()
    const list = Array.isArray(liveConfig?.modelConfigs) ? liveConfig.modelConfigs : []
    for (const entry of list) {
      if (typeof entry?.id === 'string' && entry.id !== '') map.set(entry.id, entry)
    }
    state.modelConfigMap = map
  }

  /** 启用模型集合：null 表示全部启用。 */
  const enabledSet = () => {
    const ids = Array.isArray(liveConfig?.enabledModelIds) ? liveConfig.enabledModelIds : []
    if (ids.length === 0) return null
    return new Set(ids.filter((id) => typeof id === 'string'))
  }

  /** 重建 provider 与 profiles：Map 换新对象，PiAiAdapter 才会重建 snapshot 看到新目录 */
  const rebuild = () => {
    const enabled = enabledSet()
    const chatModels = state.catalog.filter((m) => m.chat !== false && (enabled === null || enabled.has(m.id)))
    const piModels = chatModels.map((m) => toPiModel(m, baseUrl(), state.modelConfigMap.get(m.id)))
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
    const configuredMaxTokens = new Map()
    for (const [id, cfg] of state.modelConfigMap) {
      if (typeof cfg.maxTokens === 'number') configuredMaxTokens.set(id, cfg.maxTokens)
    }
    const profile = {
      provider: PROVIDER,
      displayName: DISPLAY,
      streamIdleTimeoutMs: 300000,
      retryPolicy: resolveRetryPolicy({
        mode: 'normal',
        maxRetries: Number(liveConfig?.maxRetries) || 8,
        backoff: {
          initialDelayMs: Number(liveConfig?.initialDelayMs) || 2000,
          maxDelayMs: Number(liveConfig?.maxDelayMs) || 30000,
          jitterRatio: 0.3,
        },
      }, 'dsh-connect-loomy.retryPolicy'),
      configuredMaxTokens,
      modelErrors: new Map(),
      ...REQUEST_IMAGE_BUDGETS,
      piProvider: provider,
    }
    state.provider = provider
    state.profiles = new Map([[PROVIDER, profile]])
  }

  /** 读取当前活跃账号的登录态。 */
  const getAuth = async (force = false) => {
    const acc = state.accounts[state.activeIndex]
    if (!acc) throw new Error('账号池为空')
    const fresh = acc.auth !== undefined && !force
    if (fresh && Date.now() - acc.authAt < 10 * 60 * 1000) {
      const expiresAt = acc.auth.expiresAt
      if (expiresAt === undefined || Date.now() < expiresAt - 60000) return acc.auth
    }
    try {
      acc.auth = await readAuth(acc)
      acc.authError = undefined
    } catch (error) {
      acc.auth = undefined
      acc.authError = String(error?.message ?? error).slice(0, 300)
      throw error
    }
    acc.authAt = Date.now()
    const profile = await readProfile(acc)
    acc.account = { ...profile, userId: acc.auth.userId ?? profile.userId }
    state.auth = acc.auth
    state.account = acc.account
    return acc.auth
  }

  /**
   * 切换到指定账号并重建 provider。
   *
   * persist=true 时把选择写回配置——自动切号后要记住落到哪个账号，否则下一次
   * 重建又会回到那个坏账号上重试一遍。
   */
  const setActive = (id, persist = false) => {
    const idx = state.accounts.findIndex((a) => a.id === id)
    if (idx < 0) return false
    state.activeIndex = idx
    state.auth = state.accounts[idx].auth
    state.account = state.accounts[idx].account
    rebuild()
    if (persist) void persistConfig('activeAccountId', id)
    return true
  }

  /** 写回一项配置；settings 不可用时静默失败（不影响本次运行）。 */
  const persistConfig = async (field, value) => {
    try {
      const settings = ctx.get('settings')
      if (settings === undefined || typeof settings.mutate !== 'function') return
      await settings.mutate(settingsNs, [{ op: 'set', path: [field], value }], undefined)
    } catch (error) {
      ctx.logger?.warn?.('[dsh-connect-loomy] 写入 ' + field + ' 失败: ' + String(error?.message ?? error))
    }
  }

  const refreshCatalog = async () => {
    try {
      const auth = await getAuth()
      const acc = state.accounts[state.activeIndex]
      const next = await fetchCatalog(auth, acc)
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

  /**
   * 按模型决定默认思考强度：
   *   - 用户为该模型显式配置且模型支持 → 用它；
   *   - 否则模型支持 high 就用 high，不支持就**不声明**（声明了不支持的档位会让请求直接失败）。
   * 这样无推理能力的模型（如 auto）不会因为全局默认而报 UNSUPPORTED_REASONING_EFFORT。
   */
  const applyModelConfig = (info, modelId) => {
    const out = { ...info }
    const efforts = out.reasoning?.efforts ?? []
    if (efforts.length === 0) return out
    const cfg = state.modelConfigMap.get(modelId)
    const wanted = typeof cfg?.reasoningEffort === 'string' ? cfg.reasoningEffort : 'high'
    const supported = efforts.some((e) => e.id === wanted)
    if (supported) out.reasoning = { ...out.reasoning, defaultEffort: ReasoningEffortId(wanted) }
    else if (out.reasoning?.defaultEffort !== undefined) {
      const { defaultEffort, ...rest } = out.reasoning
      out.reasoning = rest
    }
    return out
  }

  /** 带账号池自动切号的 PiAiAdapter。 */
  class LoomyAdapter extends PiAiAdapter {
    stream(options) {
      return this.streamWithFailover(options, this.current())
    }
    prepareCall(provider, model, _signal) {
      const snapshot = this.current()
      return Promise.resolve({
        model: this.modelInfo(snapshot, provider, model),
        stream: (options) => this.streamWithFailover(options, snapshot),
      })
    }
    modelInfo(snapshot, provider, model) {
      return applyModelConfig(super.modelInfo(snapshot, provider, model), model)
    }
    async *streamWithFailover(options, snapshot) {
      const poolOn = liveConfig?.poolEnabled === true && state.accounts.length > 1
      if (!poolOn) {
        yield* super.streamWithSnapshot(options, snapshot)
        return
      }
      const tried = new Set()
      let lastError
      for (let i = 0; i < state.accounts.length; i++) {
        const idx = (state.activeIndex + i) % state.accounts.length
        const acc = state.accounts[idx]
        if (tried.has(acc.id)) continue
        tried.add(acc.id)
        setActive(acc.id, true)
        const freshSnapshot = this.current()
        let yielded = false
        try {
          const gen = super.streamWithSnapshot(options, freshSnapshot)
          while (true) {
            const result = await gen.next()
            if (result.done) return
            yielded = true
            yield result.value
          }
        } catch (error) {
          if (yielded) throw error
          if (!isFailoverWorthy(error)) throw error
          lastError = error
          await new Promise((resolve) => setTimeout(resolve, FAILOVER_GAP_MS))
        }
      }
      throw lastError ?? new Error('账号池所有账号均请求失败')
    }
  }

  const adapter = new LoomyAdapter({
    profiles: () => state.profiles,
    auth: INERT_AUTH,
    resolveApiKey: async () => (await getAuth()).session,
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, (hostPath) => ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
  })

  initAccounts()
  rebuildModelConfigMap()
  rebuild()

  const settingsNs = settingsNamespaceOf(ctx)
  const releaseAdapter = ctx.llm.registerAdapter([PROVIDER], adapter)
  const releaseDirectory = ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: DISPLAY, settingsNs, settingsPath: [], declared: false },
  ])
  const discoveredModels = () => {
    const enabled = enabledSet()
    return state.catalog.filter((m) => m.chat && (enabled === null || enabled.has(m.id))).map(toDiscovered)
  }
  ctx.llm.registerModelDiscovery(settingsNs, async (request) => {
    if (request?.provider && request.provider !== PROVIDER) return []
    return discoveredModels()
  })

  /* 配置热更新：settings 写入后 configEditor 会重挂插件；这里监听描述变化以便即时重建。 */
  const liveConfigValue = () => {
    try {
      const rows = ctx.get('settings')?.describe?.() ?? []
      const row = rows.find((r) => r.ns === settingsNs)
      if (row?.value !== undefined) return row.value
    } catch { /* 忽略 */ }
    return liveConfig
  }
  /*
   * describe() 每次返回新的 value 对象，引用比较永远不等——必须按内容比较，
   * 否则每 2 秒就会 initAccounts() 一次，把账号缓存里的登录态与积分全部清掉。
   */
  const configSignature = (value) => {
    try { return JSON.stringify(value ?? null) } catch { return String(value) }
  }
  liveConfig = liveConfigValue()
  let liveSignature = configSignature(liveConfig)
  ctx.effect(() => {
    const timer = setInterval(() => {
      const next = liveConfigValue()
      const signature = configSignature(next)
      if (signature === liveSignature) return
      liveSignature = signature
      liveConfig = next
      initAccounts()
      rebuildModelConfigMap()
      rebuild()
    }, 2000)
    if (timer.unref) timer.unref()
    return () => clearInterval(timer)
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

  const readJsonBody = (req) => new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (e) { reject(e) }
    })
    req.on('error', reject)
  })

  const usagePayload = async () => {
    /* 先确认当前账号能读到登录态：ready 字段是设置页判断账号健康度的唯一依据 */
    try { await getAuth() } catch { /* 失败原因已记在 acc.authError 上 */ }
    await refreshPoints()
    const acc = state.accounts[state.activeIndex]
    return {
      ok: state.catalogError === undefined,
      provider: PROVIDER,
      displayName: DISPLAY,
      baseUrl: baseUrl(),
      poolEnabled: liveConfig?.poolEnabled === true,
      accounts: state.accounts.map((a) => ({
        id: a.id,
        label: a.label,
        active: a.id === acc?.id,
        profileDir: a.profileDir,
        authFile: a.authFile,
        ready: a.auth !== undefined,
        authAt: a.authAt,
        authError: a.authError,
        userId: a.account?.userId,
        nickname: a.account?.nickname,
        maskedPhone: a.account?.maskedPhone,
        points: a.points,
        pointsError: a.pointsError,
      })),
      activeAccountId: acc?.id,
      account: state.account ?? {},
      auth: state.auth === undefined ? undefined : {
        source: state.auth.source,
        expiresAt: state.auth.expiresAt,
        note: state.auth.note,
      },
      points: state.points,
      pointsError: state.pointsError,
      catalog: { checkedAt: state.catalogAt, source: state.catalogSource, error: state.catalogError },
      discovered: discoveredModels(),
      enabledModelIds: Array.isArray(liveConfig?.enabledModelIds) ? liveConfig.enabledModelIds : [],
      modelConfigs: Array.isArray(liveConfig?.modelConfigs) ? liveConfig.modelConfigs : [],
      models: state.catalog.map((m) => ({
        id: m.id,
        name: m.name,
        baseName: m.baseName,
        multiplier: m.multiplier,
        contextLength: m.contextLength,
        maxOutput: m.maxOutput,
        vision: m.vision === true,
        reasoning: Array.isArray(m.efforts) && m.efforts.length > 0,
        efforts: Array.isArray(m.efforts) ? m.efforts : [],
        chat: m.chat !== false,
        isDefault: m.isDefault === true,
        enabled: enabledSet() === null || enabledSet().has(m.id),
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
        maxRetries: Number(liveConfig?.maxRetries) || 8,
        initialDelayMs: Number(liveConfig?.initialDelayMs) || 2000,
        maxDelayMs: Number(liveConfig?.maxDelayMs) || 30000,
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
      path: SAVE_PATH,
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        try {
          const body = await readJsonBody(req)
          const field = body?.field
          const value = body?.value
          if (typeof field !== 'string' || field === '') return json(res, 400, { error: '缺少 field' })
          const settings = ctx.get('settings')
          if (settings === undefined) return json(res, 500, { error: 'settings 服务不可用' })
          const rows = settings.describe()
          const row = rows.find((r) => r.ns === settingsNs)
          if (row === undefined) return json(res, 500, { error: 'settings 命名空间未注册' })
          await settings.mutate(settingsNs, [{ op: 'set', path: [field], value }], undefined)
          if (field === 'activeAccountId' && typeof value === 'string') setActive(value)
          json(res, 200, { ok: true, field, value })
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
      path: '/plugins/dsh-connect-loomy/selftest',
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
        const before = state.accounts[state.activeIndex]?.id
        const chunks = []
        try {
          const stream = adapter.stream({
            provider: PROVIDER,
            model: 'auto',
            messages: [{ role: 'user', content: [{ type: 'text', text: '说一个字' }] }],
            maxTokens: 16,
          })
          for await (const chunk of stream) {
            const text = chunk?.delta?.text ?? chunk?.text
            if (typeof text === 'string') chunks.push(text)
            if (chunks.length > 20) break
          }
          json(res, 200, { ok: true, startedOn: before, endedOn: state.accounts[state.activeIndex]?.id, text: chunks.join('').slice(0, 120) })
        } catch (error) {
          json(res, 500, { ok: false, startedOn: before, endedOn: state.accounts[state.activeIndex]?.id, error: String(error?.message ?? error).slice(0, 300) })
        }
      },
    })
    route({
      kind: 'exact',
      path: '/plugins/dsh-connect-loomy/modelinfo',
      auth: 'anonymous',
      handler: async (req, res) => {
        if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' })
        try {
          const url = String(req.url ?? '')
          const model = new URL(url, 'http://x').searchParams.get('model') ?? 'auto'
          const info = await ctx.llm.resolveModelInfo?.(PROVIDER, model)
          json(res, 200, { provider: PROVIDER, model, info })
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
        const out = { hasService: cm !== undefined, settingsNs }
        try {
          const svc = ctx.get('settings')
          out.settingsAvailable = svc !== undefined
          if (svc !== undefined) {
            out.settingsCtor = svc.constructor?.name
            const proto = Object.getPrototypeOf(svc)
            out.settingsMethods = Object.getOwnPropertyNames(proto).filter((k) => k !== 'constructor')
            out.settingsOwnKeys = Object.keys(svc)
          }
          if (svc !== undefined && typeof svc.describe === 'function') { const rows = svc.describe(); out.settingsNsCount = rows.length; out.settingsNamespaces = rows.map((r) => r.ns) }
        } catch (error) { out.settingsProbeError = String(error?.message ?? error).slice(0, 200) }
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
    ctx.logger?.info?.('[dsh-connect-loomy] HTTP 路由已注册: ' + USAGE_PATH + ', ' + REFRESH_PATH + ', ' + SAVE_PATH + ', ' + PROBE_PATH)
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
  loop(refreshCatalog, Number(liveConfig?.refreshIntervalMs) || REFRESH_MS)
  loop(() => refreshPoints(true), POINTS_MS)

  const dispose = () => {
    stopped = true
    for (const timer of timers) clearInterval(timer)
    try { releaseAdapter?.() } catch { /* 忽略 */ }
    try { releaseDirectory?.() } catch { /* 忽略 */ }
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
  else if (typeof ctx.on === 'function') ctx.on('dispose', dispose)

  ctx.logger?.info?.(`[dsh-connect-loomy] provider ${PROVIDER} 已注册（${state.catalog.filter((m) => m.chat !== false).length} 个对话模型，账号池 ${state.accounts.length} 个账号）`)
}