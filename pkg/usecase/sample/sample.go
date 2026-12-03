// Package sample holds the sample papers that papers firestore reset --demo
// writes into each workspace after deleting every document. The definition is
// embedded in the binary and never changes at run time; the papers written
// from it are ordinary papers with nothing marking them as samples.
//
// Keep the samples showing what papers can do: when a block type, a paper
// kind or a markup feature is added, add it to a sample in the same change
// (see "Demo samples" in CLAUDE.md).
package sample

import (
	"embed"
	"encoding/json"
	"io/fs"
	"regexp"

	"github.com/m-mizutani/goerr/v2"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

//go:embed files
var files embed.FS

// HomeFile is the Markdown written into the body of the workspace's home.
const HomeFile = "home.md"

// Entry is one sample paper.
type Entry struct {
	// Key names the entry so that other entries can be its children.
	Key   string
	Title string
	// Icon is the paper's icon; empty leaves the default for its kind.
	Icon string
	Kind model.PaperKind
	// File is the body: Markdown for a blocks paper, an HTML document for
	// an HTML paper, and for a database a JSON Database (its batch).
	File string
	// Parent is the key of the parent entry, or "" for the home.
	Parent string
	// Databases are the sample databases an HTML paper is connected to,
	// by their keys.
	Databases []DatabaseLink
	// Ops is a JSON Batches file of block ops sent after the body and
	// before the comments, for what Markdown cannot say, such as the
	// background colours of blocks and table cells.
	Ops string
	// Comments is a JSON Batches file of comment ops (and the block ops
	// that mark ranges) sent last.
	Comments string
}

// Batches is a definition of ops sent to a sample after its body: batches
// sent one after another, as people and agents would send them. Where an op
// names a block (block_id, after), "text:<start>" is the block whose plain
// text starts so and "html_page" the HTML paper's block; "id:<ref>" anywhere
// is what a ref of an earlier batch named. An update or delete without
// base_rev is based on the block's current revision.
type Batches struct {
	Batches [][]json.RawMessage `json:"batches"`
}

// ReadBatches reads a file of op batches (Entry.Ops, Entry.Comments).
func ReadBatches(name string) (*Batches, error) {
	b, err := Read(name)
	if err != nil {
		return nil, err
	}
	var c Batches
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, goerr.Wrap(err, "failed to parse sample op batches", goerr.V("name", name))
	}
	if len(c.Batches) == 0 {
		return nil, goerr.New("a sample op batches file has no batches", goerr.V("name", name))
	}
	return &c, nil
}

// DatabaseLink connects an HTML sample to a sample database.
type DatabaseLink struct {
	Key   string
	Write bool
}

// Entries lists the sample papers. A parent comes before its children, and
// children appear in their parent's body in this order, after its Markdown.
func Entries() []Entry {
	return []Entry{
		{Key: "welcome", Title: "Welcome to papers", Icon: "👋", Kind: model.PaperKindBlocks, File: "welcome.md", Ops: "welcome.ops.json", Comments: "welcome.comments.json"},
		{Key: "agents", Title: "Working with AI agents", Icon: "🤖", Kind: model.PaperKindBlocks, File: "agents.md", Parent: "welcome"},
		{Key: "rich", Title: "Diagrams and rich blocks", Icon: "🎨", Kind: model.PaperKindBlocks, File: "rich.md"},
		{Key: "dashboard", Title: "Release dashboard", Kind: model.PaperKindHTML, File: "dashboard.html", Comments: "dashboard.comments.json"},
		{Key: "roadmap", Title: "Product roadmap", Kind: model.PaperKindDatabase, File: "roadmap.json"},
		{Key: "board", Title: "Roadmap board", Kind: model.PaperKindHTML, File: "board.html", Databases: []DatabaseLink{{Key: "roadmap", Write: true}}},
		{Key: "orders", Title: "Café orders", Icon: "☕", Kind: model.PaperKindDatabase, File: "orders.json"},
		{Key: "cafe", Title: "Café order app mock", Icon: "📱", Kind: model.PaperKindHTML, File: "cafe.html", Databases: []DatabaseLink{{Key: "orders", Write: true}}},
	}
}

// Database is the definition of a sample database: the ops of one batch
// sent to it, as an agent would send them (properties, elements and items,
// named by ref), and the Markdown bodies of some items by their ref.
type Database struct {
	Ops    []json.RawMessage `json:"ops"`
	Bodies map[string]string `json:"bodies"`
}

// ReadDatabase reads a database definition file.
func ReadDatabase(name string) (*Database, error) {
	b, err := Read(name)
	if err != nil {
		return nil, err
	}
	var d Database
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, goerr.Wrap(err, "failed to parse sample database", goerr.V("name", name))
	}
	if len(d.Ops) == 0 {
		return nil, goerr.New("a sample database has no ops", goerr.V("name", name))
	}
	return &d, nil
}

// Read returns a file of the definition by its path, such as "welcome.md"
// or "images/overview.png".
func Read(name string) ([]byte, error) {
	b, err := fs.ReadFile(files, "files/"+name)
	if err != nil {
		return nil, goerr.Wrap(err, "failed to read sample file", goerr.V("name", name))
	}
	return b, nil
}

// reImage finds Markdown images whose URL is a relative path: they name a
// file of the definition, stored as an attachment of the paper.
var reImage = regexp.MustCompile(`!\[[^\]]*\]\((images/[^)\s]+)\)`)

// Images lists the image files a Markdown body refers to, in order and
// without duplicates.
func Images(markdown string) []string {
	var out []string
	seen := map[string]bool{}
	for _, m := range reImage.FindAllStringSubmatch(markdown, -1) {
		if !seen[m[1]] {
			seen[m[1]] = true
			out = append(out, m[1])
		}
	}
	return out
}
