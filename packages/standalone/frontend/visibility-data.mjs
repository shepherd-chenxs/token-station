export function visibilityCopy(locale) {
  return String(locale).toLowerCase().startsWith('en') ? {
    hide: 'Hide model',
    show: 'Show model',
    hidden: 'Hidden by preference',
    saved: 'Model visibility saved',
  } : {
    hide: '隐藏模型',
    show: '显示模型',
    hidden: '已按偏好隐藏',
    saved: '模型显示设置已保存',
  }
}
