package model_test

import (
	"testing"
	"time"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

func TestNormalizeDateValue(t *testing.T) {
	// Property types spec T17, T18, T19, T39.
	for in, want := range map[string]string{
		"2026-12-10":                          "2026-12-10",
		"2026-12-10T00:30Z":                   "2026-12-10T00:30Z",
		"2026-12-10T09:30+09:00":              "2026-12-10T00:30Z",
		"2026-12-10T09:30:00+09:00":           "2026-12-10T00:30Z",
		"2026-12-10/2026-12-12":               "2026-12-10/2026-12-12",
		"2026-12-10T00:30Z/2026-12-10T02:00Z": "2026-12-10T00:30Z/2026-12-10T02:00Z",
		"2026-12-10/2026-12-10":               "2026-12-10",
	} {
		got, ok := model.NormalizeDateValue(in)
		gt.True(t, ok).Describef("%s", in)
		gt.Equal(t, got, want)
		_, ok = model.ParseDateValue(got)
		gt.True(t, ok).Describef("stored %s", got)
	}
	for _, bad := range []string{
		"2026-12-12/2026-12-10", "2026-12-10/2026-12-12T09:00Z", "2026-12-10T25:00Z",
		"2026-12-10T09:30", "2026-12-10T09:30:15Z", "2026-02-30", "x", "2026-12-10/",
	} {
		_, ok := model.NormalizeDateValue(bad)
		gt.False(t, ok).Describef("%s", bad)
	}
	due := model.Property{ID: model.NewPropertyID(), Name: "Due", Type: model.PropertyDate}
	gt.Equal(t, gt.R1(model.NormalizeValue(&due, "2026-12-10T09:30+09:00")).NoError(t), any("2026-12-10T00:30Z"))
	gt.Equal(t, model.CurrentValue([]model.Property{due}, &model.PropertyValue{PropertyID: due.ID, Value: "2026-12-10"}), any("2026-12-10"))
	gt.Nil(t, model.CurrentValue([]model.Property{due}, &model.PropertyValue{PropertyID: due.ID, Value: "2026-12-10T09:30"}))
}

func TestDateValueDates(t *testing.T) {
	tokyo := gt.R1(model.LoadTimeZone("Asia/Tokyo")).NoError(t)
	d, ok := model.ParseDateValue("2026-12-10T15:30Z")
	gt.True(t, ok)
	s, e := d.Dates(tokyo)
	gt.Equal(t, s, "2026-12-11")
	gt.Equal(t, e, "2026-12-11")
	s, _ = d.Dates(time.UTC)
	gt.Equal(t, s, "2026-12-10")
	p, _ := model.ParseDateValue("2026-12-10/2026-12-12")
	s, e = p.Dates(tokyo)
	gt.Equal(t, s, "2026-12-10")
	gt.Equal(t, e, "2026-12-12")
}

func TestLoadTimeZone(t *testing.T) {
	gt.R1(model.LoadTimeZone("Asia/Tokyo")).NoError(t)
	for _, bad := range []string{"", "Local", "Mars/Base"} {
		_, err := model.LoadTimeZone(bad)
		invalid(t, err)
	}
	u := &model.User{ID: model.NewUserID(), Email: "a@example.com", TimeZone: "Mars/Base"}
	invalid(t, u.Validate())
	u.TimeZone = "Europe/Paris"
	gt.NoError(t, u.Validate())
}
