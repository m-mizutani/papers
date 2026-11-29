package model

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/m-mizutani/goerr/v2"
)

// CommentID identifies a comment within its paper.
type CommentID string

func (x CommentID) String() string { return string(x) }

func NewCommentID() CommentID { return CommentID(newID()) }

// Limits of a comment's values.
const (
	MaxCommentBody      = 8 << 10
	MaxCommentQuote     = 1 << 10
	MaxCommentBlockText = 1 << 10
	MaxSelectorExact    = 1 << 10
	// MaxSelectorContext is how many characters Prefix and Suffix hold.
	MaxSelectorContext = 32
)

// Comment is what a person or AI wrote about a block (model.md D25). A first
// comment (ReplyTo empty) belongs to a block and may name a range of its
// text; a reply names its first comment and has no block, range or
// resolved state of its own.
type Comment struct {
	ID          CommentID   `json:"id"`
	WorkspaceID WorkspaceID `json:"workspace_id"`
	PaperID     PaperID     `json:"paper_id"`
	// BlockID is the block a first comment belongs to. It changes only
	// when the range's span moves to another block.
	BlockID BlockID `json:"block_id,omitempty"`
	// ReplyTo is the first comment a reply answers.
	ReplyTo CommentID `json:"reply_to,omitempty"`
	// Body is normalized inline markup with mentions and line breaks.
	Body string `json:"body"`
	// Quote is the plain text of the range when it was written (empty for
	// the whole block). It is shown once the range is gone and is never
	// used to find the range.
	Quote string `json:"quote,omitempty"`
	// Selector names a range in the shown text of an html_page, html or
	// svg block.
	Selector *CommentSelector `json:"selector,omitempty"`
	// BlockText is the plain text of the block, written when the block is
	// deleted.
	BlockText string `json:"block_text,omitempty"`

	ResolvedAt time.Time `json:"resolved_at,omitzero"`
	ResolvedBy *Actor    `json:"resolved_by,omitempty"`

	CreatedBy Actor     `json:"created_by"`
	CreatedAt time.Time `json:"created_at"`
	// UpdatedAt changes with the body and the resolved state; the change
	// feed applies the newer one.
	UpdatedAt time.Time `json:"updated_at"`
}

// CommentSelector finds a range in the shown text of a document: the text
// nodes under body in document order, outside script, style, template and
// noscript.
type CommentSelector struct {
	Exact  string `json:"exact"`
	Prefix string `json:"prefix"`
	Suffix string `json:"suffix"`
	// Position is where Exact started in the shown text, in characters
	// (UTF-16 code units, as the browser counts them).
	Position int `json:"position"`
}

// IsReply reports whether c answers another comment.
func (c *Comment) IsReply() bool { return c.ReplyTo != "" }

// Resolved reports whether a first comment is resolved.
func (c *Comment) Resolved() bool { return !c.ResolvedAt.IsZero() }

// Validate checks the selector's limits.
func (s *CommentSelector) Validate() error {
	if s.Exact == "" || len(s.Exact) > MaxSelectorExact {
		return goerr.Wrap(ErrInvalidArgument, "selector.exact must be 1 to 1024 bytes", goerr.V("length", len(s.Exact)))
	}
	if utf8.RuneCountInString(s.Prefix) > MaxSelectorContext || utf8.RuneCountInString(s.Suffix) > MaxSelectorContext {
		return goerr.Wrap(ErrInvalidArgument, "selector.prefix and selector.suffix hold at most 32 characters")
	}
	if s.Position < 0 {
		return goerr.Wrap(ErrInvalidArgument, "selector.position must not be negative", goerr.V("position", s.Position))
	}
	return nil
}

// ValidateCommentBody checks a body's length: 1 to 8 KiB, not only spaces.
func ValidateCommentBody(body string) error {
	if strings.TrimSpace(body) == "" {
		return goerr.Wrap(ErrInvalidArgument, "comment body is empty")
	}
	if len(body) > MaxCommentBody {
		return goerr.Wrap(ErrInvalidArgument, "comment body is longer than 8 KiB", goerr.V("length", len(body)))
	}
	return nil
}

// TruncateUTF8 cuts s to at most n bytes at a character boundary.
func TruncateUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func (c *Comment) Validate() error {
	if !ValidID(string(c.ID)) || c.WorkspaceID == "" || c.PaperID == "" {
		return goerr.Wrap(ErrInvalidArgument, "comment id, workspace id and paper id are required", goerr.V("id", c.ID))
	}
	if err := ValidateCommentBody(c.Body); err != nil {
		return err
	}
	if c.IsReply() {
		if c.BlockID != "" || c.Quote != "" || c.Selector != nil || c.BlockText != "" || c.Resolved() || c.ResolvedBy != nil {
			return goerr.Wrap(ErrInvalidArgument, "a reply has no block, range, block text or resolved state", goerr.V("id", c.ID))
		}
		if c.ReplyTo == c.ID {
			return goerr.Wrap(ErrInvalidArgument, "a comment cannot answer itself", goerr.V("id", c.ID))
		}
	} else if c.BlockID == "" {
		return goerr.Wrap(ErrInvalidArgument, "a first comment belongs to a block", goerr.V("id", c.ID))
	}
	if len(c.Quote) > MaxCommentQuote || len(c.BlockText) > MaxCommentBlockText {
		return goerr.Wrap(ErrInvalidArgument, "comment quote or block text is longer than 1 KiB", goerr.V("id", c.ID))
	}
	if c.Selector != nil {
		if err := c.Selector.Validate(); err != nil {
			return err
		}
	}
	if c.Resolved() != (c.ResolvedBy != nil) {
		return goerr.Wrap(ErrInvalidArgument, "resolved_at and resolved_by go together", goerr.V("id", c.ID))
	}
	if c.ResolvedBy != nil {
		if err := c.ResolvedBy.Validate(); err != nil {
			return goerr.Wrap(err, "invalid resolver")
		}
	}
	if err := c.CreatedBy.Validate(); err != nil {
		return goerr.Wrap(err, "invalid comment writer")
	}
	if c.CreatedAt.IsZero() || c.UpdatedAt.IsZero() {
		return goerr.Wrap(ErrInvalidArgument, "comment times are required", goerr.V("id", c.ID))
	}
	return nil
}

// CommentableBlock reports whether a first comment may belong to a block of
// type t: every type but table and paper.
func CommentableBlock(t BlockType) bool { return t != BlockTable && t != BlockPaper }

// CommentSelectable reports whether comments on blocks of type t name their
// range with a Selector (the document is shown in a sandboxed frame).
func CommentSelectable(t BlockType) bool {
	return t == BlockHTMLPage || t == BlockHTML || t == BlockSVG
}
