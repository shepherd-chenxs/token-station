/**
 * Account channels this build does not offer.
 *
 * WorkBuddy is sold under two names and ships in two builds: the China build
 * ("workbuddy", also marketed as CodeBuddy) and the international build
 * ("workbuddy-ai"). Neither is offered: the community plugin that serves them
 * signs requests as WorkBuddy's own desktop client, which is a risk this
 * product will not carry. The exclusion is enforced here, at the boundary this
 * application owns.
 *
 * Huawei Cloud MaaS ("huaweicloud", its Token Plan preset) is likewise not
 * offered: this build carries no Huawei channel.
 *
 * A channel is denied by its subscription id, by the preset that names it, by
 * the package that serves it, and by any name carrying one of the aliases below
 * — a third-party plugin can sign in to the same provider under any package
 * name, and the China build is listed under "CodeBuddy" as often as under
 * "WorkBuddy".
 */

const DENIED_IDS = new Set(['workbuddy', 'workbuddy-ai', 'huaweicloud', 'codebuddy', 'codebuddy-cn', 'codearts'])
// Aliases, not a product name filter: every spelling a package, preset, agent
// or provider row could carry for one of these channels. "CodeArts" is Huawei
// Cloud's own coding plan, served by a community plugin rather than a preset.
const DENIED_TEXT = /workbuddy|codebuddy|huaweicloud|huawei[\s-]*cloud|modelarts|codearts|华为云|码道/i

/**
 * Whether an account channel is excluded from this build. The aggregate
 * registry and the desktop provider directory both answer this same question,
 * so the two surfaces cannot disagree about which channels this product offers.
 */
export function isDeniedChannel(id, text) {
  return deniedId(id) || deniedText(text) || deniedText(id)
}

function idOf(value) {
  return typeof value === 'string' ? value.replace(/^plugin:/i, '').replace(/-plugin$/i, '').toLowerCase() : ''
}

const deniedId = value => DENIED_IDS.has(idOf(value))
const deniedText = value => typeof value === 'string' && DENIED_TEXT.test(value)
