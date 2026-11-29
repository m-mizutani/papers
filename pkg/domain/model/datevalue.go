package model

import (
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

// A date value is one of four forms (spec: date with time and period):
//
//	2026-12-10                          a date (no time zone)
//	2026-12-10T00:30Z                   an instant in UTC, to the minute
//	2026-12-10/2026-12-12               a period of dates, both ends included
//	2026-12-10T00:30Z/2026-12-10T02:00Z a period of instants
//
// Both ends of a period have the same form, and the end is after the
// start. The string starts with the start's date, so the Value index sorts
// date values by their start.

const (
	dateLayout    = "2006-01-02"
	instantLayout = "2006-01-02T15:04Z"
)

// DateValue is a parsed date value.
type DateValue struct {
	// Start and End are the stored parts; End equals Start when the value
	// is not a period.
	Start, End string
	// Timed is true when the parts are instants.
	Timed bool
}

// parseStoredPart reads one stored part: a date or an instant in UTC.
func parseStoredPart(s string) (time.Time, bool, bool) {
	if len(s) == len(dateLayout) {
		t, err := time.Parse(dateLayout, s)
		return t, false, err == nil && t.Format(dateLayout) == s
	}
	if len(s) == len(instantLayout) {
		t, err := time.Parse(instantLayout, s)
		return t, true, err == nil && t.Format(instantLayout) == s
	}
	return time.Time{}, false, false
}

// ParseDateValue reads a stored date value.
func ParseDateValue(s string) (DateValue, bool) {
	start, end, period := strings.Cut(s, "/")
	ts, timed, ok := parseStoredPart(start)
	if !ok {
		return DateValue{}, false
	}
	if !period {
		return DateValue{Start: start, End: start, Timed: timed}, true
	}
	te, timedEnd, ok := parseStoredPart(end)
	if !ok || timedEnd != timed || !te.After(ts) {
		return DateValue{}, false
	}
	return DateValue{Start: start, End: end, Timed: timed}, true
}

// normalizePart reads one written part: a date, or a time with Z or an
// offset (seconds, when given, are 00), and returns its stored form.
func normalizePart(s string) (string, bool, bool) {
	if len(s) == len(dateLayout) {
		t, err := time.Parse(dateLayout, s)
		return s, false, err == nil && t.Format(dateLayout) == s
	}
	for _, layout := range []string{"2006-01-02T15:04Z07:00", "2006-01-02T15:04:05Z07:00"} {
		t, err := time.Parse(layout, s)
		if err != nil {
			continue
		}
		if t.Second() != 0 || t.Nanosecond() != 0 {
			return "", false, false
		}
		// A written time must name its offset; time.Parse accepts only Z
		// or ±hh:mm here, so a time without one never parses.
		return t.UTC().Format(instantLayout), true, true
	}
	return "", false, false
}

// NormalizeDateValue checks a written date value and returns its stored
// form: times become instants in UTC, and a period whose ends are equal
// becomes a single value.
func NormalizeDateValue(s string) (string, bool) {
	start, end, period := strings.Cut(s, "/")
	ns, timed, ok := normalizePart(start)
	if !ok {
		return "", false
	}
	if !period {
		return ns, true
	}
	ne, timedEnd, ok := normalizePart(end)
	if !ok || timedEnd != timed || ne < ns {
		return "", false
	}
	if ne == ns {
		return ns, true
	}
	return ns + "/" + ne, true
}

// partDate is the date (YYYY-MM-DD) of a stored part in loc.
func partDate(s string, timed bool, loc *time.Location) string {
	if !timed {
		return s
	}
	t, err := time.Parse(instantLayout, s)
	if err != nil {
		return s
	}
	return t.In(loc).Format(dateLayout)
}

// Dates returns the dates of the start and the end in loc: a date part
// stays as it is, an instant becomes its date in loc.
func (d DateValue) Dates(loc *time.Location) (string, string) {
	return partDate(d.Start, d.Timed, loc), partDate(d.End, d.Timed, loc)
}

// InstantDate is the date of t in loc.
func InstantDate(t time.Time, loc *time.Location) string {
	return t.In(loc).Format(dateLayout)
}

// ValidURL reports whether s is a url value: one line of 1 to
// MaxTextValueLength bytes, an http or https URL naming a host.
func ValidURL(s string) bool {
	if s == "" || len(s) > MaxTextValueLength || strings.ContainsAny(s, "\n\r\t ") || !utf8.ValidString(s) {
		return false
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	return scheme == "http" || scheme == "https"
}

// AutoValue is what an automatic property shows for an item: a time.Time
// (created_at, updated_at) or an Actor (created_by, updated_by); nil for
// other types.
func AutoValue(t PropertyType, item *Paper) any {
	switch t {
	case PropertyCreatedAt:
		return item.CreatedAt
	case PropertyCreatedBy:
		return item.CreatedBy
	case PropertyUpdatedAt:
		return item.UpdatedAt
	case PropertyUpdatedBy:
		return item.UpdatedBy
	}
	return nil
}
