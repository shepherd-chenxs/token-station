export type Page = string

export interface Model {
  id: string
  name: string
  channel: string
  routable: boolean
  hiddenByUser?: boolean
  hiddenIds?: string[]
  vision?: boolean
  reasoning?: boolean
  contextWindow?: number
  maxOutput?: number
  availabilitySource?: 'listing' | 'probe' | 'manual'
  detail?: string
  probedAt?: number
  latencyMs?: number
  availability?: string
  ttftMs?: number | null
}
export interface ModelTestResult { ok: boolean; text: string; latencyMs: number; ttftMs?: number; persisted?: boolean }
export interface ServiceSettings {
  enabled: boolean
  exposeRegionModels: boolean
  hiddenModelIds: string[]
  streamRecovery: boolean
  probeIntervalMinutes: number
  defaultMaxTokens: number
  developerPlugins: boolean
  autoUpdateExtensions: boolean
  /** 局域网共享开关与端口（0 = 自动分配），对应 settings.json 的 standaloneLan* 字段。 */
  standaloneLanEnabled: boolean
  standaloneLanPort: number
  /** 隐私脱敏配置：发往上游前把敏感信息换成占位符，响应再还原。 */
  privacy: {
    enabled: boolean
    secrets: boolean
    personal: boolean
    kinds: { email: boolean; phone: boolean; idcard: boolean; bankcard: boolean; ipv4: boolean }
    words: string[]
    wordsAnyCase?: boolean
    wordsWhole: boolean
  }
}



export interface Summary {
  version: string
  baseUrl: string
  dataDir: string
  networkMode: string
  automaticRefresh: boolean
  catalogSyncedAt: number
  settings: ServiceSettings
  channels: { state: string; error?: string }
  catalog: Model[]
  /** LAN 共享状态（service.mjs 的 lanState()）；关闭时 baseUrls 为空。 */
  lan?: { enabled: boolean; running: boolean; port: number | null; addresses: string[]; baseUrls: string[]; error: string | null }

}
export interface Stats {
  requests: number
  requestFailures: number
  requestFailuresEstimated?: boolean
  logicalEstimated?: boolean
  turns: number
  failedTurns: number
  recoveredTurns: number
  days: { day: string; total: number }[]
  grand: { input: number; output: number; reasoning: number }
  models: UsageModel[]
  samples: { model?: string; ok?: boolean; error?: string; at?: number; ms?: number }[]
}
export interface UsageModel {
  model: string
  name: string
  calls: number
  turns: number
  input: number
  output: number
  reasoning: number
  failed: number
  failedTurns: number
  recoveredTurns: number
  avgTtftMs?: number | null
  tps?: number | null
}
export interface Snapshot { summary: Summary; stats: Stats }
export interface Host {
  navigate(page: Page): void
  refresh(): Promise<void>
  copy(value: string, message?: string): Promise<void>
  getApiKey(): Promise<string>
  rotateKey(): Promise<string>
  logout(): Promise<void>
  error(error: Error): void
  testModel(model: string, signal: AbortSignal): Promise<ModelTestResult>
  refreshModels(probe: boolean, signal: AbortSignal): Promise<void>
  saveSettings(settings: Partial<ServiceSettings>): Promise<ServiceSettings>
  request<T = unknown>(path: string, body?: unknown, timeoutMs?: number): Promise<T>
}
