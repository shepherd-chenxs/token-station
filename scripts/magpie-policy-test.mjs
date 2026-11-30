/**
 * The excluded account channels stay out of this build's channel registry.
 *
 * WorkBuddy's China and international builds and Huawei Cloud MaaS are not
 * offered. The registry filter is a pure decision shared by the aggregate
 * provider registry and the desktop provider directory, so a unit check of the
 * pure function covers both surfaces.
 */
import assert from 'node:assert/strict'
import { isDeniedChannel } from '../src/magpie-policy.js'

let checks = 0
const check = (name, run) => {
  run()
  checks++
  console.log(`ok ${checks} - ${name}`)
}

check('the excluded channels are denied under every id they are sold as', () => {
  for (const id of ['workbuddy', 'workbuddy-ai', 'codebuddy', 'codebuddy-cn', 'codearts', 'huaweicloud']) {
    assert.equal(isDeniedChannel(id), true, id)
    assert.equal(isDeniedChannel(`plugin:${id}-plugin`), true, `plugin:${id}-plugin`)
  }
})

check('denial also matches names, packages and provider rows carrying an alias', () => {
  for (const text of ['WorkBuddy', 'CodeBuddy 中国版', 'Huawei Cloud MaaS', '华为云 Token 套餐', 'CodeArts']) {
    assert.equal(isDeniedChannel(undefined, text), true, text)
  }
  assert.equal(isDeniedChannel('@magpie-community/codebuddy-workbuddy-auth', 'A WorkBuddy login package'), true)
})

check('unrelated channels pass through', () => {
  for (const id of ['zcode', 'moonshot-cn', 'tencent-cloud', 'openai']) {
    assert.equal(isDeniedChannel(id, 'Something else entirely'), false, id)
  }
  assert.equal(isDeniedChannel(undefined, 'a desktop coding tool'), false)
  assert.equal(isDeniedChannel(undefined, undefined), false)
})

console.log(`magpie-policy: ${checks} checks passed`)
