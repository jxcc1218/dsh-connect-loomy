# dsh-connect-loomy

把本机登录的 **讯飞 Loomy** 桌面端接成 DeepSeek Harness（DSH）的模型提供方，
并提供设置页看板、账号池与输入框积分胶囊。

插件复用 Loomy 桌面端已经写好的登录态，直接调用 Loomy 的 OpenAI 兼容网关，
因此不需要另外申请 API Key，也不在插件里保存任何凭据。

## 功能

- **登录态自动获取**：优先解密 Loomy 2.x 的 Chromium `v10` 加密会话
  （`~/.loomy/Local State` 里的 `os_crypt.encrypted_key` 经 DPAPI 解出密钥，
  再对 `~/.loomy/Cache/official-models/session.enc` 做 AES-256-GCM），
  失败时回落到 1.x 的明文 `auth-session.json`。解出的会话自带 `baseUrl` 与 `expiresAt`。
- **多账号与账号池**：可以登记多个 Loomy 账号，每个账号指向各自的 `profileDir` /
  `authFile`，互不串号；卡片里能看每个账号的昵称、登录态与可用积分，并手动切换当前账号。
- **失败自动切号**：打开「启用自动切换」后，一次请求若在**吐出任何内容之前**失败，
  插件会依次换下一个账号重试，并把落点记成当前账号。判定用排除法——只有用户取消、
  模型不支持该内容类型/思考档位这类「换号也不会变」的错误才不重试。
- **模型勾选**：勾选决定会话页模型选择器里出现哪些模型，全选等价于「不限制」。
- **模型参数覆盖**：每个模型可单独改上下文窗口、最大输出与思考强度；未改的沿用上游值。
  上下文与最大输出直接进 provider 的模型信息，思考强度映射为 `reasoning.defaultEffort`。
- **模型接入**：从 `/api/v1/models` 拉取真实模型目录（上下文长度、最大输出、思考档位、
  视觉能力），并按 `capabilities.output_modalities` 只保留能对话的模型 —— 图片/视频模型
  虽然 `type` 也是 `chat`，但走 `/chat/completions` 会 404，不能进选择器。
- **积分看板**：设置页卡片显示账号、积分余额、每日积分与可用积分，可手动刷新。
- **模型连通性探测**：卡片里点「探测」，串行 ping 每个对话模型，用 ok / 忙碌 / 失败
  与延迟秒数标注，便于在 429 期间挑一个当前可用的模型。
- **输入框积分胶囊**：只在当前选中 `Loomy · 讯飞` 时显示，多账号时附带账号数量。
- **429 缓解**：给 provider 配置自定义 `retryPolicy`（默认 8 次、2s→30s 指数退避、
  30% 抖动），由 `@deepseek-ai/dsh-llm-retry` 在 `agent/request-error` 上执行。

## 要求

- DeepSeek Harness `>= 0.2.1`（在 `0.3.0-rc.4` 上验证）
- 本机已安装并登录 **Loomy 桌面端**
- Node.js `^22.19.0 || >= 24`
- Windows（DPAPI 解密路径依赖 Windows 凭据保护；其它平台自动回落明文会话文件）

## 安装

```sh
dsh plugin add github:txp2026txp/dsh-connect-loomy
```

或从源码目录安装后重启 DSH，模型选择器里会出现 `Loomy · 讯飞` 提供方与账号下的模型。

## 配置

设置页写入的字段都是 `volatile` 字段，改完即时生效并落盘到 profile 的 `cordis.patch.yml`。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `profileDir` | `~/.loomy` | Loomy 桌面端的用户数据目录，自动探测失败时手动指定 |
| `authFile` | 自动 | 手动指定 `auth-session.json` 路径 |
| `refreshIntervalMs` | `300000` | 模型目录刷新间隔 |
| `maxRetries` | `8` | 429/5xx 最大重试次数 |
| `initialDelayMs` | `2000` | 首次退避延迟 |
| `maxDelayMs` | `30000` | 退避上限 |
| `poolEnabled` | `false` | 是否在请求失败时自动切换账号 |
| `accounts` | `[]` | 账号池成员：`{ id, label, profileDir, authFile }`，空表示用默认账号 |
| `activeAccountId` | `""` | 当前账号 id |
| `enabledModelIds` | `[]` | 勾选启用的模型 id，空表示全部启用 |
| `modelConfigs` | `[]` | 按模型覆盖：`{ id, contextWindow, maxTokens, reasoningEffort }` |

## 宿主 HTTP 路由

供设置卡片与积分胶囊调用，均挂在 DSH 自己的 webServer 上：

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| `/plugins/dsh-connect-loomy/usage` | GET | 账号池、积分、模型目录（含勾选与参数）、探测结果、重试策略 |
| `/plugins/dsh-connect-loomy/refresh` | POST | 强制刷新登录态、模型目录与积分 |
| `/plugins/dsh-connect-loomy/save` | POST | 写入一项偏好，body `{ field, value }` |
| `/plugins/dsh-connect-loomy/probe` | GET/POST | 读取或强制重跑模型连通性探测 |
| `/plugins/dsh-connect-loomy/modelinfo` | GET | 查看某个模型最终生效的上下文/输出/思考档位 |
| `/plugins/dsh-connect-loomy/selftest` | POST | 跑一次真实 stream，返回开始与结束时的账号（用于验证切号） |
| `/plugins/dsh-connect-loomy/diag` | GET | 诊断：客户端 bundle 是否注册进 clientModules |

## 关于 429

上游返回的错误体是固定的：

```json
{"error":{"message":"模型服务当前繁忙，请稍候","type":"rate_limit_error","param":null,"code":429,
 "metadata":{"provider_name":"iflytek-spark-loomy-2"}}}
```

实测结论：**这是按模型的上游容量问题，不是本地并发或频率问题**。同一时刻串行请求
不同模型，有的 200、有的 429；几小时后同一批模型又全部 200。响应里没有
`retry-after` 头。插件能做的三件事：

1. 自定义 `retryPolicy` 做长退避重试（已内置，可在配置里调）。
2. 用设置页的「探测」看清当下哪些模型可用，直接换一个不忙的模型。
3. 配置多个账号并启用自动切换，一个账号被限流时换另一个账号继续。

## 已知限制

- 积分按 Loomy 账号计费，模型名里的 `· x2` 是积分倍率标注（来自桌面端缓存，网关不提供）。
- 登录态由 Loomy 维护；在 Loomy 里退出登录后本插件随之失效，重新登录即可。
- 图片与视频生成模型不在模型选择器里：当前账号对这两类端点是 406（账号级无权限）。
- 自动切号只在**尚未输出内容**时生效：一旦本轮已经吐出 token，就不会中途换号重来。

## License

MIT
