package http_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

func TestUpdateMe(t *testing.T) {
	// T52
	ts := newTestServer(t, false)
	alice := ts.login("alice@example.com")
	var u model.User
	alice.expect("PUT", "/api/v1/me", map[string]any{"time_zone": "Asia/Tokyo"}, http.StatusOK, &u)
	gt.Equal(t, u.TimeZone, "Asia/Tokyo")
	var me struct {
		User struct {
			TimeZone string `json:"time_zone"`
		} `json:"user"`
	}
	alice.expect("GET", "/api/auth/me", nil, http.StatusOK, &me)
	gt.Equal(t, me.User.TimeZone, "Asia/Tokyo")
	alice.expect("PUT", "/api/v1/me", map[string]any{"time_zone": "Mars/Base"}, http.StatusBadRequest, nil)
	ro := ts.token(alice, model.TokenPersonal, model.ScopeRead)
	ro.expect("PUT", "/api/v1/me", map[string]any{"time_zone": "UTC"}, http.StatusForbidden, nil)
}

func TestMCPPropertyTypes(t *testing.T) {
	// T54 and the values papers_read returns for the new types
	ts := newTestServer(t, false)
	alice := ts.login("alice@example.com")
	alice.expect("PUT", "/api/v1/me", map[string]any{"time_zone": "Asia/Tokyo"}, http.StatusOK, nil)
	agent := ts.token(alice, model.TokenAgent, model.ScopeWrite)
	session := connectMCP(t, ts, agent.bearer)

	type guideOut struct {
		Guide    string `json:"guide"`
		TimeZone string `json:"time_zone"`
	}
	g, ok := callTool[guideOut](t, session, "papers_guide", map[string]any{})
	gt.True(t, ok)
	gt.Equal(t, g.TimeZone, "Asia/Tokyo")
	gt.True(t, strings.Contains(g.Guide, "with Z or an offset"))

	base := "/api/v1/workspaces/team/papers"
	var db model.Paper
	alice.expect("POST", base, map[string]any{"title": "Projects", "parent": string(homeOf(alice, ws)), "kind": "database"}, http.StatusCreated, &db)
	var notes model.Paper
	alice.expect("POST", base, map[string]any{"title": "Notes", "parent": string(homeOf(alice, ws))}, http.StatusCreated, &notes)
	var res struct {
		Refs map[string]string `json:"refs"`
	}
	alice.expect("POST", base+"/"+string(db.ID)+"/ops", map[string]any{"ops": []map[string]any{
		{"op": "add_property", "name": "Estimate", "property_type": "number", "ref": "n"},
		{"op": "add_property", "name": "Related", "property_type": "relation", "ref": "r"},
		{"op": "add_property", "name": "Created by", "property_type": "created_by", "ref": "c"},
		{"op": "add_property", "name": "Created at", "property_type": "created_at", "ref": "a"},
		{"op": "insert_item", "title": "One", "set": map[string]any{"ref:n": 1200, "ref:r": []string{string(notes.ID)}}},
	}}, http.StatusOK, &res)

	var page struct {
		Items []struct {
			Values []struct {
				PropertyID model.PropertyID `json:"property_id"`
				Value      any              `json:"value"`
			} `json:"values"`
		} `json:"items"`
		Papers map[model.PaperID]struct {
			Title string `json:"title"`
		} `json:"papers"`
	}
	alice.expect("GET", base+"/"+string(db.ID)+"/items", nil, http.StatusOK, &page)
	gt.A(t, page.Items).Length(1)
	gt.A(t, page.Items[0].Values).Length(2)
	gt.Equal(t, page.Papers[notes.ID].Title, "Notes")

	type readOut struct {
		Items []struct {
			Values []struct {
				Property string `json:"property"`
				Value    any    `json:"value"`
			} `json:"values"`
		} `json:"items"`
	}
	rp, ok := callTool[readOut](t, session, "papers_read", map[string]any{"workspace_id": ws, "paper": string(db.ID)})
	gt.True(t, ok)
	gt.A(t, rp.Items).Length(1)
	got := map[string]any{}
	for _, v := range rp.Items[0].Values {
		got[v.Property] = v.Value
	}
	gt.Equal(t, got["Estimate"], any(1200.0))
	gt.Equal(t, got["Related"], any([]any{map[string]any{"id": string(notes.ID), "title": "Notes"}}))
	gt.Equal(t, got["Created by"], any("alice"))
	s, _ := got["Created at"].(string)
	gt.True(t, strings.HasSuffix(s, "Z")).Describef("created at: %v", got["Created at"])
}
