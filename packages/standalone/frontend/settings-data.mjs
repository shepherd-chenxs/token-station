/** @param {import('./types').ServiceSettings} settings */
export function settingsDraft(settings) {
  const base = {
    enabled: settings.enabled,
    exposeRegionModels: settings.exposeRegionModels,
    streamRecovery: settings.streamRecovery,
    defaultMaxTokens: String(settings.defaultMaxTokens),
    probeIntervalMinutes: String(settings.probeIntervalMinutes),
  }
  // A saved settings object without a privacy block (older callers, tests) keeps
  // the draft's original shape; a real service summary always carries one.
  if (settings.privacy === undefined) return base
  const privacy = settings.privacy
  const kinds = privacy.kinds ?? {}
  return {
    ...base,
    privacyEnabled: privacy.enabled === true,
    privacySecrets: privacy.secrets !== false,
    privacyPersonal: privacy.personal !== false,
    privacyEmail: kinds.email !== false,
    privacyPhone: kinds.phone !== false,
    privacyIdcard: kinds.idcard !== false,
    privacyBankcard: kinds.bankcard !== false,
    privacyIpv4: kinds.ipv4 !== false,
    privacyWords: Array.isArray(privacy.words) ? privacy.words.join('\n') : '',
    privacyWordsWhole: privacy.wordsWhole === true,
  }
}

/** @param {ReturnType<typeof settingsDraft>} draft
 * @param {import('./types').ServiceSettings} saved */
export function settingsChanged(draft, saved) {
  const baseline = settingsDraft(saved)
  return Object.keys(baseline).some(key => draft[key] !== baseline[key])
}

/** 轮询可以更新基线，但不能覆盖草稿或正在保存的输入。
 * @param {{ saved: import('./types').ServiceSettings, draft: ReturnType<typeof settingsDraft> }} state
 * @param {import('./types').ServiceSettings} saved
 * @param {boolean} saving */
export function syncSettings(state, saved, saving) {
  return { saved, draft: saving || settingsChanged(state.draft, state.saved) ? state.draft : settingsDraft(saved) }
}

/** Only form-owned settings are submitted; preserve per-model choices made elsewhere.
 * @param {ReturnType<typeof settingsDraft>} draft */
export function validateSettingsDraft(draft) {
  /** @type {Partial<Record<'defaultMaxTokens' | 'probeIntervalMinutes', string>>} */
  const errors = {}
  for (const [key, label, min, max] of [
    ['defaultMaxTokens', '最大输出 Token', 512, 131072],
    ['probeIntervalMinutes', '刷新间隔', 1, 1440],
  ]) {
    const raw = String(draft[key] ?? '').trim()
    const value = Number(raw)
    if (!raw || !Number.isInteger(value) || value < min || value > max) {
      errors[key] = `${label}必须是 ${min}–${max} 的整数。`
    }
  }
  const words = String(draft.privacyWords ?? '')
    .split(/[\n,，]/)
    .map(word => word.trim())
    .filter(word => word !== '')
  const patch = {
    enabled: draft.enabled, exposeRegionModels: draft.exposeRegionModels,
    streamRecovery: draft.streamRecovery,
    defaultMaxTokens: Number(draft.defaultMaxTokens), probeIntervalMinutes: Number(draft.probeIntervalMinutes),
  }
  if (Object.hasOwn(draft, 'privacyEnabled')) {
    patch.privacy = {
      enabled: draft.privacyEnabled === true,
      secrets: draft.privacySecrets !== false,
      personal: draft.privacyPersonal !== false,
      kinds: {
        email: draft.privacyEmail !== false, phone: draft.privacyPhone !== false, idcard: draft.privacyIdcard !== false,
        bankcard: draft.privacyBankcard !== false, ipv4: draft.privacyIpv4 !== false,
      },
      words,
      wordsWhole: draft.privacyWordsWhole === true,
    }
  }
  return {
    errors,
    patch: Object.keys(errors).length ? null : patch,
  }
}
