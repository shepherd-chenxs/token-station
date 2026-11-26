/**
 * 品牌标识「驿门」：拱形站门 + 停在门内的词元芯片。
 *
 * 语义：驿站是词元中转、分发的地方；门是入口与出口，芯片是词元本身。
 * 单色几何：用 currentColor 着色，跟随主题（浅色黑、深色白），
 * 在 16px 下仍保持「拱 + 方块」两级可辨轮廓。
 */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  return <svg className={className} viewBox="0 0 128 128" width={size} height={size}
    fill="none" aria-hidden="true" focusable="false">
    <path d="M30 106V66a34 34 0 0 1 68 0v40" stroke="currentColor" strokeWidth={13} strokeLinecap="round" />
    <rect x="51" y="71" width="26" height="26" rx="8" fill="currentColor" />
  </svg>
}
