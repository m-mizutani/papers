# papers design

Last updated 2026-11-22 (the rebuilt model as implemented: workspaces from configuration files with Rego, public / private papers, the paper tree, current state and versions, conflicts by revision, tables with row and column IDs, coloured markup, attachments, background jobs). Repository m-mizutani/papers.

> Terms, entities and rules are defined in [Model and concepts](model.md), the source of truth. This document describes how they are implemented: the write path, the storage layout, the change feed, authorization and operations. Where the two disagree, the model wins. For reading the code, see the [codebase map](codebase.md).

## Decisions

- **Workspaces are defined in configuration files**One TOML file per workspace anywhere below the `--config` directory (subdirectories included; names starting with `.` skipped). A Rego rule in `[authz]` (`data.papers.authz.allow`) decides who may use it; with no rule, every signed-in user may (warned at startup). Decisions are cached for 60 seconds, and a decision that cannot be made denies. Neither the UI nor the API can create or change a workspace.
- **No roles; a paper is public or private**A public paper is for everyone who may use the workspace; a private one only for its creator (for an AI, the user it acts for). Deleting, restoring and purging are the creator's alone, and only when everything under the paper is theirs too; others archive. There are no system administrators.
- **Every ID is a server-issued UUID v4 in base62 (22 characters)**Incoming IDs are checked for the format and for v4; anything else is 404. A new block is referred to within its batch by `ref` and `after: "ref:n1"`, and the answer maps each ref to its ID.
- **The current state, and versions saved on purpose**Commits, change history and per-block versions are gone. A block keeps only an internal revision (`Rev`, +1 whenever its contents change). A version is the paper's list of (block ID, Rev, parent, position) plus a BlockSnapshot of each block that changed. People and AI save versions; the system never does.
- **Conflicts are judged by the base revision, and stop the write**No base or base \> current: 400. Base = current: applied. Base \< current: conflict (force overwrites). Updating a block someone else deleted: conflict, even with force. Blocks created in the same batch are not checked. If any op conflicts, nothing is written and the 409 lists every conflict.
- **A child paper is a paper block in its parent's body**A paper keeps only its parent (`ParentID`). A move writes three documents. A move to another workspace copies, trashes the originals and leaves forwards.
- **Work on a whole subtree, and moves across workspaces, are background jobs (2026-11-22)**Trashing, restoring and archiving a subtree, and moving across workspaces, run as a `Job` split into transactions of 200 papers. The request stores the job and answers at once; the same instance runs it, and another instance takes it over once its 60-second lease ends (there is no API to read a job). The 500-paper limit on a subtree is gone. A move makes the originals read-only with `Paper.JobID` and keeps the copies hidden until they are complete.
- **Block text is Markdown plus coloured spans**`[text]{.red}` / `{.bg-yellow}`. Text is normalized and validated before it is stored, and search indexes the plain text. A mention is `[@name]{user=ID}`. The server (Go) and the UI (TypeScript) implement it twice and both pass `testdata/markup/cases.json`. The UI edits each block with Tiptap.

## Overview

```mermaid
flowchart LR
  ui["Web UI (people)"] -- "REST + WebSocket" --> run
  ai["AI agents"] -- "MCP / REST (token)" --> run
  subgraph run["Cloud Run: papers serve"]
    uc["usecase (access, ops, versions, tree)"]
    cfg["config: workspaces/**/*.toml + Rego"]
  end
  run --> fs[("Firestore Enterprise: papers, blocks, versions, events")]
  run --> gcs[("Cloud Storage: attached images")]
  fs -.->|"change feed (listeners on the events collection) to WebSocket"| ui
```

*Every write comes through REST or MCP into the use cases, and one Firestore transaction writes the current state, the search entries and the events. The UI receives changes from listeners on the events. All state is in Firestore (and Cloud Storage), so a client may talk to any instance.*

## Batches

`POST …/papers/{id}/ops` (MCP: `papers_write`) takes a list of ops and `force`. The applier in `pkg/usecase/ops.go` applies them in one `RunTx` (a transaction over one workspace).

| Op                         | What it does                                                                                                                                                                                                                                                                                                                                  | Base revision |
|----------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------|
| `insert`                   | Issues an ID and adds the block. A `table` also gets row and column IDs and its cells; a `paper` also creates the child paper. Text is normalized.                                                                                                                                                                                            | Not needed    |
| `update`                   | Changes the contents (type, text, properties), never the rows, columns or cell positions. Does nothing when nothing changes. The new Rev is the Rev before the batch + 1.                                                                                                                                                                     | Required      |
| `delete`                   | Deletes the block; a table loses its cells too. A paper block is not deleted by the batch: it starts a `drop` job, which deletes the block and trashes the child with its subtree when all of it is the caller's, and otherwise archives the child with its subtree and keeps the block. The block's removal arrives through the change feed. | Required      |
| `move`                     | Changes only the position (no new Rev, never a conflict).                                                                                                                                                                                                                                                                                     | Not needed    |
| `set_title`                | The last writer wins (D1).                                                                                                                                                                                                                                                                                                                    | None          |
| `set_icon`                 | Sets or (with `""`) removes the paper's icon, checked as one grapheme cluster of at most 32 bytes; the last writer wins and the paper record is written only when the icon changes (D23). Allowed on HTML papers and databases too.                                                                                                       | None          |
| `insert_markdown`          | Turns Markdown into blocks and inserts them.                                                                                                                                                                                                                                                                                                  | Not needed    |
| `insert_row` and five more | Insert (with new cells), delete (with their cells; people editing them come back in `editing`, D3) and reorder table rows and columns.                                                                                                                                                                                                        | Not checked   |
| `insert_comment`, `update_comment`, `delete_comment`, `resolve_comment` | Comments ([model D25](model.md#d25-comments-on-blocks-decided-2026-11-29)), applied by `pkg/usecase/comment.go`. Accepted in batches of `blocks` and HTML papers. Changing or deleting is for the comment's writer; deleting a first comment deletes its replies. | None (last writer wins) |
| `move_paper` and others    | move_paper, set_visibility, save_version, restore_version, archive and unarchive act on the whole paper and are accepted only alone in their batch (each also has its own REST route).                                                                                                                                                        | Not needed    |

| Database ops (a database's batch only) | `add_property`, `update_property`, `move_property`, `delete_property`, `add_element`, `update_element`, `move_element`, `delete_element` change the definitions on the database's document; `insert_item` creates an item (and its values) and adds it to `Items`; `move_item` reorders `Items`; `set_values` sets or clears an item's values (`null` clears). `ref` names new properties, elements and items within the batch (`"ref:name"` wherever an ID is taken, values included). Applied by `pkg/usecase/database.go` | None (last writer wins) |

- **Databases**: a database's batch takes only the database ops, `set_title` and `set_icon`; block ops and versions there are `invalid_argument`, and database ops on other papers too. Values are checked against the definitions (unknown property or element, wrong shape: 400 naming the op index). A value document pointing to a deleted property or element is dropped when the item's values are next written. At most 1,000 values per batch.
- **Property types** (`model.PropertyType`, D26): values are checked by type in `pkg/domain/model/database.go` (numbers finite, url http/https, the four date forms with offsets turned to UTC, relation IDs). Writing to a created/updated column is 400, and a database has at most one of each. Relation IDs of a batch, the ones sent and the ones stored before the batch, are read in one `GetPapers` (`checkRelated` in `pkg/usecase/database.go`): an ID the stored value does not hold that the writer cannot see, trashed or in another workspace is the same 400; stored IDs the writer cannot see, trashed or missing are added back to the written value, so a write never removes them. Writing values touches each written item's record (`UpdatedAt`, `UpdatedBy`) when the last touch is `PaperTouchInterval` or more old, as the body's batch does.
- **Limits**: 240 changed blocks, 3 MiB of text, and 5,000 blocks per paper (counted only when the batch inserts). The number of ops is `--max-ops-per-batch`.
- **What is written**: the blocks, the search entries (one per block; the title's is `_title`) and the events (one per block, plus one for the paper when it changes). The paper document is written only when the title changes or `UpdatedAt` is a minute or more old (D6).
- **Comments**: after the ops, the applier (`finishComments`) walks the blocks the batch wrote: `markup.MapComments` replaces `comment=ref:X` with the issued ID, one `GetComments` batch read loads every other ID the spans name, spans naming unknown comments (or comments of another paper, or replies) are removed, and `Quote` is set from the span's text for comments made in the batch. A comment whose span now sits in another written block moves there when its current block no longer holds the span (its current block is batch-read with `GetBlocks` when the batch did not write it). For deleted blocks, `ListCommentsOfBlocks` (`BlockID in`, 30 at a time) finds the first comments left behind; each gets `BlockText` and a `comment_put`, and the answer counts them in `comments_on_deleted_blocks`. Restoring a version runs the same pass.
- **Reads**: a Firestore transaction must read before it writes, so writes are staged and applied at the end, and reads return the staged writes on top of what is stored (`fsTx`).
- **UI**: a new block shows at once under a temporary key (`tmp:n`) and can be edited right away; the answer's ref map then gives it its real ID. The React key stays the temporary one, and the temporary block gets the order key the server will pick, so it neither moves nor loses the caret when the answer comes. An edit keeps the Rev it started from and is sent after a 0.7 second pause, when the caret leaves the block, or with a structural change (a split sends the update and the insert in one batch). Sends run one after another, each based on the Rev the previous one produced. A 409, or someone else's change to the block while something is unsent, opens the conflict choice for that block only; with nothing unsent, their change simply replaces the block.
- **Undo**: the UI records what each of its sends changed (grouped per edit session) and undoes by sending the inverse ops; a block deleted and brought back gets a new ID, which later steps follow. Undo stops, saying why, when someone else has changed a block since. Steps are undone in reverse order, except moves: blocks moved together each went after the one before them, so their moves are undone front first. Restoring a version clears the history.
- **Selecting blocks**: the UI keeps the selection as the range between two top-level blocks (where it started and where it ends) and works out the blocks in it from the current list, so it is never stored. A mouse drag that starts outside the blocks' bodies selects the blocks the band overlaps vertically; a drag that starts in a block's text and leaves that block selects blocks from it; ⇧↑/⇧↓ extend the range. Moving the selected blocks (their handle, ⌥↑/⌥↓) is one batch of `move` ops, the first after the target and each next one after the one before it; deleting them is one batch of `delete` ops (not with a child paper in the range).

## Versions

- **Save** (`SaveVersion`): when the blocks' (ID, Rev, parent, position) and the title equal the latest version, nothing happens. Otherwise only the (ID, Rev) pairs missing from the latest version get a `snapshots/{blockID}_{rev}`, `versions/{number}` is written with `Create` (of two writers taking the same number, one fails), and `Paper.VersionNumber` moves on. v1 turns a draft into a canonical paper.
- **Read**: one version and the snapshots it points to, read in one batch. `/latest` is the version numbered `VersionNumber`.
- **Diff**: the two sides (a version or now) are matched by (ID, Rev), and only the blocks that differ are read.
- **Restore**: blocks that exist now but not in the version are deleted (paper blocks by the delete rules); blocks in the version but not now come back with the same ID. A block that comes back gets Rev `max(snapshot Rev + 1, now in microseconds)`, so that an (ID, Rev) pair always names one content. Children that moved elsewhere, or are in someone else's trash, stay where they are and are listed in `not_restored`. A child that comes back from the trash is restored in the batch itself, and what was trashed with it by a `restore` job. There is no limit. This holds for an unfiled paper too (it then has those children). A purged child is listed as `missing`. `GET /versions/{n}` returns `children`: for each child paper of the version, `kept`, `from_trash`, `moved`, `trashed` or `missing`, read with one `GetPapers`, and the UI lists what comes back and what does not before restoring.
- **UI**: "Save version" (one click; people's saves leave `Note` empty, and AI writes one through MCP), the list of versions, a version (`/v/{n}`, `/latest`), the difference from now, and "Go back to this version". Before going back, `/status` tells whether there are unsaved changes, and the UI offers to save them first.

## Tree

- **Home**: at startup (`UseCases.Init`) each configured workspace gets `EnsureHome`: if `workspaces/{ws}` has no `HomePaperID`, the record and the home paper are created in one transaction. A stored workspace that is no longer configured only causes a warning.
- **Creating a child**: `insert paper` into the parent (`POST …/papers` with `parent` does the same). Unfiled and private papers have no children: inserting a `paper` block into one is `invalid_argument`.
- **Creating without a parent**: `POST …/papers` without `parent` (MCP `papers_create_paper` without `parent`) writes only the paper, public with an empty `ParentID`: an unfiled paper. Nothing is written to any body.
- **Moving**: at most three writes: the paper block removed from the old parent (none for an unfiled paper), one added to the new parent, and the paper's `ParentID`. The new parent must be the home or a filed paper, and a move without a parent is `invalid_argument` (an empty parent no longer means the home). Cycles are refused by walking up from the new parent (at most 100 levels).
- **Moving to unfiled**: `unfiled: true` on a move (not with `parent` or `workspace`), only when the paper has no children outside the trash: the paper block is removed from the parent's body and `ParentID` cleared, in one transaction.
- **Visibility**: making a private paper public places it under `parent` when one is given, and leaves it unfiled otherwise. A parent may be given by path (`ResolvePaper`; when a title is not unique the answer is `ambiguous` with the candidates).
- **Moving to another workspace**: a `move` job ([below](#background-jobs)). The paper and its subtree are copied with new IDs (the current state, the latest version as v1, and the attachments); the copy is attached, then the originals go to the trash and each leaves a forward (`forwards/{id}`). An old ID then answers `moved` (an error code in REST; the UI follows it).
- **Trash**: `DeletedAt` and `DeletedWith` (the paper whose deletion started it). Restoring brings back what has the same `DeletedWith`; when the parent is in the trash, the paper goes under the nearest ancestor that is not and can have children (or the home). A paper deleted while unfiled comes back unfiled. After 30 days (`--trash-retention`) an hourly task purges it with its attachments.
- **Subtrees**: everything that acts on a whole subtree (trash, restore, archive with the subtree) is a background job. A subtree is collected one level at a time through the parent index (`ParentID in [...]`, 30 at a time). There is no limit on its size.
- **Order of children**: the order of the paper blocks in the parent's body (`ListPaperBlocks`); the child papers are read in one batch.
- **Sidebar**: the home, favorites (children are read only for the open levels), the 10 most recently opened papers and `unfiled_count`, the number of the user's own unfiled and private papers that are not archived, in the trash or being moved. The count reads the same query as the papers list (`ListPapers`, unfiled and the user's, 100 at a time, at most 5 queries) and stops at 100 (shown as "99+"); there is no aggregation query. One request reads the workspace record, `ListFavorites`, `GetRecent`, one `GetPapers` (home, favorites and recent together) and at most 5 `ListPapers`, whatever the number of papers. `GetPaper` updates the recent list each time, and the UI reads the sidebar again after a paper has loaded.
- **Papers list** (`GET /workspaces/{ws}/papers`): Firestore filters only on "unfiled" (`ParentID == ""`) and "mine" (`CreatedBy.UserID`), ordered by `UpdatedAt` or `CreatedAt` descending (ties by ID), with a cursor of (time, ID). The use case asks for twice the page size, drops the home, papers in the trash or being moved, papers the caller may not see, the wrong visibility, archived papers unless asked, and filed or unfiled papers per `place`, and reads on until the page is full, at most 5 queries; it then answers with `next_cursor` (empty at the end). The parents' titles come from one `GetPapers`, so a page costs the queries plus one batch read.
- **Continue where you left off**: `GET /workspaces` adds `last_opened` to each workspace: the first paper of the user's recent list there and when it was opened. All the recent lists are read with one `GetRecents` and their papers with one `GetPapersIn` (across workspaces); a paper that is not visible, in the trash or archived gives `null`.

- **Databases and items**: an item names its database in `DatabaseID` and has no `ParentID`, so it is never a child (`ListChildren`, `hasLiveChildren`) and never unfiled (the unfiled query also asks for `DatabaseID == ""`). Walking up uses `Paper.Above()` (`ParentID`, or `DatabaseID` for an item): breadcrumbs, cycle checks, `within` (search under here) and the papers list's parent. `canHaveChildren` is false for a database (its items come only from `insert_item`) and true for an item. `move_paper` of an item and making a database or an item private are refused. Restoring an item whose database is in the trash is refused; an item restored while missing from `Items` is appended at the end. Purging an item first removes it from `Items` (with `paper_updated` and `item_deleted`), then `PurgePaper` deletes it with its `properties`. A move across workspaces copies `Items` under the new IDs in the same order, the value documents and version values.

## Background jobs

`pkg/usecase/job.go` runs jobs (picking up, leases, retries); `job_*.go` hold the steps of each kind. Writes proportional to the size of a subtree are made only this way.

```mermaid
flowchart LR
  req["Request: stores the job, answers"] --> same["Same instance runs it, renewing the lease per step"]
  same --> res["Results show as paper state and through the feed"]
  same -- "if it stops" --> other["Another instance takes expired jobs every 15 s"]
  other --> res
  res --> fin["done / failed, kept for 7 days"]
```

*Any instance can run any step. Progress is written to the job in the same transaction as the step, so a job that stops goes on from where it was.*

- **Storage**: `workspaces/{ws}/jobs/{job}`, and one `…/jobs/{job}/items/{paper}` per paper (depth, whether its children were collected, its stage, and for a move the copy's ID and how much was copied). A finished job's `ExpireAt` is set 7 days ahead and the TTL removes it.
- **Leases**: the running instance writes `LeaseUntil` (60 seconds) and its own ID (random per start), and renews the lease with every step. Each step checks the holder and the step counter again in its transaction and stops if the job moved on. Every 15 seconds `serve` looks in each configured workspace for unfinished jobs whose lease has ended and takes them.
- **Steps**: one step is one transaction over up to 200 items (or 200 blocks of a copy). **Collect** reads items whose children are not collected yet, finds the children in one query with `ParentID in` and a database's items from its `Items` (one batch read), and adds them as items. **Apply** reads items at the first stage in depth order, changes the papers, and moves the items on.
- **Retries**: `ErrInvalidArgument`, `ErrPermissionDenied`, `ErrNotFound` and `ErrBusy` are failures by rule: the job fails at once (and is rolled back where that is possible). Anything else is retried after 2 seconds, doubling up to 5 minutes, and fails after 20 tries.
- **Starting**: the request checks only what it can check at once, stores the job and answers; the instance that stored it runs it with `async.Dispatch`. A trash job that finds someone else's paper under the tree archives the tree instead (D18). Failures by rule (a target parent that went away, say) are only logged.
- **Copies of a move**: the IDs of copied papers, blocks and attachments are `model.DeriveID(job, original ID)` (UUID v4 shaped, from SHA-256). Repeating a step writes the same documents again, so no transaction has to span two workspaces. A copy's v1 is written in the paper's last copy step if it does not exist yet; attachments are written to the same key again.
- **Marks of a move**: collecting sets `JobID` on every original. Writes to a paper with a `JobID` (blocks, title, versions, moves, visibility, deletion, adding a child, moving something under it) get `ErrBusy` (409 `busy`). Copies are created with the `JobID` too. Papers with a `JobID` are dropped from search results (during the move the originals do not show either). Attaching clears the copies' marks and puts the copy of the root into the new parent's body; retiring trashes the originals, writes the forwards and clears their marks. A move that fails before attaching purges the copies (`PurgePaper`) and clears the originals' marks.
- **What users see**: there is no API to read a job. The UI rereads through the change feed. An original of a finished move has a forward, and opening it (even in the trash) answers `moved`.

## Feed and presence

The change feed is `papers/{id}/events`, short-lived records that a TTL on `ExpireAt` removes after 24 hours. Block puts and deletes, paper updates, saved versions and presence all travel the same way. `Watch` opens two listeners, a query on the events and one on the paper document (to learn about a purge), and returns after the first snapshot.

- The WebSocket only sends from the server (`hello` / `event` / `closing`); the UI reloads on every `hello`. A reader that cannot keep up has its channel closed and reconnects and reloads. When the paper changes, access is checked again; a reader who lost it gets `access revoked`.
- Presence is reported with `POST …/presence` (when editing starts, every 30 seconds, and `leaving` at the end), stored as an event and valid for 45 seconds. The UI shows names on the blocks being edited. Deleting rows and columns looks at recent presence and returns the people editing the cells that go.

- **Comments**: `comment_put` carries the whole comment and `comment_deleted` its ID. The UI (`api/comments.ts`) applies a put only when its `UpdatedAt` is newer than what it has and drops puts for IDs it saw deleted, and works out each comment's place from the blocks it holds.
- **Databases**: every write that changes an item's record (its title, archive, trash, the update time) also writes `item_put` to its database's feed in the same transaction (`paperUpdatedEvents`). Value writes go to both the database's and the item's feeds. The UI's database state (`api/databaseState.ts`) applies an item or value only when it is newer; `property_value_deleted` carries no value, so its `At` (the time of the write, the same as the `UpdatedAt` of values written with it) is kept per value, and a put older than that clearing is ignored. Repeats and reordering are harmless.

## Authentication and authorization

### Authentication

Google OIDC (limited to the allowed domains and emails) with session cookies, and API tokens (`pap_{ID}.{secret}`, stored as a hash of the secret). `--no-authn` is for development.

MCP clients may also get a token through OAuth (`pkg/usecase/oauth.go`, `pkg/controller/http/oauth.go`; the model is in [model.md](model.md#api-tokens-and-oauth)). papers is its own authorization server; the flow is:

```mermaid
sequenceDiagram
  participant C as MCP client
  participant B as Browser
  participant P as papers
  C->>P: /mcp without a token
  P-->>C: 401, WWW-Authenticate resource_metadata={mcp}/.well-known/oauth-protected-resource/mcp
  C->>P: GET the protected resource and authorization server metadata
  C->>P: POST /oauth/register (name, redirect URIs)
  P-->>C: client_id pcl_… (nothing stored)
  C->>B: open {base}/oauth/authorize?…
  B->>P: GET /api/v1/oauth/authorize (session; sign-in first when there is none)
  B->>P: POST /api/v1/oauth/authorize decision=allow
  P-->>B: redirect_to {redirect_uri}?code=pac_…&state=…
  B->>C: the redirect
  C->>P: POST /oauth/token (code, code_verifier)
  P-->>C: access_token pap_…, expires_in 90 days
  C->>P: /mcp with Authorization: Bearer pap_…
```

`{base}` is `--base-url`: the browser opens the consent screen there, where its session cookie is. `{mcp}` is the public URL the request came in on, but only when its Host is that of `--base-url` or `--mcp-base-url`; for any other host the metadata endpoints answer 404 and the 401 carries no `resource_metadata`. With IAP, for example, browsers and services that pass IAP use `https://papers.example.com` (`--base-url`) and Claude Code reaches `https://papers-direct.example.com` over a VPN (`--mcp-base-url`); both hit the same server and Firestore, so a code made on the consent screen is exchanged on either host. A client that passes IAP sends the IAP token in `Proxy-Authorization` and the papers token in `Authorization`. Presenting an exchanged code again answers `invalid_grant` and deletes the token it gave. The metadata, the token answer and the 401 are `Cache-Control: no-store`. These endpoints exist only with `--enable-mcp`.

`--anonymous` replaces sign-in for servers anyone may use. `authMiddleware` (`/api/auth/me`, `/api/v1/*`) checks, in order, a bearer token, the CSRF header of a cookie request, and the session cookie; when the cookie is missing, malformed, unknown or expired, it creates an anonymous user and a session (on Firestore three writes: the user, its email index and the session; no `Identity`) and sets the session cookie on the response. Because the CSRF check comes first, a forged request never creates a user. Static files, `/healthz` and `/mcp` (bearer tokens only) never create one. The UI waits for `/api/auth/me` before any other call, so a page load makes one user. Nothing is kept in memory: the cookie and the stored session decide who the browser is.

### Authorization

1.  Workspace: configured, within the token's workspaces, and `allow` by its Rego rule. The input is `{workspace: {id}, user: {id, email, domain, anonymous}}`.
2.  Paper: public, or for private and trashed papers the creator (`Principal.SeesPaper`).
3.  Writing: a read-only token gets 403. Everything not visible is 404.
4.  Creator only: changing visibility, deleting and restoring (with everything under it the creator's). The home cannot be deleted, archived, moved or made private.

A writer (Actor) is a person, an AI (a token of kind agent) or the system (creating homes). Writes with a personal token stay the person's and are shown as "via API" through `token_id` (D7).

## API and MCP

| REST (/api/v1/workspaces/{ws}…)                                                                                                                     | What it is for                                                                                                     |
|-----------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------|
| `GET /workspaces`, `/{ws}`, `/sidebar`, `/search?q&under`, `/trash`, `/resolve?path`                                                                | The usable workspaces (with `last_opened`) and their display groups, the sidebar, search, the trash (with `deleted_at`, `purge_at` and `below`, counted from the same list), resolving a path |
| `GET /papers?place&creator&visibility&archived&sort&limit&cursor`                                                                                   | The papers list: `place` unfiled (default) / filed / all, `creator` me (default) / all / a user ID (that person's papers, the ones an agent created for them included), `visibility` all (default) / public / private, `archived` false (default) / true, `sort` updated (default) / created, `limit` 1–100 (default 50), `cursor` from `next_cursor`. Invalid values are 400 |
| `GET /users?q`, `GET /users?ids=a,b`                                                                                                                | People to mention (`pkg/usecase/users.go`): with `q`, `ListUsers` once, kept when the name or email contains `q` and the workspace's rule allows the user, sorted by name, at most 20; with `ids` (1–20), one `GetUsers` batch read in the order asked. Answers `id`, `name`, `avatar_url` only. `q` and `ids` together are 400 |
| `POST /papers`                                                                                                                                      | Creating a paper (under `parent`, unfiled without one, or private outside the tree); `kind` `html` with `html` creates an HTML paper in one transaction, and `databases` connects it to databases ([HTML connected to databases](#html-connected-to-databases)) |
| `GET /papers/{id}`, `/blocks?after&limit`, `/children`, `/markdown`                                                                                 | The paper and its breadcrumbs, a range of blocks (with the child papers read in one batch), the children, Markdown |
| `POST /papers/{id}/ops`                                                                                                                             | A batch (`set_html` replaces an HTML paper's document; an `insert` of a `paper` block takes `paper_kind` and `html`). This and `POST /papers` accept JSON up to 32 MiB (a 5 MiB document escaped in JSON; Cloud Run's request limit), other requests 4 MiB |
| `GET /papers/{database}/items?after&limit&filter&sort&archived`                                                                                    | A page of a database's items with their values and `papers` (a `PaperRef` for each relation target the reader may see). `filter` is a JSON array of conditions (`property`, `op`, `elements` / `users` / `papers` / `number` / `date` / `from` / `to` / `text`, and `tz`, an IANA name for date conditions, UTC when left out), `sort` is `{property ID|title|created|updated}:{asc|desc}` (a created_at or updated_at column sorts as `created` or `updated`); the cursor is tied to the query. Values of created/updated columns are not in `values`: the UI and agents read them from the item record. Each batch read of items reads their relation targets in one more batch read |
| `GET /papers/{id}/html?at`, `GET /papers/{id}/html/{attachment}`                                                                                    | An HTML paper's document as JSON (`block_id`, `rev`, `attachment_id`, `size`, `html`; current state or `at` a version), and one document raw, sandboxed by `Content-Security-Policy`, revalidated on every use (`private, no-cache`, ETag of the document and the workspace's sandbox setting, so a changed setting is fetched again) (the UI loads it into the frame) |
| `GET /papers/{id}/comments`                                                                                                                         | Every comment of the paper (`pkg/usecase/comment.go`): one query on the paper's comments and one `GetBlocks` for their blocks, plus a second `GetBlocks` for the tables of commented cells only when a cell has comments (to order cells by row and column), and one `GetVersion` of the latest version only when a comment's block is gone. First comments carry `place` and, for `block_deleted`, `version` when the latest version holds the block. Sorted by block order (cells by their table's position), then creation time; `block_deleted` last |
| `GET|POST /versions`, `GET /versions/{n|latest}`, `POST /versions/{n}/restore`, `GET /diff?from&to`, `GET /status`                                  | Versions (a version also says what restoring does with each child)                                                 |
| `POST /move`, `PUT /visibility`, `POST /archive|unarchive|trash|restore`, `PUT|DELETE /favorite`, `POST /presence`, `POST|GET /attachments`, `GET /live` | Tree (`move` takes `parent`, `after`, `workspace` or `unfiled`; `visibility` takes an optional `parent`), state, favorites (home and private papers are 400), presence, attachments, the feed. Work on a subtree starts a background job and answers |

`POST /papers` takes `kind: "database"` (beside `html`); an insert of a paper block takes `paper_kind: "database"`. A paper's view carries `kind` and, for an item, `database_id`, its `values` and its `database` (ID, title, definitions).

| OAuth (without `/api/v1`)                                                                 | What it is for |
|---|---|
| `GET /.well-known/oauth-protected-resource[/mcp]`, `GET /.well-known/oauth-authorization-server` | Metadata (RFC 9728, RFC 8414) naming `{mcp}`; the authorization endpoint is always `{base}/oauth/authorize` |
| `POST /oauth/register`                                                                    | Dynamic client registration (RFC 7591): `client_name`, `redirect_uris` (1–5, https or http on localhost, no fragment); answers the client ID that carries them |
| `POST /oauth/token`                                                                       | Form `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `code_verifier`, `resource`; errors are `{"error": …}` (RFC 6749) |
| `GET|POST /api/v1/oauth/authorize`                                                        | The consent screen's API (session only): checking a request (the error's message is the OAuth error code) and allowing or denying it (`redirect_to`) |

`PUT /api/v1/me` (`{"time_zone": "Asia/Tokyo"}`) changes the caller's own settings and answers the user; an unknown name is 400 and a read-only token 403. `GET /api/auth/me` answers the user's `time_zone` and also `mcp_base_url`, from which Settings shows `claude mcp add --transport http papers {mcp_base_url}/mcp`. Token lists carry `oauth` (client name, redirect URI) for tokens issued through OAuth.

MCP (`/mcp`, token required; a 401 starts OAuth): `papers_guide` (the workspace's rules and the home's text), `papers_list_workspaces`, `papers_find_users` (people to mention or set as a person value), `papers_search` (limited by path), `papers_read` (`at` for a version, ranges, the outline only; an HTML paper's `html`), `papers_create_paper` (`kind` and `html` for an HTML paper), `papers_write` (`set_html` too, and the comment ops), `papers_list_comments`, `papers_save_version`, `papers_versions`, `papers_diff`. Results carry the workspace's rules too, and a write says that it is not in a version yet. `papers_create_paper`, `papers_write` and `papers_save_version` return `url`, where people open what the agent created or changed: `--base-url` followed by the UI's route (`/ws/{ws}/p/{id}`, `/v/{n}` for a version). A write also lists `child_papers` (the papers its inserted or moved paper blocks point to, with `block_id`) and `items` (the items it created), each with its `url`. `papers_read` returns the `url` of what it read the same way. Other results carry no URLs. `papers_guide` also answers the user's `time_zone` and the instructions ask agents to write times with an offset; `papers_read` of an item and of a database's items gives relation values as `{id, title}` and the created/updated columns as text.

## Firestore

    users/{userID}                      favorites/{ws}_{paper}, recents/{ws}
    emails/{base64url(email)} identities/{provider}/subjects/{sub}
    sessions/{id}  (TTL ExpiresAt)      tokens/{id}
    workspaces/{ws}                     HomePaperID (the workspace itself is configuration)
    workspaces/{ws}/papers/{paper}
      …/blocks/{block}                  current state
      …/versions/{0000000003}           versions
      …/snapshots/{block}_{rev}         contents the versions point to
      …/events/{auto}  (TTL ExpireAt)   change feed
      …/comments/{comment}              comments
      …/attachments/{id}
      …/properties/{property}           an item's property values (Value, DatabaseID, PropertyID)
    workspaces/{ws}/forwards/{paper}    forwards of moves across workspaces
    workspaces/{ws}/jobs/{job}  (TTL ExpireAt)  background jobs
      …/items/{paper}  (TTL ExpireAt)   progress per paper
    workspaces/{ws}/search/{paper}_{block|title}

Enterprise creates no index by itself and runs a query without one as a full scan. Every query is listed in `firestore.RequiredIndexes`, and `papers firestore migrate` creates the missing indexes and TTL policies. The main ones: on papers, `ParentID` (children), the eight indexes of the papers list (`ParentID`, `ParentID + CreatedBy.UserID`, `CreatedBy.UserID` and none, each followed by `UpdatedAt desc` or `CreatedAt desc`), `CreatedBy.UserID + DeletedAt` and `DeletedAt` (trash); on blocks, `ParentID + Order` (range reads, insert positions) and `Type + Order` (order of children); `Number` on versions; `Event.At` on events; `SHA256` on attachments; `BlockID` on comments (the first comments of deleted blocks); `State + LeaseUntil` on jobs (expired leases); `Expanded + Depth` and `Stage + Depth` on items; the full-text index on search; and for databases, `DatabaseID + Title` (ascending and descending), `DatabaseID + UpdatedAt` and `DatabaseID + CreatedAt`, each ascending and descending, on papers (items by title, update and creation), `DatabaseID` in the four unfiled papers-list indexes (items are not unfiled) and two collection group indexes on `properties`, `DatabaseID + PropertyID + Value` ascending and descending (sorting by a property). `IndexSpec.Group` marks an index of collection group scope.

The contract tests (`pkg/repository/*_test.go`) hold the memory and Firestore implementations to the same expectations. The Firestore side runs on the emulator or a real database (`TEST_FIRESTORE_PROJECT_ID`). Use-case tests count reads, for example that listing child papers takes one batch read.

## Search

A search entry is written per block (plain text without markup; for `html` and `svg`, the text nodes followed by the `props.fields` values; for `html_page`, its content, the document's text nodes) and per title, in the same transaction as the block. Search uses the Search stage of Firestore Enterprise on the workspace's collection, reads the papers of the hits in one batch, and drops what the caller may not see, what is in the trash, what a move is working on, and (unless asked) what is archived. Four times the limit is requested to make up for what is dropped. "Under this paper" walks up from the hits one level at a time with batch reads.

## Attachments

Uploads are images only (PNG, JPEG, GIF, WebP; up to 20 MiB). An attachment belongs to one paper and never changes. Storage is `--attachment-backend`: `gcs` (the Cloud Storage JSON API), `dir` (a local directory) or `memory`. The key is `workspaces/{ws}/papers/{p}/attachments/{id}`. Attaching the same bytes to the same paper returns the existing attachment. An image block can point only to attachments of its own paper. Attachments are served through the server, which checks the reader's access (no signed URLs).

The documents of HTML papers ([model D20](model.md#d20-html-papers-decided-2026-11-23)) are `text/html` attachments of the paper (up to 5 MiB), created only by writing the paper: the use case stores the bytes before the transaction and writes the attachment's metadata (`Tx.PutAttachment`), the `html_page` block and the rest of the request in one transaction, so a failed request leaves only bytes no metadata refers to. The same bytes reuse the attachment found by `SHA256` (images reuse only images, documents only documents). An HTML paper takes no image uploads, and the image route (`GET …/attachments/{id}`) serves images only. `GET …/html/{attachment}` streams a document with `Content-Security-Policy: sandbox allow-scripts; frame-ancestors 'self'`, plus `default-src 'none'` and the rest of `model.SandboxCSP` when the workspace's `[sandbox] external_resources` is false. The UI fetches the document and gives it to a sandboxed iframe as `srcdoc`, putting the same policy first in the document for such a workspace (as it does for `html` and `svg` blocks).

## HTML connected to databases

[Model D24](model.md#d24-html-reads-and-writes-the-databases-it-is-connected-to-decided-2026-11-27). The links are `props.databases` of the `html_page` or `html` block. `usecase/html_database.go` (`checkDatabaseLinks`) checks them on every write that changes them: the shape (`model.ValidateDatabaseLinks`), then one `GetPapers` that is not part of the transaction (as the attachment read for images) requiring every id not already linked to be a database of the workspace. `POST /papers` and MCP `papers_create_paper` take `databases`; `set_html` takes `databases` (omitted keeps the list); an `insert` or `update` of an `html` block takes them in `props`. The move job maps the ids of databases that move with the subtree (`mapProps` in `job_move.go`) and drops the others.

The UI (`frontend/src/components/frameDatabase.ts`) puts `DB_SCRIPT` first in the frame's document (after the sandbox policy, when there is one). The script defines a frozen `papers.db` and sends `{papersDb: "hello"}` with a `MessageChannel` port to the parent. `useFrameDatabase` takes the first hello of each loaded document from the frame's own `contentWindow` and closes the port on the next load; the parent never posts to the frame. `FrameDatabase` checks each call (method and shape, `not_connected`, `read_only`, the `writeItem` op list, 4 running and 100 waiting) and calls the REST API (`apiBackend`) with the viewer's session, so the server applies access as for any request. `subscribe` opens a live connection for the database and forwards its item and value events (with `database_id`) and `resync` after a reconnection. The frame is keyed by its document and links, so a new document is a new frame. A version is shown without the bridge. `DatabaseLine` shows the links under the title or the block.

## Comments in HTML

[Model D25](model.md#d25-comments-on-blocks-decided-2026-11-29). HTML papers' documents and `html` / `svg` blocks are not edited by people, so a comment on their text keeps a `Selector` instead of a span. The UI (`frontend/src/components/frameComment.ts`) puts `COMMENT_SCRIPT` first in the frame's document, beside `DB_SCRIPT`. It sends `{papersComment: "hello"}` with a `MessageChannel` port to the parent and then, over the port, the selection (`exact`, `prefix`, `suffix`, `position` and its rectangle) and clicks on highlighted ranges. The parent sends the open comments' IDs, selectors and the resolved colours of `--comment-bg` and `--comment-bg-on`; the script finds each range in the shown text (text nodes under `body`, outside `script`, `style`, `template` and `noscript`), highlights it with `CSS.highlights`, answers which IDs were found, and looks again 0.5 seconds after a `MutationObserver` sees a change. The same search (`findSelector`) is exported for tests. A version is shown without the script. Comment bodies and writers never enter the frame.

Agents learn the API from MCP: the instructions point to `papers_guide` with `topic: "html_database"`, which returns `controller/http/guide/html_database.md` (embedded).

## Deployment

- Cloud Run behind an external HTTPS load balancer. `--timeout=3600` keeps a WebSocket for up to 60 minutes. At least two instances.
- The configuration files (the `--config` directory and `--global-config`) ship in the image or a mount. They are all validated at startup, and any invalid one stops the server from starting. Changes take effect on restart.
- `papers firestore migrate` creates the indexes and the TTL policies (sessions, events, jobs, items) and waits for the indexes to be ready. It is idempotent: it first classifies every wanted index against the listed ones and writes only what the classification calls for. An existing index counts as the wanted one only when Native queries can use it: the fields must equal the wanted ones with or without the `__name__` the server appends (in the direction of the last field), and the index must be collection scoped, `ANY_API`, `DENSE` (ordered indexes are created with it explicitly; unspecified means the Enterprise default, dense), not unique or multikey, and without search index options; a search field must have the same text index specs, and on a search index the options the server fills in on one created without any (`textLanguage` `und`, `textLanguageOverrideFieldPath` `language`, or empty) count as no options, while other values (another language or override field) do not match and are shown in the output. `AlreadyExists` makes it list again and look for the index; finding none is reported as a failure instead of hidden. Indexes of the managed collection groups that match nothing are reported, and deleted only with `--prune`.
- `papers firestore reset` deletes every document (all root collections, subcollections first) after a typed `yes` or with `--force-dangerous-apply`; indexes and TTL policies stay.
- Background jobs go on on the same instance after the response, so CPU is always allocated (`--no-cpu-throttling`). Without it jobs still finish, because the minimum instances look for expired leases every 15 seconds, but more slowly.
- When `--base-url` is https, cookies are Secure.
- `papers firestore reset --demo` writes the sample papers of `pkg/usecase/sample/` after deleting every document: it loads the workspace configuration, configures the attachment store (memory is refused, since its images would be lost when the command exits) and builds the use cases before it asks for confirmation or deletes anything, then runs `Init` (the homes and the workspace records, so a running server finds the new homes without a restart) and `SeedSamples`. `serve` writes no samples. It is not the in-browser demo (`frontend/src/mock/`, `pnpm build:demo`). `SeedSamples` writes only into each workspace whose home has no blocks and that has no other paper, so a workspace someone wrote in while the reset ran is skipped. Nothing records that a workspace was filled. Before anything is stored, one `ListPapers` of two papers and one range read of the home's first block skip a workspace that is in use; then the home batch counts the home's blocks inside its transaction and stops when there are any, and it writes the home paper once, so two instances starting together conflict on it and only one set is written. Each sample paper then gets one batch (its Markdown and the paper blocks of its children, parents first); HTML papers are created by their parent's batch with their document, and images are stored as attachments of their paper beforehand. A database (its definition is a JSON file of the ops of one batch, as an agent would send them, plus Markdown bodies for some items by their ref) is created by its parent's batch, then gets that batch (properties, elements and items with their values) and one batch per item body. The writer is the system actor, like the home's, so no workspace rule applies, no version is saved, and only archiving removes the samples. A failure ends the command with an error after the data is gone; running `reset --demo` again recovers.

## Testing and CI

- **Go**: unit and use-case tests on the memory repository (`go test -race ./...`), and the repository contract tests on the Firestore emulator.
- **Frontend**: ESLint, Vitest unit tests, and the type-checked build of the app and the demo.
- **End to end**: Playwright tests in `frontend/e2e/` drive the built server (memory storage, sign-in off, the example workspaces) in Chromium, one test per basic use case: workspaces and navigation, editing and formatting, block types, tables, images, child papers, moves within and across workspaces, trash and restore, archive, private papers, favorites, search, versions, live updates, conflicts, API tokens and agents, Markdown export and printing. A second server runs beside it in anonymous mode. The sample papers need a Firestore database, so they are tested in Go (`pkg/usecase/sample_test.go`, and `pkg/cli/firestore_test.go` on the emulator) instead. `task test:e2e` runs them locally.
- **CI** runs one workflow per concern on every pull request, so each shows as its own check:

| Workflow | Jobs |
|---|---|
| `go-test.yml` | `go test -race ./...` on the memory backend; repository contract tests and the reset tests on the Firestore emulator |
| `ui-test.yml` | Vitest |
| `e2e.yml` | Playwright against the built server |
| `lint.yml` | golangci-lint (`.golangci.yml`), go vet, go mod tidy, ESLint, TypeScript (app and e2e) |
| `security.yml` | govulncheck, gosec, Trivy (dependencies and secrets), pnpm audit; also weekly, since advisories appear without code changes |
| `build.yml` | UI (app and demo) and the server binary |
| `docker.yml` | The Docker image: built without pushing on pull requests; built and pushed to `ghcr.io/m-mizutani/papers` (tagged with the commit SHA and `latest`) on `main` |

## Scale

The earlier estimate (300 concurrent connections, 30 open papers, 60 people editing) still holds. A write is about three documents per edit (block, search entry, event), a dozen or so per second, well below the guide of one write per second per document. The paper document is written at most once a minute.

Two things need care. A gRPC connection carries at most 100 streams and `Watch` opens two per connection, so beyond 50 connections per instance the listeners must be shared per paper within the instance or the connection pool grown ([open questions](#open-questions-and-next-tasks)). Saving a version writes the snapshots of the changed blocks and one version document; the version document holds (ID, Rev, parent, position) for every block, about 400 KB for 5,000 blocks, within the 1 MiB limit.

## Open questions and next tasks

- **Check the Firestore implementation on a real Enterprise database.** CI runs the contract tests on the emulator, which does not support the Search stage; confirm search and the indexes with Query Explain on a real database.
- **Sharing listeners**, needed beyond 50 connections per instance (above).
- **Papers added under a tree after a trash job collected it.** A paper someone else creates under the tree after the collect step is left out of the trash (it can no longer be reached through the tree but shows in search). Decide how to handle it.
- **Overlapping jobs on one tree.** A move stops other writes with `JobID`; trash and archive jobs do not stop each other (they only set marks, so the result is not broken). Should they?
- **A move that keeps failing after attaching.** If retiring fails 20 times, the originals stay read-only. Today the job fails and is logged.
- **Inviting people to private papers** (left for later in the model).
- **Signed URLs for attachments.** Documents of HTML papers (and images) are streamed through the server. Serving them by signed Cloud Storage URLs would keep large documents off Cloud Run. It needs all of: deciding it for every attachment at once, the signing permission (`iam.serviceAccounts.signBlob`) together with a CORS rule on the bucket (the UI fetches the document), signing with `response-content-disposition=attachment` so that opening the URL never runs a document on the storage origin, and keeping the server route for "Open HTML in a new tab".
- **Unreferenced documents of HTML papers** (replaced, or left by a failed request) are kept until the paper is purged, like images. Collect them if storage grows.
- **Exporting and printing a large subtree** is still synchronous (the UI reads the papers one after another); make it a background job if needed.
