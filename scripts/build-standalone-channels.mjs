/** 从已发布渠道包生成独立业务产物；平台接口替换必须明确匹配。 */
import fs from 'node:fs'
import crypto from 'node:crypto'

const source = fs.readFileSync(new URL('../vendor/channel-pack/pack.js', import.meta.url), 'utf8')
let output = source
function replaceOnce(from, to) {
  if (output.split(from).length !== 2) throw new Error(`独立渠道生成位置不唯一或已改变：${from.slice(0, 90)}`)
  output = output.replace(from, to)
}
// 独立应用不注册宿主设置表单，删除两个仅供宿主使用的 schema。
output = output.replace(/^import Schema2? from "@deepseek-ai\/schemastery";\r?\n/gm, '')
replaceOnce(output.match(/var channelPackSchema = Schema\.object\(\{[\s\S]*?\n\}\);/)?.[0] ?? 'missing schema', 'var channelPackSchema;')
replaceOnce(output.match(/var Config = Schema2\.object\(\{[\s\S]*?\n\}\);/)?.[0] ?? 'missing config', 'var Config;')
output = output.replace(/from "@deepseek-ai\/(?:cordis|dsh-credentials|dsh-llm)"/g, 'from "./contracts.mjs"')
replaceOnce(output.match(/function resolveChannelPackHome\(ctx\) \{[\s\S]*?\n\}/)?.[0] ?? 'missing home resolver',
  'function resolveChannelPackHome(ctx) {\n  if (typeof ctx.platform?.channelHome !== "string") throw new Error("独立渠道缺少数据目录");\n  return ctx.platform.channelHome;\n}')
replaceOnce('  mountOpenAiGateway(ctx, pool);\n  installLoopResume(ctx);', '  // 独立服务由外层提供统一网关，宿主 Agent 自动续跑没有对应服务。')
const qoderWasmPaths = [...output.matchAll(/resolve\d*\(dirname\d*\((fileURLToPath\d*)\(import\.meta\.url\)\), "qoder-auth-wasm\.wasm"\)/g)]
if (qoderWasmPaths.length !== 1 || output.split('"qoder-auth-wasm.wasm"').length !== 2) {
  throw new Error('独立渠道生成位置不唯一或已改变：qoder-auth-wasm')
}
const qoderWasmPath = qoderWasmPaths[0]
replaceOnce(qoderWasmPath[0], `${qoderWasmPath[1]}(new URL("../../../vendor/channel-pack/qoder-auth-wasm.wasm", import.meta.url))`)
replaceOnce('export {\n  Config,', `export {
  toGenerateOptions, toResponsesGenerateOptions, normalizeReasoningEffort,
  responsesReasoningEffort, normalizeMaxTokens, responsesMaxOutputTokens,
  markGatewayChannel,
  collectGatewayModels, collectGatewayEffortViews, toOpenAiModels,
  Config,`)
if (/@deepseek-ai\/.*["'];/.test(output)) throw new Error('独立产物仍存在宿主 import')
output = `// 由 scripts/build-standalone-channels.mjs 生成，请勿手改。\n// 原渠道包 SHA256: ${crypto.createHash('sha256').update(source).digest('hex')}\n${output}`
const file = new URL('../packages/standalone/channels/business.mjs', import.meta.url)

/**
 * 护栏：生成结果不得比已发布产物少渠道。
 *
 * `vendor/channel-pack/src` 里 CodeArts / WorkBuddy 系适配器源码曾被删除，
 * 而 `pack.js` 是删后重建的 —— 此时重跑本脚本会把这三条渠道（以及它们的
 * 模型、登录流）从 `business.mjs` 里整段抹掉，而且测试全绿、只有用户在用
 * 某个渠道时才会发现。所以先在两个产物各自的 REF 前缀表上比对 provider
 * id，只要少一个就拒绝写入并指名缺哪个。
 */
/**
 * 明确下线的渠道：生成结果里消失属于预期，不算「丢渠道」。
 *
 * opencode 于 2026-11-30 从源码层彻底移除（见 .trae/documents/
 * opencode-freelane-removal.md），故允许它的 provider id 从产物中消失。
 */
const INTENTIONALLY_REMOVED = new Set(['opencode'])

const providersOf = text => {
  const table = /var REF_PREFIX_TO_PROVIDER = \[([\s\S]*?)\];/.exec(text)?.[1] ?? ''
  return [...table.matchAll(/\[\s*"[A-Z0-9_]+"\s*,\s*"([a-z0-9_]+)"\s*\]/g)].map(m => m[1])
}
if (fs.existsSync(file)) {
  const shipped = providersOf(fs.readFileSync(file, 'utf8'))
  const regenerated = providersOf(output)
  const lost = shipped.filter(id => !regenerated.includes(id) && !INTENTIONALLY_REMOVED.has(id))
  if (lost.length > 0) {
    throw new Error(`生成结果会丢失渠道：${lost.join(', ')}；vendor/channel-pack/src 缺失对应适配器源码，先恢复源码再重新生成`)
  }
}

if (process.argv.includes('--check')) {
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== output) throw new Error('独立渠道产物需要重新生成')
} else {
  fs.mkdirSync(new URL('../packages/standalone/channels/', import.meta.url), { recursive: true })
  fs.writeFileSync(file, output)
}
console.log('独立渠道产物校验通过')
