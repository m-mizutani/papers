package model

import (
	"encoding/json"
	"slices"
)

// WorkspaceAccess is what one user may do in one workspace: the workspace's
// rule (allow), less the writes its deny.write rules forbid. Writing HTML
// is part of writing the body, so a forbidden body forbids HTML too.
type WorkspaceAccess struct {
	// Read is allow: the user may use the workspace at all.
	Read bool
	// WriteBody is every write but comments and HTML: blocks, titles,
	// icons, versions, moves, archive, trash, uploads.
	WriteBody bool
	// WriteComment is writing comments (insert, update, delete, resolve).
	WriteComment bool
	// WriteHTML is writing what runs scripts: HTML papers and html and svg
	// blocks.
	WriteHTML bool
}

// AccessDenials are the deny.write rules of a workspace's policy.
type AccessDenials struct {
	Body    bool
	Comment bool
	HTML    bool
}

// FullAccess is everything: a workspace without a rule, or allow with no
// denial.
func FullAccess() WorkspaceAccess {
	return WorkspaceAccess{Read: true, WriteBody: true, WriteComment: true, WriteHTML: true}
}

// NewWorkspaceAccess combines allow and the denials.
func NewWorkspaceAccess(allow bool, deny AccessDenials) WorkspaceAccess {
	a := WorkspaceAccess{Read: allow}
	a.WriteBody = a.Read && !deny.Body
	a.WriteComment = a.Read && !deny.Comment
	a.WriteHTML = a.WriteBody && !deny.HTML
	return a
}

// ReadOnly keeps only Read.
func (a WorkspaceAccess) ReadOnly() WorkspaceAccess {
	return WorkspaceAccess{Read: a.Read}
}

type workspaceAccessJSON struct {
	Write struct {
		Body    bool `json:"body"`
		Comment bool `json:"comment"`
		HTML    bool `json:"html"`
	} `json:"write"`
}

// MarshalJSON writes {"write": {"body", "comment", "html"}}; reading is
// implied by the workspace being listed at all.
func (a WorkspaceAccess) MarshalJSON() ([]byte, error) {
	var v workspaceAccessJSON
	v.Write.Body, v.Write.Comment, v.Write.HTML = a.WriteBody, a.WriteComment, a.WriteHTML
	return json.Marshal(v)
}

// UnmarshalJSON reads what MarshalJSON writes (Read becomes true).
func (a *WorkspaceAccess) UnmarshalJSON(b []byte) error {
	var v workspaceAccessJSON
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	*a = WorkspaceAccess{Read: true, WriteBody: v.Write.Body, WriteComment: v.Write.Comment, WriteHTML: v.Write.HTML}
	return nil
}

// RunsScripts reports whether blocks of the type hold HTML or SVG that
// runs in a sandboxed frame (writing them is writing HTML).
func (t BlockType) RunsScripts() bool {
	return t == BlockHTML || t == BlockSVG || t == BlockHTMLPage
}

// WritesHTML reports whether writing after over before (nil for a new
// block) writes HTML: the result runs scripts and is new, or its type, its
// HTML, its document or its database connections changed. Changing only
// the values of its fields, its position or its background does not.
func WritesHTML(before, after *Block) bool {
	if after == nil || !after.Type.RunsScripts() {
		return false
	}
	if before == nil {
		return true
	}
	return before.Type != after.Type || before.Content != after.Content ||
		before.Props.AttachmentID != after.Props.AttachmentID ||
		!slices.Equal(before.Props.Databases, after.Props.Databases)
}
