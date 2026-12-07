/**
 * Routing-group templates, offline.
 *
 * A template is built from the catalog served now, not from a fixed list of
 * names, and a combo that follows one is rebuilt whenever the catalog
 * changes — until the user edits its picks. These checks pin those rules
 * against a small fixture catalog with subscriptions, providers, channels,
 * prices-by-name and first-token readings.
 *
 * Run: node scripts/combo-template-test.mjs
 */
import assert from 'node:assert/strict'
import {
  buildTemplate, comboId, normalizeCombos, picksOfTemplate, resolveTemplateCombos, samePicks, speedIndex,
} from '../src/combos.js'
import { createRoutingManagement } from '../packages/standalone/routing.mjs'

let checks = 0
const check = (name, run) => { run(); checks++; console.log(`ok ${name}`) }

const catalog = [
  { id: 'sub-a/gpt-5.6-pro', name: 'GPT-5.6 Pro', channel: 'subscription', subscriptionId: 'a', reasoning: true, contextWindow: 400_000 },
  { id: 'sub-b/gpt-5.6-pro', name: 'GPT-5.6 Pro', channel: 'subscription', subscriptionId: 'b', reasoning: true, contextWindow: 400_000 },
  { id: 'alpha/claude-opus-4.6', name: 'Claude Opus 4.6', channel: 'aggregate', providerId: 'alpha', reasoning: true, contextWindow: 200_000 },
  { id: 'beta/glm-5', name: 'GLM-5', channel: 'aggregate', providerId: 'beta', contextWindow: 200_000 },
  { id: 'alpha/gpt-5.6-mini', name: 'GPT-5.6 mini', channel: 'aggregate', providerId: 'alpha', contextWindow: 128_000 },
  { id: 'beta/gpt-5.6-mini', name: 'GPT-5.6 mini', channel: 'aggregate', providerId: 'beta', contextWindow: 128_000 },
  { id: 'alpha/imagen-4', name: 'Imagen 4', channel: 'aggregate', providerId: 'alpha' },
  { id: 'alpha/text-embedding-3', name: 'Embedding 3', channel: 'aggregate', providerId: 'alpha' },
]
const speed = { 'alpha/gpt-5.6-mini': 100, 'beta/glm-5': 200, 'sub-a/gpt-5.6-pro': 300 }

check('strong and cheap are read off names, reasoning and context', () => {
  const smart = buildTemplate('smart', catalog)
  assert.equal(smart.ready, true)
  assert.deepEqual(smart.models, ['sub-a/gpt-5.6-pro', 'alpha/gpt-5.6-mini'])
  assert.equal(smart.strategy, 'fallback')
  assert.equal(smart.stickyLimit, 1)
})

check('cheap first keeps a second cheap model from another channel', () => {
  assert.deepEqual(buildTemplate('thrifty', catalog).models,
    ['alpha/gpt-5.6-mini', 'beta/gpt-5.6-mini', 'sub-a/gpt-5.6-pro'])
})

check('never stuck takes one strongest model per channel, up to three', () => {
  assert.deepEqual(buildTemplate('steady', catalog).models,
    ['sub-a/gpt-5.6-pro', 'sub-b/gpt-5.6-pro', 'alpha/claude-opus-4.6'])
})

check('plan first puts subscription accounts before other channels', () => {
  assert.deepEqual(buildTemplate('plan', catalog).models,
    ['sub-a/gpt-5.6-pro', 'sub-b/gpt-5.6-pro', 'alpha/claude-opus-4.6'])
})

check('plan first treats the app account channels (trae, codearts…) as plans, before pay-as-you-go keys', () => {
  const withChannel = [
    ...catalog.filter(row => typeof row.subscriptionId !== 'string'),
    { id: 'trae/trae-pro', name: 'TRAE Pro', channel: 'trae', reasoning: true, contextWindow: 300_000 },
  ]
  const plan = buildTemplate('plan', withChannel)
  assert.equal(plan.ready, true)
  assert.equal(plan.models[0], 'trae/trae-pro')
  assert.ok(plan.models.includes('alpha/claude-opus-4.6'), 'pay-as-you-go keys still stand behind the account channel')
})

check('fastest first goes by first-token readings, then falls back to other channels', () => {
  assert.deepEqual(buildTemplate('fast', catalog, { speed }).models,
    ['alpha/gpt-5.6-mini', 'beta/glm-5', 'sub-a/gpt-5.6-pro'])
})

check('spread evenly rotates the same model across channels', () => {
  const even = buildTemplate('even', catalog)
  assert.deepEqual(even.models, ['sub-a/gpt-5.6-pro', 'sub-b/gpt-5.6-pro'])
  assert.equal(even.strategy, 'round-robin')
})

check('image, embedding and audio models never join a chat template', () => {
  const all = ['smart', 'thrifty', 'steady', 'plan', 'even'].flatMap(kind => buildTemplate(kind, catalog).models)
  assert.equal(all.some(id => /imagen|embedding/.test(id)), false)
})

check('a template that cannot be made says exactly what is missing', () => {
  assert.equal(buildTemplate('smart', []).need, 'provider')
  const strongOnly = [{ id: 'alpha/opus', name: 'Opus', providerId: 'alpha', reasoning: true, contextWindow: 200_000 }]
  assert.equal(buildTemplate('smart', strongOnly).need, 'cheap')
  assert.equal(buildTemplate('steady', strongOnly).need, 'channels')
  assert.equal(buildTemplate('even', strongOnly).need, 'peer')
  assert.equal(buildTemplate('plan', [{ id: 'alpha/opus', providerId: 'alpha' }]).need, 'subscription')
  assert.equal(buildTemplate('fast', catalog).need, 'speed')
  assert.equal(buildTemplate('unknown', catalog).need, 'kind')
})

check('templates are rebuilt from the catalog, and keep their picks while unavailable', () => {
  const combo = {
    id: 'combo:x', name: 'x', models: ['sub-a/gpt-5.6-pro', 'alpha/gpt-5.6-mini'], strategy: 'fallback', stickyLimit: 1,
    enabled: true, template: 'smart', templatePicks: { models: ['sub-a/gpt-5.6-pro', 'alpha/gpt-5.6-mini'], strategy: 'fallback', stickyLimit: 1 },
  }
  const withoutBest = catalog.filter(row => row.id !== 'sub-a/gpt-5.6-pro')
  assert.deepEqual(resolveTemplateCombos([combo], withoutBest)[0].models,
    ['sub-b/gpt-5.6-pro', 'alpha/gpt-5.6-mini'])
  const noCheap = catalog.filter(row => !row.id.endsWith('-mini') && row.id !== 'beta/glm-5')
  assert.deepEqual(resolveTemplateCombos([combo], noCheap)[0].models, combo.models,
    'an unusable template leaves the working picks alone')
})

check('normalization keeps template picks, repairs bad ones and drops unknown templates', () => {
  const [row] = normalizeCombos([{
    name: 'T', models: ['alpha/gpt-5.6-mini'], strategy: 'pace', stickyLimit: 2, template: 'smart',
    templatePicks: { models: ['alpha/gpt-5.6-mini', 'combo:nested'], strategy: 'nope', stickyLimit: 0 },
  }])
  assert.equal(row.template, 'smart')
  assert.deepEqual(row.templatePicks, { models: ['alpha/gpt-5.6-mini'], strategy: 'pace', stickyLimit: 2 })
  const [clean] = normalizeCombos([{ name: 'C', models: ['x'], template: 'not-a-template' }])
  assert.equal(clean.template, undefined)
  assert.equal(normalizeCombos(JSON.parse(JSON.stringify([row])))[0].template, 'smart')
})

check('pick comparison is order- and value-sensitive', () => {
  const left = { models: ['a', 'b'], strategy: 'fallback', stickyLimit: 1 }
  assert.equal(samePicks(left, { models: ['a', 'b'], strategy: 'fallback', stickyLimit: 1 }), true)
  assert.equal(samePicks(left, { models: ['b', 'a'], strategy: 'fallback', stickyLimit: 1 }), false)
  assert.equal(samePicks(left, { models: ['a', 'b'], strategy: 'pace', stickyLimit: 1 }), false)
  assert.equal(samePicks(left, picksOfTemplate(buildTemplate('smart', catalog))), false)
})

check('first-token readings become averages only when samples exist', () => {
  assert.deepEqual(speedIndex({ models: {
    good: { ttftMs: 300, ttftSamples: 3 }, empty: { ttftMs: 90, ttftSamples: 0 }, bad: { ttftMs: Number.NaN, ttftSamples: 2 },
  } }), { good: 100 })
})

check('routing management creates, numbers and stops following template groups', () => {
  let settings = { combos: [] }
  const live = { catalog: [...catalog] }
  const runtime = {
    get catalog() { return live.catalog },
    state() { return { catalog: this.catalog, routing: {} } },
    syncAggregateCatalog() { return this.catalog },
  }
  const management = createRoutingManagement({
    runtime,
    stores: { settings: { get: () => settings }, stats: { get: () => ({ models: {
      'alpha/gpt-5.6-mini': { ttftMs: 100, ttftSamples: 1 },
      'beta/glm-5': { ttftMs: 200, ttftSamples: 1 },
      'sub-a/gpt-5.6-pro': { ttftMs: 300, ttftSamples: 1 },
    } }) } },
    persist: patch => { settings = { ...settings, ...patch } },
  })
  assert.deepEqual(management.list().templates.map(row => row.kind), ['smart', 'thrifty', 'steady', 'plan', 'fast', 'even'])
  const first = management.template({ kind: 'smart' })
  assert.equal(first.combo.template, 'smart')
  assert.deepEqual(first.combo.models, ['sub-a/gpt-5.6-pro', 'alpha/gpt-5.6-mini'])
  const saved = settings.combos[0]
  assert.equal(saved.name, '强模型优先')

  const again = management.template({ kind: 'smart' })
  assert.equal(again.combo.name, '强模型优先 2', 'a second group of the same template gets its own name')
  assert.notEqual(again.combo.id, saved.id)

  // The form posts only the editable fields; template bookkeeping stays server-side.
  const editable = { id: saved.id, name: saved.name, strategy: 'fallback', stickyLimit: 1, enabled: true }
  // Saving the same picks keeps following the template.
  management.save({ combo: { ...editable, models: [...saved.templatePicks.models] } })
  assert.equal(settings.combos.find(row => row.id === saved.id).template, 'smart')

  // Changing one member makes the picks the user's own.
  management.save({ combo: { ...editable, models: ['alpha/gpt-5.6-mini', 'beta/glm-5'] } })
  assert.equal(settings.combos.find(row => row.id === saved.id).template, undefined)
  assert.throws(() => management.template({ kind: 'nope' }), /有效的路由组模板/)
})

if (checks === 0) throw new Error('no checks ran')
console.log(`combo template: ${checks} checks passed`)