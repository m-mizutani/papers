package model

import (
	"encoding/base64"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/m-mizutani/goerr/v2"
)

type (
	// PropertyID identifies a property within its database.
	PropertyID string
	// ElementID identifies an element (a choice of a select or
	// multi-select property) within its database.
	ElementID string
)

func NewPropertyID() PropertyID { return PropertyID(newID()) }
func NewElementID() ElementID   { return ElementID(newID()) }

// PropertyType is the type of a property.
type PropertyType string

const (
	PropertyText        PropertyType = "text"
	PropertyDate        PropertyType = "date"
	PropertySelect      PropertyType = "select"
	PropertyMultiSelect PropertyType = "multi_select"
	// PropertyPerson holds people: a list of PersonRef.
	PropertyPerson PropertyType = "person"
	// PropertyNumber holds a finite number (float64).
	PropertyNumber PropertyType = "number"
	// PropertyCheckbox holds true; off is no value.
	PropertyCheckbox PropertyType = "checkbox"
	// PropertyURL holds an http or https URL.
	PropertyURL PropertyType = "url"
	// PropertyRelation holds paper IDs of the same workspace.
	PropertyRelation PropertyType = "relation"

	// The automatic types have no stored values: they show the item's
	// record (CreatedAt, CreatedBy, UpdatedAt, UpdatedBy).
	PropertyCreatedAt PropertyType = "created_at"
	PropertyCreatedBy PropertyType = "created_by"
	PropertyUpdatedAt PropertyType = "updated_at"
	PropertyUpdatedBy PropertyType = "updated_by"
)

// PropertyTypes are every property type, in the order the API lists them.
var PropertyTypes = []PropertyType{
	PropertyText, PropertyDate, PropertySelect, PropertyMultiSelect, PropertyPerson,
	PropertyNumber, PropertyCheckbox, PropertyURL, PropertyRelation,
	PropertyCreatedAt, PropertyCreatedBy, PropertyUpdatedAt, PropertyUpdatedBy,
}

func (t PropertyType) Validate() error {
	if slices.Contains(PropertyTypes, t) {
		return nil
	}
	return goerr.Wrap(ErrInvalidArgument, "property type must be text, date, select, multi_select, person, number, checkbox, url, relation, created_at, created_by, updated_at or updated_by", goerr.V("type", t))
}

// IsAuto reports whether papers fills the property's values from the
// item's record; nobody writes them.
func (t PropertyType) IsAuto() bool {
	switch t {
	case PropertyCreatedAt, PropertyCreatedBy, PropertyUpdatedAt, PropertyUpdatedBy:
		return true
	}
	return false
}

// Sortable reports whether items can be sorted by a property of the type.
func (t PropertyType) Sortable() bool {
	switch t {
	case PropertyText, PropertyDate, PropertySelect, PropertyNumber, PropertyURL, PropertyCreatedAt, PropertyUpdatedAt:
		return true
	}
	return false
}

// HasElements reports whether properties of the type choose from elements.
func (t PropertyType) HasElements() bool { return t == PropertySelect || t == PropertyMultiSelect }

// Element is a choice of a select or multi-select property. Values of the
// property hold only its ID; Value is the text people see.
type Element struct {
	ID    ElementID `json:"id"`
	Value string    `json:"value"`
	Color string    `json:"color"`
}

// Property is one column of a database.
type Property struct {
	ID       PropertyID   `json:"id"`
	Name     string       `json:"name"`
	Type     PropertyType `json:"type"`
	Elements []Element    `json:"elements,omitempty"`
}

const (
	MaxProperties          = 100
	MaxElementsPerProperty = 100
	MaxElementsPerDatabase = 1000
	MaxDatabaseItems       = 10000
	MaxNameLength          = 100
	MaxTextValueLength     = 2000
	MaxMultiSelectValues   = 100
	MaxPersonValues        = 100
	MaxRelationValues      = 50
	DefaultElementColor    = "gray"
)

// ElementColors are the palette names an element may use (D10).
var ElementColors = []string{"gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"}

// ValidateName checks a property name or an element value: 1 to
// MaxNameLength bytes on one line, compared without surrounding spaces.
func ValidateName(name, what string) error {
	if strings.TrimSpace(name) != name || name == "" {
		return goerr.Wrap(ErrInvalidArgument, what+" must not be empty or start or end with spaces", goerr.V("name", name))
	}
	if len(name) > MaxNameLength {
		return goerr.Wrap(ErrInvalidArgument, what+" is too long", goerr.V("length", len(name)), goerr.V("max", MaxNameLength))
	}
	if strings.ContainsAny(name, "\n\r") || !utf8.ValidString(name) {
		return goerr.Wrap(ErrInvalidArgument, what+" must be one line", goerr.V("name", name))
	}
	return nil
}

// ValidateProperties checks a database's property definitions.
func ValidateProperties(props []Property) error {
	if len(props) > MaxProperties {
		return goerr.Wrap(ErrInvalidArgument, "the database has too many properties", goerr.V("count", len(props)), goerr.V("max", MaxProperties))
	}
	propIDs := map[PropertyID]bool{}
	names := map[string]bool{}
	elementIDs := map[ElementID]bool{}
	autos := map[PropertyType]bool{}
	for _, p := range props {
		if !ValidID(string(p.ID)) || propIDs[p.ID] {
			return goerr.Wrap(ErrInvalidArgument, "invalid or duplicate property id", goerr.V("property_id", p.ID))
		}
		propIDs[p.ID] = true
		if err := ValidateName(p.Name, "property name"); err != nil {
			return err
		}
		if names[p.Name] {
			return goerr.Wrap(ErrInvalidArgument, "another property has the same name", goerr.V("name", p.Name))
		}
		names[p.Name] = true
		if err := p.Type.Validate(); err != nil {
			return err
		}
		if p.Type.IsAuto() {
			if autos[p.Type] {
				return goerr.Wrap(ErrInvalidArgument, "a database has at most one property of each automatic type", goerr.V("type", p.Type))
			}
			autos[p.Type] = true
		}
		if !p.Type.HasElements() && len(p.Elements) > 0 {
			return goerr.Wrap(ErrInvalidArgument, "only select and multi_select properties have elements", goerr.V("property_id", p.ID))
		}
		if len(p.Elements) > MaxElementsPerProperty {
			return goerr.Wrap(ErrInvalidArgument, "the property has too many elements", goerr.V("property_id", p.ID), goerr.V("max", MaxElementsPerProperty))
		}
		values := map[string]bool{}
		for _, e := range p.Elements {
			if !ValidID(string(e.ID)) || elementIDs[e.ID] {
				return goerr.Wrap(ErrInvalidArgument, "invalid or duplicate element id", goerr.V("element_id", e.ID))
			}
			elementIDs[e.ID] = true
			if err := ValidateName(e.Value, "element value"); err != nil {
				return err
			}
			if values[e.Value] {
				return goerr.Wrap(ErrInvalidArgument, "another element of the property has the same value", goerr.V("value", e.Value))
			}
			values[e.Value] = true
			if !slices.Contains(ElementColors, e.Color) {
				return goerr.Wrap(ErrInvalidArgument, "unknown element color", goerr.V("color", e.Color))
			}
		}
	}
	if len(elementIDs) > MaxElementsPerDatabase {
		return goerr.Wrap(ErrInvalidArgument, "the database has too many elements", goerr.V("count", len(elementIDs)), goerr.V("max", MaxElementsPerDatabase))
	}
	return nil
}

// CloneProperties deep-copies property definitions.
func CloneProperties(props []Property) []Property {
	if props == nil {
		return nil
	}
	out := make([]Property, len(props))
	for i, p := range props {
		out[i] = p
		out[i].Elements = slices.Clone(p.Elements)
	}
	return out
}

// FindProperty returns the property with the ID, or nil.
func FindProperty(props []Property, id PropertyID) *Property {
	for i := range props {
		if props[i].ID == id {
			return &props[i]
		}
	}
	return nil
}

// HasElement reports whether the property has the element.
func (p *Property) HasElement(id ElementID) bool {
	return slices.ContainsFunc(p.Elements, func(e Element) bool { return e.ID == id })
}

// ElementIndex is the position of the element in the property, or -1.
func (p *Property) ElementIndex(id ElementID) int {
	return slices.IndexFunc(p.Elements, func(e Element) bool { return e.ID == id })
}

// PropertyValue is what one item holds for one property. It is stored at
// papers/{item}/properties/{property}; DatabaseID and PropertyID repeat
// what the path says so that the sort query can filter on them.
type PropertyValue struct {
	WorkspaceID WorkspaceID `json:"workspace_id"`
	DatabaseID  PaperID     `json:"database_id"`
	PaperID     PaperID     `json:"paper_id"`
	PropertyID  PropertyID  `json:"property_id"`
	// Value is a string (text, date, url, select: an element ID), a list of
	// IDs (multi_select: elements, relation: papers), a list of people
	// (person), a float64 (number) or true (checkbox). Decoding may yield
	// []any; use Strings.
	Value     any       `json:"value"`
	UpdatedBy Actor     `json:"updated_by"`
	UpdatedAt time.Time `json:"updated_at"`
}

// PropertyValueRef names a property value: an item and a property.
type PropertyValueRef struct {
	PaperID    PaperID
	PropertyID PropertyID
}

func (v *PropertyValue) Ref() PropertyValueRef {
	return PropertyValueRef{PaperID: v.PaperID, PropertyID: v.PropertyID}
}

// Str returns the value when it is a string.
func (v *PropertyValue) Str() (string, bool) {
	s, ok := v.Value.(string)
	return s, ok
}

// Strings returns the value when it is a list of strings.
func (v *PropertyValue) Strings() ([]string, bool) { return asStrings(v.Value) }

func asStrings(raw any) ([]string, bool) {
	switch x := raw.(type) {
	case []string:
		return slices.Clone(x), true
	case []any:
		out := make([]string, 0, len(x))
		for _, e := range x {
			s, ok := e.(string)
			if !ok {
				return nil, false
			}
			out = append(out, s)
		}
		return out, true
	}
	return nil, false
}

// PersonRef is one person of a person value: the user's ID and the name
// written with it. The name is the one at the time of writing; it is not
// looked up again.
type PersonRef struct {
	UserID UserID `json:"user_id"`
	Name   string `json:"name"`
}

// People returns the value when it is a list of people.
func (v *PropertyValue) People() ([]PersonRef, bool) { return asPeople(v.Value) }

// asPeople reads a list of people from the forms a value takes: the typed
// list, or maps with "user_id" and "name" as JSON and Firestore decode it.
func asPeople(raw any) ([]PersonRef, bool) {
	switch x := raw.(type) {
	case []PersonRef:
		return slices.Clone(x), true
	case []map[string]any:
		out := make([]PersonRef, 0, len(x))
		for _, m := range x {
			p, ok := personOf(m)
			if !ok {
				return nil, false
			}
			out = append(out, p)
		}
		return out, true
	case []any:
		out := make([]PersonRef, 0, len(x))
		for _, e := range x {
			m, ok := e.(map[string]any)
			if !ok {
				return nil, false
			}
			p, ok := personOf(m)
			if !ok {
				return nil, false
			}
			out = append(out, p)
		}
		return out, true
	}
	return nil, false
}

func personOf(m map[string]any) (PersonRef, bool) {
	id, ok1 := m["user_id"].(string)
	name, ok2 := m["name"].(string)
	if !ok1 || !ok2 || len(m) != 2 {
		return PersonRef{}, false
	}
	return PersonRef{UserID: UserID(id), Name: name}, true
}

// PeopleValue is the stored form of a list of people: maps that encode the
// same way in JSON and in Firestore.
func PeopleValue(l []PersonRef) []any {
	out := make([]any, len(l))
	for i, p := range l {
		out[i] = map[string]any{"user_id": string(p.UserID), "name": p.Name}
	}
	return out
}

func (v *PropertyValue) Clone() *PropertyValue {
	c := *v
	if l, ok := v.Strings(); ok {
		c.Value = l
	} else if l, ok := v.People(); ok {
		c.Value = PeopleValue(l)
	}
	return &c
}

// Validate checks the form of the value; whether the property and its
// elements exist is the use case's concern.
func (v *PropertyValue) Validate() error {
	if !ValidID(string(v.PaperID)) || !ValidID(string(v.DatabaseID)) || !ValidID(string(v.PropertyID)) || v.WorkspaceID == "" {
		return goerr.Wrap(ErrInvalidArgument, "property value needs workspace, database, item and property", goerr.V("paper_id", v.PaperID), goerr.V("property_id", v.PropertyID))
	}
	if s, ok := v.Str(); ok {
		if s == "" || len(s) > MaxTextValueLength || strings.ContainsAny(s, "\n\r") || !utf8.ValidString(s) {
			return goerr.Wrap(ErrInvalidArgument, "invalid property value", goerr.V("property_id", v.PropertyID))
		}
	} else if l, ok := v.Strings(); ok {
		if len(l) == 0 || len(l) > MaxMultiSelectValues {
			return goerr.Wrap(ErrInvalidArgument, "invalid property value", goerr.V("property_id", v.PropertyID))
		}
		for _, e := range l {
			if !ValidID(e) {
				return goerr.Wrap(ErrInvalidArgument, "invalid element id in property value", goerr.V("element_id", e))
			}
		}
	} else if l, ok := v.People(); ok {
		if err := validatePeople(l); err != nil {
			return goerr.Wrap(err, "invalid property value", goerr.V("property_id", v.PropertyID))
		}
	} else if f, ok := v.Value.(float64); ok {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return goerr.Wrap(ErrInvalidArgument, "a number value must be finite", goerr.V("property_id", v.PropertyID))
		}
	} else if b, ok := v.Value.(bool); ok {
		if !b {
			return goerr.Wrap(ErrInvalidArgument, "a checkbox value is stored only when on", goerr.V("property_id", v.PropertyID))
		}
	} else {
		return goerr.Wrap(ErrInvalidArgument, "property value must be a string, a number, true, a list of strings or a list of people", goerr.V("property_id", v.PropertyID))
	}
	if err := v.UpdatedBy.Validate(); err != nil {
		return goerr.Wrap(err, "invalid property value updater")
	}
	return nil
}

func validatePeople(l []PersonRef) error {
	if len(l) == 0 || len(l) > MaxPersonValues {
		return goerr.Wrap(ErrInvalidArgument, "a person value holds 1 to 100 people", goerr.V("count", len(l)))
	}
	for _, p := range l {
		if !ValidID(string(p.UserID)) {
			return goerr.Wrap(ErrInvalidArgument, "invalid user id in a person value", goerr.V("user_id", p.UserID))
		}
		if err := ValidateName(p.Name, "person name"); err != nil {
			return err
		}
	}
	return nil
}

// ValidDate reports whether s is an existing date written YYYY-MM-DD.
func ValidDate(s string) bool {
	if len(s) != len("2006-01-02") {
		return false
	}
	t, err := time.Parse("2006-01-02", s)
	return err == nil && t.Format("2006-01-02") == s
}

// NormalizeValue checks raw as a value of prop and returns its stored
// form: a string, or the sorted, de-duplicated element IDs. An empty value
// ("", an empty list, nil) returns nil: the value is cleared.
func NormalizeValue(prop *Property, raw any) (any, error) {
	if prop.Type.IsAuto() {
		return nil, goerr.Wrap(ErrInvalidArgument, "papers fills in the values of property "+string(prop.ID)+"; they cannot be written", goerr.V("property_id", prop.ID), goerr.V("type", prop.Type))
	}
	if raw == nil {
		return nil, nil
	}
	bad := func(why string) error {
		return goerr.Wrap(ErrInvalidArgument, why+" (property "+string(prop.ID)+")", goerr.V("property_id", prop.ID), goerr.V("property", prop.Name))
	}
	if prop.Type == PropertyPerson {
		l, ok := asPeople(raw)
		if !ok {
			if s, isStr := raw.(string); isStr && s == "" {
				return nil, nil
			}
			return nil, bad(`a person value is a list of {"user_id","name"}`)
		}
		if len(l) == 0 {
			return nil, nil
		}
		slices.SortStableFunc(l, func(a, b PersonRef) int { return strings.Compare(string(a.UserID), string(b.UserID)) })
		l = slices.CompactFunc(l, func(a, b PersonRef) bool { return a.UserID == b.UserID })
		if err := validatePeople(l); err != nil {
			return nil, bad(err.Error())
		}
		return PeopleValue(l), nil
	}
	switch prop.Type {
	case PropertyNumber:
		switch x := raw.(type) {
		case float64:
			if math.IsNaN(x) || math.IsInf(x, 0) {
				return nil, bad("a number value must be finite")
			}
			return x, nil
		case int:
			return float64(x), nil
		case int64:
			return float64(x), nil
		case string:
			if x == "" {
				return nil, nil
			}
		}
		return nil, bad("a number value is a JSON number")
	case PropertyCheckbox:
		switch x := raw.(type) {
		case bool:
			if !x {
				return nil, nil
			}
			return true, nil
		case string:
			if x == "" {
				return nil, nil
			}
		}
		return nil, bad("a checkbox value is true or false")
	case PropertyRelation:
		l, ok := asStrings(raw)
		if !ok {
			if s, isStr := raw.(string); isStr && s == "" {
				return nil, nil
			}
			return nil, bad("a relation value is a list of paper ids")
		}
		if len(l) == 0 {
			return nil, nil
		}
		slices.Sort(l)
		l = slices.Compact(l)
		if len(l) > MaxRelationValues {
			return nil, bad("a relation value holds at most 50 papers")
		}
		for _, id := range l {
			if !ValidID(id) {
				return nil, bad("invalid paper id " + id + " in a relation value")
			}
		}
		return l, nil
	}
	if prop.Type == PropertyMultiSelect {
		l, ok := asStrings(raw)
		if !ok {
			if s, isStr := raw.(string); isStr && s == "" {
				return nil, nil
			}
			return nil, bad("a multi_select value is a list of element ids")
		}
		if len(l) == 0 {
			return nil, nil
		}
		slices.Sort(l)
		l = slices.Compact(l)
		if len(l) > MaxMultiSelectValues {
			return nil, bad("too many elements in a multi_select value")
		}
		for _, e := range l {
			if !prop.HasElement(ElementID(e)) {
				return nil, goerr.Wrap(ErrInvalidArgument, "unknown element "+e+" of property "+string(prop.ID), goerr.V("property_id", prop.ID), goerr.V("element_id", e))
			}
		}
		return l, nil
	}
	s, ok := raw.(string)
	if !ok {
		return nil, bad("this property's value is a string")
	}
	if s == "" {
		return nil, nil
	}
	switch prop.Type {
	case PropertyText:
		if len(s) > MaxTextValueLength || strings.ContainsAny(s, "\n\r") || !utf8.ValidString(s) {
			return nil, bad("a text value is one line of at most 2000 bytes")
		}
	case PropertyDate:
		d, ok := NormalizeDateValue(s)
		if !ok {
			return nil, bad("a date value is YYYY-MM-DD, YYYY-MM-DDTHH:MM with Z or an offset, or two of the same form joined by / (start/end, end not before start)")
		}
		return d, nil
	case PropertyURL:
		if !ValidURL(s) {
			return nil, bad("a url value is one line of at most 2000 bytes starting with http:// or https:// and naming a host")
		}
	case PropertySelect:
		if !prop.HasElement(ElementID(s)) {
			return nil, goerr.Wrap(ErrInvalidArgument, "unknown element "+s+" of property "+string(prop.ID), goerr.V("property_id", prop.ID), goerr.V("element_id", s))
		}
	}
	return s, nil
}

// CurrentValue is what a stored value shows under the current property
// definitions: nil when its property is gone or nothing of it remains (an
// element deleted since). Values of deleted properties and elements are
// left in storage and dropped when the item is written next.
func CurrentValue(props []Property, v *PropertyValue) any {
	prop := FindProperty(props, v.PropertyID)
	if prop == nil {
		return nil
	}
	switch prop.Type {
	case PropertyMultiSelect:
		l, ok := v.Strings()
		if !ok {
			return nil
		}
		var keep []string
		for _, e := range l {
			if prop.HasElement(ElementID(e)) {
				keep = append(keep, e)
			}
		}
		if len(keep) == 0 {
			return nil
		}
		return keep
	case PropertySelect:
		s, ok := v.Str()
		if !ok || !prop.HasElement(ElementID(s)) {
			return nil
		}
		return s
	case PropertyDate:
		s, ok := v.Str()
		if !ok {
			return nil
		}
		if _, ok := ParseDateValue(s); !ok {
			return nil
		}
		return s
	case PropertyNumber:
		f, ok := v.Value.(float64)
		if !ok {
			if n, isInt := v.Value.(int64); isInt {
				return float64(n)
			}
			return nil
		}
		return f
	case PropertyCheckbox:
		if b, ok := v.Value.(bool); ok && b {
			return true
		}
		return nil
	case PropertyRelation:
		l, ok := v.Strings()
		if !ok || len(l) == 0 {
			return nil
		}
		return l
	case PropertyURL:
		s, ok := v.Str()
		if !ok || !ValidURL(s) {
			return nil
		}
		return s
	case PropertyCreatedAt, PropertyCreatedBy, PropertyUpdatedAt, PropertyUpdatedBy:
		return nil
	case PropertyPerson:
		l, ok := v.People()
		if !ok || len(l) == 0 {
			return nil
		}
		return PeopleValue(l)
	default:
		s, ok := v.Str()
		if !ok {
			return nil
		}
		return s
	}
}

// VersionValue is a property value kept in a version of an item.
type VersionValue struct {
	PropertyID PropertyID `json:"property_id"`
	Value      any        `json:"value"`
}

// MaxPropertyValueQueryLimit bounds one read of property values.
const MaxPropertyValueQueryLimit = 500

// PropertyValueQuery reads the values of one property of a database in
// Value order, then by item ID (both descending when Desc), or only those
// whose Value equals *Equals (by item ID). Cursor continues after the value
// a previous read ended with.
type PropertyValueQuery struct {
	Property PropertyID
	Desc     bool
	Equals   *string
	Limit    int
	Cursor   string
}

// ValueCursor is a position in a read of property values: the value and
// the item of the last one read.
type ValueCursor struct {
	// Value is a string, or a float64 for a number property.
	Value any     `json:"v"`
	Item  PaperID `json:"i"`
}

// EncodeValueCursor makes the cursor that continues after v.
func EncodeValueCursor(v *PropertyValue) string {
	var at any = ""
	switch x := v.Value.(type) {
	case string, float64:
		at = x
	}
	raw, _ := json.Marshal(ValueCursor{Value: at, Item: v.PaperID})
	return base64.RawURLEncoding.EncodeToString(raw)
}

// ParseValueCursor reads a cursor made by EncodeValueCursor.
func ParseValueCursor(cursor string) (ValueCursor, error) {
	var c ValueCursor
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil || json.Unmarshal(raw, &c) != nil || !ValidID(string(c.Item)) {
		return ValueCursor{}, goerr.Wrap(ErrInvalidArgument, "invalid cursor", goerr.V("cursor", cursor))
	}
	switch c.Value.(type) {
	case string, float64:
	default:
		return ValueCursor{}, goerr.Wrap(ErrInvalidArgument, "invalid cursor", goerr.V("cursor", cursor))
	}
	return c, nil
}

// Validate checks the query's form.
func (q PropertyValueQuery) Validate() error {
	if !ValidID(string(q.Property)) {
		return goerr.Wrap(ErrInvalidArgument, "invalid property id", goerr.V("property_id", q.Property))
	}
	if q.Limit < 1 || q.Limit > MaxPropertyValueQueryLimit {
		return goerr.Wrap(ErrInvalidArgument, "limit out of range", goerr.V("limit", q.Limit))
	}
	if q.Cursor != "" {
		if _, err := ParseValueCursor(q.Cursor); err != nil {
			return err
		}
	}
	return nil
}

// ItemSort is a paper field a database's items can be read in order of.
type ItemSort string

const (
	ItemSortTitle   ItemSort = "title"
	ItemSortCreated ItemSort = "created"
	ItemSortUpdated ItemSort = "updated"
)

// ItemQuery reads a database's items (papers whose DatabaseID is the
// database) in order of Sort, then by ID, both descending when Desc.
type ItemQuery struct {
	Sort   ItemSort
	Desc   bool
	Limit  int
	Cursor string
}

// ItemCursor is a position in an ItemQuery read.
type ItemCursor struct {
	Title string    `json:"s,omitempty"`
	At    time.Time `json:"t,omitempty"`
	ID    PaperID   `json:"i"`
}

func (q ItemQuery) Validate() error {
	switch q.Sort {
	case ItemSortTitle, ItemSortCreated, ItemSortUpdated:
	default:
		return goerr.Wrap(ErrInvalidArgument, "unknown item sort", goerr.V("sort", q.Sort))
	}
	if q.Limit < 1 || q.Limit > MaxPropertyValueQueryLimit {
		return goerr.Wrap(ErrInvalidArgument, "limit out of range", goerr.V("limit", q.Limit))
	}
	if q.Cursor != "" {
		if _, err := ParseItemCursor(q.Cursor); err != nil {
			return err
		}
	}
	return nil
}

// ItemCursorOf is the cursor that continues a read sorted by s after p.
func ItemCursorOf(s ItemSort, p *Paper) string {
	c := ItemCursor{ID: p.ID}
	switch s {
	case ItemSortTitle:
		c.Title = p.Title
	case ItemSortCreated:
		c.At = p.CreatedAt
	default:
		c.At = p.UpdatedAt
	}
	raw, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func ParseItemCursor(cursor string) (ItemCursor, error) {
	var c ItemCursor
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil || json.Unmarshal(raw, &c) != nil || !ValidID(string(c.ID)) {
		return ItemCursor{}, goerr.Wrap(ErrInvalidArgument, "invalid cursor", goerr.V("cursor", cursor))
	}
	return c, nil
}
