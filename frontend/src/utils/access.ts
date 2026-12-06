import { ApiError } from '../api/client'
import type { Workspace, WorkspaceAccess } from '../api/types'

/** Everything allowed: a workspace without deny rules. */
export const FULL_ACCESS: WorkspaceAccess = { write: { body: true, comment: true, html: true } }

/**
 * What the user may write in the workspace. Before the workspaces have
 * loaded nothing is held back; the server refuses what is not allowed.
 */
export function accessOf(workspace: Workspace | undefined): WorkspaceAccess {
  return workspace?.access ?? FULL_ACCESS
}

/**
 * What a paper's screen offers. writable: the paper can take writes now
 * (its current state, not in the trash or moving); demo: the in-browser
 * demo, which has no comments to write.
 */
export function paperAbilities(access: WorkspaceAccess, writable: boolean, demo = false): { canEdit: boolean; canComment: boolean } {
  return {
    canEdit: writable && access.write.body,
    canComment: writable && access.write.comment && !demo,
  }
}

/**
 * Whether a failed write was refused for its HTML: a 403 where the body may
 * be written but HTML may not.
 */
export function refusedHTML(e: unknown, access: WorkspaceAccess): boolean {
  return e instanceof ApiError && e.status === 403 && access.write.body && !access.write.html
}
