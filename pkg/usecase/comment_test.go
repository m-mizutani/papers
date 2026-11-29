package usecase_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/markup"
	"github.com/m-mizutani/papers/pkg/domain/model"
	"github.com/m-mizutani/papers/pkg/usecase"
)

func commentOp(block model.BlockID, body string) usecase.Op {
	return usecase.Op{Kind: usecase.OpInsertComment, BlockID: block, Body: ptr(body)}
}

func span(text string, id model.CommentID) string {
	return "[" + text + "]{comment=" + string(id) + "}"
}

func comments(t *testing.T, e *env, p *model.Principal, paper model.PaperID) map[model.CommentID]*usecase.CommentView {
	t.Helper()
	list := gt.R1(e.uc.ListComments(context.Background(), p, wsA, paper)).NoError(t)
	out := map[model.CommentID]*usecase.CommentView{}
	for _, c := range list {
		out[c.ID] = c
	}
	return out
}

// commentedBlock makes a paper with one paragraph and a comment on
// "rollback plan" in it, written as the UI writes it: the update with a ref
// span and insert_comment in one batch.
func commentedBlock(t *testing.T, e *env, p *model.Principal) (*model.Paper, *model.Block, model.CommentID) {
	t.Helper()
	paper := e.child(t, p, wsA, "", "Launch checklist")
	b := e.apply(t, p, wsA, paper.ID, para("Confirm the rollback plan with the on-call team.")).Blocks[0]
	res := e.apply(t, p, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr("Confirm the [**rollback plan**]{comment=ref:c1} with the on-call team.")},
		usecase.Op{Kind: usecase.OpInsertComment, Ref: "c1", BlockID: b.ID, Body: ptr("Who owns this?")},
	)
	id := model.CommentID(res.Refs["c1"])
	for _, nb := range res.Blocks {
		if nb.ID == b.ID {
			b = nb
		}
	}
	return paper, b, id
}

func TestCommentOnRange(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	paper, b, id := commentedBlock(t, e, alice)

	// T4: the ref becomes the issued ID, the quote is the span's text
	gt.True(t, model.ValidID(string(id)))
	gt.Equal(t, b.Content, "Confirm the "+span("**rollback plan**", id)+" with the on-call team.")
	gt.Equal(t, b.Rev, int64(2))
	list := comments(t, e, alice, paper.ID)
	gt.Equal(t, list[id].Quote, "rollback plan")
	gt.Equal(t, list[id].BlockID, b.ID)
	gt.Equal(t, list[id].Place, usecase.PlaceRange)
	gt.Equal(t, list[id].CreatedBy.UserID, alice.User.ID)

	// T12: removing the span leaves the comment, now removed
	res := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr("Confirm the owner with the on-call team.")})
	gt.A(t, res.Comments).Length(0)
	list = comments(t, e, alice, paper.ID)
	gt.Equal(t, list[id].Place, usecase.PlaceRemoved)
	gt.Equal(t, list[id].Quote, "rollback plan")
	gt.Equal(t, list[id].BlockID, b.ID)

	// T27: the comment ops wrote comment_put in the same transaction
	evs := gt.R1(e.repo.ListEvents(ctx, wsA, paper.ID, time.Time{})).NoError(t)
	found := false
	for _, ev := range evs {
		if ev.Type == model.EventCommentPut && ev.Comment != nil && ev.Comment.ID == id {
			found = true
		}
	}
	gt.True(t, found)
}

func TestCommentWholeBlockAndKinds(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	paper := e.child(t, alice, wsA, "", "Doc")
	res := e.apply(t, alice, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpInsert, Ref: "code", Type: ptr(model.BlockCode), Content: ptr("x := [a]{comment=1aCommentAAAAAAAAAAAAA}")},
		usecase.Op{Kind: usecase.OpInsert, Ref: "table", Type: ptr(model.BlockTable)},
		usecase.Op{Kind: usecase.OpInsertComment, Ref: "c", BlockID: "ref:code", Body: ptr("Why?")},
	)
	code := res.Refs["code"]
	// T5: code keeps the syntax as code text; the comment is on the whole block
	for _, b := range res.Blocks {
		if string(b.ID) == code {
			gt.Equal(t, b.Content, "x := [a]{comment=1aCommentAAAAAAAAAAAAA}")
		}
	}
	list := comments(t, e, alice, paper.ID)
	gt.Equal(t, list[model.CommentID(res.Refs["c"])].Place, usecase.PlaceBlock)
	gt.Equal(t, list[model.CommentID(res.Refs["c"])].Quote, "")

	// T5: tables and paper blocks take no comments
	_, err := e.uc.Apply(ctx, alice, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{commentOp(model.BlockID(res.Refs["table"]), "x")}})
	gt.True(t, errors.Is(err, model.ErrInvalidArgument))
	home := e.home(t, wsA)
	var paperBlock model.BlockID
	for _, b := range e.blocks(t, alice, wsA, home) {
		if b.Type == model.BlockPaper && b.Props.PaperID == paper.ID {
			paperBlock = b.ID
		}
	}
	_, err = e.uc.Apply(ctx, alice, wsA, home, usecase.BatchInput{Ops: []usecase.Op{commentOp(paperBlock, "x")}})
	gt.True(t, errors.Is(err, model.ErrInvalidArgument))
	// an unknown block is not found
	_, err = e.uc.Apply(ctx, alice, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{commentOp(model.NewBlockID(), "x")}})
	gt.True(t, errors.Is(err, model.ErrNotFound))

	// T5: databases take no comment ops
	db := gt.R1(e.uc.CreatePaper(ctx, alice, wsA, usecase.CreateInput{Title: "Tasks", Kind: model.PaperKindDatabase, Parent: string(home)})).NoError(t)
	_, err = e.uc.Apply(ctx, alice, wsA, db.ID, usecase.BatchInput{Ops: []usecase.Op{commentOp(model.NewBlockID(), "x")}})
	gt.True(t, errors.Is(err, model.ErrInvalidArgument))
}

func TestCommentBody(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	paper := e.child(t, alice, wsA, "", "Doc")
	b := e.apply(t, alice, wsA, paper.ID, para("text")).Blocks[0]

	// T21: mentions and formatting are normalized
	res := e.apply(t, alice, wsA, paper.ID, commentOp(b.ID, "__Who__ owns this? [Bob]{user=1csQdaLtbzOEz6NzfMfH6Z}\nThanks"))
	gt.Equal(t, res.Comments[0].Body, "**Who** owns this? [@Bob]{user=1csQdaLtbzOEz6NzfMfH6Z}\nThanks")

	for _, body := range []string{"  \n ", strings.Repeat("a", model.MaxCommentBody+1)} {
		_, err := e.uc.Apply(ctx, alice, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{commentOp(b.ID, body)}})
		gt.True(t, errors.Is(err, model.ErrInvalidArgument))
	}
	_, err := e.uc.Apply(ctx, alice, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{{Kind: usecase.OpInsertComment, BlockID: b.ID}}})
	gt.True(t, errors.Is(err, model.ErrInvalidArgument))
}

func TestCommentStripsUnknownSpans(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	paper, b, id := commentedBlock(t, e, alice)
	other, ob, otherID := commentedBlock(t, e, alice)
	_ = other
	_ = ob

	// T13: a deleted comment's span, another paper's span and an unknown
	// ID are removed when the block is written
	e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDeleteComment, CommentID: id})
	content := "Confirm the " + span("rollback plan", id) + " " + span("with", otherID) + " " + span("the", model.NewCommentID()) + " on-call team."
	res := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr(content)})
	gt.A(t, res.Blocks).Length(1)
	gt.Equal(t, res.Blocks[0].Content, "Confirm the rollback plan with the on-call team.")
}

func TestCommentFollowsSplitAndJoin(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	paper, b, id := commentedBlock(t, e, alice)

	// T9: a split moves the second half with the span to a new block
	res := e.apply(t, alice, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr("Confirm the")},
		usecase.Op{Kind: usecase.OpInsert, Ref: "n", Type: ptr(model.BlockParagraph), After: ptr(string(b.ID)), Content: ptr(span("**rollback plan**", id) + " with the on-call team.")},
	)
	newID := model.BlockID(res.Refs["n"])
	gt.A(t, res.Comments).Length(1)
	gt.Equal(t, res.Comments[0].BlockID, newID)
	list := comments(t, e, alice, paper.ID)
	gt.Equal(t, list[id].Place, usecase.PlaceRange)
	gt.Equal(t, list[id].Quote, "rollback plan")

	var top, bottom *model.Block
	for _, nb := range res.Blocks {
		switch nb.ID {
		case b.ID:
			top = nb
		case newID:
			bottom = nb
		}
	}

	// T10: a span left in both blocks moves nothing
	res = e.apply(t, alice, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpUpdate, BlockID: top.ID, BaseRev: top.Rev, Content: ptr("Confirm the " + span("rollback", id))},
	)
	gt.A(t, res.Comments).Length(0)
	gt.Equal(t, comments(t, e, alice, paper.ID)[id].BlockID, newID)
	top = res.Blocks[0]

	// T17: joining the bottom block into the top one moves the range
	// comment; the whole-block comment stays on the deleted block
	whole := e.apply(t, alice, wsA, paper.ID, commentOp(bottom.ID, "Which team?")).Comments[0]
	res = e.apply(t, alice, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpUpdate, BlockID: top.ID, BaseRev: top.Rev, Content: ptr("Confirm the " + span("rollback plan", id) + " with the on-call team.")},
		usecase.Op{Kind: usecase.OpDelete, BlockID: bottom.ID, BaseRev: bottom.Rev},
	)
	gt.Equal(t, res.CommentsOnDeletedBlocks, []usecase.DeletedBlockComments{{BlockID: bottom.ID, Count: 1}})
	list = comments(t, e, alice, paper.ID)
	gt.Equal(t, list[id].BlockID, top.ID)
	gt.Equal(t, list[id].Place, usecase.PlaceRange)
	gt.Equal(t, list[whole.ID].Place, usecase.PlaceBlockDeleted)
	gt.Equal(t, list[whole.ID].BlockText, markup.PlainText(bottom.Content))
}

func TestCommentsOnDeletedBlock(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	paper, b, id := commentedBlock(t, e, alice)
	reply := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, ReplyTo: string(id), Body: ptr("I do.")}).Comments[0]

	// T40: the latest version holds the block
	gt.R1(e.uc.SaveVersion(ctx, alice, wsA, paper.ID, "")).NoError(t)

	// T16: deleting the block counts the first comment, keeps both and
	// writes the block's text and comment_put
	e.count.reset()
	res := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDelete, BlockID: b.ID, BaseRev: b.Rev})
	gt.Equal(t, res.CommentsOnDeletedBlocks, []usecase.DeletedBlockComments{{BlockID: b.ID, Count: 1}})
	gt.Equal(t, e.count.commentReads("Tx.ListCommentsOfBlocks"), 1)
	gt.A(t, res.Comments).Length(1)
	gt.Equal(t, res.Comments[0].BlockText, "Confirm the rollback plan with the on-call team.")

	e.count.reset()
	list := comments(t, e, alice, paper.ID)
	gt.Equal(t, list[id].Place, usecase.PlaceBlockDeleted)
	gt.Equal(t, list[id].Version, 1)
	gt.Equal(t, list[reply.ID].ReplyTo, id)
	gt.Equal(t, e.count.commentReads("GetVersion"), 1)

	// T41: a block made and deleted after the latest version has no version
	nb := e.apply(t, alice, wsA, paper.ID, para("Ask legal about the price wording.")).Blocks[0]
	c2 := e.apply(t, alice, wsA, paper.ID, commentOp(nb.ID, "Done?")).Comments[0]
	e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDelete, BlockID: nb.ID, BaseRev: nb.Rev})
	list = comments(t, e, alice, paper.ID)
	gt.Equal(t, list[c2.ID].Place, usecase.PlaceBlockDeleted)
	gt.Equal(t, list[c2.ID].Version, 0)

	// T36: restoring the version brings the block and its comment back
	gt.R1(e.uc.RestoreVersion(ctx, alice, wsA, paper.ID, 1)).NoError(t)
	list = comments(t, e, alice, paper.ID)
	gt.Equal(t, list[id].Place, usecase.PlaceRange)
	gt.Equal(t, list[id].BlockText, "")
}

func TestCommentListOrderAndReads(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	paper := e.child(t, alice, wsA, "", "Doc")
	res := e.apply(t, alice, wsA, paper.ID, para("one"), para("two"))
	first, second := res.Blocks[0], res.Blocks[1]
	if first.Order > second.Order {
		first, second = second, first
	}
	late := e.apply(t, alice, wsA, paper.ID, commentOp(second.ID, "on two")).Comments[0]
	e.clock.Advance(time.Minute)
	early := e.apply(t, alice, wsA, paper.ID, commentOp(first.ID, "on one")).Comments[0]
	e.clock.Advance(time.Minute)
	again := e.apply(t, alice, wsA, paper.ID, commentOp(first.ID, "on one again")).Comments[0]
	gone := e.apply(t, alice, wsA, paper.ID, para("three")).Blocks[0]
	deleted := e.apply(t, alice, wsA, paper.ID, commentOp(gone.ID, "on three")).Comments[0]
	e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDelete, BlockID: gone.ID, BaseRev: gone.Rev})

	// T30, T33: block order, then creation; deleted blocks last. One query
	// and one batch read of blocks (no version: the paper has none).
	e.count.reset()
	list := gt.R1(e.uc.ListComments(context.Background(), alice, wsA, paper.ID)).NoError(t)
	gt.Equal(t, e.count.commentReads("ListComments"), 1)
	gt.Equal(t, e.count.commentReads("GetBlocks"), 1)
	gt.Equal(t, e.count.commentReads("GetVersion"), 0)
	var ids []model.CommentID
	for _, c := range list {
		ids = append(ids, c.ID)
	}
	gt.Equal(t, ids, []model.CommentID{early.ID, again.ID, late.ID, deleted.ID})
}

func TestCommentListOfCells(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	paper := e.child(t, alice, wsA, "", "Doc")
	res := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockTable), Cells: [][]string{{"a", "b"}, {"c", "d"}}})
	cell := map[string]*model.Block{}
	for _, b := range res.Blocks[1:] {
		cell[b.Content] = b
	}
	// written from the last cell to the first, so creation time does not give the order
	var want []model.CommentID
	for _, text := range []string{"d", "c", "b", "a"} {
		e.clock.Advance(time.Minute)
		want = append([]model.CommentID{e.apply(t, alice, wsA, paper.ID, commentOp(cell[text].ID, "on "+text)).Comments[0].ID}, want...)
	}

	// cells are listed by row, then column; the tables of commented cells
	// take a second batch read of blocks
	e.count.reset()
	list := gt.R1(e.uc.ListComments(context.Background(), alice, wsA, paper.ID)).NoError(t)
	gt.Equal(t, e.count.commentReads("ListComments"), 1)
	gt.Equal(t, e.count.commentReads("GetBlocks"), 2)
	var ids []model.CommentID
	for _, c := range list {
		ids = append(ids, c.ID)
	}
	gt.Equal(t, ids, want)
}

func TestCommentBatchReads(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	paper, b, id := commentedBlock(t, e, alice)

	// T33: a batch writing a span reads comments once; one without spans
	// reads none
	e.count.reset()
	res := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr("Confirm the " + span("rollback plan", id) + " now.")})
	gt.Equal(t, e.count.commentReads("Tx.GetComments"), 1)
	gt.Equal(t, e.count.commentReads("Tx.ListCommentsOfBlocks"), 0)
	e.count.reset()
	e.apply(t, alice, wsA, paper.ID, para("plain"))
	gt.Equal(t, e.count.commentReads("Tx.GetComments"), 0)
	_ = res

	// deleting two first comments in one batch lists the paper's comments once
	second := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, Ref: "c2", BlockID: b.ID, Body: ptr("Whole block")}).Comments[0]
	e.count.reset()
	e.apply(t, alice, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpDeleteComment, CommentID: id},
		usecase.Op{Kind: usecase.OpDeleteComment, CommentID: second.ID})
	gt.Equal(t, e.count.commentReads("ListComments"), 1)
}

func TestRepliesAndResolve(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper, _, id := commentedBlock(t, e, alice)

	// T23: a reply, resolving and reopening
	res := e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, Ref: "r", ReplyTo: string(id), Body: ptr("I do.")})
	reply := res.Comments[0]
	gt.Equal(t, reply.ReplyTo, id)
	gt.Equal(t, reply.BlockID, model.BlockID(""))
	e.clock.Advance(time.Minute)
	res = e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpResolveComment, CommentID: id, Resolved: ptr(true)})
	gt.False(t, res.Comments[0].ResolvedAt.IsZero())
	gt.Equal(t, res.Comments[0].ResolvedBy.UserID, bob.User.ID)
	res = e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpResolveComment, CommentID: id, Resolved: ptr(false)})
	gt.True(t, res.Comments[0].ResolvedAt.IsZero())
	gt.Nil(t, res.Comments[0].ResolvedBy)
	// already in that state: nothing happens
	res = e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpResolveComment, CommentID: id, Resolved: ptr(false)})
	gt.A(t, res.Comments).Length(0)

	// T24: others' comments cannot be changed or deleted
	for _, op := range []usecase.Op{
		{Kind: usecase.OpUpdateComment, CommentID: id, Body: ptr("changed")},
		{Kind: usecase.OpDeleteComment, CommentID: id},
	} {
		_, err := e.uc.Apply(ctx, bob, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{op}})
		gt.True(t, errors.Is(err, model.ErrPermissionDenied))
	}
	// T24: no reply to a reply, no resolving a reply
	for _, op := range []usecase.Op{
		{Kind: usecase.OpInsertComment, ReplyTo: string(reply.ID), Body: ptr("x")},
		{Kind: usecase.OpResolveComment, CommentID: reply.ID, Resolved: ptr(true)},
	} {
		_, err := e.uc.Apply(ctx, bob, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{op}})
		gt.True(t, errors.Is(err, model.ErrInvalidArgument))
	}
	_, err := e.uc.Apply(ctx, bob, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{{Kind: usecase.OpUpdateComment, CommentID: model.NewCommentID(), Body: ptr("x")}}})
	gt.True(t, errors.Is(err, model.ErrNotFound))

	// the writer edits their own; an agent acting for them may too
	agent := &model.Principal{User: bob.User, Token: &model.APIToken{ID: model.NewTokenID(), Kind: model.TokenAgent, AgentName: "Claude", Scope: model.ScopeWrite}}
	e.clock.Advance(time.Minute)
	res = e.apply(t, agent, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdateComment, CommentID: reply.ID, Body: ptr("I do. Link added.")})
	gt.Equal(t, res.Comments[0].Body, "I do. Link added.")
	gt.True(t, res.Comments[0].UpdatedAt.After(res.Comments[0].CreatedAt))

	// T25: deleting the first comment deletes the reply too
	res = e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDeleteComment, CommentID: id})
	gt.A(t, res.DeletedComments).Length(2)
	gt.Equal(t, len(comments(t, e, alice, paper.ID)), 0)
	evs := gt.R1(e.repo.ListEvents(ctx, wsA, paper.ID, time.Time{})).NoError(t)
	n := 0
	for _, ev := range evs {
		if ev.Type == model.EventCommentDeleted {
			n++
		}
	}
	gt.Equal(t, n, 2)
	// deleting again does nothing
	res = e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDeleteComment, CommentID: id})
	gt.A(t, res.DeletedComments).Length(0)
}

func TestCommentAccess(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	memo := gt.R1(e.uc.CreatePaper(ctx, alice, wsA, usecase.CreateInput{Title: "Memo", Visibility: model.VisibilityPrivate})).NoError(t)
	b := e.apply(t, alice, wsA, memo.ID, para("secret")).Blocks[0]
	e.apply(t, alice, wsA, memo.ID, commentOp(b.ID, "mine"))

	// T34: someone else's private paper: not found
	_, err := e.uc.ListComments(ctx, bob, wsA, memo.ID)
	gt.True(t, errors.Is(err, model.ErrNotFound))
	_, err = e.uc.Apply(ctx, bob, wsA, memo.ID, usecase.BatchInput{Ops: []usecase.Op{commentOp(b.ID, "x")}})
	gt.True(t, errors.Is(err, model.ErrNotFound))

	// T35: a read-only token reads but does not write
	paper, pb, _ := commentedBlock(t, e, alice)
	ro := &model.Principal{User: bob.User, Token: &model.APIToken{ID: model.NewTokenID(), Kind: model.TokenPersonal, Scope: model.ScopeRead}}
	gt.A(t, gt.R1(e.uc.ListComments(ctx, ro, wsA, paper.ID)).NoError(t)).Length(1)
	_, err = e.uc.Apply(ctx, ro, wsA, paper.ID, usecase.BatchInput{Ops: []usecase.Op{commentOp(pb.ID, "x")}})
	gt.True(t, errors.Is(err, model.ErrPermissionDenied))
}

func TestCommentSelector(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	html := "<!doctype html><html><body><p>Sign-ups grew 18% after the pricing change.</p></body></html>"
	page := gt.R1(e.uc.CreatePaper(ctx, alice, wsA, usecase.CreateInput{Title: "Q4 launch report", Kind: model.PaperKindHTML, HTML: html, Parent: string(e.home(t, wsA))})).NoError(t)
	body := e.blocks(t, alice, wsA, page.ID)[0]
	sel := &model.CommentSelector{Exact: "18%", Prefix: "Sign-ups grew ", Suffix: " after the pricing", Position: 14}

	// T42: an HTML paper's html_page takes a selector; the block is not written
	res := e.apply(t, alice, wsA, page.ID, usecase.Op{Kind: usecase.OpInsertComment, BlockID: body.ID, Body: ptr("Compared with which month?"), Selector: sel})
	gt.A(t, res.Blocks).Length(0)
	c := res.Comments[0]
	gt.Equal(t, c.Quote, "18%")
	gt.Equal(t, *c.Selector, *sel)
	gt.Equal(t, e.blocks(t, alice, wsA, page.ID)[0].Rev, body.Rev)
	// T44: listed as html with its selector
	list := comments(t, e, alice, page.ID)
	gt.Equal(t, list[c.ID].Place, usecase.PlaceHTML)
	gt.Equal(t, list[c.ID].Selector.Exact, "18%")
	// whole page
	res = e.apply(t, alice, wsA, page.ID, commentOp(body.ID, "Nice"))
	gt.Equal(t, comments(t, e, alice, page.ID)[res.Comments[0].ID].Place, usecase.PlaceBlock)

	// T42: html and svg blocks of a blocks paper take one too
	doc := e.child(t, alice, wsA, "", "Doc")
	r := e.apply(t, alice, wsA, doc.ID,
		usecase.Op{Kind: usecase.OpInsert, Ref: "h", Type: ptr(model.BlockHTML), Content: ptr("<p>Hello world</p>")},
		usecase.Op{Kind: usecase.OpInsert, Ref: "s", Type: ptr(model.BlockSVG), Content: ptr(`<svg xmlns="http://www.w3.org/2000/svg"><text>Hi</text></svg>`)},
		usecase.Op{Kind: usecase.OpInsert, Ref: "p", Type: ptr(model.BlockParagraph), Content: ptr("text")},
	)
	for _, ref := range []string{"h", "s"} {
		e.apply(t, alice, wsA, doc.ID, usecase.Op{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs[ref]), Body: ptr("x"), Selector: &model.CommentSelector{Exact: "H"}})
	}

	// T43: no selector on markup blocks, and the limits
	for _, op := range []usecase.Op{
		{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs["p"]), Body: ptr("x"), Selector: &model.CommentSelector{Exact: "t"}},
		{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs["h"]), Body: ptr("x"), Selector: &model.CommentSelector{}},
		{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs["h"]), Body: ptr("x"), Selector: &model.CommentSelector{Exact: strings.Repeat("a", 1025)}},
		{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs["h"]), Body: ptr("x"), Selector: &model.CommentSelector{Exact: "a", Prefix: strings.Repeat("a", 33)}},
		{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs["h"]), Body: ptr("x"), Selector: &model.CommentSelector{Exact: "a", Suffix: strings.Repeat("a", 33)}},
		{Kind: usecase.OpInsertComment, BlockID: model.BlockID(r.Refs["h"]), Body: ptr("x"), Selector: &model.CommentSelector{Exact: "a", Position: -1}},
	} {
		_, err := e.uc.Apply(ctx, alice, wsA, doc.ID, usecase.BatchInput{Ops: []usecase.Op{op}})
		gt.True(t, errors.Is(err, model.ErrInvalidArgument))
	}
}

func TestCommentsStayBehindOnMoveAcross(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	paper, _, _ := commentedBlock(t, e, alice)
	gt.R1(e.uc.SaveVersion(ctx, alice, wsA, paper.ID, "")).NoError(t)

	// T37: the copy has no comments and no spans, in the body and in v1
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, paper.ID, usecase.MoveInput{Workspace: wsB, Parent: string(e.home(t, wsB))})).NoError(t)
	f := gt.R1(e.repo.GetForward(ctx, wsA, paper.ID)).NoError(t)
	cp := f.ToPaperID
	for _, b := range e.blocks(t, alice, wsB, cp) {
		gt.False(t, strings.Contains(b.Content, "comment="))
		if b.Type == model.BlockParagraph {
			gt.Equal(t, b.Content, "Confirm the **rollback plan** with the on-call team.")
		}
	}
	v1 := gt.R1(e.uc.GetVersion(ctx, alice, wsB, cp, 1)).NoError(t)
	for _, b := range v1.Blocks {
		gt.False(t, strings.Contains(b.Content, "comment="))
	}
	list := gt.R1(e.uc.ListComments(ctx, alice, wsB, cp)).NoError(t)
	gt.A(t, list).Length(0)
}

func TestCommentsPurgedWithPaper(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	paper, _, _ := commentedBlock(t, e, alice)

	// T38: purging the paper from the trash removes its comments
	gt.R1(e.uc.Trash(ctx, alice, wsA, paper.ID)).NoError(t)
	e.clock.Advance(31 * 24 * time.Hour)
	gt.R1(e.uc.PurgeTrash(ctx)).NoError(t)
	left, err := e.repo.ListComments(ctx, wsA, paper.ID)
	if err != nil {
		gt.True(t, errors.Is(err, model.ErrNotFound))
	}
	gt.A(t, left).Length(0)
}
