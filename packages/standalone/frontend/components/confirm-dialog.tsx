import { Button } from './ui'
import { WorkbenchDialog } from './workbench-dialog'

/** 二次确认：居中模态，需明确点确认或取消。 */
export function ConfirmDialog({ title, message, detail, confirmLabel = '确认', tone = 'danger', busy = false, onCancel, onConfirm }: {
  title: string; message: string; detail?: string; confirmLabel?: string
  tone?: 'danger' | 'default'; busy?: boolean; onCancel(): void; onConfirm(): void
}) {
  return <WorkbenchDialog title={title} onClose={onCancel} busy={busy}>
    <div className="fb-confirm">
      <p className="fb-confirm-message">{message}</p>
      {detail && <p className="fb-confirm-detail">{detail}</p>}
      <div className="fb-confirm-actions">
        <Button variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
        <Button className={tone === 'danger' ? 'wb-danger' : undefined} busy={busy} disabled={busy} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </div>
  </WorkbenchDialog>
}