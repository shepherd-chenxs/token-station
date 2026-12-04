#!/usr/bin/env node
/**
 * 打「给班底（bandi）用的绿色包」：`dist/token-station-standalone.zip`。
 *
 * ── 跟 `pack-standalone.mjs` 差在哪 ─────────────────────────────────
 * 那个是 macOS 本地验证包：内置一份 Node、用 `ditto` 打包、带 `start.command`。
 * 班底要的不是那个：
 *   · **不带 Node** —— 班底的安装包自己就带着一份（v22.21，满足本项目的 ^22.19）；
 *   · **不带壳、不带启动脚本** —— 班底用 `node packages/standalone/cli.mjs --port …` 拉起它；
 *   · **包根就是仓库结构** —— `packages/standalone/cli.mjs` 在 zip 的第一层，别套一层目录
 *     （班底解压到自己的目录后，就按这个相对路径找入口）。
 *
 * 文件清单**按目录收**（`src/`、`vendor/`、`packages/standalone/`，排掉 TS 源码与锁文件）。
 * 不抄 `pack-standalone.mjs` 那份手写清单 —— 它漏过 `gateway-keys.mjs`，
 * 装到人家机器上就是 `ERR_MODULE_NOT_FOUND`，而打包那一步一点错都不报。
 *
 * ── 用法 ─────────────────────────────────────────────────────────
 *   npm run build:standalone-ui      # 先出 UI 产物（web/ 不新鲜的话）
 *   node scripts/pack-for-bandi.mjs
 *
 * 产物挂到 GitHub Releases 之后，班底那张表里的地址（releases/latest/download/
 * token-station-standalone.zip）就会指向它。**别改文件名**，改了班底就 404。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { repositoryRoot } from './pack-standalone.mjs'

const NAME = 'token-station-standalone'

/* --------------------------------------------------------------- zip 写入
 * 不调系统工具：macOS 是 `ditto`、Windows 是 `tar.exe`，两边条目形状不一样
 * （还爱塞 `./` 和 `.DS_Store`）。这点代码换来两边同一个包，值。
 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c
  }
  return table
})()

function crc32(buf) {
  // Node 20.15+ / 22 自带；老版本走查表
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function zipOf(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const deflated = zlib.deflateRawSync(data, { level: 9 })
    // 压不小的（已经压过的图、wasm）就原样存，别再白费一层
    const useDeflate = deflated.length < data.length
    const body = useDeflate ? deflated : data
    const method = useDeflate ? 8 : 0

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // 解压需要的版本 2.0
    local.writeUInt16LE(0x0800, 6) // 名字是 UTF-8
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(Buffer.concat([local, nameBuf, body]))

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4) // made by unix
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38) // 普通文件 0644
    central.writeUInt32LE(offset, 42)
    centrals.push(Buffer.concat([central, nameBuf]))

    offset += 30 + nameBuf.length + body.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

/* ------------------------------------------------------------------ 打包 */

/**
 * 收哪些目录。
 *
 * **不复用 `standaloneSourceFiles()`**（那是 macOS 验证包的手写清单）——
 * 试过：它漏了 `gateway-keys.mjs`，装到人家机器上就是
 * `ERR_MODULE_NOT_FOUND`，而打包那一步一点错都不报。手写清单迟早跟代码走岔，
 * 这里改成"按目录收、按规则排"，漏不掉。
 */
const INCLUDE_DIRS = ['src', 'vendor', 'packages/standalone']
const SKIP_DIR = /(^|\/)(node_modules|frontend|\.git|dist|target|coverage)(\/|$)/
/** 运行期用不到的：TS/TSX 源码、sourcemap、锁文件、测试、类型声明 */
const SKIP_FILE = /(\.ts|\.tsx|\.map|\.lock|\.md)$|(^|\/)(package-lock\.json|tsconfig.*\.json|vite\.config\.mjs|components\.json|\.DS_Store)$/
const SKIP_TEST = /\.(test|spec)\.m?js$/

function collect(dir, root, out) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name)
    const rel = path.relative(root, full).split(path.sep).join('/')
    if (SKIP_DIR.test(rel) || SKIP_TEST.test(rel)) continue
    if (item.isDirectory()) collect(full, root, out)
    else if (!SKIP_FILE.test(rel)) out.push(rel)
  }
  return out
}

function main() {
  const repo = repositoryRoot
  const files = INCLUDE_DIRS.flatMap((d) => collect(path.join(repo, d), repo, []))
  // 包根就是仓库结构；version.json 是服务端运行时的版本真源，必须一起打进去。
  if (fs.existsSync(path.join(repo, 'version.json'))) files.push('version.json')
  if (fs.existsSync(path.join(repo, 'LICENSE'))) files.push('LICENSE')
  files.sort()

  const entries = files.map((rel) => ({ name: rel, data: fs.readFileSync(path.join(repo, rel)) }))

  /* 装完班底会自己校验这几样 —— 这里先拦一次，别让一个缺件的包发出去 */
  const required = ['packages/standalone/cli.mjs', 'src/core/runtime.js', 'packages/standalone/service.mjs',
    'packages/standalone/codex-base-prompt.mjs', 'version.json']
  const missing = required.filter((rel) => !entries.some((e) => e.name === rel))
  if (missing.length) {
    console.error(`包里会缺 ${missing.join('、')} —— 清单不对劲，先别发。`)
    process.exitCode = 1
    return
  }

  const dist = path.join(repo, 'dist')
  fs.mkdirSync(dist, { recursive: true })
  const archive = path.join(dist, `${NAME}.zip`)
  fs.writeFileSync(archive, zipOf(entries))

  const version = JSON.parse(fs.readFileSync(path.join(repo, 'version.json'), 'utf8')).version
  const bytes = fs.statSync(archive).size
  console.log(`✓ ${path.relative(repo, archive)}`)
  console.log(`  ${entries.length} 个文件，${(bytes / 1048576).toFixed(2)} MB，版本 ${version}，不含 Node`)
  console.log('  发到 Release 时文件名保持 token-station-standalone.zip（班底那张表里写死了）。')
}

main()
