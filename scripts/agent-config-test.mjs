import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAgentConfig } from '../packages/standalone/agent-config.mjs'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tks-agent-config-'))
let checks = 0
const check = (name, action) => { action(); checks++; console.log(`ok ${name}`) }
const read = file => fs.readFileSync(file, 'utf8')
const models = [{ id: 'combo:demo' }, { id: 'deepseek-v4-flash-free' }]

const codexSource = [
  '# keep this comment',
  'approval_policy = "never"',
  '',
  '[model_providers.token-station]',
  'name = "Old"',
  'base_url = "http://old/v1"',
  'env_key = "TOKEN_STATION_API_KEY"',
  '',
  '[profiles.work]',
  'model = "gpt-5"',
  '',
].join('\n')

check('codex writes the provider while keeping comments and unrelated tables', () => {
  const home = path.join(scratch, 'codex-home')
  const file = path.join(home, '.codex', 'config.toml')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, codexSource)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-data'), key: () => 'secret-key', baseUrl: () => 'http://127.0.0.1:8080', models: () => models })
  const status = agent.connect('codex', 'combo:demo')
  assert.equal(status.model, 'combo:demo')
  assert.equal(status.drift, false)
  const text = read(file)
  assert.ok(text.includes('# keep this comment'))
  assert.ok(text.includes('[profiles.work]'))
  assert.ok(text.includes('model = "gpt-5"'))
  assert.ok(text.includes('model_provider = "token-station"'))
  assert.ok(text.includes('model = "combo:demo"'))
  assert.ok(text.includes('name = "词元驿站"'))
  assert.ok(text.includes('base_url = "http://127.0.0.1:8080/v1"'))
  assert.ok(text.includes('wire_api = "responses"'))
  assert.ok(text.includes('requires_openai_auth = false'))
  assert.ok(text.includes('experimental_bearer_token = "secret-key"'))
  assert.equal(text.includes('env_key'), false, 'env_key would override the bearer token')
  assert.equal((text.match(/\[model_providers\.token-station\]/g) ?? []).length, 1)
  assert.equal(text.match(/model_provider = "token-station"/g).length, 1)
})

check('codex disconnect removes only the injected fields', () => {
  const home = path.join(scratch, 'codex-home')
  const file = path.join(home, '.codex', 'config.toml')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-data'), key: () => 'secret-key', baseUrl: () => 'http://127.0.0.1:8080', models: () => models })
  agent.disconnect('codex')
  const text = read(file)
  assert.equal(text.includes('experimental_bearer_token'), false)
  assert.equal(/^\s*model_provider\s*=/m.test(text), false)
  assert.ok(text.includes('# keep this comment'))
  assert.ok(text.includes('approval_policy = "never"'))
  assert.ok(text.includes('name = "Old"'))
  assert.ok(text.includes('base_url = "http://old/v1"'))
  assert.ok(text.includes('env_key = "TOKEN_STATION_API_KEY"'))
  assert.ok(text.includes('model = "gpt-5"'))
  assert.equal(agent.status('codex'), null)
})

check('codex appends a provider when the file has none', () => {
  const home = path.join(scratch, 'codex-fresh')
  const file = path.join(home, '.codex', 'config.toml')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-fresh-data'), key: () => 'k2', baseUrl: () => 'http://127.0.0.1:9000', models: () => models })
  agent.connect('codex', 'combo:demo')
  assert.ok(read(file).includes('[model_providers.token-station]'))
  agent.disconnect('codex')
  assert.equal(fs.existsSync(file) && read(file).trim(), '', 'a file we created is left empty')
})

check('an empty or unknown model catalog is refused', () => {
  const home = path.join(scratch, 'codex-empty')
  const empty = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-empty-data'), key: () => 'k', baseUrl: () => 'http://127.0.0.1:1', models: () => [] })
  assert.throws(() => empty.connect('codex', 'combo:demo'), /模型清单为空/)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-empty-data'), key: () => 'k', baseUrl: () => 'http://127.0.0.1:1', models: () => models })
  assert.throws(() => agent.connect('codex', 'combo:missing'), /不在当前网关模型清单/)
})

check('external edits are reported and repaired without losing the first snapshot', () => {
  const home = path.join(scratch, 'codex-drift')
  const file = path.join(home, '.codex', 'config.toml')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-drift-data'), key: () => 'k3', baseUrl: () => 'http://127.0.0.1:9100', models: () => models })
  agent.connect('codex', 'combo:demo')
  fs.writeFileSync(file, read(file).replace('model = "combo:demo"', 'model = "hand-edited"'))
  assert.equal(agent.status('codex').drift, true)
  assert.equal(agent.sync(), true)
  assert.equal(agent.status('codex').drift, false)
  assert.ok(read(file).includes('model = "combo:demo"'))
  agent.disconnect('codex')
  assert.equal(read(file).includes('model = "hand-edited"'), false)
})

check('a rotated gateway key is written again on the next sync', () => {
  const home = path.join(scratch, 'codex-key')
  const file = path.join(home, '.codex', 'config.toml')
  let key = 'first-key'
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-key-data'), key: () => key, baseUrl: () => 'http://127.0.0.1:9200', models: () => models })
  agent.connect('codex', 'combo:demo')
  assert.ok(read(file).includes('experimental_bearer_token = "first-key"'))
  key = 'second-key'
  assert.equal(agent.sync(), true)
  assert.ok(read(file).includes('experimental_bearer_token = "second-key"'))
})

const claudeSource = `${JSON.stringify({
  permissions: { allow: ['Bash'] },
  env: { FOO: 'bar', ANTHROPIC_API_KEY: 'old-key', CLAUDE_CODE_USE_BEDROCK: '1' },
}, null, 2)}\n`

check('claude code merges env, keeps unrelated settings and clears conflicting switches', () => {
  const home = path.join(scratch, 'claude-home')
  const file = path.join(home, '.claude', 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, claudeSource)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-data'), key: () => 'secret-key', baseUrl: () => 'http://127.0.0.1:8080', models: () => models })
  const status = agent.connect('claude', 'combo:demo')
  assert.equal(status.drift, false)
  const value = JSON.parse(read(file))
  assert.deepEqual(value.permissions, { allow: ['Bash'] })
  assert.equal(value.env.FOO, 'bar')
  assert.equal(value.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8080')
  assert.equal(value.env.ANTHROPIC_AUTH_TOKEN, 'secret-key')
  assert.equal(value.env.ANTHROPIC_MODEL, 'combo:demo')
  assert.equal(value.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(value.env.CLAUDE_CODE_USE_BEDROCK, undefined)
  assert.equal(read(path.join(scratch, 'claude-data', 'agents', 'state.json')).includes('secret-key'), false)
})

check('claude code disconnect restores the previous env values', () => {
  const home = path.join(scratch, 'claude-home')
  const file = path.join(home, '.claude', 'settings.json')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-data'), key: () => 'secret-key', baseUrl: () => 'http://127.0.0.1:8080', models: () => models })
  agent.disconnect('claude')
  const value = JSON.parse(read(file))
  assert.equal(value.env.ANTHROPIC_BASE_URL, undefined)
  assert.equal(value.env.ANTHROPIC_AUTH_TOKEN, undefined)
  assert.equal(value.env.ANTHROPIC_MODEL, undefined)
  assert.equal(value.env.ANTHROPIC_API_KEY, 'old-key')
  assert.equal(value.env.CLAUDE_CODE_USE_BEDROCK, '1')
  assert.equal(value.env.FOO, 'bar')
  assert.deepEqual(value.permissions, { allow: ['Bash'] })
})

check('claude code removes a file it created when disconnected', () => {
  const home = path.join(scratch, 'claude-fresh')
  const file = path.join(home, '.claude', 'settings.json')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-fresh-data'), key: () => 'k4', baseUrl: () => 'http://127.0.0.1:9300', models: () => models })
  agent.connect('claude', 'combo:demo')
  assert.equal(fs.existsSync(file), true)
  agent.disconnect('claude')
  assert.equal(fs.existsSync(file), false)
})

check('an agent whose route group vanished keeps its last file', () => {
  const home = path.join(scratch, 'codex-stale')
  const file = path.join(home, '.codex', 'config.toml')
  let rows = models
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-stale-data'), key: () => 'k5', baseUrl: () => 'http://127.0.0.1:9400', models: () => rows })
  agent.connect('codex', 'combo:demo')
  const before = read(file)
  rows = [{ id: 'deepseek-v4-flash-free' }]
  assert.equal(agent.sync(), false)
  assert.equal(read(file), before)
  assert.equal(agent.status('codex').staleModel, true)
})

check('a provider appended after existing tables restores the original layout', () => {
  const home = path.join(scratch, 'codex-append')
  const file = path.join(home, '.codex', 'config.toml')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const source = '[profiles.work]\nmodel = "gpt-5"\n'
  fs.writeFileSync(file, source)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-append-data'), key: () => 'k6', baseUrl: () => 'http://127.0.0.1:9500', models: () => models })
  agent.connect('codex', 'combo:demo')
  assert.ok(read(file).includes('[model_providers.token-station]'))
  agent.disconnect('codex')
  assert.equal(read(file), source)
})

check('an agent file deleted by the user is reported, not resurrected', () => {
  const home = path.join(scratch, 'codex-missing')
  const file = path.join(home, '.codex', 'config.toml')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-missing-data'), key: () => 'k7', baseUrl: () => 'http://127.0.0.1:9600', models: () => models })
  agent.connect('codex', 'combo:demo')
  fs.unlinkSync(file)
  assert.equal(agent.status('codex').missing, true)
  assert.equal(agent.sync(), false)
  assert.equal(fs.existsSync(file), false)
})

check('claude code is refused when the gateway is disabled or unready', () => {
  const home = path.join(scratch, 'claude-off')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-off-data'), key: () => '', baseUrl: () => '', models: () => models })
  assert.throws(() => agent.connect('claude', 'combo:demo'), /网关地址尚未就绪|网关密钥尚未就绪/)
  assert.equal(agent.supported('codex-desktop'), false)
})

const pickerModels = [
  { id: 'combo:never-stuck', name: '永不卡住', channel: 'combo' },
  { id: 'workbuddy/glm-5.2', name: 'GLM-5.2', channel: 'workbuddy' },
  { id: 'codearts/glm-5.3', name: 'GLM-5.3', channel: 'codearts' },
]
const pickerCombos = [
  { id: 'combo:never-stuck', name: '永不卡住', models: ['workbuddy/glm-5.2'] },
  { id: 'combo:disabled', name: '已停用', enabled: false },
]

check('claude code feeds the catalog and route groups into modelPicker', () => {
  const home = path.join(scratch, 'claude-picker')
  const file = path.join(home, '.claude', 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ modelPicker: { options: [{ description: 'via magpie', label: '旧条目', model: 'old/model' }] } }, null, 2)}\n`)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-picker-data'), key: () => 'k8', baseUrl: () => 'http://127.0.0.1:9700', models: () => pickerModels, combos: () => pickerCombos })
  agent.connect('claude', 'combo:never-stuck')
  const value = JSON.parse(read(file))
  assert.equal(value.modelPicker.options.length, 3)
  assert.deepEqual(value.modelPicker.options[0], { description: 'via 词元驿站', label: '永不卡住 · routing group', model: 'combo:never-stuck' })
  assert.ok(value.modelPicker.options.some(row => row.label === 'GLM-5.2 · workbuddy' && row.model === 'workbuddy/glm-5.2'))
  assert.equal(value.modelPicker.options.some(row => row.model === 'old/model'), false, '旧目录整体替换')
  assert.equal(value.env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'combo:never-stuck', '后台任务别名指向所选模型')
  assert.equal(value.env.ANTHROPIC_SMALL_FAST_MODEL, 'combo:never-stuck')
})

check('claude code disconnect restores the previous modelPicker and aliases', () => {
  const home = path.join(scratch, 'claude-picker')
  const file = path.join(home, '.claude', 'settings.json')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-picker-data'), key: () => 'k8', baseUrl: () => 'http://127.0.0.1:9700', models: () => pickerModels, combos: () => pickerCombos })
  agent.disconnect('claude')
  const value = JSON.parse(read(file))
  assert.deepEqual(value.modelPicker, { options: [{ description: 'via magpie', label: '旧条目', model: 'old/model' }] })
  /* 原文件没有 env 键 → 还原后整个 env 被移除，而不是留下空对象。 */
  assert.equal(value.env, undefined)
})

check('claude code removes modelPicker it introduced when disconnected', () => {
  const home = path.join(scratch, 'claude-picker-fresh')
  const file = path.join(home, '.claude', 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ permissions: { deny: ['Artifact'] } }, null, 2)}\n`)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'claude-picker-fresh-data'), key: () => 'k9', baseUrl: () => 'http://127.0.0.1:9800', models: () => pickerModels, combos: () => pickerCombos })
  agent.connect('claude', 'workbuddy/glm-5.2')
  assert.equal(JSON.parse(read(file)).modelPicker.options.length, 3)
  agent.disconnect('claude')
  const value = JSON.parse(read(file))
  assert.equal(value.modelPicker, undefined)
  assert.deepEqual(value.permissions, { deny: ['Artifact'] })
})

check('codex feeds the catalog file and points model_catalog_json at it', () => {
  const home = path.join(scratch, 'codex-catalog')
  const file = path.join(home, '.codex', 'config.toml')
  const catalogFile = path.join(home, '.codex', 'tks-models.json')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-catalog-data'), key: () => 'kc', baseUrl: () => 'http://127.0.0.1:9900', models: () => pickerModels, combos: () => pickerCombos })
  agent.connect('codex', 'combo:never-stuck')
  const text = read(file)
  assert.ok(text.includes('model_catalog_json'), '顶层键必须写入')
  assert.ok(text.includes(JSON.stringify(catalogFile)), '键值是目录文件的绝对路径')
  assert.equal(agent.status('codex').drift, false)
  const catalog = JSON.parse(read(catalogFile))
  assert.ok(Array.isArray(catalog.models), '目录根是 models 数组')
  assert.equal(catalog.models.length, 3)
  assert.deepEqual(catalog.models[0], {
    slug: 'combo:never-stuck',
    display_name: '永不卡住 · routing group',
    default_reasoning_level: 'medium',
    supported_reasoning_levels: [
      { effort: 'low', description: '低推理力度' },
      { effort: 'medium', description: '中推理力度' },
      { effort: 'high', description: '高推理力度' },
    ],
    shell_type: 'default',
    visibility: 'list',
    supported_in_api: true,
    priority: 0,
    support_verbosity: false,
    truncation_policy: { mode: 'tokens', limit: 272000 },
    experimental_supported_tools: [],
    base_instructions: catalog.models[0].base_instructions,
  })
  /* 新版 Codex（rust-v0.171.0）目录 schema 必填字段全要在，缺一个 CLI 起来就崩；
     base_instructions 走语义校验（deserialize_model_infos_with_legacy_base）。 */
  assert.ok(catalog.models.every(row =>
    Array.isArray(row.supported_reasoning_levels) && row.supported_reasoning_levels.length > 0
    && row.shell_type === 'default' && row.visibility === 'list'
    && row.supported_in_api === true && row.support_verbosity === false
    && row.truncation_policy?.mode === 'tokens' && row.truncation_policy?.limit > 0
    && Array.isArray(row.experimental_supported_tools)
    && typeof row.base_instructions === 'string' && row.base_instructions.includes('You are a coding agent'),
  ), '0.171.0 必填字段必须齐全（含 base_instructions）')
  assert.ok(catalog.models.some(row => row.slug === 'workbuddy/glm-5.2' && row.display_name === 'GLM-5.2 · workbuddy'))
})

check('codex reconnect refreshes the catalog and disconnect removes key plus file', () => {
  const home = path.join(scratch, 'codex-catalog-refresh')
  const file = path.join(home, '.codex', 'config.toml')
  const catalogFile = path.join(home, '.codex', 'tks-models.json')
  let rows = pickerModels
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-catalog-refresh-data'), key: () => 'kr', baseUrl: () => 'http://127.0.0.1:9950', models: () => rows, combos: () => pickerCombos })
  agent.connect('codex', 'combo:never-stuck')
  assert.equal(JSON.parse(read(catalogFile)).models.length, 3)
  rows = [{ id: 'combo:never-stuck', name: '永不卡住', channel: 'combo' }]
  assert.equal(agent.sync(), false)
  agent.connect('codex', 'combo:never-stuck')
  assert.equal(JSON.parse(read(catalogFile)).models.length, 1, '重新接入刷新目录快照')
  agent.disconnect('codex')
  assert.equal(/^\s*model_catalog_json\s*=/m.test(read(file)), false, '键被还原删除')
  assert.equal(fs.existsSync(catalogFile), false, '由本网关创建的目录文件被清理')
})

check('codex keeps a user-provided model_catalog_json when disconnected', () => {
  const home = path.join(scratch, 'codex-user-catalog')
  const file = path.join(home, '.codex', 'config.toml')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const source = 'model_catalog_json = "C:\\\\custom\\\\models.json"\n'
  fs.writeFileSync(file, source)
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-user-catalog-data'), key: () => 'ku', baseUrl: () => 'http://127.0.0.1:9960', models: () => models })
  agent.connect('codex', 'combo:demo')
  assert.ok(read(file).includes(JSON.stringify(path.join(home, '.codex', 'tks-models.json'))))
  agent.disconnect('codex')
  const text = read(file)
  assert.ok(text.includes('model_catalog_json = "C:\\\\custom\\\\models.json"'), '用户原有目录键原样放回')
})

check('a legacy snapshot without the catalog key is backfilled on reconnect', () => {
  const home = path.join(scratch, 'codex-legacy')
  const file = path.join(home, '.codex', 'config.toml')
  const catalogFile = path.join(home, '.codex', 'tks-models.json')
  const agent = createAgentConfig({ home, env: {}, dataDir: path.join(scratch, 'codex-legacy-data'), key: () => 'kl', baseUrl: () => 'http://127.0.0.1:9970', models: () => models })
  agent.connect('codex', 'combo:demo')
  /* 模拟旧版本接入的现场：文件里没有 model_catalog_json、目录文件不存在，
     快照同样没有记录 catalogFileCreated 与 model_catalog_json。 */
  const stateFile = path.join(scratch, 'codex-legacy-data', 'agents', 'state.json')
  const state = JSON.parse(read(stateFile))
  delete state.clients.codex.previous.catalogFileCreated
  delete state.clients.codex.previous.top.model_catalog_json
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`)
  fs.writeFileSync(file, read(file).replace(/^model_catalog_json = .*\n/m, ''))
  fs.unlinkSync(catalogFile)
  assert.equal(agent.status('codex').drift, true, '文件缺目录键 → 判定漂移')
  assert.equal(agent.sync(), true, 'sync 以旧快照重写并回填')
  agent.disconnect('codex')
  assert.equal(/^\s*model_catalog_json\s*=/m.test(read(file)), false, '回填后断开仍能删除目录键')
  assert.equal(fs.existsSync(catalogFile), false)
})

check('connecting without a model picks a default target instead of failing', () => {
  /* 接入不该被「先选模型」卡住：不传模型时后端自己挑 —— 优先第一个启用的
     路由组，没有路由组就第一个可路由模型。 */
  const withGroup = path.join(scratch, 'auto-group')
  const groupAgent = createAgentConfig({
    home: withGroup, env: {}, dataDir: path.join(scratch, 'auto-group-data'),
    key: () => 'auto-key', baseUrl: () => 'http://127.0.0.1:9971',
    models: () => [{ id: 'plain-model', channel: 'deepseek', routable: true }, { id: 'group-a', channel: 'combo' }],
    combos: () => [{ id: 'group-a', enabled: true }],
  })
  assert.equal(groupAgent.connect('codex').model, 'group-a', '有路由组时自动用路由组')
  assert.equal(groupAgent.connect('codex', 'auto').model, 'group-a', 'auto 哨兵等价于不传')
  assert.equal(groupAgent.connect('codex', '').model, 'group-a', '空字符串同样落到默认目标')

  // 手动指定过一次之后，断开再自动接入应回到那个模型，而不是又跳回默认路由组。
  assert.equal(groupAgent.connect('codex', 'plain-model').model, 'plain-model')
  groupAgent.disconnect('codex')
  assert.equal(groupAgent.connect('codex').model, 'plain-model', '断开后自动接入沿用上次用过的模型')

  const noGroup = path.join(scratch, 'auto-plain')
  const plainAgent = createAgentConfig({
    home: noGroup, env: {}, dataDir: path.join(scratch, 'auto-plain-data'),
    key: () => 'auto-key', baseUrl: () => 'http://127.0.0.1:9972',
    models: () => [{ id: 'plain-model', channel: 'deepseek', routable: true }],
    combos: () => [],
  })
  assert.equal(plainAgent.connect('claude').model, 'plain-model', '没有路由组时用第一个可路由模型')
})

check('codex catalog follows the model directory (系数 / 新渠道 / 下架)', () => {
  /* 名单文件原先只在接入时生成一次：目录刷新后新渠道进不来、倍率变了也不更新，
     班底读到的就是旧快照。sync() 与 refreshCatalog() 都要按当前目录重写。 */
  const home = path.join(scratch, 'catalog-follow-home')
  const catalogFile = path.join(home, '.codex', 'tks-models.json')
  let list = [{ id: 'codearts/glm-5.3', name: 'GLM-5.3 · x0.79', channel: 'codearts' }]
  const agent = createAgentConfig({
    home, env: {}, dataDir: path.join(scratch, 'catalog-follow-data'),
    key: () => 'k', baseUrl: () => 'http://127.0.0.1:9911',
    models: () => list, combos: () => [],
  })
  agent.connect('codex', 'codearts/glm-5.3')
  assert.match(JSON.parse(read(catalogFile)).models[0].display_name, /x0\.79/, '接入时系数进名单')

  list = [
    { id: 'codearts/glm-5.3', name: 'GLM-5.3 · x0.8', channel: 'codearts' },
    { id: 'workbuddy/glm-5.3', name: 'GLM-5.3 · x0.69', channel: 'workbuddy' },
  ]
  assert.equal(agent.refreshCatalog(), true, '目录变了要重写名单')
  const after = JSON.parse(read(catalogFile))
  assert.equal(after.models.length, 2, '新渠道要进名单')
  assert.match(after.models[0].display_name, /x0\.8/, '倍率变化要跟着更新')
  assert.match(after.models[1].display_name, /x0\.69/, '新渠道的系数也要带上')
  assert.equal(agent.refreshCatalog(), false, '内容没变不重复写')

  list = [{ id: 'trae/glm-5.2', name: 'GLM-5.2', channel: 'trae' }]
  agent.sync()
  assert.equal(JSON.parse(read(catalogFile)).models.length, 1, 'sync 也按当前目录重写')

  list = []
  agent.refreshCatalog()
  assert.equal(JSON.parse(read(catalogFile)).models.length, 1, '空目录宁可留旧文件，别把名单清空')
})

console.log(`agent config: ${checks} groups passed`)