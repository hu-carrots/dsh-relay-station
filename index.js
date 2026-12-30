/**
 * @local/dsh-relay-station
 *
 * 把第三方中转站（OpenAI 兼容接口）注册为 DeepSeek Harness 的模型路由，并提供
 * 侧边栏可视化控制台所需的本地 HTTP 接口。
 *
 * 工作方式：
 *   1. 读取 relay.config.json（与本插件同目录，可用 DSH_RELAY_STATION_CONFIG 覆盖）；
 *   2. 通过 ctx.credentials 把配置里的 apiKey 写入 DSH 凭据存储（引用名 apiKeyEnv）；
 *   3. 调用 ctx.piAiProviders.register(provider, profile)，把模型挂到 pi-ai 适配器上；
 *   4. 监听配置文件变化，热更新路由（不用重启 DSH）；失败时保留上一次可用的路由；
 *   5. 把当前状态写到 relay.status.json，便于排查（不含密钥）；
 *   6. 通过 webServer 提供 /plugins/dsh-relay-station/{state,discover,save,test-model}，
 *      供侧边栏界面读取状态、探测模型列表、保存配置和测试模型。
 *
 * 不修改当前会话的默认模型；在输入框的模型选择器里选择本路由的模型即可使用。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'relay-station'
export const inject = ['piAiProviders', 'credentials']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_CONFIG_PATH = path.resolve(HERE, 'relay.config.json')
const DEFAULT_ROUTE = 'relay-station'
const DEFAULT_DISPLAY_NAME = '第三方中转站'
const DEFAULT_API_KEY_ENV = 'RELAY_STATION_API_KEY'

const ROUTE_PREFIX = '/plugins/dsh-relay-station'
const MAX_BODY_BYTES = 256 * 1024
const PROBE_TIMEOUT_MS = 20000
const TEST_TIMEOUT_MS = 60000
const EVENTS_LIMIT = 40

const API_VALUES = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
])

/** 透传给 pi-ai 路由 profile 的字段（见 dsh-llm-pi-ai 的 PiAiProviderProfile）。 */
const PROFILE_PASSTHROUGH = [
  'modelOverrides',
  'compat',
  'defaultContextWindow',
  'defaultMaxTokens',
  'defaultInput',
  'headers',
  'reasoning',
  'thinkingBudgets',
  'cacheRetention',
  'transport',
  'timeoutMs',
  'websocketConnectTimeoutMs',
  'streamIdleTimeoutMs',
  'maxRequestImageBytes',
  'maxRequestImages',
  'imageOffloadCountQuantum',
  'requestImageBudgetCount',
  'requestImagePixelBudget',
  'requestImageMaxDimension',
  'requestImageMaxBytes',
  'retryPolicy',
]

const MODEL_KEYS = ['id', 'name', 'contextWindow', 'maxTokens', 'input', 'reasoningEfforts', 'compat']
const ROUTE_RE = /^[a-z0-9][a-z0-9-]*$/
const REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const PLACEHOLDER_RE = /(你的|请填写|your[-_ ]?(relay|domain|station|base|api)|example\.com|changeme|placeholder|<[^>]+>)/i

let PLUGIN_VERSION = '1.1.0'
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'))
  if (pkg && typeof pkg.version === 'string') PLUGIN_VERSION = pkg.version
} catch {
  /* 版本号只用于界面展示 */
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPositiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** 解析配置文件路径：插件配置 configPath > 环境变量 DSH_RELAY_STATION_CONFIG > 同目录 relay.config.json。 */
export function resolveConfigPath(pluginConfig = {}) {
  const configured = typeof pluginConfig.configPath === 'string' ? pluginConfig.configPath.trim() : ''
  if (configured) return path.resolve(HERE, configured)
  const fromEnv = (process.env.DSH_RELAY_STATION_CONFIG || '').trim()
  if (fromEnv) return path.resolve(fromEnv)
  return DEFAULT_CONFIG_PATH
}

/**
 * 校验并归一化 relay.config.json。
 * @returns {{ ok: boolean, errors: string[], provider?: string, profile?: object, apiKey?: string, apiKeyEnv?: string }}
 */
export function normalizeConfig(data) {
  const errors = []
  if (!isPlainObject(data)) {
    return { ok: false, errors: ['配置文件顶层必须是 JSON 对象'] }
  }

  const provider = typeof data.provider === 'string' && data.provider.trim() ? data.provider.trim() : DEFAULT_ROUTE
  if (!ROUTE_RE.test(provider)) {
    errors.push(`provider 只能包含小写字母、数字和连字符，且以字母或数字开头（当前：${provider}）`)
  }

  let baseURL = typeof data.baseURL === 'string' ? data.baseURL.trim() : ''
  if (!baseURL) {
    errors.push('baseURL 不能为空（例：https://你的中转站域名/v1）')
  } else if (PLACEHOLDER_RE.test(baseURL)) {
    errors.push(`baseURL 还是占位符，请改成中转站给你的真实地址（当前：${baseURL}）`)
  } else {
    try {
      const url = new URL(baseURL)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') errors.push('baseURL 必须以 http:// 或 https:// 开头')
    } catch {
      errors.push(`baseURL 不是合法的 URL（当前：${baseURL}）`)
    }
    baseURL = baseURL.replace(/\/+$/, '')
  }

  const api = typeof data.api === 'string' && data.api.trim() ? data.api.trim() : 'openai-completions'
  if (!API_VALUES.has(api)) {
    errors.push(`api 不支持 "${api}"，可选：${[...API_VALUES].join(' / ')}`)
  }

  let apiKeyEnv
  if (data.apiKeyEnv === undefined) apiKeyEnv = DEFAULT_API_KEY_ENV
  else if (data.apiKeyEnv === null || data.apiKeyEnv === '') apiKeyEnv = undefined
  else if (typeof data.apiKeyEnv !== 'string' || !REF_RE.test(data.apiKeyEnv.trim())) {
    errors.push('apiKeyEnv 必须是合法的凭据引用名（大写字母/数字/下划线，如 RELAY_STATION_API_KEY）')
  } else apiKeyEnv = data.apiKeyEnv.trim()

  const apiKey = typeof data.apiKey === 'string' ? data.apiKey.trim() : ''
  if (apiKey && !apiKeyEnv) {
    errors.push('填写了 apiKey 时必须同时设置 apiKeyEnv（凭据引用名）')
  }

  const rawModels = data.models
  const models = []
  if (!Array.isArray(rawModels) || rawModels.length === 0) {
    errors.push('models 必须是非空数组，至少填写一个模型（例：[{ "id": "gpt-4o-mini" }]）')
  } else {
    const seen = new Set()
    rawModels.forEach((entry, index) => {
      const source = typeof entry === 'string' ? { id: entry } : entry
      if (!isPlainObject(source)) {
        errors.push(`models[${index}] 必须是对象或模型 id 字符串`)
        return
      }
      const id = typeof source.id === 'string' ? source.id.trim() : ''
      if (!id) {
        errors.push(`models[${index}].id 不能为空`)
        return
      }
      if (seen.has(id)) {
        errors.push(`models 中模型 id 重复：${id}`)
        return
      }
      seen.add(id)
      const model = { id }
      for (const key of MODEL_KEYS) {
        if (key === 'id') continue
        if (source[key] !== undefined) model[key] = source[key]
      }
      if (model.name !== undefined && typeof model.name !== 'string') {
        errors.push(`models[${index}].name 必须是字符串`)
      }
      if (model.contextWindow !== undefined && !isPositiveNumber(model.contextWindow)) {
        errors.push(`models[${index}].contextWindow 必须是正数`)
      }
      if (model.maxTokens !== undefined && !isPositiveNumber(model.maxTokens)) {
        errors.push(`models[${index}].maxTokens 必须是正数`)
      }
      if (model.input !== undefined && (!Array.isArray(model.input) || model.input.some(v => typeof v !== 'string'))) {
        errors.push(`models[${index}].input 必须是字符串数组，如 ["text"] 或 ["text", "image"]`)
      }
      models.push(model)
    })
  }

  if (data.headers !== undefined) {
    if (!isPlainObject(data.headers) || Object.values(data.headers).some(v => typeof v !== 'string')) {
      errors.push('headers 必须是字符串键值对对象')
    }
  }
  if (data.compat !== undefined && !isPlainObject(data.compat)) {
    errors.push('compat 必须是对象')
  }
  for (const key of ['timeoutMs', 'streamIdleTimeoutMs', 'defaultContextWindow', 'defaultMaxTokens']) {
    if (data[key] !== undefined && !isPositiveNumber(data[key])) {
      errors.push(`${key} 必须是正数`)
    }
  }

  if (errors.length > 0) return { ok: false, errors }

  const displayName = typeof data.displayName === 'string' && data.displayName.trim() ? data.displayName.trim() : DEFAULT_DISPLAY_NAME
  const profile = {
    displayName,
    api,
    baseURL,
    models,
  }
  if (apiKeyEnv) profile.apiKeyEnv = apiKeyEnv
  for (const key of PROFILE_PASSTHROUGH) {
    if (data[key] !== undefined) profile[key] = data[key]
  }
  // headers 不能手写 Authorization，密钥统一由凭据存储注入
  if (profile.headers) {
    const cleaned = {}
    for (const [k, v] of Object.entries(profile.headers)) {
      if (k.toLowerCase() === 'authorization') continue
      cleaned[k] = v
    }
    if (Object.keys(cleaned).length > 0) profile.headers = cleaned
    else delete profile.headers
  }

  return { ok: true, errors: [], provider, profile, apiKey: apiKey || undefined, apiKeyEnv }
}

// --------------------------------------------------------------------------- //
// 上游探测 / 模型测试（纯函数 + fetch，可离线单测）
// --------------------------------------------------------------------------- //

function extractCredentialValue(resolved) {
  if (typeof resolved === 'string') return resolved.trim()
  if (resolved && typeof resolved === 'object' && typeof resolved.value === 'string') return resolved.value.trim()
  return ''
}

function validateBaseURL(raw) {
  let baseURL = typeof raw === 'string' ? raw.trim() : ''
  if (!baseURL) return { ok: false, error: 'Base URL 不能为空（例：https://api.example.com/v1）' }
  if (PLACEHOLDER_RE.test(baseURL)) return { ok: false, error: `Base URL 还是占位符，请填写真实地址（当前：${baseURL}）` }
  try {
    const url = new URL(baseURL)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: 'Base URL 必须以 http:// 或 https:// 开头' }
  } catch {
    return { ok: false, error: `Base URL 不是合法的 URL（当前：${baseURL}）` }
  }
  return { ok: true, baseURL: baseURL.replace(/\/+$/, '') }
}

function redactSecrets(text, secret) {
  let out = String(text ?? '')
  const value = typeof secret === 'string' ? secret.trim() : ''
  if (value) out = out.split(value).join('***')
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
  out = out.replace(/\b(sk|pk|ak|key)-[A-Za-z0-9_-]{6,}\b/gi, '$1-***')
  out = out.replace(/([?&]key=)[^&\s]+/gi, '$1***')
  return out
}

function extractUpstreamError(payload, rawText) {
  if (payload && typeof payload === 'object') {
    const candidates = []
    if (payload.error !== undefined && payload.error !== null) {
      if (typeof payload.error === 'string') candidates.push(payload.error)
      else if (typeof payload.error === 'object') {
        candidates.push(payload.error.message, payload.error.msg, payload.error.detail, payload.error.type, payload.error.code)
      }
    }
    candidates.push(payload.message, payload.msg, payload.detail, payload.err)
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 500)
    }
  }
  if (typeof rawText === 'string' && rawText.trim()) {
    const stripped = rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    if (stripped) return stripped.slice(0, 300)
  }
  return ''
}

function upstreamEnvelopeError(payload) {
  if (!isPlainObject(payload)) return ''
  if (payload.error !== undefined && payload.error !== null && payload.error !== false) {
    return extractUpstreamError(payload, '') || '上游返回了错误'
  }
  if (payload.success === false) return extractUpstreamError(payload, '') || '上游返回 success=false'
  if (typeof payload.code === 'number' && payload.code !== 0 && payload.code !== 200
    && !Array.isArray(payload.data) && !Array.isArray(payload.models) && !Array.isArray(payload.choices) && !Array.isArray(payload.output)) {
    return extractUpstreamError(payload, '') || `上游返回错误码 ${payload.code}`
  }
  return ''
}

function friendlyHttpError(status, detail, apiKey) {
  const safeDetail = redactSecrets(detail || '', apiKey).slice(0, 300)
  const suffix = safeDetail ? `：${safeDetail}` : ''
  if (status === 401) return `认证失败（HTTP 401）${suffix}。请检查 API Key 是否正确、是否有访问权限`
  if (status === 403) return `没有访问权限（HTTP 403）${suffix}。请检查 API Key 权限或中转站套餐`
  if (status === 404) return `接口不存在（HTTP 404）${suffix}。请确认 Base URL 是否正确（通常以 /v1 结尾）以及协议类型是否匹配`
  if (status === 429) return `请求过于频繁或额度不足（HTTP 429）${suffix}`
  if (status >= 500) return `中转站服务异常（HTTP ${status}）${suffix}`
  return `请求失败（HTTP ${status}）${suffix}`
}

function joinUrl(base, suffix) {
  return `${base.replace(/\/+$/, '')}/${String(suffix).replace(/^\/+/, '')}`
}

function hasVersionSuffix(base) {
  try {
    return /\/v\d+(?:alpha|beta)?$/i.test(new URL(base).pathname.replace(/\/+$/, ''))
  } catch {
    return false
  }
}

function modelsUrl(baseURL, api) {
  if (api === 'anthropic-messages') return hasVersionSuffix(baseURL) ? joinUrl(baseURL, 'models') : joinUrl(baseURL, 'v1/models')
  if (api === 'google-generative-ai') return hasVersionSuffix(baseURL) ? joinUrl(baseURL, 'models') : joinUrl(baseURL, 'v1beta/models')
  return joinUrl(baseURL, 'models')
}

function buildRequestHeaders(api, apiKey, headers, withBody = false) {
  const out = { accept: 'application/json' }
  if (withBody) out['content-type'] = 'application/json'
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (api === 'anthropic-messages') {
    if (key) out['x-api-key'] = key
    out['anthropic-version'] = '2023-06-01'
  } else if (api === 'google-generative-ai') {
    if (key) out['x-goog-api-key'] = key
  } else if (key) {
    out.authorization = `Bearer ${key}`
  }
  if (isPlainObject(headers)) {
    for (const [k, v] of Object.entries(headers)) {
      if (typeof v !== 'string') continue
      const lower = k.toLowerCase()
      if (lower === 'authorization' || lower === 'x-api-key' || lower === 'x-goog-api-key' || lower === 'anthropic-version') continue
      out[k] = v
    }
  }
  return out
}

async function httpJson(url, { method = 'GET', headers = {}, body, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const started = Date.now()
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      redirect: 'follow',
    })
    const rawText = await response.text()
    const latencyMs = Date.now() - started
    let payload
    try {
      payload = rawText ? JSON.parse(rawText) : undefined
    } catch {
      payload = undefined
    }
    return { status: response.status, ok: response.ok, payload, rawText, latencyMs }
  } catch (error) {
    if (error && error.name === 'AbortError') throw new Error(`请求超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`)
    const code = error?.cause?.code || error?.code || ''
    const message = String(error?.cause?.message || error?.message || error)
    if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(`${code} ${message}`)) throw new Error('无法解析中转站域名，请检查 Base URL 是否填写正确')
    if (/ECONNREFUSED/i.test(`${code} ${message}`)) throw new Error('连接被拒绝，请检查 Base URL 的地址和端口')
    if (/CERT|certificate|self-signed/i.test(`${code} ${message}`)) throw new Error('TLS 证书校验失败，请检查中转站的 HTTPS 配置')
    if (/ECONNRESET|ETIMEDOUT|UND_ERR/i.test(`${code} ${message}`)) throw new Error(`网络连接异常（${code || message}）`)
    throw new Error(`网络请求失败：${message}`)
  } finally {
    clearTimeout(timer)
  }
}

function normalizeModelItem(item) {
  if (typeof item === 'string') {
    const id = item.trim()
    return id ? { id } : undefined
  }
  if (!isPlainObject(item)) return undefined
  const rawId = item.id ?? item.name ?? item.model ?? item.model_name ?? item.slug ?? item.modelId
  if (typeof rawId !== 'string') return undefined
  let id = rawId.trim()
  if (!id) return undefined
  if (id.startsWith('models/')) id = id.slice('models/'.length)
  const type = typeof item.type === 'string' ? item.type.toLowerCase() : ''
  if (/(embedding|moderation|tts|whisper|dall-e|image-generation|rerank)/.test(type)) return undefined
  const methods = item.supportedGenerationMethods ?? item.supported_generation_methods
  if (Array.isArray(methods) && methods.length > 0 && !methods.some(m => /generateContent|streamGenerateContent/i.test(String(m)))) return undefined

  const model = { id }
  const name = item.display_name ?? item.displayName ?? item.title
    ?? (typeof item.name === 'string' && item.name !== rawId && item.name !== id ? item.name : undefined)
  if (typeof name === 'string' && name.trim() && name.trim() !== id) model.name = name.trim()
  const owner = item.owned_by ?? item.ownedBy ?? item.provider ?? item.organization ?? item.owned_by_name
  if (typeof owner === 'string' && owner.trim()) model.ownedBy = owner.trim()

  const contextCandidates = [
    item.context_window, item.contextWindow, item.context_length, item.contextLength,
    item.max_context_length, item.maxContextLength, item.inputTokenLimit, item.input_token_limit,
    item.max_input_tokens, item.max_model_len, item.maxModelLen,
  ]
  for (const value of contextCandidates) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) { model.contextWindow = n; break }
  }
  const outputCandidates = [
    item.max_output_tokens, item.maxOutputTokens, item.maxTokens, item.max_tokens,
    item.max_completion_tokens, item.outputTokenLimit, item.output_token_limit,
  ]
  for (const value of outputCandidates) {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) { model.maxTokens = n; break }
  }
  const arch = isPlainObject(item.architecture) ? item.architecture : undefined
  const input = arch?.input_modalities ?? item.input_modalities ?? item.inputModalities
  if (Array.isArray(input) && input.length) {
    model.input = input.filter(x => typeof x === 'string').map(x => x.toLowerCase())
  }
  return model
}

function parseModelList(payload) {
  let items
  if (Array.isArray(payload)) items = payload
  else if (isPlainObject(payload)) {
    if (Array.isArray(payload.data)) items = payload.data
    else if (Array.isArray(payload.models)) items = payload.models
    else if (Array.isArray(payload.result)) items = payload.result
    else if (Array.isArray(payload.list)) items = payload.list
    else if (isPlainObject(payload.data) && Array.isArray(payload.data.models)) items = payload.data.models
    else if (isPlainObject(payload.data) && Array.isArray(payload.data.list)) items = payload.data.list
  }
  if (!Array.isArray(items)) return null
  const seen = new Set()
  const models = []
  for (const item of items) {
    const model = normalizeModelItem(item)
    if (!model || seen.has(model.id)) continue
    seen.add(model.id)
    models.push(model)
    if (models.length >= 2000) break
  }
  return models
}

/**
 * 探测中转站的 /models 接口，返回归一化后的模型列表。
 * @returns {Promise<{ ok: boolean, models?: object[], latencyMs?: number, message?: string, error?: string, status?: number }>}
 */
export async function discoverModels(options = {}) {
  const base = validateBaseURL(options.baseURL)
  if (!base.ok) return { ok: false, error: base.error }
  const api = API_VALUES.has(options.api) ? options.api : 'openai-completions'
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : ''
  const timeoutMs = isPositiveNumber(options.timeoutMs) ? options.timeoutMs : PROBE_TIMEOUT_MS
  const url = modelsUrl(base.baseURL, api)

  let res
  try {
    res = await httpJson(url, {
      method: 'GET',
      headers: buildRequestHeaders(api, apiKey, options.headers, false),
      timeoutMs,
    })
  } catch (error) {
    return { ok: false, error: redactSecrets(error?.message ?? error, apiKey) }
  }

  const envelopeError = upstreamEnvelopeError(res.payload)
  if (!res.ok || envelopeError) {
    const detail = envelopeError || extractUpstreamError(res.payload, res.rawText)
    const error = res.ok
      ? `上游返回错误：${redactSecrets(detail || '未知错误', apiKey)}`
      : friendlyHttpError(res.status, detail, apiKey)
    return { ok: false, error, status: res.status, latencyMs: res.latencyMs }
  }

  const models = parseModelList(res.payload)
  if (models === null) {
    return { ok: false, error: '上游返回了无法识别的模型列表格式，请手动添加模型 ID', status: res.status, latencyMs: res.latencyMs }
  }
  return {
    ok: true,
    models,
    latencyMs: res.latencyMs,
    message: models.length ? `连接成功，发现 ${models.length} 个模型` : '连接成功，但上游返回的模型列表为空，可手动添加模型 ID',
  }
}

function buildTestRequest(baseURL, api, model, prompt) {
  if (api === 'openai-responses') {
    return { url: joinUrl(baseURL, 'responses'), body: { model, input: prompt, max_output_tokens: 64 } }
  }
  if (api === 'anthropic-messages') {
    const url = hasVersionSuffix(baseURL) ? joinUrl(baseURL, 'messages') : joinUrl(baseURL, 'v1/messages')
    return { url, body: { model, max_tokens: 64, messages: [{ role: 'user', content: prompt }] } }
  }
  if (api === 'google-generative-ai') {
    const base = hasVersionSuffix(baseURL) ? baseURL : joinUrl(baseURL, 'v1beta')
    return {
      url: joinUrl(base, `models/${encodeURIComponent(model)}:generateContent`),
      body: { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 64 } },
    }
  }
  return {
    url: joinUrl(baseURL, 'chat/completions'),
    body: { model, messages: [{ role: 'user', content: prompt }], max_tokens: 64, stream: false },
  }
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part
      if (isPlainObject(part) && typeof part.text === 'string') return part.text
      return ''
    }).join('')
  }
  return ''
}

function extractReplyText(api, payload) {
  let root = payload
  if (isPlainObject(root) && isPlainObject(root.data) && (root.data.choices || root.data.output || root.data.candidates || root.data.content)) root = root.data
  if (!isPlainObject(root)) return ''
  if (api === 'openai-completions') {
    const choice = Array.isArray(root.choices) ? root.choices[0] : undefined
    return contentText(choice?.message?.content ?? choice?.text ?? choice?.delta?.content)
  }
  if (api === 'openai-responses') {
    if (typeof root.output_text === 'string') return root.output_text
    if (Array.isArray(root.output)) {
      const parts = []
      for (const item of root.output) {
        if (!isPlainObject(item)) continue
        if (typeof item.text === 'string') parts.push(item.text)
        if (Array.isArray(item.content)) {
          for (const block of item.content) {
            if (isPlainObject(block) && typeof block.text === 'string') parts.push(block.text)
            else if (typeof block === 'string') parts.push(block)
          }
        }
      }
      return parts.join('')
    }
    return ''
  }
  if (api === 'anthropic-messages') {
    if (Array.isArray(root.content)) {
      return root.content.map(block => {
        if (isPlainObject(block) && typeof block.text === 'string') return block.text
        if (typeof block === 'string') return block
        return ''
      }).join('')
    }
    return ''
  }
  if (api === 'google-generative-ai') {
    const candidate = Array.isArray(root.candidates) ? root.candidates[0] : undefined
    const parts = candidate?.content?.parts
    if (Array.isArray(parts)) {
      return parts.map(part => isPlainObject(part) && typeof part.text === 'string' ? part.text : '').join('')
    }
    return ''
  }
  return ''
}

function extractUsage(payload) {
  let root = payload
  if (isPlainObject(root) && isPlainObject(root.data) && (root.data.usage || root.data.usageMetadata)) root = root.data
  const usage = root?.usage ?? root?.usageMetadata
  if (!isPlainObject(usage)) return undefined
  const input = usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokenCount
  const output = usage.completion_tokens ?? usage.output_tokens ?? usage.candidatesTokenCount
  if (typeof input !== 'number' && typeof output !== 'number') return undefined
  return {
    inputTokens: typeof input === 'number' ? input : undefined,
    outputTokens: typeof output === 'number' ? output : undefined,
  }
}

/**
 * 向指定模型发送一条最小对话请求，验证路由是否真的能出字。
 * @returns {Promise<{ ok: boolean, model?: string, latencyMs?: number, reply?: string, error?: string, status?: number, usage?: object }>}
 */
export async function testModel(options = {}) {
  const base = validateBaseURL(options.baseURL)
  if (!base.ok) return { ok: false, error: base.error }
  const api = API_VALUES.has(options.api) ? options.api : 'openai-completions'
  const model = typeof options.model === 'string' ? options.model.trim() : ''
  if (!model) return { ok: false, error: '缺少要测试的模型 ID' }
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : ''
  const timeoutMs = isPositiveNumber(options.timeoutMs) ? options.timeoutMs : TEST_TIMEOUT_MS
  const prompt = typeof options.prompt === 'string' && options.prompt.trim() ? options.prompt.trim() : '请只回复：OK'
  const request = buildTestRequest(base.baseURL, api, model, prompt)
  const headers = buildRequestHeaders(api, apiKey, options.headers, true)

  let res
  try {
    res = await httpJson(request.url, { method: 'POST', headers, body: request.body, timeoutMs })
  } catch (error) {
    return { ok: false, error: redactSecrets(error?.message ?? error, apiKey) }
  }

  // 一些新模型不再接受 max_tokens，改用 max_completion_tokens 重试一次
  if (api === 'openai-completions' && !res.ok && res.status === 400) {
    const firstDetail = extractUpstreamError(res.payload, res.rawText)
    if (/max_tokens/i.test(firstDetail)) {
      const retryBody = { ...request.body, max_completion_tokens: 64 }
      delete retryBody.max_tokens
      try {
        res = await httpJson(request.url, { method: 'POST', headers, body: retryBody, timeoutMs })
      } catch (error) {
        return { ok: false, error: redactSecrets(error?.message ?? error, apiKey) }
      }
    }
  }

  const envelopeError = upstreamEnvelopeError(res.payload)
  if (!res.ok || envelopeError) {
    const detail = envelopeError || extractUpstreamError(res.payload, res.rawText)
    const error = res.ok
      ? `上游返回错误：${redactSecrets(detail || '未知错误', apiKey)}`
      : friendlyHttpError(res.status, detail, apiKey)
    return { ok: false, error, status: res.status, latencyMs: res.latencyMs }
  }

  const reply = extractReplyText(api, res.payload)
  return {
    ok: true,
    model,
    api,
    latencyMs: res.latencyMs,
    reply: reply.slice(0, 200),
    usage: extractUsage(res.payload),
  }
}

// --------------------------------------------------------------------------- //
// 状态 / 路由辅助
// --------------------------------------------------------------------------- //

function writeStatus(statusPath, status) {
  try {
    fs.writeFileSync(statusPath, `${JSON.stringify(status, null, 2)}\n`, 'utf8')
  } catch {
    /* 状态文件只是辅助信息，写不了不影响路由 */
  }
}

function log(level, message) {
  const fn = level === 'warn' ? console.warn : console.info
  try {
    fn(`[relay-station] ${message}`)
  } catch {
    /* ignore */
  }
}

function sanitizeConfigForUi(config) {
  if (!isPlainObject(config)) return {}
  let copy
  try {
    copy = JSON.parse(JSON.stringify(config))
  } catch {
    return {}
  }
  delete copy.apiKey
  if (isPlainObject(copy.headers)) {
    for (const key of Object.keys(copy.headers)) {
      if (key.toLowerCase() === 'authorization') delete copy.headers[key]
    }
  }
  return copy
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath)
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  fs.writeFileSync(tmp, content, 'utf8')
  try {
    fs.renameSync(tmp, filePath)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    if (error && (error.code === 'EPERM' || error.code === 'EEXIST' || error.code === 'EBUSY')) {
      fs.writeFileSync(filePath, content, 'utf8')
      return
    }
    throw error
  }
}

function sameOrigin(req) {
  const origin = req.headers?.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  if (!res || res.writableEnded) return
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(JSON.stringify(payload))
  } catch {
    /* 连接已断开 */
  }
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        const error = new Error('请求体过大')
        error.statusCode = 413
        reject(error)
        try { req.destroy() } catch { /* ignore */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        const data = text ? JSON.parse(text) : {}
        resolve(data)
      } catch {
        const error = new Error('请求体不是合法的 JSON')
        error.statusCode = 400
        reject(error)
      }
    })
    req.on('error', (error) => reject(error))
  })
}

export function apply(ctx, pluginConfig = {}) {
  const configPath = resolveConfigPath(pluginConfig)
  const statusPath = path.join(path.dirname(configPath), 'relay.status.json')

  let registration
  let registeredProvider
  let disposed = false
  let reloadSeq = 0
  let lastRaw
  let watcher
  let pollTimer
  let debounceTimer
  let lastStat = ''
  let lastGoodConfig = {}
  let currentStatus = {
    configPath,
    ok: false,
    stage: 'starting',
    provider: null,
    message: '正在加载配置…',
    updatedAt: new Date().toISOString(),
  }
  const events = []

  try {
    const initial = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
    if (isPlainObject(initial)) lastGoodConfig = initial
  } catch {
    /* 配置缺失或非法时由 reload 写入状态 */
  }

  const pushEvent = (level, message) => {
    const safeMessage = redactSecrets(String(message ?? ''), '')
    const last = events[events.length - 1]
    if (last && last.level === level && last.message === safeMessage) return
    events.push({ time: new Date().toISOString(), level, message: safeMessage })
    if (events.length > EVENTS_LIMIT) events.splice(0, events.length - EVENTS_LIMIT)
  }

  const setStatus = (status) => {
    if (disposed) return currentStatus
    currentStatus = { configPath, ...status, updatedAt: new Date().toISOString() }
    writeStatus(statusPath, currentStatus)
    return currentStatus
  }

  async function resolveStoredKey(ref) {
    if (!ref || typeof ctx.credentials?.resolve !== 'function') return ''
    try {
      return extractCredentialValue(await ctx.credentials.resolve(ref))
    } catch {
      return ''
    }
  }

  async function reload(reason, force = false) {
    if (disposed) return currentStatus
    const seq = ++reloadSeq
    let raw
    try {
      raw = fs.readFileSync(configPath, 'utf8')
    } catch (error) {
      const message = error && error.code === 'ENOENT'
        ? `找不到配置文件：${configPath}`
        : `读取配置文件失败：${error?.message ?? error}`
      log('warn', message)
      pushEvent('error', message)
      return setStatus({ ok: false, stage: 'config', provider: registeredProvider ?? null, errors: [message], message })
    }
    raw = raw.replace(/^\uFEFF/, '')
    if (raw === lastRaw && registration && !force) return currentStatus
    lastRaw = raw

    let data
    try {
      data = JSON.parse(raw)
    } catch (error) {
      const message = `relay.config.json 不是合法 JSON：${error?.message ?? error}`
      log('warn', message)
      pushEvent('error', message)
      return setStatus({ ok: false, stage: 'config', provider: registeredProvider ?? null, errors: [message], message })
    }
    if (isPlainObject(data)) lastGoodConfig = data

    const normalized = normalizeConfig(data)
    if (!normalized.ok) {
      const message = `配置无效：${normalized.errors.join('；')}`
      log('warn', message)
      pushEvent('error', message)
      return setStatus({
        ok: false,
        stage: 'config',
        provider: registeredProvider ?? null,
        errors: normalized.errors,
        message,
      })
    }

    const { provider, profile, apiKey, apiKeyEnv } = normalized

    // 1) 把配置里的明文 apiKey 写入 DSH 凭据存储（引用名 apiKeyEnv）
    let credentialConfigured = false
    let credentialMessage = ''
    if (apiKeyEnv) {
      if (apiKey) {
        try {
          await ctx.credentials.set(apiKeyEnv, apiKey)
        } catch (error) {
          credentialMessage = `写入凭据 ${apiKeyEnv} 失败：${error?.message ?? error}`
          log('warn', credentialMessage)
        }
      }
      try {
        const resolved = await ctx.credentials.resolve(apiKeyEnv)
        credentialConfigured = Boolean(extractCredentialValue(resolved))
        if (!credentialConfigured && !credentialMessage) {
          credentialMessage = `凭据 ${apiKeyEnv} 尚未设置：请在侧边栏或 relay.config.json 填写 API Key`
          log('warn', credentialMessage)
        }
      } catch (error) {
        credentialMessage = `检查凭据 ${apiKeyEnv} 失败：${error?.message ?? error}`
        log('warn', credentialMessage)
      }
    }

    if (seq !== reloadSeq || disposed) return currentStatus

    // 2) 注册或热更新路由
    try {
      if (registration && registeredProvider !== provider) {
        try { registration() } catch { /* 旧路由撤销失败不阻塞新路由 */ }
        registration = undefined
        registeredProvider = undefined
      }
      if (registration) {
        registration.replace(profile)
      } else {
        registration = ctx.piAiProviders.register(provider, profile)
        registeredProvider = provider
      }
    } catch (error) {
      const message = `注册模型路由失败：${error?.message ?? error}`
      log('warn', message)
      pushEvent('error', message)
      return setStatus({ ok: false, stage: 'register', provider: registeredProvider ?? provider, errors: [message], message })
    }

    const modelIds = profile.models.map(model => model.id)
    const parts = [`已注册路由 ${provider}（${profile.displayName}），共 ${modelIds.length} 个模型：${modelIds.join(', ')}`]
    if (!credentialConfigured && credentialMessage) parts.push(credentialMessage)
    const message = parts.join('；')
    log('info', `${message} [${reason}]`)
    pushEvent('success', `路由已就绪：${provider}（${profile.displayName}），${modelIds.length} 个模型`)
    if (!credentialConfigured && credentialMessage) pushEvent('warn', credentialMessage)
    return setStatus({
      ok: true,
      stage: 'ready',
      provider,
      displayName: profile.displayName,
      api: profile.api,
      baseURL: profile.baseURL,
      models: modelIds,
      defaultModel: typeof data.defaultModel === 'string' ? data.defaultModel.trim() : '',
      credentialRef: apiKeyEnv ?? null,
      credentialConfigured,
      credentialMessage: credentialMessage || undefined,
      message,
    })
  }

  function schedule(reason) {
    if (disposed) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void reload(reason)
    }, 250)
  }

  async function buildState() {
    const config = sanitizeConfigForUi(lastGoodConfig)
    const ref = typeof lastGoodConfig.apiKeyEnv === 'string' && REF_RE.test(lastGoodConfig.apiKeyEnv.trim())
      ? lastGoodConfig.apiKeyEnv.trim()
      : (lastGoodConfig.apiKeyEnv === null || lastGoodConfig.apiKeyEnv === '' ? '' : DEFAULT_API_KEY_ENV)
    const resolved = ref ? await resolveStoredKey(ref) : ''
    const envKey = ref && typeof process.env[ref] === 'string' ? process.env[ref].trim() : ''
    const fileKey = typeof lastGoodConfig.apiKey === 'string' ? lastGoodConfig.apiKey.trim() : ''
    const keyConfigured = Boolean(resolved || envKey || fileKey)
    const keySource = resolved ? 'credential' : envKey ? 'env' : fileKey ? 'file' : 'none'
    return {
      config,
      status: currentStatus,
      keyConfigured,
      keySource,
      events: events.slice(),
      meta: {
        name: '@local/dsh-relay-station',
        version: PLUGIN_VERSION,
        configPath,
        statusPath,
        routePrefix: ROUTE_PREFIX,
      },
    }
  }

  function registerRoutes(child) {
    const server = child?.webServer || ctx.webServer
    if (!server || typeof server.register !== 'function') return

    const wrap = (handler) => (req, res) => {
      Promise.resolve()
        .then(() => handler(req, res))
        .catch((error) => {
          const message = error?.message ?? String(error)
          log('warn', `接口处理失败：${message}`)
          try { sendJson(res, 500, { ok: false, error: `服务内部错误：${message}` }) } catch { /* ignore */ }
        })
    }

    const registerRoute = (routePath, handler) => {
      const register = () => server.register({ kind: 'exact', path: routePath, handler: wrap(handler) })
      if (typeof child.effect === 'function') child.effect(register)
      else register()
    }

    async function handleState(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: '仅支持 GET' })
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源请求' })
      const state = await buildState()
      return sendJson(res, 200, { ok: true, state })
    }

    async function handleDiscover(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '仅支持 POST' })
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源请求' })
      let body
      try { body = await readJsonBody(req) } catch (error) {
        return sendJson(res, error?.statusCode || 400, { ok: false, error: error?.message || '请求体解析失败' })
      }
      if (!isPlainObject(body)) return sendJson(res, 400, { ok: false, error: '请求体必须是 JSON 对象' })

      const rawBaseURL = body.baseURL !== undefined ? body.baseURL : lastGoodConfig.baseURL
      const base = validateBaseURL(rawBaseURL)
      if (!base.ok) return sendJson(res, 400, { ok: false, error: base.error })
      if (body.api !== undefined && !API_VALUES.has(body.api)) {
        return sendJson(res, 400, { ok: false, error: `不支持的协议类型：${String(body.api)}` })
      }
      const api = body.api !== undefined ? body.api : (API_VALUES.has(lastGoodConfig.api) ? lastGoodConfig.api : 'openai-completions')
      const ref = typeof body.apiKeyEnv === 'string' && REF_RE.test(body.apiKeyEnv.trim())
        ? body.apiKeyEnv.trim()
        : (typeof lastGoodConfig.apiKeyEnv === 'string' && REF_RE.test(lastGoodConfig.apiKeyEnv.trim()) ? lastGoodConfig.apiKeyEnv.trim() : DEFAULT_API_KEY_ENV)
      let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
      if (!apiKey) apiKey = await resolveStoredKey(ref)
      if (!apiKey && typeof lastGoodConfig.apiKey === 'string') apiKey = lastGoodConfig.apiKey.trim()

      const result = await discoverModels({
        baseURL: base.baseURL,
        api,
        apiKey,
        headers: lastGoodConfig.headers,
        timeoutMs: PROBE_TIMEOUT_MS,
      })
      if (result.ok) pushEvent('success', `检测连接成功：发现 ${result.models?.length ?? 0} 个模型（${result.latencyMs ?? 0} ms）`)
      else pushEvent('warn', `检测连接失败：${result.error}`)
      return sendJson(res, 200, result)
    }

    async function handleTestModel(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '仅支持 POST' })
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源请求' })
      let body
      try { body = await readJsonBody(req) } catch (error) {
        return sendJson(res, error?.statusCode || 400, { ok: false, error: error?.message || '请求体解析失败' })
      }
      if (!isPlainObject(body)) return sendJson(res, 400, { ok: false, error: '请求体必须是 JSON 对象' })

      const model = typeof body.model === 'string' ? body.model.trim() : ''
      if (!model) return sendJson(res, 400, { ok: false, error: '缺少要测试的模型 ID' })
      const base = validateBaseURL(body.baseURL !== undefined ? body.baseURL : lastGoodConfig.baseURL)
      if (!base.ok) return sendJson(res, 400, { ok: false, error: base.error })
      const api = body.api !== undefined
        ? (API_VALUES.has(body.api) ? body.api : '')
        : (API_VALUES.has(lastGoodConfig.api) ? lastGoodConfig.api : 'openai-completions')
      if (!api) return sendJson(res, 400, { ok: false, error: `不支持的协议类型：${String(body.api)}` })

      const ref = typeof lastGoodConfig.apiKeyEnv === 'string' && REF_RE.test(lastGoodConfig.apiKeyEnv.trim())
        ? lastGoodConfig.apiKeyEnv.trim()
        : DEFAULT_API_KEY_ENV
      let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
      if (!apiKey) apiKey = await resolveStoredKey(ref)
      if (!apiKey && typeof lastGoodConfig.apiKey === 'string') apiKey = lastGoodConfig.apiKey.trim()

      const result = await testModel({
        baseURL: base.baseURL,
        api,
        apiKey,
        headers: lastGoodConfig.headers,
        model,
        timeoutMs: TEST_TIMEOUT_MS,
      })
      if (result.ok) pushEvent('success', `模型测试通过：${model}（${result.latencyMs ?? 0} ms）`)
      else pushEvent('warn', `模型测试失败：${model} · ${result.error}`)
      return sendJson(res, 200, result)
    }

    async function handleSave(req, res) {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: '仅支持 POST' })
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '拒绝跨源请求' })
      let body
      try { body = await readJsonBody(req) } catch (error) {
        return sendJson(res, error?.statusCode || 400, { ok: false, error: error?.message || '请求体解析失败' })
      }
      if (!isPlainObject(body)) return sendJson(res, 400, { ok: false, error: '请求体必须是 JSON 对象' })

      const existing = isPlainObject(lastGoodConfig) ? lastGoodConfig : {}
      const ref = typeof existing.apiKeyEnv === 'string' && REF_RE.test(existing.apiKeyEnv.trim())
        ? existing.apiKeyEnv.trim()
        : DEFAULT_API_KEY_ENV
      const provider = typeof existing.provider === 'string' && ROUTE_RE.test(existing.provider.trim())
        ? existing.provider.trim()
        : DEFAULT_ROUTE
      const displayName = typeof body.displayName === 'string' ? body.displayName : existing.displayName
      const api = typeof body.api === 'string' ? body.api : existing.api
      const baseURL = typeof body.baseURL === 'string' ? body.baseURL : existing.baseURL

      if (body.models !== undefined && !Array.isArray(body.models)) {
        return sendJson(res, 400, { ok: false, error: 'models 必须是数组' })
      }
      const existingModels = Array.isArray(existing.models) ? existing.models : []
      let models = existingModels
      if (Array.isArray(body.models)) {
        models = []
        for (const entry of body.models) {
          const raw = typeof entry === 'string' ? { id: entry } : entry
          if (!isPlainObject(raw)) {
            return sendJson(res, 400, { ok: false, error: 'models 的每一项必须是模型 ID 字符串或对象' })
          }
          const id = typeof raw.id === 'string' ? raw.id.trim() : ''
          if (!id) return sendJson(res, 400, { ok: false, error: 'models 的每一项都必须包含 id' })
          const prior = existingModels.find(item => (typeof item === 'string' ? item.trim() : item?.id) === id)
          const merged = isPlainObject(prior) ? { ...prior } : {}
          delete merged.id
          for (const key of MODEL_KEYS) {
            if (key === 'id') continue
            if (raw[key] !== undefined) merged[key] = raw[key]
          }
          models.push({ id, ...merged })
        }
      }

      const newKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
      const existingPlainKey = typeof existing.apiKey === 'string' ? existing.apiKey.trim() : ''
      const keyToStore = newKey || existingPlainKey

      const next = { ...existing, provider, displayName, api, baseURL, apiKeyEnv: ref, models }
      delete next.apiKey
      if (body.defaultModel !== undefined) {
        if (typeof body.defaultModel === 'string' && body.defaultModel.trim()) next.defaultModel = body.defaultModel.trim()
        else delete next.defaultModel
      }
      if (isPlainObject(next.headers)) {
        const cleaned = {}
        for (const [k, v] of Object.entries(next.headers)) {
          if (k.toLowerCase() !== 'authorization') cleaned[k] = v
        }
        if (Object.keys(cleaned).length > 0) next.headers = cleaned
        else delete next.headers
      }

      const normalized = normalizeConfig({ ...next, apiKey: keyToStore || '' })
      if (!normalized.ok) {
        pushEvent('warn', `保存被拒绝：${normalized.errors.join('；')}`)
        return sendJson(res, 400, { ok: false, errors: normalized.errors, error: normalized.errors.join('；') })
      }

      const oldKey = keyToStore ? await resolveStoredKey(ref) : ''
      if (keyToStore) {
        try {
          await ctx.credentials.set(ref, keyToStore)
        } catch (error) {
          const message = `写入凭据 ${ref} 失败：${error?.message ?? error}`
          log('warn', message)
          pushEvent('error', message)
          return sendJson(res, 500, { ok: false, error: message })
        }
      }

      let previousRaw
      try { previousRaw = fs.readFileSync(configPath, 'utf8') } catch { previousRaw = undefined }
      const serialized = `${JSON.stringify(next, null, 2)}\n`
      try {
        writeFileAtomic(configPath, serialized)
      } catch (error) {
        if (keyToStore && oldKey) {
          try { await ctx.credentials.set(ref, oldKey) } catch { /* ignore */ }
        }
        const message = `写入配置文件失败：${error?.message ?? error}`
        log('warn', message)
        pushEvent('error', message)
        return sendJson(res, 500, { ok: false, error: message })
      }

      const status = await reload('ui-save', true)
      if (!status.ok) {
        // 回滚文件与凭据，避免界面保存失败后留下半截配置
        try {
          if (previousRaw !== undefined) writeFileAtomic(configPath, previousRaw)
          else fs.rmSync(configPath, { force: true })
          if (keyToStore && oldKey) await ctx.credentials.set(ref, oldKey)
          await reload('ui-save-rollback', true)
        } catch { /* ignore */ }
        pushEvent('error', `保存后路由未就绪：${status.message}`)
        return sendJson(res, 400, { ok: false, error: status.message || '保存后路由未就绪', errors: status.errors || [], state: await buildState() })
      }

      pushEvent('success', `已保存并应用：${status.displayName}（${status.models?.length ?? 0} 个模型）`)
      return sendJson(res, 200, {
        ok: true,
        message: keyToStore ? '已保存并应用，API Key 已写入 DSH 凭据存储' : '已保存并应用',
        state: await buildState(),
      })
    }

    registerRoute(`${ROUTE_PREFIX}/state`, handleState)
    registerRoute(`${ROUTE_PREFIX}/discover`, handleDiscover)
    registerRoute(`${ROUTE_PREFIX}/save`, handleSave)
    registerRoute(`${ROUTE_PREFIX}/test-model`, handleTestModel)
  }

  ctx.effect(() => {
    // 启动时加载一次
    void reload('startup')

    // 目录监听（编辑器保存配置时通常是 rename/change 事件）
    try {
      watcher = fs.watch(path.dirname(configPath), (_event, filename) => {
        if (!filename || filename.toString().toLowerCase() === path.basename(configPath).toLowerCase()) {
          schedule('watch')
        }
      })
      watcher.on('error', () => { /* 监听失败时仍有轮询兜底 */ })
    } catch (error) {
      log('warn', `无法监听配置目录，改用轮询：${error?.message ?? error}`)
    }

    // 轮询兜底（某些文件系统上 fs.watch 不触发）
    pollTimer = setInterval(() => {
      try {
        const stat = fs.statSync(configPath)
        const key = `${stat.mtimeMs}:${stat.size}`
        if (key !== lastStat) {
          lastStat = key
          schedule('poll')
        }
      } catch {
        /* 文件暂时不存在，等下次轮询 */
      }
    }, 3000)
    if (typeof pollTimer.unref === 'function') pollTimer.unref()

    return () => {
      disposed = true
      reloadSeq += 1
      if (debounceTimer) clearTimeout(debounceTimer)
      if (pollTimer) clearInterval(pollTimer)
      try { watcher?.close() } catch { /* ignore */ }
      try { registration?.() } catch { /* ignore */ }
      registration = undefined
      registeredProvider = undefined
    }
  })

  // 可选：挂载侧边栏控制台的本地接口。webServer 不存在时插件仍可作为纯配置路由工作。
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], (child) => {
        try {
          registerRoutes(child)
        } catch (error) {
          log('warn', `注册可视化接口失败：${error?.message ?? error}`)
        }
      })
    } catch (error) {
      log('warn', `注入 webServer 失败：${error?.message ?? error}`)
    }
  }
}
