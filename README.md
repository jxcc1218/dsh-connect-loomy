# dsh-connect-loomy

把本机登录的 **讯飞 Loomy** 桌面端接成 DeepSeek Harness（DSH）的模型提供方，
并提供设置页看板与输入框积分胶囊。

插件复用 Loomy 桌面端已经写好的登录态，直接调用 Loomy 的 OpenAI 兼容网关，
因此不需要另外申请 API Key，也不在插件里保存任何凭据。

## 功能

- **登录态自动获取**：优先解密 Loomy 2.x 的 Chromium `v10` 加密会话
  （`~/.loomy/Local State` 里的 `os_crypt.encrypted_key` 经 DPAPI 解出密钥，
  再对 `~/.loomy/Cache/official-models/session.enc` 做 AES-256-GCM），
  失败时回落到 1.x 的明文 `auth-session.json`。解出的会话自带 `baseUrl` 与 `expiresAt`。
- **模型接入**：从 `/api/v1/models` 拉取真实模型目录（上下文长度、最大输出、思考档位、
  视觉能力），并按 `capabilities.output_modalities` 只保留能对话的模型 —— 图片/视频模型
  虽然 `type` 也是 `chat`，但走 `/chat/completions` 会 404，不能进选择器。
- **积分看板**：设置页卡片显示账号、积分余额、每日积分与可用积分，可手动刷新。
- **模型连通性探测**：卡片里点「探测」，串行 ping 每个对话模型，用 ok / 忙碌 / 失败
  与延迟秒数标注，便于在 429 期间挑一个当前可用的模型。
- **输入框积分胶囊**：只在当前选中 `Loomy · 讯飞` 时显示，随会话切换自动隐藏。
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

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `profileDir` | `~/.loomy` | Loomy 桌面端的用户数据目录，自动探测失败时手动指定 |
| `authFile` | 自动 | 手动指定 `auth-session.json` 路径 |
| `refreshIntervalMs` | `300000` | 模型目录刷新间隔 |
| `maxRetries` | `8` | 429/5xx 最大重试次数 |
| `initialDelayMs` | `2000` | 首次退避延迟 |
| `maxDelayMs` | `30000` | 退避上限 |

## 宿主 HTTP 路由

供设置卡片与积分胶囊调用，均挂在 DSH 自己的 webServer 上：

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| `/plugins/dsh-connect-loomy/usage` | GET | 账号、积分、模型目录、探测结果、重试策略 |
| `/plugins/dsh-connect-loomy/refresh` | POST | 强制刷新登录态、模型目录与积分 |
| `/plugins/dsh-connect-loomy/probe` | GET/POST | 读取或强制重跑模型连通性探测 |
| `/plugins/dsh-connect-loomy/diag` | GET | 诊断：客户端 bundle 是否注册进 clientModules |

## 关于 429

上游返回的错误体是固定的：

```json
{"error":{"message":"模型服务当前繁忙，请稍候","type":"rate_limit_error","param":null,"code":429,
 "metadata":{"provider_name":"iflytek-spark-loomy-2"}}}
```

实测结论：**这是按模型的上游容量问题，不是本地并发或频率问题**。同一时刻串行请求
不同模型，有的 200、有的 429；几小时后同一批模型又全部 200。响应里没有
`retry-after` 头。插件能做的两件事：

1. 自定义 `retryPolicy` 做长退避重试（已内置，可在配置里调）。
2. 用设置页的「探测」看清当下哪些模型可用，直接换一个不忙的模型。

## 已知限制

- 积分按 Loomy 账号计费，模型名里的 `· x2` 是积分倍率标注（来自桌面端缓存，网关不提供）。
- 登录态由 Loomy 维护；在 Loomy 里退出登录后本插件随之失效，重新登录即可。
- 图片与视频生成模型不在模型选择器里：当前账号对这两类端点是 406（账号级无权限）。

## License

MIT
