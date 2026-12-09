import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { WORKBENCH_CLIENTS as CLIENTS } from '../../src/workbench-clients.js'
import { createAgentConfig } from './agent-config.mjs'

const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
const regular = file => { try { return fs.statSync(file).isFile() } catch { return false } }
let packagedCodex = { at: 0, executable: '' }

function packagedCodexExecutable(env) {
  if (Date.now() - packagedCodex.at < 60_000) return packagedCodex.executable
  let executable = ''
  try {
    const powershell = path.win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const locations = JSON.parse(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "@(Get-AppxPackage -Name 'OpenAI.Codex'; Get-AppxPackage -Name 'OpenAI.ChatGPT-Desktop') | Select-Object -ExpandProperty InstallLocation | ConvertTo-Json -Compress",
    ], { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }))
    const roots = Array.isArray(locations) ? locations : [locations]
    executable = roots.filter(root => typeof root === 'string').flatMap(root =>
      ['app/ChatGPT.exe', 'app/Codex.exe', 'ChatGPT.exe', 'Codex.exe'].map(name => path.join(root, name))).find(regular) ?? ''
  } catch { /* Packaged app detection is optional; explicit paths still work. */ }
  packagedCodex = { at: Date.now(), executable }
  return executable
}

/**
 * 插件态（班底托管）下，宿主用自带 npm 把 CLI 装进私有 prefix：
 * `<宿主数据目录>/npm-global`。插件进程继承不到这段 PATH，只能按数据目录反推
 * （数据目录形如 `<宿主数据目录>/externals/<id>-data`）。
 */
function hostNpmPrefix(dataDir) {
  if (typeof dataDir !== 'string' || dataDir === '') return ''
  const prefix = path.resolve(dataDir, '..', '..', 'npm-global')
  return fs.existsSync(prefix) ? prefix : ''
}

function findExecutable(client, env, platform, home, dataDir) {
  const suffixes = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const paths = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  const hostPrefix = hostNpmPrefix(dataDir)
  // POSIX 的 npm prefix 把可执行文件放在 bin/ 下；Windows 直接放 prefix 根目录。
  if (hostPrefix) paths.unshift(platform === 'win32' ? hostPrefix : path.join(hostPrefix, 'bin'))
  // A desktop row must resolve to an application bundle/package. PATH is only
  // searched for CLI rows; otherwise codex.exe can masquerade as Codex Desktop.
  const candidates = client.kind === 'desktop'
    ? []
    : paths.flatMap(root => suffixes.map(suffix => path.join(root.replace(/^"|"$/g, ''), client.command + suffix)))
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    const programs = path.join(local, 'Programs')

    if (client.id === 'codex-desktop') {
      candidates.unshift(path.join(programs, 'Codex', 'Codex.exe'), path.join(local, 'Codex', 'Codex.exe'),
        path.join(programs, 'ChatGPT', 'ChatGPT.exe'), path.join(local, 'OpenAI', 'Codex', 'Codex.exe'))
      if (process.platform === 'win32' && env === process.env) candidates.unshift(packagedCodexExecutable(env))
    }
    if (client.id === 'deepseek-harness') {
      candidates.unshift(path.join(programs, 'DeepSeek Harness', 'DeepSeek Harness.exe'),
        path.join(local, 'DeepSeek Harness', 'DeepSeek Harness.exe'))
    }
    if (client.kind === 'cli') candidates.push(path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm', `${client.command}.cmd`))
  } else if (platform === 'darwin' && client.kind === 'desktop') {
    const app = client.id === 'codex-desktop' ? 'Codex' : client.command
    for (const root of ['/Applications', path.join(home, 'Applications')]) {
      for (const binary of [app, client.command]) candidates.unshift(path.join(root, `${app}.app`, 'Contents', 'MacOS', binary))
    }
  }
  return candidates.find(regular) ?? ''
}

/** 检测本机客户端；接入时把网关写进客户端自己的配置文件，断开时还原。 */
export function createWorkbench({ home = os.homedir(), env = process.env, platform = process.platform, dataDir, info, key, modelRows, combos } = {}) {
  const definition = id => CLIENTS.find(client => client.id === id)
  const clientFor = id => {
    const source = definition(id)
    if (!source) throw error('未知客户端')
    const executable = findExecutable(source, env, platform, home, dataDir)
    return { ...source, executable, installed: Boolean(executable && regular(executable)) }
  }
  const agents = typeof dataDir === 'string' && dataDir !== ''
    && typeof info === 'function' && typeof key === 'function' && typeof modelRows === 'function'
    ? createAgentConfig({ home, env, dataDir, key, baseUrl: () => info().baseUrl ?? '', models: () => modelRows(), combos: () => combos?.() ?? [] })
    : null
  const connection = id => {
    if (agents === null || !agents.supported(id) || !definition(id)) return null
    try { return agents.status(id) } catch { return null }
  }
  function clients() {
    if (agents !== null) { try { agents.sync() } catch { /* 空目录或损坏的客户端配置不改写 */ } }
    return CLIENTS.map(row => ({
      ...clientFor(row.id),
      supported: Boolean(agents?.supported(row.id)),
      connection: connection(row.id),
    }))
  }
  return {
    clients,
    connect({ id, model } = {}) {
      if (agents === null) throw error('此部署不支持写入客户端配置')
      return agents.connect(id, model)
    },
    disconnect({ id } = {}) {
      if (agents === null) throw error('此部署不支持写入客户端配置')
      return agents.disconnect(id)
    },
    /* 断开预览：只读快照对比，给前端 magpie 风格的确认框用。 */
    disconnectPreview({ id } = {}) {
      if (agents === null) throw error('此部署不支持写入客户端配置')
      return agents.preview(id)
    },
    /* 模型目录刷新后，把最新目录（含积分倍率）重写进 Codex 名单文件。 */
    refreshCatalog() { return agents?.refreshCatalog() ?? false },
    async dispose() {},
  }
}
