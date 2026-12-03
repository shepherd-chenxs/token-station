/**
 * 把版本真源（根目录 version.json）同步到打包配置。
 *
 * 版本真源唯一：version.json。其余文件里的版本都是派生物，不手改：
 *   · packages/desktop/src-tauri/tauri.conf.json —— tauri build 读它定安装包版本
 *   · Rust 侧由 build.rs 读 version.json 注入 APP_VERSION 编译常量
 *   · 服务端运行时直接读 version.json（源码检出与安装目录各一份）
 *
 * 用法：
 *   node scripts/sync-version.mjs          # 写入（npm run build/dev 前自动执行）
 *   node scripts/sync-version.mjs --check  # 只校验，不一致就失败（CI 用）
 */
import fs from 'node:fs'

const root = new URL('..', import.meta.url)
const source = new URL('version.json', root)
const version = JSON.parse(fs.readFileSync(source, 'utf8')).version

if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  throw new Error(`version.json 的 version 必须是三段数字（如 1.3.1），实际是：${version}`)
}

const configPath = new URL('packages/desktop/src-tauri/tauri.conf.json', root)
const raw = fs.readFileSync(configPath, 'utf8')
const field = /("version"\s*:\s*)"[^"]*"/
if (!field.test(raw)) throw new Error('tauri.conf.json 缺少 version 字段')

const next = raw.replace(field, `$1"${version}"`)
if (process.argv.includes('--check')) {
  if (next !== raw) {
    console.error(`tauri.conf.json 的版本与 version.json 不一致，应为 v${version}。运行 node scripts/sync-version.mjs 后再提交。`)
    process.exit(1)
  }
  console.log(`版本一致：v${version}`)
} else if (next !== raw) {
  fs.writeFileSync(configPath, next)
  console.log(`tauri.conf.json 版本已更新为 v${version}`)
}
