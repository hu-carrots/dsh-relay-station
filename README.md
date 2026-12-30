# 第三方中转站接入（DSH 插件 + Python 客户端）

> GitHub 仓库：<https://github.com/hu-carrots/dsh-relay-station>

把第三方中转站（OpenAI 兼容接口，`/chat/completions`、`/models`）接到你的环境里，两种用法共用同一份 `relay.config.json`：

1. **DSH 插件** `@local/dsh-relay-station`：把配置里的模型注册成 DeepSeek Harness 的一条模型路由。装好后在输入框的模型选择器里直接选，支持流式输出、思考内容、工具调用；改配置会自动热更新，不用重启 DSH。插件还自带**侧边栏可视化控制台**，可以检测连接、自动拉取模型、勾选启用、保存配置和逐个测试模型。
2. **独立 Python 客户端** `relay_client.py`：只依赖 Python 标准库，不经过 DSH，适合脚本、批处理，或先用它确认中转站地址和 Key 是否正确。

> 这份说明和配置模板可以提交到版本库；**真实的 `relay.config.json` 和 `relay.status.json` 含有地址/密钥，已在 `.gitignore` 中忽略，不要提交**。

## 一、三步接入

### 1. 填写配置

编辑 `relay.config.json`（首次使用可从 `relay.config.example.json` 复制）：

```json
{
  "provider": "relay-station",
  "displayName": "第三方中转站",
  "api": "openai-completions",
  "baseURL": "https://你的中转站域名/v1",
  "apiKeyEnv": "RELAY_STATION_API_KEY",
  "apiKey": "sk-你的密钥",
  "defaultModel": "gpt-4o-mini",
  "models": [
    {
      "id": "gpt-4o-mini",
      "name": "GPT-4o mini",
      "contextWindow": 128000,
      "maxTokens": 16384,
      "input": ["text"]
    }
  ],
  "compat": {
    "maxTokensField": "max_tokens"
  }
}
```

最少只需要 `baseURL`、`apiKey`、`models` 三项；`models` 里每个模型至少要有 `id`。

- `baseURL` 填中转站文档里"接口地址 / Base URL"那一行，一般以 `/v1` 结尾。**不要**填到 `/chat/completions`；只填了域名时 Python 客户端会自动补 `/v1`，DSH 插件则按原样使用，建议两边都写完整。
- `apiKey` 也可以留空，改用同名环境变量 `RELAY_STATION_API_KEY`（变量名由 `apiKeyEnv` 决定）。插件会在启动/保存配置时把 `apiKey` 写入 DSH 凭据存储，不会写进日志或 `relay.status.json`。
- 不知道模型 id：先跑 `python relay_client.py sync-models --dry-run` 看列表，再跑 `python relay_client.py sync-models` 自动写回 `models`（会过滤掉画图、语音、向量等非对话模型，加 `--all` 则全部写入）。

### 2. 先用 Python 客户端验证

```powershell
cd path\to\relay-station
python relay_client.py check          # 校验配置 + 请求 /models 测试连通和密钥
python relay_client.py models         # 列出中转站可用模型
python relay_client.py chat "你好" --stream
```

`check` 通过说明地址和 Key 都没问题，再装 DSH 插件。

### 3. 安装 DSH 插件

也可以先从 GitHub 克隆：

```powershell
git clone https://github.com/hu-carrots/dsh-relay-station.git
```

在 DSH 的插件管理里用 `plugin_manager` 工具的 `install_bundle` 安装本目录（或让 Agent 代装），目标为：

```
<下载或解压后的 relay-station 插件目录>
```

安装后重启 DSH（或让插件管理热重载）。然后：

1. 在左侧边栏点击**「中转站」**打开可视化控制台，按界面提示填写 Base URL 和 API Key，点击「检测并获取模型」；
2. 勾选要启用的模型，点击「保存并应用」；路由会立即热生效；
3. 点击「返回对话」，在输入框的模型选择器里会出现路由 `relay-station`（显示名 `第三方中转站`），选它下面的模型即可开始对话；
4. 打开 `relay.status.json` 可确认状态：`ok: true`、`stage: "ready"`、`models` 列表、`credentialConfigured` 是否为 `true`；之后改 `relay.config.json` 保存也会热更新。

### 可视化控制台（侧边栏「中转站」）

控制台由 `client.js`（DSH 客户端插件，原生 React 渲染，无构建步骤）和 `index.js` 的本地接口组成，界面使用 DSH 主题变量，自动适配亮/暗主题：

- **连接设置**：Base URL、API Key（只写不读，带显示/隐藏切换）、协议类型、显示名称；
- **检测并获取模型**：调用中转站 `GET /models`，兼容 OpenAI / Anthropic / Google / 通用 `data`、`models`、`result` 等返回结构，自动过滤向量、语音、画图等非对话模型；也支持手动添加模型 ID；
- **选择模型**：搜索、全选当前筛选结果、以标签展示已选模型；保存后会把模型元数据（上下文窗口、最大输出、是否支持图片输入等）写回配置；
- **保存并应用**：校验配置、写入 DSH 凭据存储、原子写配置文件并立即热更新路由；写入失败会回滚；
- **路由模型**：列出当前已生效的模型，点击「测试」发送一条最小对话请求，显示延迟、模型回复和 token 用量；
- **当前路由 / 最近活动**：实时显示路由状态、密钥来源（DSH 凭据存储 / 环境变量 / 配置文件）、最近检测延迟和操作时间线；
- 状态每 9 秒自动刷新，也支持手动刷新；面板里修改未保存时不会覆盖你的编辑。

宿主插件通过 DSH `webServer` 提供以下同源本地接口（只允许同源请求，POST 请求体上限 256 KB，不修改 DSH 默认模型）：

| 接口 | 方法 | 用途 |
| --- | --- | --- |
| `/plugins/dsh-relay-station/state` | GET | 返回脱敏配置、路由状态、密钥是否已配置、最近活动 |
| `/plugins/dsh-relay-station/discover` | POST | 使用给定或已保存的 Base URL / API Key 探测模型列表 |
| `/plugins/dsh-relay-station/save` | POST | 校验并保存配置；API Key 写入 DSH 凭据存储，不落盘到配置文件 |
| `/plugins/dsh-relay-station/test-model` | POST | 对已保存路由的指定模型发一条最小测试请求 |

> 安全说明：`state` 接口不会返回 API Key 或 `Authorization` 请求头；界面也不会回显已保存的 Key。控制台接口只在本机 DSH 的 Web 服务上注册，不额外监听端口。

## 二、配置字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `baseURL` | 是 | 中转站接口根地址，如 `https://api.example.com/v1` |
| `apiKey` | 建议 | 中转站密钥；留空则读环境变量 `apiKeyEnv` |
| `models` | 是 | 非空数组，每项为对象（或模型 id 字符串）。对象字段：`id`（必填）、`name`、`contextWindow`、`maxTokens`、`input`（如 `["text"]` / `["text","image"]`）、`reasoningEfforts`、`compat` |
| `provider` | 否 | 路由 id，默认 `relay-station`，只能用小写字母/数字/连字符 |
| `displayName` | 否 | 路由显示名，默认 `第三方中转站` |
| `api` | 否 | 接口类型，默认 `openai-completions`；也支持 `openai-responses`、`anthropic-messages`、`google-generative-ai`（按中转站实际提供的接口选） |
| `apiKeyEnv` | 否 | 凭据引用名/环境变量名，默认 `RELAY_STATION_API_KEY`；设为 `null` 表示不使用凭据 |
| `defaultModel` | 否 | Python 客户端默认模型；不填用 `models[0].id`。DSH 里选哪个模型由模型选择器决定 |
| `headers` | 否 | 额外请求头键值对；`Authorization` 会被忽略，密钥统一由凭据存储注入 |
| `compat` | 否 | 兼容开关，如 `maxTokensField`：中转站不接受 `max_tokens` 时改为 `max_completion_tokens` |
| `timeoutMs` | 否 | 超时毫秒数，Python 客户端默认 120 秒 |

其余 `modelOverrides`、`defaultContextWindow`、`defaultMaxTokens`、`defaultInput`、`reasoning`、`thinkingBudgets`、`cacheRetention`、`transport`、`retryPolicy` 等字段会原样透传给 DSH 的 pi-ai 适配器，一般不用填。

## 三、Python 客户端

```
python relay_client.py check                  # 校验配置并连通测试（/models）
python relay_client.py models [--json]        # 列出模型
python relay_client.py chat "你好" [--stream]  # 非流式 / 流式对话
python relay_client.py chat - --system "..."  # 从 stdin 读提示词
python relay_client.py chat "你好" --json     # 输出完整 JSON（含 usage / reasoning / finish_reason）
python relay_client.py chat "你好" -m 模型id --temperature 0.7 --max-tokens 2048
python relay_client.py sync-models [--dry-run] [--all]
```

作为库使用：

```python
from relay_client import RelayClient

client = RelayClient()                      # 自动读取同目录 relay.config.json
print(client.ask("用一句话概括这一章", system="你是一个小说编辑"))
```

`--config` 或环境变量 `RELAY_STATION_CONFIG` 可指定其它配置文件路径。

## 四、排错

- **`relay.status.json` 显示 `ok: false`**：看 `stage` 和 `message`。`config` 表示 JSON 写错或字段不合法（`errors` 有逐条原因）；`register` 表示路由注册被 DSH 拒绝。
- **401 / invalid api key**：检查 `apiKey` 是否填对、是否过期；用 `python relay_client.py check` 单独验证。
- **404 / Not Found**：多半是 `baseURL` 少了或多了 `/v1`，对照中转站文档改成"接口地址"原样。
- **模型选择器里没有出现路由**：确认插件已安装且启用、DSH 已重启；打开侧边栏「中转站」看状态是否「运行中」；看 `relay.status.json` 是否生成；看 DSH 日志里的 `[relay-station]` 行。
- **侧边栏看不到「中转站」**：确认 `package.json` 的 `dsh.client` 配置和 `client.js` 已包含在插件目录；刷新 DSH 页面（F5）后重试。
- **中转站要求 `max_completion_tokens`**：把 `compat.maxTokensField` 设为 `max_completion_tokens`。
- **想换一个中转站**：直接改 `relay.config.json` 里的 `baseURL` / `apiKey` / `models` 并保存，插件会热更新；`provider` 不改则路由 id 不变。

## 五、开发与测试

```
# Python 客户端测试（使用内置 mock 中转站，不消耗额度）
python tests\test_relay_client.py

# 插件生命周期测试（用 Electron 内置 Node 运行；路径含中文时需经 ASCII 临时目录）
$env:ELECTRON_RUN_AS_NODE = "1"
& "<DeepSeek Harness 安装目录>\DeepSeek Harness.exe" tests\run_plugin_tests.cjs
```

插件测试覆盖：配置归一化、路由注册/热更新/回滚/清理、`discoverModels` / `testModel`（本地 mock HTTP）、四个 Web 接口（含保存、状态、密钥不回显、同源校验）以及 `client.js` 模块加载与侧边栏注册。

## 六、安全提示

- 在可视化控制台保存时，API Key 只写入 DSH 凭据存储，配置文件中不会保留明文 `apiKey`；如果手工在 `relay.config.json` 写了明文 `apiKey`，插件读取后会迁移到凭据存储，下次在界面保存时从配置文件移除。
- 不要把 `relay.config.json`、`relay.status.json` 发给别人或提交到仓库；真实地址和密钥只留在本机。
- 插件只读取配置并注册模型路由，不会修改 DSH 默认模型，也不会修改你的其他配置。

## 七、许可证

本项目采用 [MIT License](./LICENSE) 开源。
