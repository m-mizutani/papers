package model_test

import (
	"strings"
	"testing"
	"time"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

func validComment() *model.Comment {
	now := time.Now()
	return &model.Comment{
		ID: model.NewCommentID(), WorkspaceID: "ws", PaperID: model.NewPaperID(), BlockID: model.NewBlockID(),
		Body: "hello", CreatedBy: model.Actor{Kind: model.ActorHuman, UserID: "u"}, CreatedAt: now, UpdatedAt: now,
	}
}

func TestCommentValidate(t *testing.T) {
	gt.NoError(t, validComment().Validate())

	for name, change := range map[string]func(c *model.Comment){
		"empty body":          func(c *model.Comment) { c.Body = "  \n" },
		"long body":           func(c *model.Comment) { c.Body = strings.Repeat("a", model.MaxCommentBody+1) },
		"no block":            func(c *model.Comment) { c.BlockID = "" },
		"reply with a block":  func(c *model.Comment) { c.ReplyTo = model.NewCommentID() },
		"long quote":          func(c *model.Comment) { c.Quote = strings.Repeat("a", 1025) },
		"resolved without by": func(c *model.Comment) { c.ResolvedAt = time.Now() },
		"empty exact":         func(c *model.Comment) { c.Selector = &model.CommentSelector{} },
		"long prefix": func(c *model.Comment) {
			c.Selector = &model.CommentSelector{Exact: "a", Prefix: strings.Repeat("あ", 33)}
		},
		"negative position": func(c *model.Comment) { c.Selector = &model.CommentSelector{Exact: "a", Position: -1} },
		"bad id":            func(c *model.Comment) { c.ID = "x" },
	} {
		t.Run(name, func(t *testing.T) {
			c := validComment()
			change(c)
			gt.Error(t, c.Validate())
		})
	}

	reply := validComment()
	reply.BlockID = ""
	reply.ReplyTo = model.NewCommentID()
	gt.NoError(t, reply.Validate())

	sel := validComment()
	sel.Selector = &model.CommentSelector{Exact: "18%", Prefix: strings.Repeat("あ", 32), Suffix: "", Position: 3}
	gt.NoError(t, sel.Validate())
}

func TestTruncateUTF8(t *testing.T) {
	gt.Equal(t, model.TruncateUTF8("abc", 5), "abc")
	gt.Equal(t, model.TruncateUTF8("あい", 4), "あ")
}

func TestCommentableBlock(t *testing.T) {
	gt.False(t, model.CommentableBlock(model.BlockTable))
	gt.False(t, model.CommentableBlock(model.BlockPaper))
	gt.True(t, model.CommentableBlock(model.BlockCode))
	gt.True(t, model.CommentSelectable(model.BlockHTMLPage))
	gt.False(t, model.CommentSelectable(model.BlockParagraph))
}
