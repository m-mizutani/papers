package http_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

type commentJSON struct {
	ID        model.CommentID `json:"id"`
	BlockID   model.BlockID   `json:"block_id"`
	ReplyTo   model.CommentID `json:"reply_to"`
	Body      string          `json:"body"`
	Quote     string          `json:"quote"`
	BlockText string          `json:"block_text"`
	Place     string          `json:"place"`
	Version   int             `json:"version"`
	CreatedAt string          `json:"created_at"`
	UpdatedAt string          `json:"updated_at"`
}

type commentsJSON struct {
	Comments []commentJSON `json:"comments"`
}

func firstBlock(t *testing.T, c *client, paper model.PaperID) (model.BlockID, int64) {
	t.Helper()
	var page struct {
		Blocks []struct {
			ID   model.BlockID `json:"id"`
			Rev  int64         `json:"rev"`
			Type string        `json:"type"`
		} `json:"blocks"`
	}
	c.expect("GET", "/api/v1/workspaces/team/papers/"+string(paper)+"/blocks", nil, http.StatusOK, &page)
	for _, b := range page.Blocks {
		if b.Type == "paragraph" || b.Type == "numbered_list_item" {
			return b.ID, b.Rev
		}
	}
	t.Fatal("no text block")
	return "", 0
}

// TestCommentAPI covers the list, the batch result and access (T30).
func TestCommentAPI(t *testing.T) {
	ts := newTestServer(t, false)
	alice, _, _, paper := setupPaper(t, ts)
	block, rev := firstBlock(t, alice, paper)
	path := "/api/v1/workspaces/team/papers/" + string(paper)

	var res struct {
		Refs     map[string]string `json:"refs"`
		Comments []commentJSON     `json:"comments"`
	}
	alice.expect("POST", path+"/ops", map[string]any{"ops": []map[string]any{
		{"op": "update", "block_id": block, "base_rev": rev, "content": "[check]{comment=ref:c1}"},
		{"op": "insert_comment", "ref": "c1", "block_id": block, "body": "Check what?"},
	}}, http.StatusOK, &res)
	gt.A(t, res.Comments).Length(1)
	id := res.Comments[0].ID
	gt.Equal(t, string(id), res.Refs["c1"])
	alice.expect("POST", path+"/ops", map[string]any{"ops": []map[string]any{
		{"op": "insert_comment", "reply_to": string(id), "body": "The logs."},
	}}, http.StatusOK, nil)

	var list commentsJSON
	alice.expect("GET", path+"/comments", nil, http.StatusOK, &list)
	gt.A(t, list.Comments).Length(2)
	gt.Equal(t, list.Comments[0].ID, id)
	gt.Equal(t, list.Comments[0].Place, "range")
	gt.Equal(t, list.Comments[0].Quote, "check")
	gt.Equal(t, list.Comments[1].ReplyTo, id)
	gt.Equal(t, list.Comments[1].Place, "")

	// a hidden paper is not found
	var memo model.Paper
	alice.expect("POST", "/api/v1/workspaces/team/papers", map[string]any{"title": "Memo", "visibility": "private"}, http.StatusCreated, &memo)
	bob := ts.login("bob@example.com")
	bob.expect("GET", "/api/v1/workspaces/team/papers/"+string(memo.ID)+"/comments", nil, http.StatusNotFound, nil)
	// bob may not edit alice's comment
	bob.expect("POST", path+"/ops", map[string]any{"ops": []map[string]any{
		{"op": "update_comment", "comment_id": string(id), "body": "x"},
	}}, http.StatusForbidden, nil)
}

// TestMCPComments lists and writes comments through MCP (T18, T31).
func TestMCPComments(t *testing.T) {
	ts := newTestServer(t, false)
	alice, _, ws, paper := setupPaper(t, ts)
	block, rev := firstBlock(t, alice, paper)
	agent := ts.token(alice, model.TokenAgent, model.ScopeWrite)
	session := connectMCP(t, ts, agent.bearer)

	type writeOut struct {
		Refs     map[string]string `json:"refs"`
		Comments []commentJSON     `json:"comments"`
		OnGone   []struct {
			BlockID model.BlockID `json:"block_id"`
			Count   int           `json:"count"`
		} `json:"comments_on_deleted_blocks"`
		Note string `json:"comments_note"`
	}
	out, ok := callTool[writeOut](t, session, "papers_write", map[string]any{"workspace_id": ws, "paper": string(paper), "ops": []map[string]any{
		{"op": "insert_comment", "block_id": string(block), "body": "Is this step needed?"},
	}})
	gt.True(t, ok)
	gt.A(t, out.Comments).Length(1)

	list, ok := callTool[commentsJSON](t, session, "papers_list_comments", map[string]any{"workspace_id": ws, "paper_id": string(paper)})
	gt.True(t, ok)
	gt.A(t, list.Comments).Length(1)
	gt.Equal(t, list.Comments[0].Place, "block")

	out, ok = callTool[writeOut](t, session, "papers_write", map[string]any{"workspace_id": ws, "paper": string(paper), "ops": []map[string]any{
		{"op": "delete", "block_id": string(block), "base_rev": rev},
	}})
	gt.True(t, ok)
	gt.A(t, out.OnGone).Length(1)
	gt.Equal(t, out.OnGone[0].Count, 1)
	gt.True(t, strings.Contains(out.Note, "Deleted"))

	type guide struct {
		Guide string `json:"guide"`
	}
	g, ok := callTool[guide](t, session, "papers_guide", map[string]any{})
	gt.True(t, ok)
	gt.True(t, strings.Contains(g.Guide, "insert_comment"))
	gt.True(t, strings.Contains(g.Guide, "{comment=ref:c1}"))
}
