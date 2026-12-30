// 运行插件逻辑测试的入口。
// Electron 作为 Node 运行时，其 ESM 加载器不兼容含中文的路径；这里把插件和测试复制到
// ASCII 临时目录再动态 import，跑完清理。
// 用法：ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" tests/run_plugin_tests.cjs
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..')
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-station-plugin-test-'))

async function main() {
  fs.copyFileSync(path.join(root, 'index.js'), path.join(stage, 'index.js'))
  fs.copyFileSync(path.join(root, 'client.js'), path.join(stage, 'client.js'))
  fs.copyFileSync(path.join(root, 'package.json'), path.join(stage, 'package.json'))
  fs.mkdirSync(path.join(stage, 'tests'))
  fs.copyFileSync(path.join(__dirname, 'test_plugin.mjs'), path.join(stage, 'tests', 'test_plugin.mjs'))
  await import(pathToFileURL(path.join(stage, 'tests', 'test_plugin.mjs')).href)
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    try {
      fs.rmSync(stage, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })
