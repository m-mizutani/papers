package http_test

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
	"github.com/m-mizutani/papers/pkg/service/workspace"
)

type access struct {
	Write struct {
		Body    bool `json:"body"`
		Comment bool `json:"comment"`
		HTML    bool `json:"html"`
	} `json:"write"`
}

func (a access) triple() [3]bool { return [3]bool{a.Write.Body, a.Write.Comment, a.Write.HTML} }

// newRestrictedServer serves "team", where bob may only read and comment
// and nobody may write HTML, and "other", open to everyone.
func newRestrictedServer(t *testing.T) *testServer {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"team.toml":  "[workspace]\nid = \"team\"\nname = \"Team\"\n[authz]\npolicy = [\"team.rego\"]\n",
		"team.rego":  "package papers.authz\n\nallow := true\n\ndeny.write.body if input.user.email == \"bob@example.com\"\n\ndeny.write.html := true\n",
		"other.toml": "[workspace]\nid = \"other\"\nname = \"Other\"\n",
	}
	for name, body := range files {
		gt.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600)).Required()
	}
	wss := gt.R1(workspace.Load(context.Background(), dir, "")).NoError(t)
	return newTestServerWorkspaces(t, authGoogle, nil, nil, wss)
}

func TestWorkspaceAccessAPI(t *testing.T) {
	// T18: each workspace carries what the caller may write
	ts := newRestrictedServer(t)
	alice, bob := ts.login("alice@example.com"), ts.login("bob@example.com")
	type list struct {
		Workspaces []struct {
			ID     model.WorkspaceID `json:"id"`
			Access access            `json:"access"`
		} `json:"workspaces"`
	}
	byID := func(c *client) map[model.WorkspaceID][3]bool {
		var l list
		c.expect("GET", "/api/v1/workspaces", nil, http.StatusOK, &l)
		out := map[model.WorkspaceID][3]bool{}
		for _, w := range l.Workspaces {
			out[w.ID] = w.Access.triple()
		}
		return out
	}
	gt.Equal(t, byID(alice), map[model.WorkspaceID][3]bool{"team": {true, true, false}, "other": {true, true, true}})
	gt.Equal(t, byID(bob), map[model.WorkspaceID][3]bool{"team": {false, true, false}, "other": {true, true, true}})

	var one struct {
		Access access `json:"access"`
	}
	bob.expect("GET", "/api/v1/workspaces/team", nil, http.StatusOK, &one)
	gt.Equal(t, one.Access.triple(), [3]bool{false, true, false})

	// a forbidden write is 403 permission_denied
	home := homeOf(bob, "team")
	resp := bob.do("POST", "/api/v1/workspaces/team/papers/"+string(home)+"/ops", map[string]any{"ops": []map[string]any{
		{"op": "insert", "type": "paragraph", "content": "x"},
	}})
	gt.Equal(t, resp.StatusCode, http.StatusForbidden)
	_ = resp.Body.Close()

	// a read-only token: all false
	ro := ts.token(alice, model.TokenPersonal, model.ScopeRead)
	gt.Equal(t, byID(ro), map[model.WorkspaceID][3]bool{"team": {false, false, false}, "other": {false, false, false}})
}

func TestWorkspaceAccessMCP(t *testing.T) {
	// T19: the MCP list of workspaces carries the same access
	ts := newRestrictedServer(t)
	bob := ts.login("bob@example.com")
	agent := ts.token(bob, model.TokenAgent, model.ScopeWrite)
	session := connectMCP(t, ts, agent.bearer)
	type out struct {
		Workspaces []struct {
			ID     model.WorkspaceID `json:"id"`
			Access access            `json:"access"`
		} `json:"workspaces"`
	}
	o, ok := callTool[out](t, session, "papers_list_workspaces", map[string]any{})
	gt.True(t, ok)
	got := map[model.WorkspaceID][3]bool{}
	for _, w := range o.Workspaces {
		got[w.ID] = w.Access.triple()
	}
	gt.Equal(t, got, map[model.WorkspaceID][3]bool{"team": {false, true, false}, "other": {true, true, true}})
}
