/**
 * 从独立端源码生成全部本地资源。
 *
 * 三种运行模式：
 *   默认       —— 一次性 build，写 web/，退出（生产 / 校验通过后发布）
 *   --watch    —— 常驻进程，Vite watch 源码变更后自动重新 build + 写 web/
 *                 配合 TOKEN_STATION_DEV_ASSETS=1 使用：宿主进程每次请求都重读磁盘，
 *                 改源码 → 保存 → Vite 自动重编 → 浏览器硬刷新即生效
 *   --check    —— 只读校验，磁盘产物与源码不一致时抛错（CI / pre-commit）
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const project = fileURLToPath(new URL('../packages/standalone/', import.meta.url))
const { build } = await import(pathToFileURL(require.resolve('vite', { paths: [project] })).href)
const directory = new URL('../packages/standalone/web/', import.meta.url)

/** 将 vite build 的 output 整理成 Map<文件名, 内容 Buffer>。 */
function collectFiles(output) {
  const files = new Map()
  for (const chunk of output) {
    if (chunk.type === 'chunk') {
      files.set(chunk.fileName, Buffer.from(chunk.code))
    } else if (chunk.source !== undefined) {
      files.set(chunk.fileName, typeof chunk.source === 'string' ? Buffer.from(chunk.source) : chunk.source)
    }
  }
  return files
}

/** 把 files Map 写进 web/，维护 assets.json 清单 + 清理过期 hash 文件。 */
function emitFiles(files) {
  const assets = [...files.keys()].filter(name => name !== 'index.html').sort()
  if (assets.some(name => !/^[\w-]+\.(js|css)$/.test(name))) throw new Error(`构建产生了未支持的资源路径：${assets.join(', ')}`)
  files.set('assets.json', Buffer.from(JSON.stringify(assets, null, 2) + '\n'))
  const manifest = new URL('assets.json', directory)
  const previous = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')) : ['channels.js', 'channels.css']
  for (const [name, content] of files) fs.writeFileSync(new URL(name, directory), content)
  for (const name of new Set([...previous])) {
    if (/^[\w-]+\.(js|css)$/.test(name) && !files.has(name)) fs.rmSync(new URL(name, directory), { force: true })
  }
  const obsolete = fs.readdirSync(directory).filter(name => /^[\w-]+\.(js|css)$/.test(name) && !files.has(name))
  for (const name of obsolete) fs.rmSync(new URL(name, directory), { force: true })
  return assets
}

async function once() {
  const result = await build({ configFile: `${project}/vite.config.mjs`, logLevel: 'warn' })
  const output = Array.isArray(result) ? result.flatMap(v => v.output) : result.output
  const files = collectFiles(output)
  if (process.argv.includes('--check')) {
    const assets = [...files.keys()].filter(name => name !== 'index.html').sort()
    if (assets.some(name => !/^[\w-]+\.(js|css)$/.test(name))) throw new Error(`构建产生了未支持的资源路径：${assets.join(', ')}`)
    files.set('assets.json', Buffer.from(JSON.stringify(assets, null, 2) + '\n'))
    for (const [name, content] of files) {
      const file = new URL(name, directory)
      if (!fs.existsSync(file) || !fs.readFileSync(file).equals(content)) {
        throw new Error(`独立端资源需要重新生成：${name}`)
      }
    }
    console.log(`独立端资源一致：${assets.length} 个本地资源（--check）`)
  } else {
    const assets = emitFiles(files)
    console.log(`独立端页面生成一致：${assets.length} 个本地资源`)
  }
}

async function watch() {
  console.log('[tks-ui-watch] 启动 Vite watch，保存源码即自动重新构建……')
  console.log('[tks-ui-watch] 开发模式配合：export TOKEN_STATION_DEV_ASSETS=1（宿主进程每次请求重读磁盘）')
  const watcher = await build({
    configFile: `${project}/vite.config.mjs`,
    logLevel: 'info',
    build: {
      /** vite.config 里的 write:false 是单次 build 产物走内存；watch 模式要写磁盘 */
      emptyOutDir: false,
      watch: {},
    },
  })
  if (!watcher || typeof watcher !== 'object' || !watcher.on) {
    console.error('[tks-ui-watch] watch 模式返回值异常，退化为一次性构建')
    return once()
  }
  watcher.on('end', () => {
    // Vite watch 的 chunk 会通过 write 钩子落盘，这里只需要维护 assets.json 与清理
    try {
      const manifest = JSON.parse(fs.readFileSync(new URL('assets.json', directory), 'utf8'))
      console.log(`[tks-ui-watch] 已有 ${manifest.length} 个资源在磁盘，等下一次源码变更自动写入`)
    } catch {
      console.log('[tks-ui-watch] 首次构建正在写入……')
    }
  })
  watcher.on('error', err => { console.error('[tks-ui-watch] 构建失败：', err.message ?? err) })
  process.on('SIGINT', () => { watcher.close().finally(() => process.exit(0)) })
}

if (process.argv.includes('--watch')) {
  await watch()
} else {
  await once()
}
