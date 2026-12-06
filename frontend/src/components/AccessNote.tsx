import type { WorkspaceAccess } from '../api/types'
import { useTranslation } from '../i18n'

/** Says under a paper's title that the workspace lets the user only read (and comment). */
export function AccessNote({ access }: { access: WorkspaceAccess }) {
  const { t } = useTranslation()
  if (access.write.body) return null
  return (
    <div className="banner info" role="note">
      <span aria-hidden>{access.write.comment ? '💬' : '👁'}</span>
      <span className="sp">{access.write.comment ? t('commentOnlyWorkspace') : t('readOnlyWorkspace')}</span>
    </div>
  )
}
