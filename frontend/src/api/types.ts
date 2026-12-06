// Mirrors of the Go JSON shapes (pkg/domain/model, pkg/usecase,
// pkg/controller/http). docs/model.md is the canonical description.

export type ActorKind = 'human' | 'agent' | 'system'

export interface Actor {
  kind: ActorKind
  user_id: string
  name: string
  agent_name?: string
  token_id?: string
}

export interface User {
  id: string
  email: string
  name: string
  avatar_url?: string
  /** Set for users created by the server's anonymous mode. */
  anonymous?: boolean
  /** IANA time zone the UI enters and shows times in; absent until set. */
  time_zone?: string
}

export interface Workspace {
  id: string
  name: string
  description?: string
  emoji?: string
  color?: string
  language?: string
  group?: string
  home_paper_id: string
  /** What AI-authored HTML drawn in a sandboxed frame may do here. */
  sandbox?: { external_resources: boolean }
  /**
   * What the user may write here: the workspace's rule, narrowed by the
   * token. Reading is allowed when the workspace is listed at all.
   */
  access: WorkspaceAccess
  /** The paper the user opened last in this workspace, if it can still be shown. */
  last_opened?: { paper_id: string; title: string; opened_at: string } | null
}

export interface WorkspaceAccess {
  write: {
    /** The body: everything but comments and HTML. */
    body: boolean
    comment: boolean
    /** HTML papers, html and svg blocks. */
    html: boolean
  }
}

export interface WorkspaceGroup {
  name: string
  workspaces: string[]
}

export type Visibility = 'public' | 'private'
export type PaperStatus = 'draft' | 'canonical' | 'archived' | 'trashed'
/** blocks: a body people edit; html: one HTML document written through the API; database: a table of items. */
export type PaperKind = 'blocks' | 'html' | 'database'

export interface Paper {
  id: string
  workspace_id: string
  kind?: PaperKind
  title: string
  /** The emoji set for the paper; absent when none is set (screens show a default by kind). */
  icon?: string
  parent_id?: string
  visibility: Visibility
  version_number: number
  archived_at?: string
  deleted_at?: string
  deleted_with?: string
  /** Set while a move to another workspace works on the paper (read-only). */
  job_id?: string
  created_by: Actor
  created_at: string
  updated_by: Actor
  updated_at: string
  /** The database an item belongs to (an item has no parent_id). */
  database_id?: string
  /** A database's property definitions, in column order. */
  properties?: Property[]
  /** A database's items in display order. */
  items?: string[]
}

export type PropertyType =
  | 'text'
  | 'number'
  | 'checkbox'
  | 'url'
  | 'date'
  | 'select'
  | 'multi_select'
  | 'person'
  | 'relation'
  | 'created_at'
  | 'created_by'
  | 'updated_at'
  | 'updated_by'

/** Types whose values papers fills in from the item (no value documents). */
export type AutoPropertyType = 'created_at' | 'created_by' | 'updated_at' | 'updated_by'

/** One person of a person value: the user and the name written with it. */
export interface PersonRef {
  user_id: string
  name: string
}

/** What others may see of a user (never the email). */
export interface UserSummary {
  id: string
  name: string
  avatar_url?: string
}

/** A choice of a select or multi_select property: values store only its id. */
export interface Element {
  id: string
  value: string
  color: string
}

export interface Property {
  id: string
  name: string
  type: PropertyType
  elements?: Element[]
}

/**
 * What one item holds for one property: a string (text, url, date, select
 * element id), a number, true (checkbox), element or paper ids (multi_select,
 * relation), or people.
 */
export type Value = string | number | boolean | string[] | PersonRef[]

export interface PropertyValue {
  workspace_id: string
  database_id: string
  paper_id: string
  property_id: string
  value: Value
  updated_by: Actor
  updated_at: string
}

export interface ItemRow {
  item: Paper
  values: PropertyValue[]
}

export interface ItemsPage {
  items: ItemRow[]
  next_cursor: string
  /** The papers the page's relation values point to that the reader may see. */
  papers?: Record<string, PaperRef>
}

export interface FilterCondition {
  property: string
  op:
    | 'is'
    | 'contains'
    | 'on'
    | 'before'
    | 'after'
    | 'between'
    | 'starts_with'
    | 'equals'
    | 'at_least'
    | 'at_most'
    | 'is_empty'
    | 'is_not_empty'
  elements?: string[]
  /** contains on a person, created_by or updated_by property: user ids. */
  users?: string[]
  /** contains on a relation property: paper ids. */
  papers?: string[]
  date?: string
  from?: string
  to?: string
  text?: string
  number?: number
  /** IANA time zone the date conditions mean, for values with a time. */
  tz?: string
}

export interface PaperRef {
  id: string
  workspace_id: string
  kind?: PaperKind
  title: string
  icon?: string
  parent_id?: string
  visibility: Visibility
  status: PaperStatus
  version_number: number
  created_by: Actor
}

export type BlockType =
  | 'paragraph'
  | 'heading'
  | 'quote'
  | 'bulleted_list_item'
  | 'numbered_list_item'
  | 'todo'
  | 'callout'
  | 'code'
  | 'divider'
  | 'image'
  | 'table'
  | 'table_cell'
  | 'paper'
  | 'html'
  | 'svg'
  | 'mermaid'
  | 'html_page'

export interface TableLine {
  id: string
  order: string
}

export interface BlockProps {
  level?: number
  indent?: number
  checked?: boolean
  language?: string
  icon?: string
  /** The whole block's background: a palette colour (text blocks and table cells). */
  background?: string
  url?: string
  attachment_id?: string
  rows?: TableLine[]
  cols?: TableLine[]
  header_row?: boolean
  row_id?: string
  col_id?: string
  paper_id?: string
  height?: number
  /** Values of an AI-made html / svg block that people may edit in place (data-field). */
  fields?: Record<string, string>
  /** html and html_page: the databases the HTML may read and write through papers.db, as the viewer. */
  databases?: DatabaseLink[]
}

/** A database an HTML document is connected to; write lets it change values, items and items' bodies. */
export interface DatabaseLink {
  id: string
  write?: boolean
}

export interface Block {
  id: string
  workspace_id: string
  paper_id: string
  parent_id?: string
  order: string
  type: BlockType
  content: string
  props: BlockProps
  /** Internal revision: +1 on every content change. Sent back as base_rev. */
  rev: number
  created_by: Actor
  created_at: string
  updated_by: Actor
  updated_at: string
}

export type OpKind =
  | 'insert' | 'update' | 'delete' | 'move' | 'set_title' | 'set_icon' | 'insert_markdown'
  | 'insert_row' | 'delete_row' | 'move_row' | 'insert_col' | 'delete_col' | 'move_col'
  | 'move_paper' | 'set_visibility' | 'save_version' | 'restore_version' | 'archive' | 'unarchive'
  | 'add_property' | 'update_property' | 'move_property' | 'delete_property'
  | 'add_element' | 'update_element' | 'move_element' | 'delete_element'
  | 'insert_item' | 'set_values' | 'move_item'
  | 'insert_comment' | 'update_comment' | 'delete_comment' | 'resolve_comment'

export interface Op {
  op: OpKind
  block_id?: string
  ref?: string
  type?: BlockType
  content?: string
  props?: BlockProps
  /** undefined = end, '' = top, an ID or "ref:name" = after it. */
  after?: string
  base_rev?: number
  title?: string
  /** set_icon: one emoji, or '' to remove it. */
  icon?: string
  markdown?: string
  cells?: string[][]
  rows?: number
  cols?: number
  line_id?: string
  values?: string[]
  parent?: string
  workspace?: string
  visibility?: Visibility
  note?: string
  version?: number
  subtree?: boolean
  /** insert of a paper block: the kind of the child ('database' creates a database). */
  paper_kind?: PaperKind
  property?: string
  element?: string
  item?: string
  name?: string
  property_type?: PropertyType
  /** An element's value (its text). */
  value?: string
  color?: string
  /** Property values by property id (or ref); null clears. */
  set?: Record<string, Value | null>
  /** update_comment, delete_comment, resolve_comment: the comment. */
  comment_id?: string
  /** insert_comment of a reply: the first comment it answers (ID or ref). */
  reply_to?: string
  /** insert_comment, update_comment: the comment's markup. */
  body?: string
  /** insert_comment on an html_page, html or svg block: the range. */
  selector?: CommentSelector
  /** resolve_comment: true resolves, false reopens. */
  resolved?: boolean
}

/** A range in the shown text of an HTML document (docs/design.md#comments-in-html). */
export interface CommentSelector {
  exact: string
  prefix: string
  suffix: string
  /** Where exact started in the shown text, in UTF-16 code units. */
  position: number
}

/** Where a first comment is shown (worked out each time it is read). */
export type CommentPlace = 'range' | 'removed' | 'html' | 'block' | 'block_deleted'

export interface Comment {
  id: string
  workspace_id: string
  paper_id: string
  /** The block a first comment belongs to; empty for a reply. */
  block_id?: string
  /** The first comment a reply answers. */
  reply_to?: string
  body: string
  /** The plain text of the range when it was written (empty for the whole block). */
  quote?: string
  selector?: CommentSelector
  /** The block's plain text, written when the block was deleted. */
  block_text?: string
  resolved_at?: string
  resolved_by?: Actor
  created_by: Actor
  created_at: string
  updated_at: string
  /** The list sets these on first comments: the place, and the latest version holding a deleted block. */
  place?: CommentPlace
  version?: number
}

export interface DeletedBlockComments {
  block_id: string
  count: number
}

export interface Conflict {
  block_id: string
  base_rev: number
  current: Block | null
}

export interface Editing {
  block_id: string
  actor: Actor
}

export interface NotRestored {
  paper_id: string
  reason: 'moved' | 'trashed' | 'missing'
}

export interface Forward {
  workspace_id: string
  paper_id: string
  to_workspace_id: string
  to_paper_id: string
  moved_at: string
}

export interface BatchResult {
  paper: Paper | null
  blocks: Block[] | null
  deleted: string[] | null
  refs: Record<string, string> | null
  editing?: Editing[]
  not_restored?: NotRestored[]
  items?: Paper[]
  values?: PropertyValue[]
  comments?: Comment[]
  deleted_comments?: string[]
  comments_on_deleted_blocks?: DeletedBlockComments[]
}

export interface PaperView {
  workspace: Workspace
  paper: Paper
  path: PaperRef[]
  is_home: boolean
  /** An item's property values, and its database. */
  values?: PropertyValue[]
  database?: { id: string; title: string; properties: Property[] }
  /** The papers an item's relation values point to that the reader may see. */
  papers?: Record<string, PaperRef>
}

export interface BlocksPage {
  blocks: Block[]
  next: string
  papers: Record<string, PaperRef>
}

export interface VersionSummary {
  number: number
  title: string
  note?: string
  created_by: Actor
  created_at: string
  block_count: number
}

export interface VersionView {
  version: VersionSummary
  paper: Paper
  blocks: Block[]
  /** What restoring the version does with each child paper it has. */
  children?: ChildOutcome[]
  /** An item's property values in the version. */
  values?: PropertyValue[]
  /** The papers the version's relation values point to that the reader may see. */
  papers?: Record<string, PaperRef>
}

export interface ChildOutcome {
  paper_id: string
  /** Only for papers the caller may see. */
  title?: string
  outcome: 'kept' | 'from_trash' | 'moved' | 'trashed' | 'missing'
}

/** A paper I sent to the trash. */
export interface TrashItem extends PaperRef {
  deleted_at: string
  purge_at: string
  /** Papers that went to the trash with it. */
  below: number
}

export interface PaperStatusInfo {
  version_number: number
  changed: boolean
}

export type DiffKind = 'added' | 'removed' | 'changed' | 'moved'

export interface DiffEntry {
  block_id: string
  kind: DiffKind
  before?: Block
  after?: Block
}

export interface Diff {
  from: number
  to: number
  title_before: string
  title_after: string
  entries: DiffEntry[] | null
}

export interface Sidebar {
  home: PaperRef | null
  favorites: PaperRef[]
  recent: PaperRef[]
  /** The user's own unfiled and private papers, counted up to 100 (100 means 100 or more). */
  unfiled_count: number
}

/** One row of the papers list. */
export interface PaperListItem extends PaperRef {
  created_at: string
  updated_at: string
  parent: { id: string; title: string; icon?: string; kind?: PaperKind } | null
}

export interface PaperListQuery {
  place?: 'unfiled' | 'filed' | 'all'
  /** me, all, or the ID of one user. */
  creator?: string
  visibility?: 'all' | 'public' | 'private'
  archived?: boolean
  sort?: 'updated' | 'created'
  limit?: number
  cursor?: string
}

export interface SearchHit {
  paper: PaperRef
  block_id?: string
  block_type?: BlockType
  text: string
}

export interface Attachment {
  id: string
  workspace_id: string
  paper_id: string
  name: string
  content_type: string
  size: number
}

export interface Presence {
  block_id: string
  actor: Actor
  until: string
  leaving?: boolean
}

export type EventType = 'block_put' | 'block_deleted' | 'paper_updated' | 'paper_deleted' | 'version_saved' | 'presence'
  | 'item_put' | 'item_deleted' | 'property_value_put' | 'property_value_deleted'
  | 'comment_put' | 'comment_deleted'

export interface PaperEvent {
  type: EventType
  workspace_id: string
  paper_id: string
  at: string
  block?: Block
  block_id?: string
  paper?: Paper
  version?: number
  presence?: Presence
  property_value?: PropertyValue
  item_id?: string
  property_id?: string
  comment?: Comment
  comment_id?: string
}

export interface Me {
  user: User
  no_authn: boolean
  /** The server runs in anonymous mode: each browser is its own guest user. */
  anonymous?: boolean
  /** Only the in-browser demo sets this. */
  demo?: boolean
  /** The URL where MCP clients reach this server (--mcp-base-url, else --base-url); the MCP endpoint is {mcp_base_url}/mcp. */
  mcp_base_url?: string
}

export interface ApiToken {
  id: string
  name: string
  kind: 'personal' | 'agent'
  agent_name?: string
  scope: 'read' | 'write'
  workspaces?: string[]
  created_at: string
  expires_at?: string
  last_used_at?: string
  /** Set for a token an MCP client received through OAuth. */
  oauth?: { client_name: string; redirect_uri: string }
}

/** An OAuth authorization request as the MCP client sent it (the query of /oauth/authorize). */
export interface OAuthRequest {
  client_id: string
  redirect_uri: string
  response_type: string
  code_challenge: string
  code_challenge_method: string
  state: string
  resource: string
  scope: string
}

/** What the consent screen shows about a valid request. */
export interface OAuthRequestInfo {
  client_name: string
  redirect_host: string
  scope: ApiToken['scope']
}
