// 插件逻辑离线测试：用假的 ctx 验证注册、凭据写入、热更新、错误回退与清理。
// 运行：ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" tests/run_plugin_tests.cjs
// （由 run_plugin_tests.cjs 复制到 ASCII 临时目录再 import，规避 Electron 对中文路径的 ESM 限制）
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const plugin = await import(pathToFileURL(path.join(HERE, '..', 'index.js')).href)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, timeout = 5000, label = 'condition') {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await predicate()) return
    await sleep(50)
  }
  throw new Error(`timeout waiting for ${label}`)
}

function baseConfig(overrides = {}) {
  return {
    provider: 'relay-station',
    displayName: '第三方中转站',
    api: 'openai-completions',
    baseURL: 'https://relay.test.com/v1',
    apiKeyEnv: 'RELAY_STATION_API_KEY',
    apiKey: 'sk-test-123456',
    defaultModel: 'gpt-4o-mini',
    models: [
      { id: 'gpt-4o-mini', name: 'GPT-4o mini', contextWindow: 128000, maxTokens: 16384, input: ['text'] },
      { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    ],
    compat: { maxTokensField: 'max_tokens' },
    ...overrides,
  }
}

// --------------------------------------------------------------------------- //
// 1) normalizeConfig 纯函数测试
// --------------------------------------------------------------------------- //
{
  const ok = plugin.normalizeConfig(baseConfig())
  assert.equal(ok.ok, true, JSON.stringify(ok.errors))
  assert.equal(ok.provider, 'relay-station')
  assert.equal(ok.apiKeyEnv, 'RELAY_STATION_API_KEY')
  assert.equal(ok.profile.baseURL, 'https://relay.test.com/v1')
  assert.equal(ok.profile.models.length, 2)
  assert.equal(ok.profile.apiKeyEnv, 'RELAY_STATION_API_KEY')
  assert.equal(ok.profile.apiKey, undefined)
  assert.equal(ok.profile.apiKey, undefined)
  assert.equal(ok.profile.compat.maxTokensField, 'max_tokens')

  const badPlaceholder = plugin.normalizeConfig(baseConfig({ baseURL: 'https://你的中转站域名/v1' }))
  assert.equal(badPlaceholder.ok, false)
  assert.match(badPlaceholder.errors.join(' '), /占位符/)

  const noModels = plugin.normalizeConfig(baseConfig({ models: [] }))
  assert.equal(noModels.ok, false)
  assert.match(noModels.errors.join(' '), /models/)

  const dup = plugin.normalizeConfig(baseConfig({ models: [{ id: 'a' }, { id: 'a' }] }))
  assert.equal(dup.ok, false)
  assert.match(dup.errors.join(' '), /重复/)

  const badRoute = plugin.normalizeConfig(baseConfig({ provider: 'Relay Station!' }))
  assert.equal(badRoute.ok, false)

  const badApi = plugin.normalizeConfig(baseConfig({ api: 'openai-compatible' }))
  assert.equal(badApi.ok, false)

  const keyNoRef = plugin.normalizeConfig(baseConfig({ apiKeyEnv: null }))
  assert.equal(keyNoRef.ok, false)
  assert.match(keyNoRef.errors.join(' '), /apiKeyEnv/)

  const noKeyAuth = plugin.normalizeConfig(baseConfig({ apiKeyEnv: '', apiKey: '' }))
  assert.equal(noKeyAuth.ok, true)
  assert.equal(noKeyAuth.profile.apiKeyEnv, undefined)

  const stripped = plugin.normalizeConfig(baseConfig({ headers: { Authorization: 'Bearer evil', 'X-Title': 'novel' } }))
  assert.equal(stripped.ok, true)
  assert.deepEqual(stripped.profile.headers, { 'X-Title': 'novel' })

  const stringModels = plugin.normalizeConfig(baseConfig({ models: ['m1', { id: ' m2 ', maxTokens: 100 }] }))
  assert.equal(stringModels.ok, true)
  assert.deepEqual(stringModels.profile.models, [{ id: 'm1' }, { id: 'm2', maxTokens: 100 }])

  const badTimeout = plugin.normalizeConfig(baseConfig({ timeoutMs: -5 }))
  assert.equal(badTimeout.ok, false)

  console.log('normalizeConfig: OK')
}

// --------------------------------------------------------------------------- //
// 2) apply()：注册、凭据、热更新、错误回退、清理
// --------------------------------------------------------------------------- //
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-plugin-test-'))
  const configPath = path.join(dir, 'relay.config.json')
  const statusPath = path.join(dir, 'relay.status.json')
  fs.writeFileSync(configPath, JSON.stringify(baseConfig(), null, 2))

  const prevEnv = process.env.DSH_RELAY_STATION_CONFIG
  process.env.DSH_RELAY_STATION_CONFIG = configPath

  const calls = { register: [], replace: [], disposed: 0 }
  const creds = new Map()
  let cleanup
  let registrationLive = false
  const ctx = {
    piAiProviders: {
      register(provider, profile) {
        calls.register.push({ provider, profile: structuredClone(profile) })
        registrationLive = true
        const handle = () => {
          if (registrationLive) {
            registrationLive = false
            calls.disposed += 1
          }
        }
        handle.replace = (next) => {
          if (!registrationLive) throw new Error('registration already withdrawn')
          calls.replace.push({ provider, profile: structuredClone(next) })
        }
        return handle
      },
    },
    credentials: {
      async set(ref, value) { creds.set(ref, value) },
      async resolve(ref) {
        return creds.has(ref) ? { value: creds.get(ref), source: 'store' } : undefined
      },
    },
    effect(fn) { cleanup = fn() },
  }

  try {
    plugin.apply(ctx, {})
    await waitFor(() => calls.register.length === 1, 5000, 'initial register')
    assert.equal(calls.register[0].provider, 'relay-station')
    assert.equal(calls.register[0].profile.displayName, '第三方中转站')
    assert.equal(calls.register[0].profile.baseURL, 'https://relay.test.com/v1')
    assert.equal(calls.register[0].profile.apiKeyEnv, 'RELAY_STATION_API_KEY')
    assert.deepEqual(calls.register[0].profile.models.map((m) => m.id), ['gpt-4o-mini', 'deepseek-chat'])
    assert.equal(calls.register[0].profile.models[0].contextWindow, 128000)
    assert.equal(creds.get('RELAY_STATION_API_KEY'), 'sk-test-123456')

    await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')).ok === true } catch { return false }
    }, 5000, 'status ok')
    const status1 = JSON.parse(fs.readFileSync(statusPath, 'utf8'))
    assert.equal(status1.provider, 'relay-station')
    assert.deepEqual(status1.models, ['gpt-4o-mini', 'deepseek-chat'])
    assert.equal(status1.credentialConfigured, true)
    assert.equal(status1.credentialRef, 'RELAY_STATION_API_KEY')
    assert.equal(status1.configPath, configPath)
    assert.ok(!JSON.stringify(status1).includes('sk-test-123456'), 'status file must not contain api key')

    // --- 热更新：新增模型、改密钥 ---
    const next = baseConfig({ apiKey: 'sk-test-654321', displayName: '我的中转站' })
    next.models.push({ id: 'gpt-4o', name: 'GPT-4o', input: ['text', 'image'] })
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2))
    await waitFor(() => calls.replace.length >= 1, 5000, 'hot replace')
    const replaced = calls.replace.at(-1)
    assert.equal(replaced.provider, 'relay-station')
    assert.equal(replaced.profile.displayName, '我的中转站')
    assert.deepEqual(replaced.profile.models.map((m) => m.id), ['gpt-4o-mini', 'deepseek-chat', 'gpt-4o'])
    assert.deepEqual(replaced.profile.models[2].input, ['text', 'image'])
    assert.equal(creds.get('RELAY_STATION_API_KEY'), 'sk-test-654321')
    await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')).models?.length === 3 } catch { return false }
    }, 5000, 'status after hot update')

    // --- 非法 JSON：保留旧路由，状态标红 ---
    const replaceCountBefore = calls.replace.length
    fs.writeFileSync(configPath, '{ broken json')
    await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')).ok === false } catch { return false }
    }, 5000, 'status invalid json')
    const statusBad = JSON.parse(fs.readFileSync(statusPath, 'utf8'))
    assert.equal(statusBad.stage, 'config')
    assert.match(statusBad.message, /不是合法 JSON/)
    assert.equal(calls.replace.length, replaceCountBefore, 'invalid json must not replace route')
    assert.equal(registrationLive, true)

    // --- 占位符配置：保留旧路由 ---
    fs.writeFileSync(configPath, JSON.stringify(baseConfig({ baseURL: 'https://你的中转站域名/v1' }), null, 2))
    await waitFor(() => {
      try {
        const s = JSON.parse(fs.readFileSync(statusPath, 'utf8'))
        return s.ok === false && /占位符/.test(s.message)
      } catch { return false }
    }, 5000, 'status placeholder')
    assert.equal(calls.replace.length, replaceCountBefore, 'invalid config must not replace route')
    assert.equal(registrationLive, true)

    // --- 恢复合法配置：重新热更新 ---
    fs.writeFileSync(configPath, JSON.stringify(baseConfig({ displayName: '恢复后的中转站' }), null, 2))
    await waitFor(() => calls.replace.length > replaceCountBefore, 5000, 'recover replace')
    assert.equal(calls.replace.at(-1).profile.displayName, '恢复后的中转站')
    assert.equal(creds.get('RELAY_STATION_API_KEY'), 'sk-test-123456')
    await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')).ok === true } catch { return false }
    }, 5000, 'status recovered')

    // --- 改路由名：撤销旧注册并注册新路由 ---
    const disposedBefore = calls.disposed
    fs.writeFileSync(configPath, JSON.stringify(baseConfig({ provider: 'my-relay' }), null, 2))
    await waitFor(() => calls.register.length === 2, 5000, 'register new provider')
    assert.equal(calls.register.at(-1).provider, 'my-relay')
    assert.equal(calls.disposed, disposedBefore + 1)
    assert.equal(registrationLive, true)
    await waitFor(() => {
      try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')).provider === 'my-relay' } catch { return false }
    }, 5000, 'status new provider')

    // --- 清理：撤销注册 ---
    const disposedBeforeCleanup = calls.disposed
    cleanup()
    assert.equal(calls.disposed, disposedBeforeCleanup + 1)
    assert.equal(registrationLive, false)
    assert.ok(fs.existsSync(statusPath))
  } finally {
    try { cleanup?.() } catch { /* ignore */ }
    if (prevEnv === undefined) delete process.env.DSH_RELAY_STATION_CONFIG
    else process.env.DSH_RELAY_STATION_CONFIG = prevEnv
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log('apply lifecycle: OK')
}

// --------------------------------------------------------------------------- //
// 3) discoverModels / testModel：用本地 mock 中转站验证四种协议与错误处理
// --------------------------------------------------------------------------- //
{
  const state = { requests: [] }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      let json
      try { json = body ? JSON.parse(body) : undefined } catch { json = undefined }
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body: json })
      const send = (status, payload) => {
        if (res.writableEnded) return
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(payload))
      }
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname

      if (req.method === 'GET' && pathname === '/v1/models') {
        const auth = req.headers.authorization || ''
        if (auth === 'Bearer sk-wrong' || !auth) return send(401, { error: { message: 'Invalid API key' } })
        return send(200, {
          object: 'list',
          data: [
            { id: 'gpt-4o-mini', owned_by: 'openai', context_window: 128000 },
            { id: 'claude-3-5-sonnet', display_name: 'Claude 3.5 Sonnet', context_window: 200000, max_output_tokens: 8192 },
            { id: 'text-embedding-3-small', type: 'embedding' },
            { id: 'gpt-4o-mini' },
          ],
        })
      }
      if (req.method === 'GET' && pathname === '/v1/envelope/models') {
        return send(200, { error: { message: 'quota exceeded' } })
      }
      if (req.method === 'GET' && pathname === '/v1/slow/models') {
        return setTimeout(() => send(200, { data: [{ id: 'slow-model' }] }), 300)
      }
      if (req.method === 'POST' && pathname === '/v1/chat/completions') {
        const model = json?.model
        if (model === 'retry-model' && json?.max_tokens !== undefined) {
          return send(400, { error: { message: 'max_tokens is not supported; use max_completion_tokens' } })
        }
        if (model === 'fail-model') return send(200, { error: { message: 'model not found' } })
        return send(200, {
          choices: [{ message: { role: 'assistant', content: 'OK' } }],
          usage: { prompt_tokens: 5, completion_tokens: 1 },
        })
      }
      if (req.method === 'POST' && pathname === '/v1/responses') {
        return send(200, { output_text: 'OK', usage: { input_tokens: 3, output_tokens: 1 } })
      }
      if (req.method === 'POST' && pathname === '/v1/messages') {
        if (!req.headers['x-api-key']) return send(401, { error: { message: 'missing x-api-key' } })
        return send(200, {
          content: [{ type: 'text', text: 'OK' }],
          usage: { input_tokens: 4, output_tokens: 2 },
        })
      }
      if (req.method === 'POST' && pathname.startsWith('/v1beta/models/') && pathname.endsWith(':generateContent')) {
        if (!req.headers['x-goog-api-key']) return send(401, { error: { message: 'missing x-goog-api-key' } })
        return send(200, {
          candidates: [{ content: { parts: [{ text: 'OK' }] } }],
          usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 },
        })
      }
      return send(404, { error: { message: 'not found' } })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  try {
    const disc = await plugin.discoverModels({ baseURL: `${base}/v1`, api: 'openai-completions', apiKey: 'sk-test' })
    assert.equal(disc.ok, true, disc.error)
    assert.deepEqual(disc.models.map((m) => m.id), ['gpt-4o-mini', 'claude-3-5-sonnet'])
    assert.equal(disc.models[0].contextWindow, 128000)
    assert.equal(disc.models[0].ownedBy, 'openai')
    assert.equal(disc.models[1].name, 'Claude 3.5 Sonnet')
    assert.equal(disc.models[1].maxTokens, 8192)

    const wrong = await plugin.discoverModels({ baseURL: `${base}/v1`, api: 'openai-completions', apiKey: 'sk-wrong' })
    assert.equal(wrong.ok, false)
    assert.match(wrong.error, /认证失败/)
    assert.ok(!wrong.error.includes('sk-wrong'), 'error must redact api key')

    const envelope = await plugin.discoverModels({ baseURL: `${base}/v1/envelope`, api: 'openai-completions', apiKey: 'sk-test' })
    assert.equal(envelope.ok, false)
    assert.match(envelope.error, /quota exceeded/)

    const timeout = await plugin.discoverModels({ baseURL: `${base}/v1/slow`, api: 'openai-completions', apiKey: 'sk-test', timeoutMs: 60 })
    assert.equal(timeout.ok, false)
    assert.match(timeout.error, /超时/)

    const chat = await plugin.testModel({ baseURL: `${base}/v1`, api: 'openai-completions', model: 'gpt-4o-mini', apiKey: 'sk-test' })
    assert.equal(chat.ok, true, chat.error)
    assert.equal(chat.reply, 'OK')
    assert.deepEqual(chat.usage, { inputTokens: 5, outputTokens: 1 })

    const retry = await plugin.testModel({ baseURL: `${base}/v1`, api: 'openai-completions', model: 'retry-model', apiKey: 'sk-test' })
    assert.equal(retry.ok, true, retry.error)
    const retryRequests = state.requests.filter((r) => r.url === '/v1/chat/completions' && r.body?.model === 'retry-model')
    assert.equal(retryRequests.length, 2)
    assert.equal(retryRequests[0].body.max_tokens, 64)
    assert.equal(retryRequests[1].body.max_completion_tokens, 64)
    assert.equal(retryRequests[1].body.max_tokens, undefined)

    const failed = await plugin.testModel({ baseURL: `${base}/v1`, api: 'openai-completions', model: 'fail-model', apiKey: 'sk-test' })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /model not found/)

    const responses = await plugin.testModel({ baseURL: `${base}/v1`, api: 'openai-responses', model: 'gpt-5', apiKey: 'sk-test' })
    assert.equal(responses.ok, true, responses.error)
    assert.equal(responses.reply, 'OK')

    const anthropic = await plugin.testModel({ baseURL: `${base}/v1`, api: 'anthropic-messages', model: 'claude-3-5-sonnet', apiKey: 'sk-ant' })
    assert.equal(anthropic.ok, true, anthropic.error)
    assert.equal(anthropic.reply, 'OK')

    const google = await plugin.testModel({ baseURL: `${base}/v1beta`, api: 'google-generative-ai', model: 'gemini-test', apiKey: 'sk-google' })
    assert.equal(google.ok, true, google.error)
    assert.equal(google.reply, 'OK')

    console.log('discoverModels/testModel: OK')

    // ----------------------------------------------------------------------- //
    // 4) apply() + webServer 路由集成：state / discover / save / test-model
    // ----------------------------------------------------------------------- //
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-http-test-'))
      const configPath = path.join(dir, 'relay.config.json')
      const statusPath = path.join(dir, 'relay.status.json')
      fs.writeFileSync(configPath, JSON.stringify(baseConfig({ baseURL: `${base}/v1` }), null, 2))

      const prevEnv = process.env.DSH_RELAY_STATION_CONFIG
      process.env.DSH_RELAY_STATION_CONFIG = configPath

      const routes = new Map()
      const routeDisposers = []
      const calls = { register: [], replace: [], disposed: 0 }
      const creds = new Map()
      let cleanup
      let registrationLive = false
      const fakeChild = {
        webServer: {
          register(route) {
            assert.equal(route.kind, 'exact')
            routes.set(route.path, route.handler)
            return () => { routes.delete(route.path) }
          },
        },
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') routeDisposers.push(dispose)
        },
      }
      const ctx = {
        piAiProviders: {
          register(provider, profile) {
            calls.register.push({ provider, profile: structuredClone(profile) })
            registrationLive = true
            const handle = () => {
              if (registrationLive) {
                registrationLive = false
                calls.disposed += 1
              }
            }
            handle.replace = (next) => {
              if (!registrationLive) throw new Error('registration already withdrawn')
              calls.replace.push({ provider, profile: structuredClone(next) })
            }
            return handle
          },
        },
        credentials: {
          async set(ref, value) { creds.set(ref, value) },
          async resolve(ref) {
            return creds.has(ref) ? { value: creds.get(ref), source: 'store' } : undefined
          },
        },
        effect(fn) { cleanup = fn() },
        inject(deps, callback) {
          assert.deepEqual(deps, ['webServer'])
          callback(fakeChild)
        },
      }

      const makeReq = (method, body, headers = {}) => {
        const req = new PassThrough()
        req.method = method
        req.headers = headers
        process.nextTick(() => {
          if (body !== undefined) req.write(JSON.stringify(body))
          req.end()
        })
        return req
      }
      const makeRes = () => ({
        statusCode: 0,
        headers: {},
        body: '',
        writableEnded: false,
        writeHead(status, headers) { this.statusCode = status; this.headers = headers || {}; return this },
        end(text) { this.body = text === undefined ? '' : String(text); this.writableEnded = true; return this },
      })
      const invoke = async (routePath, { method = 'GET', body, headers = {} } = {}) => {
        const handler = routes.get(routePath)
        assert.ok(handler, `missing route ${routePath}`)
        const req = makeReq(method, body, { host: '127.0.0.1:61381', ...headers })
        const res = makeRes()
        handler(req, res)
        await waitFor(() => res.writableEnded, 5000, `response for ${routePath}`)
        return { status: res.statusCode, headers: res.headers, data: JSON.parse(res.body || '{}') }
      }

      try {
        plugin.apply(ctx, {})
        await waitFor(() => calls.register.length === 1, 5000, 'register for http test')
        await waitFor(() => routes.size === 4, 5000, 'routes registered')
        assert.equal(creds.get('RELAY_STATION_API_KEY'), 'sk-test-123456')
        await waitFor(() => {
          try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')).ok === true } catch { return false }
        }, 5000, 'status ready for http test')

        const stateRes = await invoke('/plugins/dsh-relay-station/state')
        assert.equal(stateRes.status, 200)
        assert.equal(stateRes.data.ok, true)
        const st = stateRes.data.state
        assert.equal(st.status.ok, true)
        assert.equal(st.config.baseURL, `${base}/v1`)
        assert.equal(st.config.apiKey, undefined)
        assert.equal(st.keyConfigured, true)
        assert.equal(st.keySource, 'credential')
        assert.ok(!JSON.stringify(st).includes('sk-test-123456'), 'state must not leak key')
        assert.ok(Array.isArray(st.events) && st.events.length > 0)
        assert.equal(st.meta.routePrefix, '/plugins/dsh-relay-station')
        assert.equal(st.meta.version, '1.1.0')

        const discRes = await invoke('/plugins/dsh-relay-station/discover', {
          method: 'POST',
          body: { baseURL: `${base}/v1`, api: 'openai-completions' },
        })
        assert.equal(discRes.status, 200)
        assert.equal(discRes.data.ok, true, discRes.data.error)
        assert.deepEqual(discRes.data.models.map((m) => m.id), ['gpt-4o-mini', 'claude-3-5-sonnet'])

        const saveRes = await invoke('/plugins/dsh-relay-station/save', {
          method: 'POST',
          body: {
            displayName: '界面保存的中转站',
            baseURL: `${base}/v1`,
            api: 'openai-completions',
            apiKey: 'sk-new-key-999999',
            models: ['gpt-4o-mini', { id: 'deepseek-chat', name: 'DeepSeek Chat', contextWindow: 64000 }],
          },
        })
        assert.equal(saveRes.status, 200, JSON.stringify(saveRes.data))
        assert.equal(saveRes.data.ok, true)
        const saved = saveRes.data.state
        assert.equal(saved.config.displayName, '界面保存的中转站')
        assert.equal(saved.config.apiKey, undefined)
        assert.equal(saved.keyConfigured, true)
        const savedGpt = saved.config.models.find((m) => m.id === 'gpt-4o-mini')
        assert.equal(savedGpt.contextWindow, 128000, 'existing model metadata should be preserved')
        const savedDs = saved.config.models.find((m) => m.id === 'deepseek-chat')
        assert.equal(savedDs.name, 'DeepSeek Chat')
        assert.equal(savedDs.contextWindow, 64000)
        assert.equal(creds.get('RELAY_STATION_API_KEY'), 'sk-new-key-999999')
        const disk = fs.readFileSync(configPath, 'utf8')
        assert.ok(!disk.includes('sk-new-key-999999'), 'config file must not contain api key')
        assert.ok(!disk.includes('sk-test-123456'), 'old plaintext key must be removed')
        assert.equal(JSON.parse(disk).models.length, 2)
        assert.ok(calls.replace.length >= 1)
        assert.equal(calls.replace.at(-1).profile.displayName, '界面保存的中转站')

        const testRes = await invoke('/plugins/dsh-relay-station/test-model', {
          method: 'POST',
          body: { model: 'gpt-4o-mini' },
        })
        assert.equal(testRes.status, 200)
        assert.equal(testRes.data.ok, true, testRes.data.error)
        assert.equal(testRes.data.reply, 'OK')
        assert.deepEqual(testRes.data.usage, { inputTokens: 5, outputTokens: 1 })

        const beforeInvalid = fs.readFileSync(configPath, 'utf8')
        const beforeReplace = calls.replace.length
        const invalidRes = await invoke('/plugins/dsh-relay-station/save', {
          method: 'POST',
          body: { displayName: 'x', baseURL: `${base}/v1`, api: 'openai-completions', models: [] },
        })
        assert.equal(invalidRes.status, 400)
        assert.equal(invalidRes.data.ok, false)
        assert.match(invalidRes.data.error, /models/)
        assert.equal(fs.readFileSync(configPath, 'utf8'), beforeInvalid)
        assert.equal(calls.replace.length, beforeReplace)
        assert.equal(creds.get('RELAY_STATION_API_KEY'), 'sk-new-key-999999')

        const cross = await invoke('/plugins/dsh-relay-station/save', {
          method: 'POST',
          body: {},
          headers: { origin: 'http://evil.example', host: '127.0.0.1:61381' },
        })
        assert.equal(cross.status, 403)

        const wrongMethod = await invoke('/plugins/dsh-relay-station/save', { method: 'GET' })
        assert.equal(wrongMethod.status, 405)

        const notObject = await invoke('/plugins/dsh-relay-station/save', { method: 'POST', body: 'not-json' })
        assert.equal(notObject.status, 400)

        const eventsAfter = (await invoke('/plugins/dsh-relay-station/state')).data.state.events
        assert.ok(eventsAfter.some((event) => /检测连接成功/.test(event.message)))
        assert.ok(eventsAfter.some((event) => /已保存并应用/.test(event.message)))
        assert.ok(eventsAfter.some((event) => /模型测试通过/.test(event.message)))
        assert.ok(!JSON.stringify(eventsAfter).includes('sk-new-key-999999'))
      } finally {
        try { cleanup?.() } catch { /* ignore */ }
        for (const dispose of routeDisposers) {
          try { dispose() } catch { /* ignore */ }
        }
        if (prevEnv === undefined) delete process.env.DSH_RELAY_STATION_CONFIG
        else process.env.DSH_RELAY_STATION_CONFIG = prevEnv
        fs.rmSync(dir, { recursive: true, force: true })
      }
      console.log('webServer routes: OK')
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

// --------------------------------------------------------------------------- //
// 5) client.js：模块加载、slot 注册（无需浏览器，用 React 桩）
// --------------------------------------------------------------------------- //
{
  const code = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8')
  let captured
  const fakeWindow = { __ModuleLoader__: { load(definition) { captured = definition } } }
  new Function('window', code)(fakeWindow)
  assert.ok(captured, 'client.js should register with __ModuleLoader__')
  assert.equal(captured.id, '@local/dsh-relay-station')
  const ReactStub = {
    createElement() { return null },
    useState(value) { return [value, () => {}] },
    useEffect() {},
    useMemo(fn) { return fn() },
    useRef(value) { return { current: value } },
    useCallback(fn) { return fn },
  }
  const client = captured.factory((name) => {
    assert.equal(name, 'react')
    return ReactStub
  })
  assert.deepEqual(client.inject, ['slots'])
  const registered = []
  client.apply({
    slots: {
      inject(name, fn) { assert.ok(name === 'sidebar.panellist' || name === 'main'); fn() },
      register(options, component) { registered.push({ options, component }); return () => {} },
    },
  })
  assert.equal(registered.length, 2)
  const sidebar = registered.find((item) => item.options.name === 'sidebar.panellist')
  assert.equal(sidebar.options.id, 'relay-station-panel')
  assert.equal(sidebar.options.order, 65)
  assert.equal(sidebar.options.label, '中转站')
  assert.equal(typeof sidebar.component, 'function')
  const main = registered.find((item) => item.options.name === 'main')
  assert.equal(main.options.key, 'relay-station-panel')
  assert.equal(typeof main.component, 'function')
  console.log('client module: OK')
}

console.log('ALL PLUGIN TESTS PASSED')
