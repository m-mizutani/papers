package usecase

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/m-mizutani/goerr/v2"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

// Filter operators, by property type.
const (
	FilterIs = "is" // select: one of the elements
	// FilterContains: multi_select, any of the elements; person, created_by,
	// updated_by, any of the users; relation, any of the papers.
	FilterContains   = "contains"
	FilterOn         = "on"          // date, created_at, updated_at
	FilterBefore     = "before"      // date, created_at, updated_at; inclusive
	FilterAfter      = "after"       // date, created_at, updated_at; inclusive
	FilterBetween    = "between"     // date, created_at, updated_at; inclusive
	FilterStartsWith = "starts_with" // text, url; case-insensitive
	FilterEquals     = "equals"      // number
	FilterAtLeast    = "at_least"    // number, inclusive
	FilterAtMost     = "at_most"     // number, inclusive
	FilterIsEmpty    = "is_empty"
	FilterIsNotEmpty = "is_not_empty"
)

const (
	MaxFilterConditions = 5
	MaxFilterElements   = 10
	DefaultItemsLimit   = 50
	MaxItemsLimit       = 100
	// itemReadRounds caps the reads one page makes while conditions leave
	// it short.
	itemReadRounds = 5
)

// FilterCondition is one condition of an items query; all must hold.
type FilterCondition struct {
	Property model.PropertyID  `json:"property"`
	Op       string            `json:"op"`
	Elements []model.ElementID `json:"elements,omitempty"`
	Users    []model.UserID    `json:"users,omitempty"`
	Papers   []model.PaperID   `json:"papers,omitempty"`
	Date     string            `json:"date,omitempty"`
	From     string            `json:"from,omitempty"`
	To       string            `json:"to,omitempty"`
	Text     string            `json:"text,omitempty"`
	Number   *float64          `json:"number,omitempty"`
	// TZ is the IANA time zone whose dates the date conditions mean, for
	// values with a time; UTC when empty.
	TZ string `json:"tz,omitempty"`
}

// condition is a validated FilterCondition with what holds needs.
type condition struct {
	FilterCondition
	typ model.PropertyType
	loc *time.Location
}

// ItemSortSpec orders an items query: by a sortable property, or by
// title, created or updated. The zero value keeps the database's order
// (Items).
type ItemSortSpec struct {
	Property model.PropertyID
	Field    model.ItemSort
	Desc     bool
}

// ParseItemSort reads "{property id|title|created|updated}:{asc|desc}".
func ParseItemSort(s string) (ItemSortSpec, error) {
	if s == "" {
		return ItemSortSpec{}, nil
	}
	key, dir, ok := strings.Cut(s, ":")
	if !ok || (dir != "asc" && dir != "desc") {
		return ItemSortSpec{}, goerr.Wrap(model.ErrInvalidArgument, "sort is {property|title|created|updated}:{asc|desc}", goerr.V("sort", s))
	}
	out := ItemSortSpec{Desc: dir == "desc"}
	switch model.ItemSort(key) {
	case model.ItemSortTitle, model.ItemSortCreated, model.ItemSortUpdated:
		out.Field = model.ItemSort(key)
	default:
		out.Property = model.PropertyID(key)
	}
	return out, nil
}

// ParseFilter reads the JSON list of conditions.
func ParseFilter(s string) ([]FilterCondition, error) {
	if s == "" {
		return nil, nil
	}
	var out []FilterCondition
	if err := json.Unmarshal([]byte(s), &out); err != nil {
		return nil, goerr.Wrap(model.ErrInvalidArgument, "filter is a JSON list of conditions", goerr.V("cause", err.Error()))
	}
	return out, nil
}

// ItemsInput is one page of a database's items.
type ItemsInput struct {
	After    string
	Limit    int
	Archived bool
	Filter   []FilterCondition
	Sort     ItemSortSpec
}

// ItemRow is an item and its property values (as they show under the
// current definitions).
type ItemRow struct {
	Item   *model.Paper           `json:"item"`
	Values []*model.PropertyValue `json:"values"`
}

type ItemsPage struct {
	Items      []*ItemRow `json:"items"`
	NextCursor string     `json:"next_cursor"`
	// Papers are the papers the page's relation values point to, by ID:
	// only those the caller may see and that are not in the trash.
	Papers map[model.PaperID]*PaperRef `json:"papers"`
}

// itemsCursor is where a page of items ended: the phase (0: the sorted
// values or the papers query, 1: the empty values after them, in Items
// order), the last item and its position in Items, the element of a select
// sort and the store cursor. Hash ties it to the query it was made for.
type itemsCursor struct {
	Hash  string        `json:"h"`
	Phase int           `json:"p,omitempty"`
	Last  model.PaperID `json:"l,omitempty"`
	Pos   int           `json:"n,omitempty"`
	Elem  int           `json:"e,omitempty"`
	Store string        `json:"s,omitempty"`
}

func queryHash(in ItemsInput) string {
	raw, _ := json.Marshal(struct {
		F []FilterCondition
		S ItemSortSpec
		A bool
	}{in.Filter, in.Sort, in.Archived})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

func (c itemsCursor) encode() string {
	raw, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func parseItemsCursor(s, hash string) (itemsCursor, error) {
	var c itemsCursor
	if s == "" {
		return itemsCursor{Hash: hash}, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || json.Unmarshal(raw, &c) != nil {
		return c, goerr.Wrap(model.ErrInvalidArgument, "invalid cursor")
	}
	if c.Hash != hash {
		return c, goerr.Wrap(model.ErrInvalidArgument, "the cursor belongs to another filter or sort; start from the first page")
	}
	return c, nil
}

func validateCondition(props []model.Property, c FilterCondition) (condition, error) {
	out := condition{FilterCondition: c, loc: time.UTC}
	prop := model.FindProperty(props, c.Property)
	if prop == nil {
		return out, goerr.Wrap(model.ErrInvalidArgument, "the condition names an unknown property "+string(c.Property), goerr.V("property_id", c.Property))
	}
	out.typ = prop.Type
	bad := func() error {
		return goerr.Wrap(model.ErrInvalidArgument, "the operator does not fit the property type", goerr.V("op", c.Op), goerr.V("type", prop.Type))
	}
	people := prop.Type == model.PropertyPerson || prop.Type == model.PropertyCreatedBy || prop.Type == model.PropertyUpdatedBy
	if len(c.Users) > 0 && !people {
		return out, goerr.Wrap(model.ErrInvalidArgument, "only a person, created_by or updated_by condition names users", goerr.V("type", prop.Type))
	}
	if len(c.Elements) > 0 && !prop.Type.HasElements() {
		return out, goerr.Wrap(model.ErrInvalidArgument, "only a select or multi_select condition names elements", goerr.V("type", prop.Type))
	}
	if len(c.Papers) > 0 && prop.Type != model.PropertyRelation {
		return out, goerr.Wrap(model.ErrInvalidArgument, "only a relation condition names papers", goerr.V("type", prop.Type))
	}
	if c.TZ != "" {
		loc, err := model.LoadTimeZone(c.TZ)
		if err != nil {
			return out, err
		}
		out.loc = loc
	}
	dated := prop.Type == model.PropertyDate || prop.Type == model.PropertyCreatedAt || prop.Type == model.PropertyUpdatedAt
	switch c.Op {
	case FilterIsEmpty, FilterIsNotEmpty:
		return out, nil
	case FilterContains:
		switch {
		case people:
			if len(c.Users) == 0 || len(c.Users) > MaxFilterElements {
				return out, goerr.Wrap(model.ErrInvalidArgument, "a condition names 1 to 10 users", goerr.V("count", len(c.Users)))
			}
			for _, id := range c.Users {
				if !model.ValidID(string(id)) {
					return out, goerr.Wrap(model.ErrInvalidArgument, "the condition names an invalid user id", goerr.V("user_id", id))
				}
			}
			return out, nil
		case prop.Type == model.PropertyRelation:
			if len(c.Papers) == 0 || len(c.Papers) > MaxFilterElements {
				return out, goerr.Wrap(model.ErrInvalidArgument, "a condition names 1 to 10 papers", goerr.V("count", len(c.Papers)))
			}
			for _, id := range c.Papers {
				if !model.ValidID(string(id)) {
					return out, goerr.Wrap(model.ErrInvalidArgument, "the condition names an invalid paper id", goerr.V("paper_id", id))
				}
			}
			return out, nil
		}
		fallthrough
	case FilterIs:
		if (c.Op == FilterIs) != (prop.Type == model.PropertySelect) || !prop.Type.HasElements() {
			return out, bad()
		}
		if len(c.Elements) == 0 || len(c.Elements) > MaxFilterElements {
			return out, goerr.Wrap(model.ErrInvalidArgument, "a condition names 1 to 10 elements", goerr.V("count", len(c.Elements)))
		}
		for _, e := range c.Elements {
			if !prop.HasElement(e) {
				return out, goerr.Wrap(model.ErrInvalidArgument, "the condition names an unknown element "+string(e), goerr.V("element_id", e))
			}
		}
	case FilterOn, FilterBefore, FilterAfter:
		if !dated {
			return out, bad()
		}
		if !model.ValidDate(c.Date) {
			return out, goerr.Wrap(model.ErrInvalidArgument, "date is YYYY-MM-DD", goerr.V("date", c.Date))
		}
	case FilterBetween:
		if !dated {
			return out, bad()
		}
		if !model.ValidDate(c.From) || !model.ValidDate(c.To) {
			return out, goerr.Wrap(model.ErrInvalidArgument, "from and to are YYYY-MM-DD")
		}
	case FilterStartsWith:
		if prop.Type != model.PropertyText && prop.Type != model.PropertyURL {
			return out, bad()
		}
		if c.Text == "" {
			return out, goerr.Wrap(model.ErrInvalidArgument, "starts_with needs text")
		}
	case FilterEquals, FilterAtLeast, FilterAtMost:
		if prop.Type != model.PropertyNumber {
			return out, bad()
		}
		if c.Number == nil || math.IsNaN(*c.Number) || math.IsInf(*c.Number, 0) {
			return out, goerr.Wrap(model.ErrInvalidArgument, c.Op+" needs a finite number")
		}
	default:
		return out, goerr.Wrap(model.ErrInvalidArgument, "unknown operator", goerr.V("op", c.Op))
	}
	return out, nil
}

// dates are the start and end dates of a date-like value in c's zone.
func (c condition) dates(v any) (string, string, bool) {
	switch x := v.(type) {
	case time.Time:
		d := model.InstantDate(x, c.loc)
		return d, d, true
	case string:
		dv, ok := model.ParseDateValue(x)
		if !ok {
			return "", "", false
		}
		s, e := dv.Dates(c.loc)
		return s, e, true
	}
	return "", "", false
}

// holds reports whether an item's current value v (nil when empty)
// satisfies the condition. Relation values hold only the papers the
// caller may see.
func (c condition) holds(v any) bool {
	switch c.Op {
	case FilterIsEmpty:
		return v == nil
	case FilterIsNotEmpty:
		return v != nil
	}
	if v == nil {
		return false
	}
	switch c.Op {
	case FilterIs:
		s, _ := v.(string)
		return slices.Contains(c.Elements, model.ElementID(s))
	case FilterContains:
		switch {
		case len(c.Users) > 0:
			if a, ok := v.(model.Actor); ok {
				return a.UserID != "" && slices.Contains(c.Users, a.UserID)
			}
			people, _ := (&model.PropertyValue{Value: v}).People()
			return slices.ContainsFunc(people, func(x model.PersonRef) bool { return slices.Contains(c.Users, x.UserID) })
		case len(c.Papers) > 0:
			l, _ := (&model.PropertyValue{Value: v}).Strings()
			return slices.ContainsFunc(c.Papers, func(id model.PaperID) bool { return slices.Contains(l, string(id)) })
		}
		l, _ := (&model.PropertyValue{Value: v}).Strings()
		return slices.ContainsFunc(c.Elements, func(e model.ElementID) bool { return slices.Contains(l, string(e)) })
	case FilterOn, FilterBefore, FilterAfter, FilterBetween:
		start, end, ok := c.dates(v)
		if !ok {
			return false
		}
		switch c.Op {
		case FilterOn:
			return start <= c.Date && c.Date <= end
		case FilterBefore:
			return start <= c.Date
		case FilterAfter:
			return end >= c.Date
		}
		return start <= c.To && end >= c.From
	case FilterStartsWith:
		s, _ := v.(string)
		return strings.HasPrefix(strings.ToLower(s), strings.ToLower(c.Text))
	case FilterEquals, FilterAtLeast, FilterAtMost:
		f, ok := v.(float64)
		if !ok {
			return false
		}
		switch c.Op {
		case FilterEquals:
			return f == *c.Number
		case FilterAtLeast:
			return f >= *c.Number
		}
		return f <= *c.Number
	}
	return false
}

// itemsReader reads one page of a database's items.
type itemsReader struct {
	u     *UseCases
	ctx   context.Context
	p     *model.Principal
	db    *model.Paper
	in    ItemsInput
	conds []condition
	limit int
	out   []*ItemRow
	seen  map[model.PaperID]bool
	// papers are the relation targets the kept rows show.
	papers map[model.PaperID]*PaperRef
	// rounds counts the store reads of this page.
	rounds int
}

// candidate is an item a read produced, and where the page would continue
// if it stopped after it.
type candidate struct {
	id    model.PaperID
	after itemsCursor
}

// take reads the candidates' papers and values in two batch reads and
// keeps those that pass. It stops when the page is full and returns the
// cursor after the last one it looked at, or false when it used them all.
func (r *itemsReader) take(cands []candidate, keep func(vals map[model.PropertyID]any) bool) (itemsCursor, bool, error) {
	if len(cands) == 0 {
		return itemsCursor{}, false, nil
	}
	ids := make([]model.PaperID, len(cands))
	for i, c := range cands {
		ids[i] = c.id
	}
	papers, err := r.u.repo.GetPapers(r.ctx, r.db.WorkspaceID, ids)
	if err != nil {
		return itemsCursor{}, false, goerr.Wrap(err, "failed to read items")
	}
	byID := make(map[model.PaperID]*model.Paper, len(papers))
	for _, q := range papers {
		byID[q.ID] = q
	}
	vals, err := r.values(ids)
	if err != nil {
		return itemsCursor{}, false, err
	}
	targets, err := r.related(vals)
	if err != nil {
		return itemsCursor{}, false, err
	}
	for _, c := range cands {
		q := byID[c.id]
		ok := q != nil && q.DatabaseID == r.db.ID && !q.IsTrashed() && !q.IsBusy() &&
			(r.in.Archived || !q.IsArchived()) && !r.seen[q.ID]
		if ok {
			cur := map[model.PropertyID]any{}
			for _, v := range vals[q.ID] {
				cur[v.PropertyID] = v.Value
			}
			for _, prop := range r.db.Properties {
				if prop.Type.IsAuto() {
					cur[prop.ID] = model.AutoValue(prop.Type, q)
				}
			}
			ok = keep(cur)
			for _, cond := range r.conds {
				ok = ok && cond.holds(cur[cond.Property])
			}
		}
		if ok {
			r.seen[q.ID] = true
			r.addRefs(vals[q.ID], targets)
			r.out = append(r.out, &ItemRow{Item: q, Values: append([]*model.PropertyValue{}, vals[q.ID]...)})
			if len(r.out) >= r.limit {
				return c.after, true, nil
			}
		}
	}
	return cands[len(cands)-1].after, false, nil
}

// related reads the papers the relation values name, in one batch read,
// and keeps in each value only those the reader may see and that are not
// in the trash; a value left with none is dropped. It returns the papers
// kept, by ID.
func (r *itemsReader) related(vals map[model.PaperID][]*model.PropertyValue) (map[model.PaperID]*model.Paper, error) {
	relation := map[model.PropertyID]bool{}
	for _, prop := range r.db.Properties {
		if prop.Type == model.PropertyRelation {
			relation[prop.ID] = true
		}
	}
	var ids []model.PaperID
	for _, l := range vals {
		for _, v := range l {
			if relation[v.PropertyID] {
				s, _ := v.Strings()
				for _, id := range s {
					ids = append(ids, model.PaperID(id))
				}
			}
		}
	}
	out := map[model.PaperID]*model.Paper{}
	if len(ids) == 0 {
		return out, nil
	}
	slices.Sort(ids)
	papers, err := r.u.repo.GetPapers(r.ctx, r.db.WorkspaceID, slices.Compact(ids))
	if err != nil {
		return nil, goerr.Wrap(err, "failed to read the papers relation values name")
	}
	for _, q := range papers {
		if !q.IsTrashed() && seesPaper(r.p, q) {
			out[q.ID] = q
		}
	}
	for item, l := range vals {
		kept := l[:0]
		for _, v := range l {
			if relation[v.PropertyID] {
				s, _ := v.Strings()
				shown := make([]string, 0, len(s))
				for _, id := range s {
					if out[model.PaperID(id)] != nil {
						shown = append(shown, id)
					}
				}
				if len(shown) == 0 {
					continue
				}
				v.Value = shown
			}
			kept = append(kept, v)
		}
		if len(kept) == 0 {
			delete(vals, item)
		} else {
			vals[item] = kept
		}
	}
	return out, nil
}

// addRefs adds the relation targets of a kept row's values to r.papers.
func (r *itemsReader) addRefs(vals []*model.PropertyValue, targets map[model.PaperID]*model.Paper) {
	for _, v := range vals {
		s, ok := v.Strings()
		if !ok || model.FindProperty(r.db.Properties, v.PropertyID).Type != model.PropertyRelation {
			continue
		}
		for _, id := range s {
			if q := targets[model.PaperID(id)]; q != nil {
				if r.papers == nil {
					r.papers = map[model.PaperID]*PaperRef{}
				}
				r.papers[q.ID] = refOf(q)
			}
		}
	}
}

// values reads the items' stored values of every defined property in one
// batch read, keeping what each shows under the current definitions.
// Automatic properties have no stored values.
func (r *itemsReader) values(ids []model.PaperID) (map[model.PaperID][]*model.PropertyValue, error) {
	out := map[model.PaperID][]*model.PropertyValue{}
	refs := make([]model.PropertyValueRef, 0, len(ids)*len(r.db.Properties))
	for _, id := range ids {
		for _, prop := range r.db.Properties {
			if !prop.Type.IsAuto() {
				refs = append(refs, model.PropertyValueRef{PaperID: id, PropertyID: prop.ID})
			}
		}
	}
	if len(refs) == 0 {
		return out, nil
	}
	got, err := r.u.repo.GetPropertyValues(r.ctx, r.db.WorkspaceID, refs)
	if err != nil {
		return nil, goerr.Wrap(err, "failed to read property values")
	}
	order := map[model.PropertyID]int{}
	for i, prop := range r.db.Properties {
		order[prop.ID] = i
	}
	for _, v := range got {
		if cur := model.CurrentValue(r.db.Properties, v); cur != nil {
			c := v.Clone()
			c.Value = cur
			out[v.PaperID] = append(out[v.PaperID], c)
		}
	}
	for _, l := range out {
		slices.SortFunc(l, func(a, b *model.PropertyValue) int { return order[a.PropertyID] - order[b.PropertyID] })
	}
	return out, nil
}

// scanItems reads the database's order (Items) from the cursor, keeping
// items keep accepts, until the page is full or the rounds are used.
func (r *itemsReader) scanItems(c itemsCursor, keep func(map[model.PropertyID]any) bool) (string, error) {
	start := c.Pos
	if c.Last != "" {
		if i := slices.Index(r.db.Items, c.Last); i >= 0 {
			start = i + 1
		}
	}
	for start < len(r.db.Items) && r.rounds < itemReadRounds {
		r.rounds++
		end := min(start+r.limit, len(r.db.Items))
		cands := make([]candidate, 0, end-start)
		for i := start; i < end; i++ {
			after := c
			after.Last, after.Pos, after.Store = r.db.Items[i], i+1, ""
			cands = append(cands, candidate{id: r.db.Items[i], after: after})
		}
		at, full, err := r.take(cands, keep)
		if err != nil {
			return "", err
		}
		if full {
			if at.Pos >= len(r.db.Items) {
				return "", nil
			}
			return at.encode(), nil
		}
		start = end
	}
	if start >= len(r.db.Items) {
		return "", nil
	}
	c.Last, c.Pos, c.Store = "", start, ""
	if start > 0 {
		c.Last = r.db.Items[start-1]
	}
	return c.encode(), nil
}

// ListItems reads one page of a database's items: in the database's order,
// or sorted by a property (empty values last) or a paper field, keeping
// only those that meet every condition.
func (u *UseCases) ListItems(ctx context.Context, p *model.Principal, ws model.WorkspaceID, id model.PaperID, in ItemsInput) (*ItemsPage, error) {
	_, db, err := u.paperFor(ctx, p, ws, id)
	if err != nil {
		return nil, err
	}
	if !db.IsDatabase() {
		return nil, goerr.Wrap(model.ErrInvalidArgument, "the paper is not a database", goerr.V("paper_id", id))
	}
	if in.Limit == 0 {
		in.Limit = DefaultItemsLimit
	}
	if in.Limit < 1 || in.Limit > MaxItemsLimit {
		return nil, goerr.Wrap(model.ErrInvalidArgument, "limit out of range", goerr.V("limit", in.Limit), goerr.V("max", MaxItemsLimit))
	}
	if len(in.Filter) > MaxFilterConditions {
		return nil, goerr.Wrap(model.ErrInvalidArgument, "too many conditions", goerr.V("max", MaxFilterConditions))
	}
	conds := make([]condition, 0, len(in.Filter))
	for _, c := range in.Filter {
		cond, err := validateCondition(db.Properties, c)
		if err != nil {
			return nil, err
		}
		conds = append(conds, cond)
	}
	var sortProp *model.Property
	if in.Sort.Property != "" {
		if sortProp = model.FindProperty(db.Properties, in.Sort.Property); sortProp == nil {
			return nil, goerr.Wrap(model.ErrInvalidArgument, "sort names an unknown property "+string(in.Sort.Property), goerr.V("property_id", in.Sort.Property))
		}
		if !sortProp.Type.Sortable() {
			return nil, goerr.Wrap(model.ErrInvalidArgument, "items cannot be sorted by a property of this type", goerr.V("type", sortProp.Type))
		}
	}
	hash := queryHash(in)
	c, err := parseItemsCursor(in.After, hash)
	if err != nil {
		return nil, err
	}
	// created_at and updated_at sort by the item's own fields.
	if sortProp != nil && sortProp.Type.IsAuto() {
		field := model.ItemSortCreated
		if sortProp.Type == model.PropertyUpdatedAt {
			field = model.ItemSortUpdated
		}
		in.Sort, sortProp = ItemSortSpec{Field: field, Desc: in.Sort.Desc}, nil
	}
	r := &itemsReader{u: u, ctx: ctx, p: p, db: db, in: in, conds: conds, limit: in.Limit, seen: map[model.PaperID]bool{}}
	all := func(map[model.PropertyID]any) bool { return true }
	var next string
	switch {
	case sortProp != nil:
		next, err = r.byProperty(c, sortProp)
	case in.Sort.Field != "":
		next, err = r.byField(c)
	default:
		next, err = r.scanItems(c, all)
	}
	if err != nil {
		return nil, err
	}
	if r.out == nil {
		r.out = []*ItemRow{}
	}
	if r.papers == nil {
		r.papers = map[model.PaperID]*PaperRef{}
	}
	return &ItemsPage{Items: r.out, NextCursor: next, Papers: r.papers}, nil
}

// byField reads the items in order of a paper field.
func (r *itemsReader) byField(c itemsCursor) (string, error) {
	store := c.Store
	for r.rounds < itemReadRounds {
		r.rounds++
		papers, next, err := r.u.repo.ListItems(r.ctx, r.db.WorkspaceID, r.db.ID, model.ItemQuery{Sort: r.in.Sort.Field, Desc: r.in.Sort.Desc, Limit: r.limit, Cursor: store})
		if err != nil {
			return "", goerr.Wrap(err, "failed to read items")
		}
		cands := make([]candidate, len(papers))
		for i, q := range papers {
			after := c
			after.Store = model.ItemCursorOf(r.in.Sort.Field, q)
			cands[i] = candidate{id: q.ID, after: after}
		}
		at, full, err := r.take(cands, func(map[model.PropertyID]any) bool { return true })
		if err != nil {
			return "", err
		}
		if full {
			if next == "" && at.Store == cands[len(cands)-1].after.Store {
				return "", nil
			}
			return at.encode(), nil
		}
		if next == "" {
			return "", nil
		}
		store = next
	}
	c.Store = store
	return c.encode(), nil
}

// byProperty reads the values of the sort property in order (a select by
// its elements' order, one element at a time), then the items whose value
// is empty in the database's order.
func (r *itemsReader) byProperty(c itemsCursor, prop *model.Property) (string, error) {
	if c.Phase == 0 {
		elems := []model.Element{{}}
		if prop.Type == model.PropertySelect {
			elems = slices.Clone(prop.Elements)
			if r.in.Sort.Desc {
				slices.Reverse(elems)
			}
		}
		for c.Elem < len(elems) {
			if r.rounds >= itemReadRounds {
				return c.encode(), nil
			}
			r.rounds++
			q := model.PropertyValueQuery{Property: prop.ID, Desc: r.in.Sort.Desc, Limit: r.limit, Cursor: c.Store}
			if prop.Type == model.PropertySelect {
				eq := string(elems[c.Elem].ID)
				q.Equals, q.Desc = &eq, false
			}
			vals, next, err := r.u.repo.QueryPropertyValues(r.ctx, r.db.WorkspaceID, r.db.ID, q)
			if err != nil {
				return "", goerr.Wrap(err, "failed to read sorted values")
			}
			cands := make([]candidate, len(vals))
			for i, v := range vals {
				after := c
				after.Store = model.EncodeValueCursor(v)
				if i == len(vals)-1 && next == "" {
					after.Elem, after.Store = c.Elem+1, ""
				}
				cands[i] = candidate{id: v.PaperID, after: after}
			}
			at, full, err := r.take(cands, func(cur map[model.PropertyID]any) bool { return cur[prop.ID] != nil })
			if err != nil {
				return "", err
			}
			if full {
				if at.Elem >= len(elems) {
					at = itemsCursor{Hash: c.Hash, Phase: 1}
				}
				return at.encode(), nil
			}
			if next == "" {
				c.Elem, c.Store = c.Elem+1, ""
			} else {
				c.Store = next
			}
		}
		c = itemsCursor{Hash: c.Hash, Phase: 1}
	}
	return r.scanItems(c, func(cur map[model.PropertyID]any) bool { return cur[prop.ID] == nil })
}
