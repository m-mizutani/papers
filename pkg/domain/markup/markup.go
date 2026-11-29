// Package markup reads and writes the inline text of papers' blocks:
// Markdown emphasis, code and links, Pandoc-style spans for colour
// ([text]{.red}, [text]{.bg-yellow}) and mentions of users
// ([@name]{user=ID}) and the ranges comments name ([text]{comment=ID}).
//
// The grammar is closed: only the constructs below are recognised and
// anything else is plain text. Normalize writes the text back in one
// canonical spelling so that equal-looking text is an equal string, which
// conflict detection relies on. The frontend has a twin implementation
// (frontend/src/markup) and both run testdata/markup/cases.json.
package markup

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/m-mizutani/goerr/v2"
)

// Kind is the kind of a node.
type Kind string

const (
	KindText   Kind = "text"
	KindBold   Kind = "bold"
	KindItalic Kind = "italic"
	KindStrike Kind = "strike"
	KindCode   Kind = "code"
	KindLink   Kind = "link"
	KindSpan   Kind = "span"
	// KindMention is a mention of a user: [@name]{user=ID}. It has no
	// children; Name is the name written with it (without the "@").
	KindMention Kind = "mention"
	// KindComment is the range a comment names: [text]{comment=ID}.
	// Normalizing puts comment nodes outside every other format, nested
	// by CommentID ascending from the outside.
	KindComment Kind = "comment"
)

// Node is one piece of inline text.
type Node struct {
	Kind     Kind    `json:"kind"`
	Text     string  `json:"text,omitempty"`     // text and code
	Children []*Node `json:"children,omitempty"` // formatting nodes
	URL      string  `json:"url,omitempty"`      // link
	Color    string  `json:"color,omitempty"`    // span
	Bg       string  `json:"bg,omitempty"`       // span
	UserID   string  `json:"user_id,omitempty"`  // mention
	Name     string  `json:"name,omitempty"`     // mention
	// CommentID is the ID of the comment whose range this is.
	CommentID string `json:"comment_id,omitempty"` // comment
}

// ValidUserID reports whether id looks like a papers ID: 22 characters of
// base62. The markup does not check that the user exists.
func ValidUserID(id string) bool {
	if len(id) != 22 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if (c < '0' || c > '9') && (c < 'A' || c > 'Z') && (c < 'a' || c > 'z') {
			return false
		}
	}
	return true
}

// mentionNode reads the label and the attributes of [label]{attrs} as a
// mention, or returns nil when they are not one.
func mentionNode(label, attrs string) *Node {
	fields := strings.Fields(attrs)
	if len(fields) != 1 || !strings.HasPrefix(fields[0], "user=") {
		return nil
	}
	id := strings.TrimPrefix(fields[0], "user=")
	if !ValidUserID(id) {
		return nil
	}
	var sb strings.Builder
	for i := 0; i < len(label); i++ {
		if label[i] == '\\' && i+1 < len(label) && isPunct(label[i+1]) {
			i++
		}
		sb.WriteByte(label[i])
	}
	name := strings.TrimPrefix(sb.String(), "@")
	if strings.TrimSpace(name) == "" || strings.ContainsAny(name, "\n\r") {
		return nil
	}
	return &Node{Kind: KindMention, UserID: id, Name: name}
}

// commentNode reads the attributes of [label]{attrs} as a comment's
// range, or returns nil when they are not one: exactly one attribute
// comment=ID with a valid ID (or, when refs is set, comment=ref:name).
func commentNode(attrs string, refs bool) *Node {
	fields := strings.Fields(attrs)
	if len(fields) != 1 || !strings.HasPrefix(fields[0], "comment=") {
		return nil
	}
	id := strings.TrimPrefix(fields[0], "comment=")
	if !ValidUserID(id) && (!refs || !strings.HasPrefix(id, "ref:") || len(id) == len("ref:")) {
		return nil
	}
	return &Node{Kind: KindComment, CommentID: id}
}

// Palette is the set of named colours. Each theme maps a name to a colour
// that reads well on it.
var Palette = []string{"gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"}

func inPalette(name string) bool {
	for _, p := range Palette {
		if p == name {
			return true
		}
	}
	return false
}

// ErrInvalid is returned for text that uses an unknown colour.
var ErrInvalid = goerr.New("invalid inline markup")

// Parse reads src. It fails only on spans with classes outside the palette;
// unmatched delimiters are plain text.
func Parse(src string) ([]*Node, error) {
	return parse(src, false)
}

func parse(src string, refs bool) ([]*Node, error) {
	p := &parser{refs: refs}
	nodes := p.parse(src)
	if p.err != nil {
		return nil, p.err
	}
	return normalizeNodes(nodes), nil
}

// normalizeNodes is the canonical form of parsed nodes: formatting merged,
// comments outermost, and emphasis that a comment cut keeps its spaces
// outside its delimiters (so that the result reads back the same).
func normalizeNodes(nodes []*Node) []*Node {
	nodes = merge(nodes)
	if !hasComment(nodes) {
		return nodes
	}
	return merge(trimEmphasis(liftComments(nodes)))
}

// trimEmphasis moves the spaces at the start and end of bold, italic and
// strike out of them: "**a **" would not read as bold.
func trimEmphasis(nodes []*Node) []*Node {
	var out []*Node
	for _, n := range nodes {
		n.Children = trimEmphasis(n.Children)
		if n.Kind != KindBold && n.Kind != KindItalic && n.Kind != KindStrike || len(n.Children) == 0 {
			out = append(out, n)
			continue
		}
		var lead, trail string
		if first := n.Children[0]; first.Kind == KindText {
			t := strings.TrimLeftFunc(first.Text, unicode.IsSpace)
			lead = first.Text[:len(first.Text)-len(t)]
			first.Text = t
		}
		if last := n.Children[len(n.Children)-1]; last.Kind == KindText {
			t := strings.TrimRightFunc(last.Text, unicode.IsSpace)
			trail = last.Text[len(t):]
			last.Text = t
		}
		if lead != "" {
			out = append(out, &Node{Kind: KindText, Text: lead})
		}
		out = append(out, n)
		if trail != "" {
			out = append(out, &Node{Kind: KindText, Text: trail})
		}
	}
	return out
}

// CommentRange is the text a comment's spans hold in one block.
type CommentRange struct {
	ID   string
	Text string // the plain text of its spans, joined in order
}

// Comments returns the comments src names, in the order their first span
// appears, with the plain text of their spans. Invalid markup names none.
func Comments(src string) []CommentRange {
	if !strings.Contains(src, "comment=") {
		return nil
	}
	nodes, err := Parse(src)
	if err != nil {
		return nil
	}
	var out []CommentRange
	index := map[string]int{}
	var walk func(nodes []*Node)
	walk = func(nodes []*Node) {
		for _, n := range nodes {
			if n.Kind == KindComment {
				var sb strings.Builder
				plain(&sb, n.Children)
				if i, ok := index[n.CommentID]; ok {
					out[i].Text += sb.String()
				} else {
					index[n.CommentID] = len(out)
					out = append(out, CommentRange{ID: n.CommentID, Text: sb.String()})
				}
			}
			walk(n.Children)
		}
	}
	walk(nodes)
	return out
}

// MapComments rewrites the comment IDs of src's spans: each span's ID
// becomes f(ID), and a span for which f returns "" is removed, keeping its
// text. IDs of the form ref:name are read too, so that a batch can replace
// them with the IDs it issues. The result is normalized; src that does not
// parse is returned as is.
func MapComments(src string, f func(old string) string) string {
	if !strings.Contains(src, "comment=") {
		return src
	}
	nodes, err := parse(src, true)
	if err != nil {
		return src
	}
	var walk func(nodes []*Node) []*Node
	walk = func(nodes []*Node) []*Node {
		var out []*Node
		for _, n := range nodes {
			n.Children = walk(n.Children)
			if n.Kind == KindComment {
				n.CommentID = f(n.CommentID)
				if n.CommentID == "" {
					out = append(out, n.Children...)
					continue
				}
			}
			out = append(out, n)
		}
		return out
	}
	return Render(normalizeNodes(walk(nodes)))
}

// liftComments moves comment nodes outside every other format: the text is
// cut where the set of comments over it changes, each piece keeps its own
// formats, and the comments are rebuilt around the pieces, the lowest ID
// outermost. Neighbouring pieces under the same comment share one node.
func liftComments(nodes []*Node) []*Node {
	if !hasComment(nodes) {
		return nodes
	}
	return buildComments(splitComments(nodes, nil), 0)
}

func hasComment(nodes []*Node) bool {
	for _, n := range nodes {
		if n.Kind == KindComment || hasComment(n.Children) {
			return true
		}
	}
	return false
}

// piece is a node without comments and the sorted IDs of the comments
// over it.
type piece struct {
	ids  []string
	node *Node
}

func withID(ids []string, id string) []string {
	out := make([]string, 0, len(ids)+1)
	added := false
	for _, x := range ids {
		if x == id {
			return ids
		}
		if !added && id < x {
			out = append(out, id)
			added = true
		}
		out = append(out, x)
	}
	if !added {
		out = append(out, id)
	}
	return out
}

func sameIDs(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func splitComments(nodes []*Node, ids []string) []piece {
	var out []piece
	for _, n := range nodes {
		switch {
		case n.Kind == KindComment:
			out = append(out, splitComments(n.Children, withID(ids, n.CommentID))...)
		case n.Kind != KindText && n.Kind != KindCode && n.Kind != KindMention:
			// a format: each run of children under the same comments gets
			// its own copy of the format.
			inner := splitComments(n.Children, ids)
			for i := 0; i < len(inner); {
				j := i + 1
				for j < len(inner) && sameIDs(inner[j].ids, inner[i].ids) {
					j++
				}
				cp := *n
				cp.Children = nil
				for _, c := range inner[i:j] {
					cp.Children = append(cp.Children, c.node)
				}
				out = append(out, piece{ids: inner[i].ids, node: &cp})
				i = j
			}
		default:
			out = append(out, piece{ids: ids, node: n})
		}
	}
	return out
}

func buildComments(pieces []piece, depth int) []*Node {
	var out []*Node
	for i := 0; i < len(pieces); {
		p := pieces[i]
		if len(p.ids) <= depth {
			out = append(out, p.node)
			i++
			continue
		}
		id := p.ids[depth]
		j := i
		for j < len(pieces) && len(pieces[j].ids) > depth && pieces[j].ids[depth] == id {
			j++
		}
		out = append(out, &Node{Kind: KindComment, CommentID: id, Children: buildComments(pieces[i:j], depth+1)})
		i = j
	}
	return out
}

// Normalize returns the canonical spelling of src.
func Normalize(src string) (string, error) {
	nodes, err := Parse(src)
	if err != nil {
		return "", err
	}
	return Render(nodes), nil
}

// PlainText returns only the visible characters of src. Invalid markup is
// returned as is.
func PlainText(src string) string {
	nodes, err := Parse(src)
	if err != nil {
		return src
	}
	var sb strings.Builder
	plain(&sb, nodes)
	return sb.String()
}

func plain(sb *strings.Builder, nodes []*Node) {
	for _, n := range nodes {
		switch n.Kind {
		case KindText, KindCode:
			sb.WriteString(n.Text)
		case KindMention:
			sb.WriteString("@" + n.Name)
		default:
			plain(sb, n.Children)
		}
	}
}

type parser struct {
	err  error
	refs bool // read comment=ref:name too (MapComments)
}

func isPunct(c byte) bool {
	return c < utf8.RuneSelf && unicode.IsPunct(rune(c)) || strings.IndexByte("$+<=>^`|~", c) >= 0
}

func runeBefore(s string, i int) rune {
	if i <= 0 {
		return ' '
	}
	r, _ := utf8.DecodeLastRuneInString(s[:i])
	return r
}

func runeAt(s string, i int) rune {
	if i >= len(s) {
		return ' '
	}
	r, _ := utf8.DecodeRuneInString(s[i:])
	return r
}

func isAlnum(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }

// codeEnd returns the index just after the code span that starts at i (a
// run of n backticks), or -1.
func codeEnd(s string, i int) (int, int) {
	n := 0
	for i+n < len(s) && s[i+n] == '`' {
		n++
	}
	j := i + n
	for j < len(s) {
		if s[j] != '`' {
			j++
			continue
		}
		m := 0
		for j+m < len(s) && s[j+m] == '`' {
			m++
		}
		if m == n {
			return n, j + m
		}
		j += m
	}
	return n, -1
}

// findClose finds delim after from, skipping escapes and code spans. For
// single-character emphasis, it applies the flanking rules.
func findClose(s string, from int, delim string) int {
	for j := from; j < len(s); {
		switch {
		case s[j] == '\\' && j+1 < len(s) && isPunct(s[j+1]):
			j += 2
			continue
		case s[j] == '`':
			_, end := codeEnd(s, j)
			if end > 0 {
				j = end
				continue
			}
		case strings.HasPrefix(s[j:], delim):
			if canClose(s, j, delim) {
				return j
			}
		}
		j++
	}
	return -1
}

func canOpen(s string, i int, delim string) bool {
	after := runeAt(s, i+len(delim))
	if unicode.IsSpace(after) || i+len(delim) >= len(s) {
		return false
	}
	if delim[0] == '_' && isAlnum(runeBefore(s, i)) {
		return false
	}
	if len(delim) == 1 && strings.HasPrefix(s[i:], delim+delim) {
		return false // part of a double delimiter
	}
	return true
}

func canClose(s string, j int, delim string) bool {
	if unicode.IsSpace(runeBefore(s, j)) {
		return false
	}
	if delim[0] == '_' && isAlnum(runeAt(s, j+len(delim))) {
		return false
	}
	if len(delim) == 1 && strings.HasPrefix(s[j:], delim+delim) {
		return false
	}
	return true
}

// findBracket finds the "]" that closes the "[" at i.
func findBracket(s string, i int) int {
	depth := 0
	for j := i; j < len(s); j++ {
		switch s[j] {
		case '\\':
			if j+1 < len(s) && isPunct(s[j+1]) {
				j++
			}
		case '`':
			if _, end := codeEnd(s, j); end > 0 {
				j = end - 1
			}
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return j
			}
		}
	}
	return -1
}

func (p *parser) parse(s string) []*Node {
	var out []*Node
	var text strings.Builder
	flush := func() {
		if text.Len() > 0 {
			out = append(out, &Node{Kind: KindText, Text: text.String()})
			text.Reset()
		}
	}
	for i := 0; i < len(s); {
		c := s[i]
		switch {
		case c == '\\' && i+1 < len(s) && isPunct(s[i+1]):
			text.WriteByte(s[i+1])
			i += 2
			continue
		case c == '`':
			n, end := codeEnd(s, i)
			if end < 0 {
				text.WriteString(s[i : i+n])
				i += n
				continue
			}
			inner := s[i+n : end-n]
			if len(inner) >= 2 && inner[0] == ' ' && inner[len(inner)-1] == ' ' && strings.Trim(inner, " ") != "" {
				inner = inner[1 : len(inner)-1]
			}
			flush()
			out = append(out, &Node{Kind: KindCode, Text: inner})
			i = end
			continue
		case strings.HasPrefix(s[i:], "**") || strings.HasPrefix(s[i:], "~~") || strings.HasPrefix(s[i:], "__"):
			delim := s[i : i+2]
			if canOpen(s, i, delim) {
				if j := findClose(s, i+2, delim); j > i+2 {
					flush()
					kind := KindBold
					if delim == "~~" {
						kind = KindStrike
					}
					out = append(out, &Node{Kind: kind, Children: p.parse(s[i+2 : j])})
					i = j + 2
					continue
				}
			}
			text.WriteString(delim)
			i += 2
			continue
		case c == '*' || c == '_':
			delim := s[i : i+1]
			if canOpen(s, i, delim) {
				if j := findClose(s, i+1, delim); j > i+1 {
					flush()
					out = append(out, &Node{Kind: KindItalic, Children: p.parse(s[i+1 : j])})
					i = j + 1
					continue
				}
			}
		case c == '[':
			if j := findBracket(s, i); j > i {
				label := s[i+1 : j]
				if j+1 < len(s) && s[j+1] == '(' {
					if k := strings.IndexByte(s[j+2:], ')'); k >= 0 {
						url := strings.TrimSpace(s[j+2 : j+2+k])
						angled := strings.HasPrefix(url, "<") && strings.HasSuffix(url, ">")
						if angled {
							url = url[1 : len(url)-1]
						}
						if url != "" && (angled || !strings.ContainsAny(url, " \t\n")) && !strings.ContainsAny(url, "<>\n") {
							flush()
							out = append(out, &Node{Kind: KindLink, URL: url, Children: p.parse(label)})
							i = j + 3 + k
							continue
						}
					}
				}
				if j+1 < len(s) && s[j+1] == '{' {
					if k := strings.IndexByte(s[j+2:], '}'); k >= 0 {
						if n := commentNode(s[j+2:j+2+k], p.refs); n != nil {
							flush()
							n.Children = p.parse(label)
							out = append(out, n)
							i = j + 3 + k
							continue
						}
						if n := mentionNode(label, s[j+2:j+2+k]); n != nil {
							flush()
							out = append(out, n)
							i = j + 3 + k
							continue
						}
						if n, ok := p.span(s[j+2 : j+2+k]); ok {
							flush()
							n.Children = p.parse(label)
							out = append(out, n)
							i = j + 3 + k
							continue
						}
					}
				}
			}
		}
		text.WriteByte(c)
		i++
	}
	flush()
	return out
}

// span reads the attribute list of a span: ".red .bg-yellow".
func (p *parser) span(attrs string) (*Node, bool) {
	fields := strings.Fields(attrs)
	if len(fields) == 0 {
		return nil, false
	}
	n := &Node{Kind: KindSpan}
	for _, f := range fields {
		if !strings.HasPrefix(f, ".") {
			return nil, false
		}
		name := f[1:]
		target := &n.Color
		if strings.HasPrefix(name, "bg-") {
			name, target = name[3:], &n.Bg
		}
		if !inPalette(name) {
			if p.err == nil {
				p.err = goerr.Wrap(ErrInvalid, "unknown colour; use one of the palette", goerr.V("class", f), goerr.V("palette", Palette))
			}
			return nil, false
		}
		*target = name
	}
	return n, true
}

// merge drops empty formatting, flattens nested duplicates and joins
// neighbours that look the same.
func merge(nodes []*Node) []*Node {
	var out []*Node
	for _, n := range nodes {
		if n.Kind == KindMention {
			out = append(out, n)
			continue
		}
		if n.Kind != KindText && n.Kind != KindCode {
			n.Children = merge(n.Children)
			if len(n.Children) == 0 {
				continue
			}
			if n.Kind == KindSpan && n.Color == "" && n.Bg == "" {
				out = appendNodes(out, n.Children...)
				continue
			}
			// **a **b** c** -> one bold
			var flat []*Node
			for _, c := range n.Children {
				if c.Kind == n.Kind && n.Kind != KindLink && n.Kind != KindSpan && n.Kind != KindComment {
					flat = append(flat, c.Children...)
				} else {
					flat = append(flat, c)
				}
			}
			n.Children = merge2(flat)
		}
		if n.Kind == KindText && n.Text == "" {
			continue
		}
		out = appendNodes(out, n)
	}
	return out
}

func merge2(nodes []*Node) []*Node {
	var out []*Node
	return appendNodes(out, nodes...)
}

func appendNodes(out []*Node, nodes ...*Node) []*Node {
	for _, n := range nodes {
		if len(out) > 0 {
			last := out[len(out)-1]
			if last.Kind == n.Kind && n.Kind != KindMention && sameFormat(last, n) {
				switch n.Kind {
				case KindText:
					last.Text += n.Text
					continue
				case KindCode:
					// adjacent code spans stay separate
				default:
					last.Children = merge2(append(last.Children, n.Children...))
					continue
				}
			}
		}
		out = append(out, n)
	}
	return out
}

func sameFormat(a, b *Node) bool {
	switch a.Kind {
	case KindLink:
		return a.URL == b.URL
	case KindSpan:
		return a.Color == b.Color && a.Bg == b.Bg
	case KindComment:
		return a.CommentID == b.CommentID
	}
	return true
}

// Render writes nodes in canonical form.
func Render(nodes []*Node) string {
	var sb strings.Builder
	render(&sb, nodes)
	return sb.String()
}

func render(sb *strings.Builder, nodes []*Node) {
	for i, n := range nodes {
		switch n.Kind {
		case KindText:
			escapeText(sb, n.Text, i > 0, i < len(nodes)-1)
		case KindCode:
			fence := "`"
			for strings.Contains(n.Text, fence) {
				fence += "`"
			}
			sb.WriteString(fence)
			if strings.HasPrefix(n.Text, "`") || strings.HasSuffix(n.Text, "`") || (strings.HasPrefix(n.Text, " ") && strings.HasSuffix(n.Text, " ") && strings.Trim(n.Text, " ") != "") {
				sb.WriteString(" " + n.Text + " ")
			} else {
				sb.WriteString(n.Text)
			}
			sb.WriteString(fence)
		case KindBold:
			sb.WriteString("**")
			render(sb, n.Children)
			sb.WriteString("**")
		case KindItalic:
			sb.WriteString("*")
			render(sb, n.Children)
			sb.WriteString("*")
		case KindStrike:
			sb.WriteString("~~")
			render(sb, n.Children)
			sb.WriteString("~~")
		case KindLink:
			sb.WriteString("[")
			render(sb, n.Children)
			sb.WriteString("](")
			sb.WriteString(strings.NewReplacer(" ", "%20", ")", "%29").Replace(n.URL))
			sb.WriteString(")")
		case KindSpan:
			sb.WriteString("[")
			render(sb, n.Children)
			sb.WriteString("]{")
			var cls []string
			if n.Color != "" {
				cls = append(cls, "."+n.Color)
			}
			if n.Bg != "" {
				cls = append(cls, ".bg-"+n.Bg)
			}
			sb.WriteString(strings.Join(cls, " "))
			sb.WriteString("}")
		case KindComment:
			sb.WriteString("[")
			render(sb, n.Children)
			sb.WriteString("]{comment=" + n.CommentID + "}")
		case KindMention:
			sb.WriteString("[@")
			for j := 0; j < len(n.Name); j++ {
				if strings.IndexByte("\\[]`", n.Name[j]) >= 0 {
					sb.WriteByte('\\')
				}
				sb.WriteByte(n.Name[j])
			}
			sb.WriteString("]{user=" + n.UserID + "}")
		}
	}
}

// escapeText escapes the characters that would otherwise start markup.
// Underscores inside words (snake_case) stay as they are.
func escapeText(sb *strings.Builder, s string, _, _ bool) {
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch c {
		case '\\':
			if i+1 >= len(s) || isPunct(s[i+1]) {
				sb.WriteByte('\\')
			}
		case '*', '`', '[':
			sb.WriteByte('\\')
		case '~':
			if i+1 < len(s) && s[i+1] == '~' || i > 0 && s[i-1] == '~' {
				sb.WriteByte('\\')
			}
		case '_':
			if !isAlnum(runeBefore(s, i)) || !isAlnum(runeAt(s, i+1)) {
				sb.WriteByte('\\')
			}
		}
		sb.WriteByte(c)
	}
}
