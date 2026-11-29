package markup_test

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/markup"
)

type markupCase struct {
	In         string `json:"in"`
	Normalized string `json:"normalized"`
	Plain      string `json:"plain"`
	Error      bool   `json:"error"`
}

// The same cases run in frontend/src/markup/markup.test.ts so that the
// server and the editor agree on every spelling.
func loadCases(t *testing.T) []markupCase {
	t.Helper()
	data, err := os.ReadFile("../../../testdata/markup/cases.json")
	gt.NoError(t, err).Required()
	var cases []markupCase
	gt.NoError(t, json.Unmarshal(data, &cases)).Required()
	return cases
}

func TestNormalizeSharedCases(t *testing.T) {
	for _, c := range loadCases(t) {
		t.Run(c.In, func(t *testing.T) {
			got, err := markup.Normalize(c.In)
			if c.Error {
				gt.Error(t, err)
				return
			}
			gt.NoError(t, err)
			gt.Equal(t, got, c.Normalized)
			gt.Equal(t, markup.PlainText(c.In), c.Plain)

			// canonical text is a fixed point and keeps the same plain text
			again := gt.R1(markup.Normalize(got)).NoError(t)
			gt.Equal(t, again, got)
			gt.Equal(t, markup.PlainText(got), c.Plain)
		})
	}
}

func TestPaletteRejectsUnknownColours(t *testing.T) {
	_, err := markup.Parse("[x]{.teal}")
	gt.Error(t, err)
	gt.True(t, len(markup.Palette) == 9)
}

const (
	commentA = "1aCommentAAAAAAAAAAAAA"
	commentB = "1bCommentBBBBBBBBBBBBB"
)

func TestCommentNodes(t *testing.T) {
	nodes := gt.R1(markup.Parse("[**a**]{comment=" + commentA + "}")).NoError(t)
	gt.A(t, nodes).Length(1)
	gt.Equal(t, nodes[0].Kind, markup.KindComment)
	gt.Equal(t, nodes[0].CommentID, commentA)
	gt.Equal(t, nodes[0].Children[0].Kind, markup.KindBold)
}

func TestComments(t *testing.T) {
	src := "[goes ]{comment=" + commentB + "}[[live at]{comment=" + commentB + "}]{comment=" + commentA + "}[ 10:00]{comment=" + commentB + "}"
	got := markup.Comments(src)
	gt.A(t, got).Length(2)
	gt.Equal(t, got[0], markup.CommentRange{ID: commentB, Text: "goes live at 10:00"})
	gt.Equal(t, got[1], markup.CommentRange{ID: commentA, Text: "live at"})
	gt.A(t, markup.Comments("no comments")).Length(0)
	gt.A(t, markup.Comments("[a]{comment=ref:c1}")).Length(0)
}

func TestMapComments(t *testing.T) {
	t.Run("replaces refs with issued IDs", func(t *testing.T) {
		got := markup.MapComments("Confirm the [**rollback plan**]{comment=ref:c1} now", func(old string) string {
			gt.Equal(t, old, "ref:c1")
			return commentA
		})
		gt.Equal(t, got, "Confirm the [**rollback plan**]{comment="+commentA+"} now")
	})
	t.Run("removes spans mapped to empty, keeping the text", func(t *testing.T) {
		src := "a [b]{comment=" + commentA + "} [c]{comment=" + commentB + "}"
		got := markup.MapComments(src, func(old string) string {
			if old == commentA {
				return ""
			}
			return old
		})
		gt.Equal(t, got, "a b [c]{comment="+commentB+"}")
	})
	t.Run("leaves text without comments as is", func(t *testing.T) {
		gt.Equal(t, markup.MapComments("a * b", func(string) string { return "" }), "a * b")
	})
	t.Run("re-sorts nesting after renaming", func(t *testing.T) {
		src := "[[a]{comment=ref:y}]{comment=ref:x}"
		got := markup.MapComments(src, func(old string) string {
			if old == "ref:x" {
				return commentB
			}
			return commentA
		})
		gt.Equal(t, got, "[[a]{comment="+commentB+"}]{comment="+commentA+"}")
	})
}
