/**
 * The sidebar is the only list of core pages — nothing may restate it.
 *
 * 2.7.1 的「模型工作台」是个死入口：侧边栏有这一项，`App` 的 `host.navigate`
 * 却拿另一份手写数组当白名单，`navigate('workspace')` 被 `includes` 直接短路，
 * 于是点击无反应、无报错、无 loading（#678）。该模块此后整体移除，这里同时
 * 钉住「被移除的页面不得再出现在任何导航或路由里」。
 *
 * 插件中心也已在独立端下线：内置账号渠道、供应商与客户端启动器各自拥有
 * 独立页面，运行时插件页不再存在。这里校验的是：
 *
 * 1. 核心导航没有重复条目，每项都有 id；
 * 2. `navigationPages` 从 `CORE_NAVIGATION` 推导；
 * 3. 已移除的页面与插件页宿主不得回到导航或路由；
 * 4. `app.tsx` 用推导出的白名单，而不是自己写的第二份数组。
 *
 * 纯静态检查：不需要浏览器，也不构建前端产物。
 *
 * Run: node scripts/standalone-nav-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(fileURLToPath(new URL('..', import.meta.url)))
const frontend = path.join(root, 'packages', 'standalone', 'frontend')
const read = rel => fs.readFileSync(path.join(frontend, rel), 'utf8')

let checks = 0
const check = (name, run) => {
  checks++
  run()
  console.log(`ok  ${name}`)
}

const shell = read('components/shell.tsx')
const app = read('app.tsx')

check('the core navigation is a single declared list', () => {
  assert.match(shell, /const CORE_NAVIGATION: NavGroup\[\] = \[/)
  assert.match(shell, /export const navigationPages: Page\[\] = CORE_NAVIGATION\.flatMap/)
})

check('the core navigation has no duplicate ids and every entry names one', () => {
  const block = /const CORE_NAVIGATION: NavGroup\[\] = \[([\s\S]*?)\n\]/.exec(shell)
  assert.ok(block, 'CORE_NAVIGATION must be a literal array')
  const ids = [...block[1].matchAll(/\bid:\s*'([a-z-]+)'/g)].map(match => match[1])
  assert.ok(ids.length > 0)
  assert.equal(new Set(ids).size, ids.length, `duplicated: ${ids.filter((id, index) => ids.indexOf(id) !== index).join(', ')}`)
})

/* 原先的「渠道」一页在 3d887e3 拆成账号池 / 用量 / 日志三页（登录账号池、渠道用量、请求日志），
   这里跟着改成三页都必须在侧边栏里 —— 断言的是"可达"，不是"还叫 channels"。 */
check('the former built-ins keep their own pages', () => {
  for (const id of ['agents', 'providers', 'channels-accounts', 'channels-ledger', 'channels-logs']) {
    assert.ok(shell.includes(`id: '${id}'`), `${id} must stay reachable from the core sidebar`)
  }
})

check('the removed pages are gone from every navigation surface', () => {
  for (const [name, source] of [['shell.tsx', shell], ['app.tsx', app]]) {
    assert.doesNotMatch(source, /'workspace'/, `${name} must not route or list the removed workspace page`)
    assert.doesNotMatch(source, /模型工作台/, `${name} must not mention the removed module`)
    assert.doesNotMatch(source, /'plugins'/, `${name} must not route or list the retired plugin center`)
  }
  for (const name of ['workspace.tsx', 'workspace.css', 'plugins.tsx', 'plugin-page.tsx', 'plugins.css', 'plugin-page.css']) {
    assert.equal(fs.existsSync(path.join(frontend, name)), false, `${name} must be deleted`)
  }
})

check('the plugin page machinery is gone from the shell and the host', () => {
  assert.doesNotMatch(shell, /PluginPage/)
  assert.doesNotMatch(shell, /pageIdsFor|pageIcon|PAGE_ICONS/)
  assert.doesNotMatch(app, /PluginPage|pluginPages|summary\.plugins/)
})

check('App navigates against the derived list', () => {
  assert.match(app, /navigationPages\.includes\(next\)/)
  assert.doesNotMatch(app, /pageIds/)
})

console.log(`\nok ${checks}/${checks} navigation invariants hold`)