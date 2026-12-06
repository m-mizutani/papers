package usecase_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
	"github.com/m-mizutani/papers/pkg/usecase"
)

// The accesses a workspace's deny rules give.
var (
	readOnly    = model.WorkspaceAccess{Read: true}
	commentOnly = model.WorkspaceAccess{Read: true, WriteComment: true}
	noComment   = model.WorkspaceAccess{Read: true, WriteBody: true, WriteHTML: true}
	noHTML      = model.WorkspaceAccess{Read: true, WriteBody: true, WriteComment: true}
)

func denied(t *testing.T, err error) {
	t.Helper()
	gt.True(t, errors.Is(err, model.ErrPermissionDenied))
}

func (e *env) try(p *model.Principal, ws model.WorkspaceID, id model.PaperID, ops ...usecase.Op) error {
	_, err := e.uc.Apply(context.Background(), p, ws, id, usecase.BatchInput{Ops: ops})
	return err
}

func contents(t *testing.T, e *env, p *model.Principal, ws model.WorkspaceID, id model.PaperID) []string {
	t.Helper()
	var out []string
	for _, b := range e.blocks(t, p, ws, id) {
		out = append(out, string(b.Type)+":"+b.Content)
	}
	return out
}

func TestReadOnlyTokenWritesNothing(t *testing.T) {
	// T6: a read-only token in a workspace without deny reads, but every
	// write is refused
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper, b, _ := commentedBlock(t, e, alice)
	ro := &model.Principal{User: bob.User, Token: &model.APIToken{ID: model.NewTokenID(), Kind: model.TokenPersonal, Scope: model.ScopeRead}}

	gt.R1(e.uc.GetPaper(ctx, ro, wsA, paper.ID)).NoError(t)
	denied(t, e.try(ro, wsA, paper.ID, para("x")))
	denied(t, e.try(ro, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, BlockID: b.ID, Body: ptr("hi")}))
	denied(t, e.try(ro, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockHTML), Content: ptr("<p>x</p>")}))
	_, err := e.uc.CreatePaper(ctx, ro, wsA, usecase.CreateInput{Title: "H", Kind: model.PaperKindHTML, HTML: docV2})
	denied(t, err)

	views, _ := gt.R2(e.uc.ListWorkspaces(ctx, ro)).NoError(t)
	for _, v := range views {
		gt.Equal(t, v.Access, readOnly)
	}
}

func TestBodyDeniedReads(t *testing.T) {
	// T7: with the body and comments denied, reading still works
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper, _, _ := commentedBlock(t, e, alice)
	gt.R1(e.uc.SaveVersion(ctx, alice, wsA, paper.ID, "")).NoError(t)
	e.limit(wsA, bob, readOnly)

	gt.R1(e.uc.GetPaper(ctx, bob, wsA, paper.ID)).NoError(t)
	hits := gt.R1(e.uc.Search(ctx, bob, wsA, usecase.SearchInput{Query: "rollback"})).NoError(t)
	gt.A(t, hits).Length(1)
	gt.A(t, gt.R1(e.uc.ListVersions(ctx, bob, wsA, paper.ID, 0, 10)).NoError(t)).Length(1)
	gt.A(t, gt.R1(e.uc.ListComments(ctx, bob, wsA, paper.ID)).NoError(t)).Length(1)
	gt.NoError(t, e.uc.Favorite(ctx, bob, wsA, paper.ID, nil))

	view := gt.R1(e.uc.GetWorkspace(ctx, bob, wsA)).NoError(t)
	gt.Equal(t, view.Access, readOnly)
	view = gt.R1(e.uc.GetWorkspace(ctx, alice, wsA)).NoError(t)
	gt.Equal(t, view.Access, model.FullAccess())
}

func TestBodyDeniedWrites(t *testing.T) {
	// T8: with the body denied, nothing in the body is written
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper := e.child(t, alice, wsA, "", "Runbook")
	b := e.apply(t, alice, wsA, paper.ID, para("step one")).Blocks[0]
	e.limit(wsA, bob, commentOnly)
	before := contents(t, e, alice, wsA, paper.ID)

	_, err := e.uc.CreatePaper(ctx, bob, wsA, usecase.CreateInput{Title: "New"})
	denied(t, err)
	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr("changed")}))
	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpSetTitle, Title: ptr("Renamed")}))
	_, err = e.uc.SaveVersion(ctx, bob, wsA, paper.ID, "")
	denied(t, err)
	_, err = e.uc.Archive(ctx, bob, wsA, paper.ID, false)
	denied(t, err)
	_, err = e.uc.Trash(ctx, bob, wsA, paper.ID)
	denied(t, err)
	_, err = e.uc.Upload(ctx, bob, wsA, paper.ID, usecase.UploadInput{Name: "x.png", ContentType: "image/png", Body: strings.NewReader("png")})
	denied(t, err)
	denied(t, e.uc.ReportPresence(ctx, bob, wsA, paper.ID, b.ID, false))

	got := e.paper(t, wsA, paper.ID)
	gt.Equal(t, got.Title, "Runbook")
	gt.Equal(t, got.VersionNumber, 0)
	gt.False(t, got.IsArchived())
	gt.False(t, got.IsTrashed())
	gt.Equal(t, contents(t, e, alice, wsA, paper.ID), before)
}

func TestBodyDeniedDatabaseWrites(t *testing.T) {
	// T9: the writes papers.db makes for the viewer are body writes
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	ex := newExample(t, e, alice)
	e.limit(wsA, bob, commentOnly)

	denied(t, e.try(bob, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpSetValues, Item: string(ex.invite), Set: map[string]any{string(ex.status): string(ex.todo)}}))
	denied(t, e.try(bob, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpInsertItem, Title: ptr("more")}))
	page := gt.R1(e.uc.ListItems(ctx, bob, wsA, ex.db.ID, usecase.ItemsInput{})).NoError(t)
	gt.A(t, page.Items).Length(4)
}

func TestCommentOnly(t *testing.T) {
	// T10: with only the body denied, comments are written
	e := newEnv(t)
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper, b, first := commentedBlock(t, e, alice)
	e.limit(wsA, bob, commentOnly)

	res := e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, Ref: "r", ReplyTo: string(first), Body: ptr("I do")})
	reply := model.CommentID(res.Refs["r"])
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdateComment, CommentID: reply, Body: ptr("I do, by Friday")})
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpResolveComment, CommentID: first, Resolved: ptr(true)})
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, BlockID: b.ID, Body: ptr("on the block")})
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpDeleteComment, CommentID: reply})
	list := comments(t, e, alice, paper.ID)
	gt.True(t, list[first].Resolved())
}

func TestCommentDenied(t *testing.T) {
	// T11: with only comments denied, the comment ops are refused and the
	// body is written
	e := newEnv(t)
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper, b, first := commentedBlock(t, e, alice)
	res := e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, Ref: "r", ReplyTo: string(first), Body: ptr("mine")})
	mine := model.CommentID(res.Refs["r"])
	e.limit(wsA, bob, noComment)

	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertComment, BlockID: b.ID, Body: ptr("x")}))
	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdateComment, CommentID: mine, Body: ptr("x")}))
	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpDeleteComment, CommentID: mine}))
	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpResolveComment, CommentID: first, Resolved: ptr(true)}))
	e.apply(t, bob, wsA, paper.ID, para("written"))
	gt.Equal(t, len(comments(t, e, alice, paper.ID)), 2)
}

func TestMixedBatchNeedsBoth(t *testing.T) {
	// T12: a batch with a comment and a block update is refused whole when
	// the body is denied
	e := newEnv(t)
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper := e.child(t, alice, wsA, "", "Launch checklist")
	b := e.apply(t, alice, wsA, paper.ID, para("Confirm the rollback plan.")).Blocks[0]
	e.limit(wsA, bob, commentOnly)

	denied(t, e.try(bob, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Content: ptr("Confirm the [rollback plan]{comment=ref:c1}.")},
		usecase.Op{Kind: usecase.OpInsertComment, Ref: "c1", BlockID: b.ID, Body: ptr("Who owns this?")},
	))
	gt.Equal(t, len(comments(t, e, alice, paper.ID)), 0)
	gt.Equal(t, contents(t, e, alice, wsA, paper.ID), []string{"paragraph:Confirm the rollback plan."})
}

func TestHTMLDenied(t *testing.T) {
	// T13: with HTML denied, every way of writing HTML is refused, and
	// nothing of the batch is written
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper := e.child(t, alice, wsA, "", "Notes")
	b := e.apply(t, alice, wsA, paper.ID, para("plain")).Blocks[0]
	h := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockHTML), Content: ptr("<p>x</p>")}).Blocks[0]
	page := e.htmlPaper(t, alice, wsA, "Report", docV1)
	pageBlock := e.page(t, wsA, page.ID)
	e.limit(wsA, bob, noHTML)
	before := contents(t, e, alice, wsA, paper.ID)
	stored := len(e.store.Keys())

	_, err := e.uc.CreatePaper(ctx, bob, wsA, usecase.CreateInput{Title: "H", Kind: model.PaperKindHTML, HTML: docV2})
	denied(t, err)
	_, err = e.uc.CreatePaper(ctx, bob, wsA, usecase.CreateInput{Title: "H", Kind: model.PaperKindHTML, HTML: docV2, Parent: string(paper.ID)})
	denied(t, err)
	denied(t, e.try(bob, wsA, paper.ID, para("with"), usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockPaper), Title: ptr("H"), PaperKind: ptr(model.PaperKindHTML), HTML: ptr(docV2)}))
	denied(t, e.try(bob, wsA, page.ID, setHTML(docV2, pageBlock.Rev)))
	denied(t, e.try(bob, wsA, paper.ID, para("with"), usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockHTML), Content: ptr("<p>y</p>")}))
	denied(t, e.try(bob, wsA, paper.ID, para("with"), usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockSVG), Content: ptr(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`)}))
	denied(t, e.try(bob, wsA, paper.ID, para("with"), usecase.Op{Kind: usecase.OpUpdate, BlockID: h.ID, BaseRev: h.Rev, Content: ptr("<p>z</p>")}))
	denied(t, e.try(bob, wsA, paper.ID, para("with"), usecase.Op{Kind: usecase.OpUpdate, BlockID: b.ID, BaseRev: b.Rev, Type: ptr(model.BlockHTML), Content: ptr("<p>plain</p>")}))

	gt.Equal(t, contents(t, e, alice, wsA, paper.ID), before)
	gt.Equal(t, len(e.store.Keys()), stored)
	gt.Equal(t, e.page(t, wsA, page.ID).Rev, pageBlock.Rev)
}

func TestHTMLDeniedMarkdownAndRestore(t *testing.T) {
	// T14: Markdown and version restores are judged on what they write
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper := e.child(t, alice, wsA, "", "Notes")
	e.limit(wsA, bob, noHTML)

	denied(t, e.try(bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertMarkdown, Markdown: ptr("intro\n\n```svg\n<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>\n```\n")}))
	gt.A(t, e.blocks(t, alice, wsA, paper.ID)).Length(0)
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsertMarkdown, Markdown: ptr("intro\n\n```go\nfmt.Println()\n```\n")})

	// a version with an html block that has since been deleted
	h := e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockHTML), Content: ptr("<p>x</p>")}).Blocks[0]
	gt.R1(e.uc.SaveVersion(ctx, alice, wsA, paper.ID, "")).NoError(t)
	e.apply(t, alice, wsA, paper.ID, usecase.Op{Kind: usecase.OpDelete, BlockID: h.ID, BaseRev: h.Rev})
	before := contents(t, e, alice, wsA, paper.ID)
	_, err := e.uc.RestoreVersion(ctx, bob, wsA, paper.ID, 1)
	denied(t, err)
	gt.Equal(t, contents(t, e, alice, wsA, paper.ID), before)

	// a version whose html block is unchanged
	other := e.child(t, alice, wsA, "", "Other")
	e.apply(t, alice, wsA, other.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockHTML), Content: ptr("<p>x</p>")})
	gt.R1(e.uc.SaveVersion(ctx, alice, wsA, other.ID, "")).NoError(t)
	e.apply(t, alice, wsA, other.ID, para("later"))
	gt.R1(e.uc.RestoreVersion(ctx, bob, wsA, other.ID, 1)).NoError(t)
	gt.A(t, e.blocks(t, alice, wsA, other.ID)).Length(1)
}

func TestHTMLDeniedMoveAcross(t *testing.T) {
	// T15: a move into a workspace that denies HTML
	e := manual(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	e.limit(wsB, alice, noHTML)
	homeB := string(e.home(t, wsB))

	// the HTML paper itself: refused at the request
	page := e.child(t, alice, wsA, "", "placeholder")
	page = gt.R1(e.uc.CreatePaper(ctx, alice, wsA, usecase.CreateInput{Title: "Report", Kind: model.PaperKindHTML, HTML: docV1, Parent: string(page.ID)})).NoError(t)
	_, err := e.uc.MovePaper(ctx, alice, wsA, page.ID, usecase.MoveInput{Workspace: wsB, Parent: homeB})
	denied(t, err)

	// html further down: the job fails and rolls back
	root := e.child(t, alice, wsA, "", "root")
	kid := e.child(t, alice, wsA, string(root.ID), "kid")
	e.apply(t, alice, wsA, kid.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockHTML), Content: ptr("<p>x</p>")})
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, root.ID, usecase.MoveInput{Workspace: wsB, Parent: homeB})).NoError(t)
	j := started(t, e, wsA)
	j = stepUntil(t, e, wsA, j.ID, func(*model.Job) bool { return false })
	gt.Equal(t, j.State, model.JobFailed)
	gt.Equal(t, j.ErrorCode, "permission_denied")
	for _, q := range []*model.Paper{root, kid} {
		got := e.paper(t, wsA, q.ID)
		gt.False(t, got.IsBusy())
		gt.False(t, got.IsTrashed())
	}
	e.apply(t, alice, wsA, kid.ID, para("after"))
	gt.A(t, allPapers(t, e, wsB)).Length(1) // only the home

	// without HTML, and within the workspace, the move goes ahead
	plain := e.child(t, alice, wsA, "", "plain")
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, plain.ID, usecase.MoveInput{Workspace: wsB, Parent: homeB})).NoError(t)
	j = started(t, e, wsA)
	j = stepUntil(t, e, wsA, j.ID, func(*model.Job) bool { return false })
	gt.Equal(t, j.State, model.JobDone)
	e.limit(wsA, alice, noHTML)
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, root.ID, usecase.MoveInput{Parent: string(plain.ID)})).Error(t) // plain has moved away
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, root.ID, usecase.MoveInput{Parent: string(page.ID)})).Error(t)  // an HTML paper has no children
	other := e.child(t, alice, wsA, "", "other")
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, root.ID, usecase.MoveInput{Parent: string(other.ID)})).NoError(t)
}

func TestHTMLDeniedKeepsOtherWrites(t *testing.T) {
	// T16: writes that leave the HTML as it is go ahead
	e := newEnv(t)
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	paper := e.child(t, alice, wsA, "", "DR")
	res := e.apply(t, alice, wsA, paper.ID,
		usecase.Op{Kind: usecase.OpInsert, Ref: "f", Type: ptr(model.BlockHTML), Content: ptr(`<p>RTO <span data-field="rto">15m</span></p>`), Props: &model.BlockProps{Fields: map[string]string{"rto": "15m"}}},
		usecase.Op{Kind: usecase.OpInsert, Ref: "m", Type: ptr(model.BlockHTML), Content: ptr("<p>moved</p>"), After: ptr("ref:f")},
		usecase.Op{Kind: usecase.OpInsert, Ref: "t", Type: ptr(model.BlockSVG), Content: ptr(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), After: ptr("ref:m")},
		usecase.Op{Kind: usecase.OpInsert, Ref: "d", Type: ptr(model.BlockHTML), Content: ptr("<p>gone</p>"), After: ptr("ref:t")},
	)
	byRef := map[string]*model.Block{}
	for ref, id := range res.Refs {
		for _, b := range res.Blocks {
			if string(b.ID) == id {
				byRef[ref] = b
			}
		}
	}
	e.limit(wsA, bob, noHTML)

	f := e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdate, BlockID: byRef["f"].ID, BaseRev: byRef["f"].Rev, Props: &model.BlockProps{Fields: map[string]string{"rto": "10m"}}}).Blocks[0]
	gt.Equal(t, f.Props.Fields, map[string]string{"rto": "10m"})
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpMove, BlockID: byRef["m"].ID, After: ptr("")})
	e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpDelete, BlockID: byRef["d"].ID, BaseRev: byRef["d"].Rev})
	p := e.apply(t, bob, wsA, paper.ID, usecase.Op{Kind: usecase.OpUpdate, BlockID: byRef["t"].ID, BaseRev: byRef["t"].Rev, Type: ptr(model.BlockParagraph), Content: ptr("now text")}).Blocks[0]
	gt.Equal(t, p.Type, model.BlockParagraph)
	gt.A(t, e.blocks(t, alice, wsA, paper.ID)).Length(3)
}

func TestSamplesIgnoreTheRules(t *testing.T) {
	// T17: papers itself writes the samples, HTML papers included, even
	// where the rules refuse everyone
	e := newEnv(t)
	e.rules.none = true
	res := seed(t, e)
	gt.True(t, res[wsA].Seeded)
	var html int
	for _, p := range allPapers(t, e, wsA) {
		if p.IsHTML() {
			html++
		}
	}
	gt.True(t, html > 0)
}

func TestHTMLDeniedRefusedBeforeWriting(t *testing.T) {
	// review: a refused Markdown body leaves no empty paper, and a paper
	// whose own blocks hold HTML is refused at the move request
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	e.limit(wsA, alice, noHTML)
	before := len(allPapers(t, e, wsA))
	_, err := e.uc.CreatePaper(ctx, alice, wsA, usecase.CreateInput{Title: "H", Parent: string(e.home(t, wsA)), Markdown: "```html\n<p>x</p>\n```\n"})
	denied(t, err)
	gt.Equal(t, len(allPapers(t, e, wsA)), before)

	e.limit(wsA, alice, model.FullAccess())
	e.limit(wsB, alice, noHTML)
	p := e.child(t, alice, wsA, "", "with svg")
	e.apply(t, alice, wsA, p.ID, usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockSVG), Content: ptr(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`)})
	_, err = e.uc.MovePaper(ctx, alice, wsA, p.ID, usecase.MoveInput{Workspace: wsB, Parent: string(e.home(t, wsB))})
	denied(t, err)
	gt.False(t, e.paper(t, wsA, p.ID).IsBusy())
}
