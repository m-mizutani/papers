package usecase

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/m-mizutani/goerr/v2"

	"github.com/m-mizutani/papers/pkg/domain/markup"
	"github.com/m-mizutani/papers/pkg/domain/model"
)

// Comment ops (model.md D25). They carry no base revision: the last write
// wins.
const (
	OpInsertComment  OpKind = "insert_comment"
	OpUpdateComment  OpKind = "update_comment"
	OpDeleteComment  OpKind = "delete_comment"
	OpResolveComment OpKind = "resolve_comment"
)

func (k OpKind) commentOp() bool {
	switch k {
	case OpInsertComment, OpUpdateComment, OpDeleteComment, OpResolveComment:
		return true
	}
	return false
}

// CommentPlace is where a first comment stands, worked out on every read.
type CommentPlace string

const (
	// PlaceRange: the block's text holds the comment's span.
	PlaceRange CommentPlace = "range"
	// PlaceRemoved: the comment named a range whose text is gone.
	PlaceRemoved CommentPlace = "removed"
	// PlaceHTML: the range is a Selector; the frame decides whether it is
	// found.
	PlaceHTML CommentPlace = "html"
	// PlaceBlock: the comment is on the whole block.
	PlaceBlock CommentPlace = "block"
	// PlaceBlockDeleted: the block is gone.
	PlaceBlockDeleted CommentPlace = "block_deleted"
)

// DeletedBlockComments counts the first comments a deleted block left
// behind.
type DeletedBlockComments struct {
	BlockID model.BlockID `json:"block_id"`
	Count   int           `json:"count"`
}

// CommentView is a comment as lists return it: the stored comment and, for
// a first comment, its place and the latest version that holds its deleted
// block.
type CommentView struct {
	*model.Comment
	Place   CommentPlace `json:"place,omitempty"`
	Version int          `json:"version,omitempty"`
}

// placeOf works out a first comment's place from its block (nil when the
// block is gone).
func placeOf(c *model.Comment, b *model.Block) CommentPlace {
	switch {
	case b == nil:
		return PlaceBlockDeleted
	case c.Selector != nil:
		return PlaceHTML
	case c.Quote == "":
		return PlaceBlock
	case b.Type.UsesMarkup() && hasCommentSpan(b.Content, c.ID):
		return PlaceRange
	}
	return PlaceRemoved
}

func hasCommentSpan(content string, id model.CommentID) bool {
	for _, r := range markup.Comments(content) {
		if r.ID == string(id) {
			return true
		}
	}
	return false
}

// ListComments returns every comment of a paper the caller may read: each
// first comment followed by its replies, first comments in the order of
// their blocks (cells at their table's place) and then by creation time,
// those of deleted blocks last. It reads the comments with one query and
// their blocks with one batch read; only when a block is gone does it read
// the latest version, once.
func (u *UseCases) ListComments(ctx context.Context, p *model.Principal, ws model.WorkspaceID, id model.PaperID) ([]*CommentView, error) {
	_, paper, err := u.paperFor(ctx, p, ws, id)
	if err != nil {
		return nil, err
	}
	all, err := u.repo.ListComments(ctx, ws, paper.ID)
	if err != nil {
		return nil, goerr.Wrap(err, "failed to list comments", goerr.V("paper_id", paper.ID))
	}
	if len(all) == 0 {
		return []*CommentView{}, nil
	}
	var firsts []*model.Comment
	replies := map[model.CommentID][]*model.Comment{}
	var blockIDs []model.BlockID
	seen := map[model.BlockID]bool{}
	for _, c := range all {
		if c.IsReply() {
			replies[c.ReplyTo] = append(replies[c.ReplyTo], c)
			continue
		}
		firsts = append(firsts, c)
		if !seen[c.BlockID] {
			seen[c.BlockID] = true
			blockIDs = append(blockIDs, c.BlockID)
		}
	}
	blocks, err := u.repo.GetBlocks(ctx, ws, paper.ID, blockIDs)
	if err != nil {
		return nil, goerr.Wrap(err, "failed to get blocks of comments", goerr.V("paper_id", paper.ID))
	}
	byID := map[model.BlockID]*model.Block{}
	var tables []model.BlockID
	for _, b := range blocks {
		byID[b.ID] = b
	}
	for _, b := range blocks {
		if b.ParentID != "" && byID[b.ParentID] == nil && !slices.Contains(tables, b.ParentID) {
			tables = append(tables, b.ParentID)
		}
	}
	if len(tables) > 0 {
		// cells sort at their table's place, so their tables are read too
		got, err := u.repo.GetBlocks(ctx, ws, paper.ID, tables)
		if err != nil {
			return nil, goerr.Wrap(err, "failed to get tables of commented cells", goerr.V("paper_id", paper.ID))
		}
		for _, b := range got {
			byID[b.ID] = b
		}
	}
	type sorted struct {
		view  *CommentView
		block *model.Block
	}
	var items []sorted
	var gone []*CommentView
	for _, c := range firsts {
		b := byID[c.BlockID]
		v := &CommentView{Comment: c, Place: placeOf(c, b)}
		if b == nil {
			gone = append(gone, v)
			continue
		}
		items = append(items, sorted{v, b})
	}
	position := func(b *model.Block) (string, string, string) {
		if b.ParentID == "" {
			return b.Order, "", ""
		}
		t := byID[b.ParentID]
		if t == nil {
			return "", "", ""
		}
		// The order key and the ID are kept apart by a byte below every
		// character of an order key, so a shorter key sorts first.
		row, col := "", ""
		for _, l := range t.Props.Rows {
			if l.ID == b.Props.RowID {
				row = l.Order + "\x00" + string(l.ID)
			}
		}
		for _, l := range t.Props.Cols {
			if l.ID == b.Props.ColID {
				col = l.Order + "\x00" + string(l.ID)
			}
		}
		return t.Order, row, col
	}
	slices.SortStableFunc(items, func(x, y sorted) int {
		xo, xr, xc := position(x.block)
		yo, yr, yc := position(y.block)
		return cmp.Or(strings.Compare(xo, yo), strings.Compare(xr, yr), strings.Compare(xc, yc),
			x.view.CreatedAt.Compare(y.view.CreatedAt), strings.Compare(string(x.view.ID), string(y.view.ID)))
	})
	slices.SortStableFunc(gone, func(x, y *CommentView) int {
		return cmp.Or(x.CreatedAt.Compare(y.CreatedAt), strings.Compare(string(x.ID), string(y.ID)))
	})
	if len(gone) > 0 && paper.VersionNumber > 0 {
		v, err := u.repo.GetVersion(ctx, ws, paper.ID, paper.VersionNumber)
		if err != nil {
			return nil, goerr.Wrap(err, "failed to get the latest version", goerr.V("paper_id", paper.ID))
		}
		in := map[model.BlockID]bool{}
		for _, b := range v.Blocks {
			in[b.BlockID] = true
		}
		for _, g := range gone {
			if in[g.BlockID] {
				g.Version = v.Number
			}
		}
	}
	out := make([]*CommentView, 0, len(all))
	add := func(v *CommentView) {
		out = append(out, v)
		rs := replies[v.ID]
		slices.SortStableFunc(rs, func(x, y *model.Comment) int {
			return cmp.Or(x.CreatedAt.Compare(y.CreatedAt), strings.Compare(string(x.ID), string(y.ID)))
		})
		for _, r := range rs {
			out = append(out, &CommentView{Comment: r})
		}
	}
	for _, it := range items {
		add(it.view)
	}
	for _, g := range gone {
		add(g)
	}
	return out, nil
}

// --- applying comment ops

// commentState is what a batch knows about comments: those it read or
// wrote, in the order it changed them.
type commentState struct {
	// refs are the IDs issued up front for insert_comment refs, so that
	// text written before the insert can name them.
	refs map[string]model.CommentID
	// known holds every comment the batch read or wrote (nil: deleted in
	// this batch); loaded marks IDs read from storage, found or not.
	known  map[model.CommentID]*model.Comment
	loaded map[model.CommentID]bool
	// created marks comments made in this batch.
	created map[model.CommentID]bool
	// changed lists the comments to write and report, in order.
	changed []model.CommentID
	deleted []model.CommentID
	// stored is the paper's comments as listed once per batch, for the
	// replies of the first comments it deletes (nil: not listed yet).
	stored []*model.Comment
}

func newCommentState() *commentState {
	return &commentState{
		refs: map[string]model.CommentID{}, known: map[model.CommentID]*model.Comment{},
		loaded: map[model.CommentID]bool{}, created: map[model.CommentID]bool{},
	}
}

// prepareComments issues the IDs of the batch's insert_comment refs and
// reads every comment the ops name in one batch read.
func (a *applier) prepareComments(ops []Op) error {
	cs := a.comments
	var ids []model.CommentID
	for _, op := range ops {
		if !op.Kind.commentOp() {
			if op.CommentID != "" || op.ReplyTo != "" || op.Body != nil || op.Selector != nil || op.Resolved != nil {
				return goerr.Wrap(model.ErrInvalidArgument, "comment_id, reply_to, body, selector and resolved are only for comment ops", goerr.V("op", op.Kind))
			}
			continue
		}
		if op.Kind == OpInsertComment {
			if op.Ref != "" {
				id := model.NewCommentID()
				if err := a.addRef(op.Ref, string(id)); err != nil {
					return err
				}
				cs.refs[op.Ref] = id
			}
			if op.ReplyTo != "" && !strings.HasPrefix(op.ReplyTo, RefPrefix) {
				ids = append(ids, model.CommentID(op.ReplyTo))
			}
		} else if op.CommentID != "" {
			ids = append(ids, op.CommentID)
		}
	}
	return a.loadComments(ids)
}

// loadComments reads the comments of ids the batch has not read yet, in one
// batch read.
func (a *applier) loadComments(ids []model.CommentID) error {
	cs := a.comments
	var missing []model.CommentID
	for _, id := range ids {
		if _, ok := cs.known[id]; ok || cs.loaded[id] || !model.ValidID(string(id)) || slices.Contains(missing, id) {
			continue
		}
		missing = append(missing, id)
	}
	if len(missing) == 0 {
		return nil
	}
	got, err := a.tx.GetComments(a.paper.ID, missing)
	if err != nil {
		return goerr.Wrap(err, "failed to get comments")
	}
	for _, id := range missing {
		cs.loaded[id] = true
	}
	for _, c := range got {
		cs.known[c.ID] = c
	}
	return nil
}

// comment returns a comment of this paper as the batch sees it, or nil.
func (a *applier) comment(id model.CommentID) *model.Comment {
	return a.comments.known[id]
}

// putComment stages a comment and records it for the answer and the feed.
func (a *applier) putComment(c *model.Comment) error {
	if err := a.tx.PutComment(c); err != nil {
		return goerr.Wrap(err, "failed to put comment", goerr.V("comment_id", c.ID))
	}
	cs := a.comments
	cs.known[c.ID] = c
	if !slices.Contains(cs.changed, c.ID) {
		cs.changed = append(cs.changed, c.ID)
	}
	return nil
}

func (a *applier) dropComment(id model.CommentID) error {
	if err := a.tx.DeleteComment(a.paper.ID, id); err != nil {
		return goerr.Wrap(err, "failed to delete comment", goerr.V("comment_id", id))
	}
	cs := a.comments
	cs.known[id] = nil
	cs.changed = slices.DeleteFunc(cs.changed, func(x model.CommentID) bool { return x == id })
	if !cs.created[id] {
		cs.deleted = append(cs.deleted, id)
	}
	return nil
}

func commentBody(op Op) (string, error) {
	if op.Body == nil {
		return "", goerr.Wrap(model.ErrInvalidArgument, "body is required", goerr.V("op", op.Kind))
	}
	body, err := markup.Normalize(*op.Body)
	if err != nil {
		return "", goerr.Wrap(model.ErrInvalidArgument, "invalid inline markup in body", goerr.V("cause", err.Error()))
	}
	if err := model.ValidateCommentBody(body); err != nil {
		return "", err
	}
	return body, nil
}

// mine reports whether the batch's writer wrote c: the same user, in
// person or through their AI.
func (a *applier) mine(c *model.Comment) bool {
	return c.CreatedBy.Kind == a.actor.Kind && a.actor.Kind == model.ActorSystem || c.CreatedBy.UserID != "" && c.CreatedBy.UserID == a.actor.UserID
}

func (a *applier) commentRef(ref string) (model.CommentID, error) {
	if name, ok := strings.CutPrefix(ref, RefPrefix); ok {
		id, ok := a.comments.refs[name]
		if !ok {
			return "", goerr.Wrap(model.ErrInvalidArgument, "unknown comment ref", goerr.V("ref", name))
		}
		return id, nil
	}
	return model.CommentID(ref), nil
}

func (a *applier) insertComment(op Op) error {
	body, err := commentBody(op)
	if err != nil {
		return err
	}
	if (op.BlockID == "") == (op.ReplyTo == "") {
		return goerr.Wrap(model.ErrInvalidArgument, "insert_comment takes either block_id (a first comment) or reply_to (a reply)")
	}
	id := model.NewCommentID()
	if op.Ref != "" {
		id = a.comments.refs[op.Ref]
	}
	c := &model.Comment{
		ID: id, WorkspaceID: a.paper.WorkspaceID, PaperID: a.paper.ID, Body: body,
		CreatedBy: a.actor, CreatedAt: a.now, UpdatedAt: a.now,
	}
	if op.ReplyTo != "" {
		if op.Selector != nil {
			return goerr.Wrap(model.ErrInvalidArgument, "a reply has no selector")
		}
		to, err := a.commentRef(op.ReplyTo)
		if err != nil {
			return err
		}
		first := a.comment(to)
		if first == nil {
			return goerr.Wrap(model.ErrNotFound, "comment not found", goerr.V("comment_id", to))
		}
		if first.IsReply() {
			return goerr.Wrap(model.ErrInvalidArgument, "replies answer a first comment, not a reply", goerr.V("reply_to", to))
		}
		c.ReplyTo = first.ID
	} else {
		target, err := a.resolve(string(op.BlockID))
		if err != nil {
			return err
		}
		if !model.ValidID(target) {
			return goerr.Wrap(model.ErrNotFound, "block not found", goerr.V("block_id", target))
		}
		b, err := a.tx.GetBlock(a.paper.ID, model.BlockID(target))
		if err != nil {
			return goerr.Wrap(err, "failed to get block", goerr.V("block_id", target))
		}
		if !model.CommentableBlock(b.Type) {
			return goerr.Wrap(model.ErrInvalidArgument, "this block takes no comments: comment on a table's cells, or inside a child paper", goerr.V("type", b.Type))
		}
		c.BlockID = b.ID
		if op.Selector != nil {
			if !model.CommentSelectable(b.Type) {
				return goerr.Wrap(model.ErrInvalidArgument, "selector is only for html_page, html and svg blocks; mark a range in other blocks with [text]{comment=ID} in their content", goerr.V("type", b.Type))
			}
			sel := *op.Selector
			if err := sel.Validate(); err != nil {
				return err
			}
			c.Selector, c.Quote = &sel, sel.Exact
		}
	}
	a.comments.created[c.ID] = true
	return a.putComment(c)
}

// existingComment loads the comment an op changes.
func (a *applier) existingComment(op Op) (*model.Comment, error) {
	if op.CommentID == "" {
		return nil, goerr.Wrap(model.ErrInvalidArgument, "comment_id is required", goerr.V("op", op.Kind))
	}
	id, err := a.commentRef(string(op.CommentID))
	if err != nil {
		return nil, err
	}
	c := a.comment(id)
	if c == nil {
		return nil, goerr.Wrap(model.ErrNotFound, "comment not found", goerr.V("comment_id", id))
	}
	cp := *c
	return &cp, nil
}

func (a *applier) updateComment(op Op) error {
	c, err := a.existingComment(op)
	if err != nil {
		return err
	}
	if !a.mine(c) {
		return goerr.Wrap(model.ErrPermissionDenied, "only the writer of a comment changes it", goerr.V("comment_id", c.ID))
	}
	body, err := commentBody(op)
	if err != nil {
		return err
	}
	if body == c.Body {
		return nil
	}
	c.Body, c.UpdatedAt = body, a.now
	return a.putComment(c)
}

func (a *applier) deleteComment(op Op) error {
	if op.CommentID == "" {
		return goerr.Wrap(model.ErrInvalidArgument, "comment_id is required", goerr.V("op", op.Kind))
	}
	id, err := a.commentRef(string(op.CommentID))
	if err != nil {
		return err
	}
	c := a.comment(id)
	if c == nil {
		return nil // already deleted
	}
	if !a.mine(c) {
		return goerr.Wrap(model.ErrPermissionDenied, "only the writer of a comment deletes it", goerr.V("comment_id", c.ID))
	}
	if !c.IsReply() {
		// Replies go with their first comment. They are found outside the
		// transaction, like other reads of the batch that are not about
		// revisions; a reply written at the same moment is left without
		// its first comment and lists leave it out.
		if a.comments.stored == nil {
			stored, err := a.u.repo.ListComments(a.ctx, a.paper.WorkspaceID, a.paper.ID)
			if err != nil {
				return goerr.Wrap(err, "failed to list replies", goerr.V("comment_id", c.ID))
			}
			a.comments.stored = append([]*model.Comment{}, stored...)
		}
		var replies []model.CommentID
		for _, r := range a.comments.stored {
			if r.ReplyTo == c.ID {
				replies = append(replies, r.ID)
			}
		}
		for rid, r := range a.comments.known {
			if r != nil && r.ReplyTo == c.ID && !slices.Contains(replies, rid) {
				replies = append(replies, rid)
			}
		}
		slices.Sort(replies)
		for _, rid := range replies {
			if known, ok := a.comments.known[rid]; ok && known == nil {
				continue
			}
			if err := a.dropComment(rid); err != nil {
				return err
			}
		}
	}
	return a.dropComment(c.ID)
}

func (a *applier) resolveComment(op Op) error {
	c, err := a.existingComment(op)
	if err != nil {
		return err
	}
	if op.Resolved == nil {
		return goerr.Wrap(model.ErrInvalidArgument, "resolve_comment requires resolved (true or false)")
	}
	if c.IsReply() {
		return goerr.Wrap(model.ErrInvalidArgument, "only a first comment is resolved", goerr.V("comment_id", c.ID))
	}
	if *op.Resolved == c.Resolved() {
		return nil
	}
	if *op.Resolved {
		by := a.actor
		c.ResolvedAt, c.ResolvedBy = a.now, &by
	} else {
		c.ResolvedAt, c.ResolvedBy = model.Comment{}.ResolvedAt, nil
	}
	c.UpdatedAt = a.now
	return a.putComment(c)
}

// mapCommentRefs replaces comment=ref:X in markup with the ID issued for X
// (or drops the span when the batch has no such ref).
func (a *applier) mapCommentRefs(content string) string {
	if !strings.Contains(content, "comment="+RefPrefix) {
		return content
	}
	return markup.MapComments(content, func(old string) string {
		name, ok := strings.CutPrefix(old, RefPrefix)
		if !ok {
			return old
		}
		return string(a.comments.refs[name])
	})
}

// finishComments runs after the ops (model.md D25): it removes spans that
// name no first comment of this paper, sets the Quote of comments made in
// the batch, moves comments to the block that now holds their span, writes
// BlockText on the first comments of deleted blocks and clears it on those
// of blocks a restore brought back.
func (a *applier) finishComments() error {
	cs := a.comments
	// blocks whose contents this batch wrote, and the spans they hold
	type written struct {
		b      *model.Block
		ranges []markup.CommentRange
	}
	var writes []*written
	var spanIDs []model.CommentID
	var deleted, revived []model.BlockID
	for _, id := range a.order {
		b := a.touched[id]
		orig := a.orig[id]
		if b == nil {
			if orig != nil {
				deleted = append(deleted, id)
			}
			continue
		}
		if orig == nil && !a.created[id] {
			revived = append(revived, id)
		}
		if !b.Type.UsesMarkup() || (orig != nil && orig.Rev == b.Rev) {
			continue
		}
		w := &written{b: b, ranges: markup.Comments(b.Content)}
		if len(w.ranges) == 0 {
			continue
		}
		for _, r := range w.ranges {
			spanIDs = append(spanIDs, model.CommentID(r.ID))
		}
		writes = append(writes, w)
	}
	if err := a.loadComments(spanIDs); err != nil {
		return err
	}

	// spans naming nothing this paper's first comments are removed
	valid := func(id model.CommentID) bool {
		c := cs.known[id]
		return c != nil && !c.IsReply() && c.Selector == nil
	}
	for _, w := range writes {
		content := markup.MapComments(w.b.Content, func(old string) string {
			if valid(model.CommentID(old)) {
				return old
			}
			return ""
		})
		if content != w.b.Content {
			nb := w.b.Clone()
			nb.Content = content
			if err := a.put(nb); err != nil {
				return err
			}
			w.b = nb
			w.ranges = markup.Comments(content)
		}
	}

	// Quote of new comments, and comments whose span moved to another block
	holds := map[model.BlockID]map[model.CommentID]bool{}
	for _, w := range writes {
		m := map[model.CommentID]bool{}
		for _, r := range w.ranges {
			m[model.CommentID(r.ID)] = true
		}
		holds[w.b.ID] = m
	}
	var unread []model.BlockID
	for _, w := range writes {
		for _, r := range w.ranges {
			c := cs.known[model.CommentID(r.ID)]
			if c == nil || c.BlockID == w.b.ID {
				continue
			}
			if _, ok := holds[c.BlockID]; ok {
				continue
			}
			if tb, ok := a.touched[c.BlockID]; ok && (tb == nil || !tb.Type.UsesMarkup()) {
				continue
			}
			if !slices.Contains(unread, c.BlockID) {
				unread = append(unread, c.BlockID)
			}
		}
	}
	if len(unread) > 0 {
		got, err := a.tx.GetBlocks(a.paper.ID, unread)
		if err != nil {
			return goerr.Wrap(err, "failed to get blocks of moved comments")
		}
		for _, b := range got {
			m := map[model.CommentID]bool{}
			if b.Type.UsesMarkup() {
				for _, r := range markup.Comments(b.Content) {
					m[model.CommentID(r.ID)] = true
				}
			}
			holds[b.ID] = m
		}
	}
	for _, w := range writes {
		for _, r := range w.ranges {
			id := model.CommentID(r.ID)
			c := cs.known[id]
			if c == nil {
				continue
			}
			nc := *c
			if cs.created[id] && nc.Quote == "" && nc.BlockID == w.b.ID {
				nc.Quote = model.TruncateUTF8(r.Text, model.MaxCommentQuote)
			}
			if nc.BlockID != w.b.ID && !holds[nc.BlockID][id] {
				// the span left its block (split, join, undo): follow it
				nc.BlockID, nc.BlockText = w.b.ID, ""
				if cs.created[id] && nc.Quote == "" {
					nc.Quote = model.TruncateUTF8(r.Text, model.MaxCommentQuote)
				}
			}
			if nc != *c {
				if err := a.putComment(&nc); err != nil {
					return err
				}
			}
		}
	}

	// first comments left on deleted blocks, and those of blocks a restore
	// brought back
	if len(deleted)+len(revived) == 0 {
		return nil
	}
	left, err := a.tx.ListCommentsOfBlocks(a.paper.ID, append(slices.Clone(deleted), revived...))
	if err != nil {
		return goerr.Wrap(err, "failed to list comments of deleted blocks")
	}
	counts := map[model.BlockID]int{}
	for _, c := range left {
		if known, ok := cs.known[c.ID]; ok {
			if known == nil || known.BlockID != c.BlockID {
				continue
			}
			c = known
		}
		nc := *c
		if slices.Contains(revived, c.BlockID) {
			nc.BlockText = ""
		} else {
			counts[c.BlockID]++
			nc.BlockText = model.TruncateUTF8(model.SearchText(a.orig[c.BlockID]), model.MaxCommentBlockText)
		}
		if nc != *c {
			if err := a.putComment(&nc); err != nil {
				return err
			}
		}
	}
	for _, id := range deleted {
		if n := counts[id]; n > 0 {
			a.result.CommentsOnDeletedBlocks = append(a.result.CommentsOnDeletedBlocks, DeletedBlockComments{BlockID: id, Count: n})
		}
	}
	return nil
}

// commentEvents adds the comments the batch changed to the answer and the
// feed.
func (a *applier) commentEvents(ev func(e *model.Event) error) error {
	cs := a.comments
	for _, id := range cs.changed {
		c := cs.known[id]
		if c == nil {
			continue
		}
		a.result.Comments = append(a.result.Comments, c)
		if err := ev(&model.Event{Type: model.EventCommentPut, Comment: c}); err != nil {
			return err
		}
	}
	for _, id := range cs.deleted {
		a.result.DeletedComments = append(a.result.DeletedComments, id)
		if err := ev(&model.Event{Type: model.EventCommentDeleted, CommentID: id}); err != nil {
			return err
		}
	}
	return nil
}
