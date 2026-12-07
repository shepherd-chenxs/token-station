import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CircleAlert, LoaderCircle, RotateCcw, Save, Settings2, RefreshCw, ShieldCheck } from 'lucide-react'
import { Button, Card, Input } from './components/ui'
import { showError, showSuccess } from './components/feedback'
import { settingsDraft, settingsChanged, syncSettings, validateSettingsDraft } from './settings-data.mjs'
import type { Host, Summary } from './types'
import './settings.css'

interface Draft {
  enabled: boolean
  exposeRegionModels: boolean
  streamRecovery: boolean
  defaultMaxTokens: string
  probeIntervalMinutes: string
  privacyEnabled?: boolean
  privacySecrets?: boolean
  privacyPersonal?: boolean
  privacyEmail?: boolean
  privacyPhone?: boolean
  privacyIdcard?: boolean
  privacyBankcard?: boolean
  privacyIpv4?: boolean
  privacyWords?: string
  privacyWordsWhole?: boolean
}
type NumberField = 'defaultMaxTokens' | 'probeIntervalMinutes'
type PrivacyFlag = 'privacyEnabled' | 'privacySecrets' | 'privacyPersonal' | 'privacyEmail'
  | 'privacyPhone' | 'privacyIdcard' | 'privacyBankcard' | 'privacyIpv4' | 'privacyWordsWhole'
const connectionError = (reason: unknown) => reason instanceof Error
  ? reason.name === 'TimeoutError' ? '保存请求超时，结果尚未确认。请重试或检查服务状态。'
    : reason instanceof TypeError && /fetch/i.test(reason.message) ? '无法连接本地服务，修改已保留，请确认服务正在运行后重试。'
    : reason.message : '保存失败，修改已保留，请重试。'

export function Settings({ summary, host, active }: { summary: Summary; host: Host; active: boolean }) {
  const [state, setState] = useState(() => ({ saved: summary.settings, draft: settingsDraft(summary.settings) as Draft }))
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Partial<Record<NumberField, string>>>({})

  const savingRef = useRef(false)
  const mounted = useRef(true)
  const activeRef = useRef(active)
  const generation = useRef(0)
  activeRef.current = active
  useEffect(() => () => { mounted.current = false; generation.current++ }, [])
  useEffect(() => {
    if (!active) { generation.current++ }
  }, [active])
  useEffect(() => {
    setState(previous => syncSettings(previous, summary.settings, savingRef.current))
  }, [summary.settings])
  const dirty = settingsChanged(state.draft, state.saved)
  const update = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setState(previous => ({ ...previous, draft: { ...previous.draft, [key]: value } }))
    setErrors(previous => ({ ...previous, [key]: undefined }))

  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (savingRef.current || !activeRef.current) return
    const validation = validateSettingsDraft(state.draft)
    setErrors(validation.errors)
    if (!validation.patch) return
    const started = ++generation.current
    const feedbackCurrent = () => mounted.current && activeRef.current && started === generation.current
    savingRef.current = true
    setSaving(true)
    try {
      const saved = await host.saveSettings(validation.patch)
      if (!mounted.current) return
      setState({ saved, draft: settingsDraft(saved) as Draft })
      if (feedbackCurrent()) showSuccess('设置已保存并生效')
      // 保存结果已确认；后续读取失败不能误报为保存失败。
      try { await host.refresh() } catch {
        if (feedbackCurrent()) showSuccess('设置已保存', '状态刷新失败，稍后会自动重试。')
      }
    } catch (reason) {
      if (feedbackCurrent()) showError('设置保存失败', connectionError(reason))
    } finally {
      savingRef.current = false
      if (mounted.current) setSaving(false)
    }
  }
  const toggle = (name: 'enabled' | 'exposeRegionModels' | 'streamRecovery', label: string, help: string, disabled = false) =>
    <label className="settings-field" key={name}>
      <span><strong>{label}</strong><small>{help}</small></span>
      <input type="checkbox" role="switch" name={name} className="settings-toggle" disabled={disabled}
        checked={state.draft[name]} onChange={event => update(name, event.target.checked)} />
    </label>
  const flag = (name: PrivacyFlag, label: string, help: string, disabled = false) =>
    <label className="settings-field" key={name}>
      <span><strong>{label}</strong><small>{help}</small></span>
      <input type="checkbox" role="switch" name={name} className="settings-toggle" disabled={disabled}
        checked={Boolean(state.draft[name])} onChange={event => update(name, event.target.checked)} />
    </label>
  const numeric = (name: NumberField, label: string, help: string, min: number, max: number) =>
    <div className="settings-field settings-number-field">
      <label htmlFor={`setting-${name}`}><strong>{label}</strong><small>{help}</small></label>
      <div className="settings-number"><Input id={`setting-${name}`} name={name} type="number" min={min} max={max} step={1}
        value={state.draft[name]} onChange={event => update(name, event.target.value)}
        aria-invalid={!!errors[name]} aria-describedby={errors[name] ? `setting-error-${name}` : undefined} />
        {errors[name] ? <p id={`setting-error-${name}`} className="settings-field-error" role="alert"><CircleAlert size={12} />{errors[name]}</p>
          : <span className="settings-hint">{min}–{max}</span>}
      </div>
    </div>
  if (!active) return null
  const statusClass = saving ? 'settings-status-saving' : dirty ? 'settings-status-dirty' : ''
  return <div className="settings-browser" data-testid="settings-ready">
    <form onSubmit={event => { void submit(event) }} noValidate>
      <fieldset disabled={saving} className="settings-fieldset">
        <Card className="settings-card"><div className="settings-card-heading"><Settings2 size={16} /><div><h2>推理与模型</h2><p>控制客户端调用与模型展示。</p></div></div>
          {toggle('enabled', '启用推理服务', '关闭后暂停 API 推理，管理页面仍可访问。')}
          {toggle('exposeRegionModels', '显示地区受限模型', '保留受当前出口地区限制的模型供客户端选择。')}
          {toggle('streamRecovery', '自动恢复断流', '允许从已生成的检查点继续回答。')}
          {numeric('defaultMaxTokens', '单次最大输出 Token', '512–131072，实际输出还受模型能力限制。', 512, 131072)}
        </Card>
        <Card className="settings-card"><div className="settings-card-heading"><ShieldCheck size={16} /><div><h2>隐私脱敏</h2><p>请求发往上游前把敏感信息替换为占位符，响应再还原，供应商看不到真实值。</p></div></div>
          {flag('privacyEnabled', '启用隐私脱敏', '开启后，密钥、个人信息与自定义词会先脱敏再发往上游。')}
          {flag('privacySecrets', '脱敏密钥', 'API Key、Token、密码、私钥、连接串口令等。', !state.draft.privacyEnabled)}
          {flag('privacyPersonal', '脱敏个人信息', '邮箱、手机号、身份证、银行卡、IP 地址等。', !state.draft.privacyEnabled)}
          <div className="settings-subgroup">
            {flag('privacyEmail', '邮箱', '匹配邮箱地址。', !state.draft.privacyEnabled || !state.draft.privacyPersonal)}
            {flag('privacyPhone', '手机号', '匹配中国大陆手机号。', !state.draft.privacyEnabled || !state.draft.privacyPersonal)}
            {flag('privacyIdcard', '身份证号', '匹配 18 位居民身份证号（含校验）。', !state.draft.privacyEnabled || !state.draft.privacyPersonal)}
            {flag('privacyBankcard', '银行卡号', '匹配 16–19 位银行卡号（含 Luhn 校验）。', !state.draft.privacyEnabled || !state.draft.privacyPersonal)}
            {flag('privacyIpv4', 'IP 地址', '匹配公网 IPv4 地址。', !state.draft.privacyEnabled || !state.draft.privacyPersonal)}
          </div>
          <div className="settings-field settings-words-field">
            <label htmlFor="setting-privacyWords"><strong>自定义脱敏词</strong><small>每行或逗号分隔，命中即替换为占位符（如真实姓名、项目代号、主机名）。</small></label>
            <textarea id="setting-privacyWords" name="privacyWords" className="settings-textarea" rows={4} disabled={!state.draft.privacyEnabled}
              value={state.draft.privacyWords} onChange={event => update('privacyWords', event.target.value)} />
          </div>
          {flag('privacyWordsWhole', '仅整词匹配', '开启后只有当词作为独立单词出现时才脱敏，减少误伤。', !state.draft.privacyEnabled)}
        </Card>
        <Card className="settings-card"><div className="settings-card-heading"><RefreshCw size={16} /><div><h2>模型刷新</h2><p>管理模型清单的周期更新与探测。</p></div></div>
          {numeric('probeIntervalMinutes', '刷新间隔（分钟）', '1–1440 分钟，保存后重新安排下一轮。', 1, 1440)}
          <p className="settings-note" role="note"><CircleAlert size={15} /><span>{summary.automaticRefresh
            ? '自动刷新已启用，保存间隔后会重新安排下一轮。'
            : '当前以 --no-refresh 启动。设置会保存，但自动任务保持暂停；手动刷新仍可用。'}</span></p>
        </Card>
        <div className="settings-footer"><span role="status" aria-live="polite" className={statusClass}><span className="settings-status-dot" aria-hidden="true" />{saving ? '正在保存，请稍候…' : dirty ? '有尚未保存的修改' : '当前设置已同步'}</span>
          <div className="settings-actions"><Button variant="outline" disabled={!dirty || saving} onClick={() => {
            setState(previous => ({ ...previous, draft: settingsDraft(previous.saved) as Draft }))
            setErrors({})
          }}><RotateCcw size={15} />撤销修改</Button>
            <Button type="submit" disabled={!dirty || saving}>{saving ? <LoaderCircle size={15} className="spinning" /> : <Save size={15} />}{saving ? '正在保存' : '保存设置'}</Button></div>
        </div>
      </fieldset>
    </form>
    <p className="footnote">配置保存在当前独立服务的数据目录中。页面读取和保存设置不会直接发送模型推理请求。</p>
  </div>
}
