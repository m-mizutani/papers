package repository_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/interfaces"
	"github.com/m-mizutani/papers/pkg/domain/model"
)

func commentOn(p *model.Paper, block model.BlockID, body string) *model.Comment {
	now := time.Now().UTC().Truncate(time.Millisecond)
	return &model.Comment{
		ID: model.NewCommentID(), WorkspaceID: p.WorkspaceID, PaperID: p.ID, BlockID: block,
		Body: body, CreatedBy: p.CreatedBy, CreatedAt: now, UpdatedAt: now,
	}
}

// TestComments round-trips every field of a comment and checks the block
// query and the purge (T6, T39).
func TestComments(t *testing.T) {
	runRepositoryTest(t, "comments", func(t *testing.T, repo interfaces.Repository) {
		ctx := context.Background()
		_, paper := homeAndChild(t, repo)
		ws := paper.WorkspaceID
		b1 := blockIn(paper, "", "a1", "one")
		b2 := blockIn(paper, "", "a2", "two")

		first := commentOn(paper, b1.ID, "Who owns this? [@Bob]{user=1csQdaLtbzOEz6NzfMfH6Z}")
		first.Quote = "rollback plan"
		first.Selector = &model.CommentSelector{Exact: "rollback plan", Prefix: "The ", Suffix: " is", Position: 4}
		first.BlockText = "The rollback plan is"
		resolver := humanActor(model.NewUserID())
		first.ResolvedAt = first.CreatedAt.Add(time.Minute)
		first.ResolvedBy = &resolver
		first.UpdatedAt = first.ResolvedAt
		reply := commentOn(paper, "", "I do.")
		reply.ReplyTo = first.ID
		other := commentOn(paper, b2.ID, "Which dashboard?")

		gt.NoError(t, repo.RunTx(ctx, ws, func(tx interfaces.Tx) error {
			for _, b := range []*model.Block{b1, b2} {
				if err := tx.PutBlock(b); err != nil {
					return err
				}
			}
			for _, c := range []*model.Comment{first, reply, other} {
				if err := tx.PutComment(c); err != nil {
					return err
				}
			}
			// reads see the staged writes
			got, err := tx.GetComments(paper.ID, []model.CommentID{first.ID, model.NewCommentID()})
			gt.NoError(t, err)
			gt.A(t, got).Length(1)
			return nil
		}))

		list := gt.R1(repo.ListComments(ctx, ws, paper.ID)).NoError(t)
		gt.A(t, list).Length(3)
		var got *model.Comment
		for _, c := range list {
			if c.ID == first.ID {
				got = c
			}
		}
		gt.V(t, got).NotNil().Required()
		gt.Equal(t, got.BlockID, first.BlockID)
		gt.Equal(t, got.Body, first.Body)
		gt.Equal(t, got.Quote, first.Quote)
		gt.Equal(t, *got.Selector, *first.Selector)
		gt.Equal(t, got.BlockText, first.BlockText)
		gt.True(t, timeEq(got.ResolvedAt, first.ResolvedAt))
		gt.Equal(t, *got.ResolvedBy, resolver)
		gt.Equal(t, got.CreatedBy, first.CreatedBy)
		gt.True(t, timeEq(got.CreatedAt, first.CreatedAt))
		gt.True(t, timeEq(got.UpdatedAt, first.UpdatedAt))

		gt.NoError(t, repo.RunTx(ctx, ws, func(tx interfaces.Tx) error {
			got, err := tx.GetComments(paper.ID, []model.CommentID{reply.ID})
			gt.NoError(t, err)
			gt.A(t, got).Length(1)
			gt.Equal(t, got[0].ReplyTo, first.ID)

			ofBlocks, err := tx.ListCommentsOfBlocks(paper.ID, []model.BlockID{b1.ID})
			gt.NoError(t, err)
			gt.A(t, ofBlocks).Length(1)
			gt.Equal(t, ofBlocks[0].ID, first.ID)

			// a staged change moves a comment into the answer
			moved := *other
			moved.BlockID = b1.ID
			if err := tx.PutComment(&moved); err != nil {
				return err
			}
			ofBlocks, err = tx.ListCommentsOfBlocks(paper.ID, []model.BlockID{b1.ID})
			gt.NoError(t, err)
			gt.A(t, ofBlocks).Length(2)
			return tx.DeleteComment(paper.ID, reply.ID)
		}))
		list = gt.R1(repo.ListComments(ctx, ws, paper.ID)).NoError(t)
		gt.A(t, list).Length(2)

		gt.NoError(t, repo.RunTx(ctx, ws, func(tx interfaces.Tx) error {
			gt.NoError(t, tx.DeleteComment(paper.ID, other.ID))
			got, err := tx.ListCommentsOfBlocks(paper.ID, []model.BlockID{b1.ID, b2.ID})
			gt.NoError(t, err)
			gt.A(t, got).Length(1)
			return nil
		}))

		gt.NoError(t, repo.PurgePaper(ctx, ws, paper.ID))
		// gone with the paper: either the paper is unknown or nothing is left
		left, err := repo.ListComments(ctx, ws, paper.ID)
		if err != nil {
			gt.True(t, errors.Is(err, model.ErrNotFound))
		}
		gt.A(t, left).Length(0)
	})
}

func TestCommentOfUnknownPaper(t *testing.T) {
	runRepositoryTest(t, "comment of unknown paper", func(t *testing.T, repo interfaces.Repository) {
		ctx := context.Background()
		ws := newWorkspaceID()
		p := paperIn(ws, "", "missing")
		err := repo.RunTx(ctx, ws, func(tx interfaces.Tx) error {
			return tx.PutComment(commentOn(p, model.NewBlockID(), "x"))
		})
		gt.Error(t, err)
	})
}
