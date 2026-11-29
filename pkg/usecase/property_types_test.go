package usecase_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/interfaces"
	"github.com/m-mizutani/papers/pkg/domain/model"
	"github.com/m-mizutani/papers/pkg/usecase"
)

// addProp adds a property of the type to the example's database.
func addProp(t *testing.T, e *env, p *model.Principal, ex *example, name string, typ model.PropertyType) model.PropertyID {
	t.Helper()
	return model.PropertyID(e.apply(t, p, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpAddProperty, Name: ptr(name), PropertyType: typ, Ref: "p"}).Refs["p"])
}

func setValue(t *testing.T, e *env, p *model.Principal, ex *example, item model.PaperID, prop model.PropertyID, v any) {
	t.Helper()
	e.apply(t, p, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpSetValues, Item: string(item), Set: map[string]any{string(prop): v}})
}

func listItems(t *testing.T, e *env, p *model.Principal, ex *example, in usecase.ItemsInput) *usecase.ItemsPage {
	t.Helper()
	return gt.R1(e.uc.ListItems(context.Background(), p, wsA, ex.db.ID, in)).NoError(t)
}

func filtered(t *testing.T, e *env, p *model.Principal, ex *example, c usecase.FilterCondition) []model.PaperID {
	t.Helper()
	return itemIDs(listItems(t, e, p, ex, usecase.ItemsInput{Filter: []usecase.FilterCondition{c}}))
}

func sameIDs(t *testing.T, got, want []model.PaperID) {
	t.Helper()
	g, w := slices.Clone(got), slices.Clone(want)
	slices.Sort(g)
	slices.Sort(w)
	gt.Equal(t, g, w)
}

func TestNumberProperty(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	est := addProp(t, e, alice, ex, "Estimate", model.PropertyNumber)

	// T3: sorted by number, empty values last in either direction
	setValue(t, e, alice, ex, ex.invite, est, 10)
	setValue(t, e, alice, ex, ex.search, est, 2)
	setValue(t, e, alice, ex, ex.x, est, 5)
	asc := listItems(t, e, alice, ex, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: est}})
	gt.Equal(t, itemIDs(asc), []model.PaperID{ex.search, ex.x, ex.invite, ex.notify})
	gt.Equal(t, valueIn(asc.Items[0], est), any(2.0))
	desc := listItems(t, e, alice, ex, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: est, Desc: true}})
	gt.Equal(t, itemIDs(desc), []model.PaperID{ex.invite, ex.x, ex.search, ex.notify})

	// T4: at_least, at_most and equals at the boundary
	setValue(t, e, alice, ex, ex.invite, est, 3)
	setValue(t, e, alice, ex, ex.search, est, 3.0001)
	setValue(t, e, alice, ex, ex.x, est, nil)
	three := 3.0
	sameIDs(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: est, Op: usecase.FilterAtLeast, Number: &three}), []model.PaperID{ex.invite, ex.search})
	gt.Equal(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: est, Op: usecase.FilterAtMost, Number: &three}), []model.PaperID{ex.invite})
	gt.Equal(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: est, Op: usecase.FilterEquals, Number: &three}), []model.PaperID{ex.invite})

	// a number condition needs a number, on a number property
	for _, c := range []usecase.FilterCondition{
		{Property: est, Op: usecase.FilterAtLeast},
		{Property: ex.due, Op: usecase.FilterAtLeast, Number: &three},
	} {
		_, err := e.uc.ListItems(context.Background(), alice, wsA, ex.db.ID, usecase.ItemsInput{Filter: []usecase.FilterCondition{c}})
		isInvalid(t, err)
	}
}

func TestCheckboxProperty(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	blocked := addProp(t, e, alice, ex, "Blocked", model.PropertyCheckbox)
	setValue(t, e, alice, ex, ex.invite, blocked, true)
	setValue(t, e, alice, ex, ex.search, blocked, true)
	setValue(t, e, alice, ex, ex.notify, blocked, true)
	setValue(t, e, alice, ex, ex.notify, blocked, false)

	// T10: checked and unchecked
	sameIDs(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: blocked, Op: usecase.FilterIsNotEmpty}), []model.PaperID{ex.invite, ex.search})
	sameIDs(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: blocked, Op: usecase.FilterIsEmpty}), []model.PaperID{ex.notify, ex.x})

	// T11: not sortable
	_, err := e.uc.ListItems(context.Background(), alice, wsA, ex.db.ID, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: blocked}})
	isInvalid(t, err)
}

func TestURLProperty(t *testing.T) {
	// T15
	e := newEnv(t)
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	spec := addProp(t, e, alice, ex, "Spec", model.PropertyURL)
	setValue(t, e, alice, ex, ex.invite, spec, "https://example.com/a?b=1")
	setValue(t, e, alice, ex, ex.search, spec, "https://other.example/x")
	gt.Equal(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: spec, Op: usecase.FilterStartsWith, Text: "HTTPS://example"}), []model.PaperID{ex.invite})
	sorted := listItems(t, e, alice, ex, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: spec}})
	gt.Equal(t, itemIDs(sorted)[:2], []model.PaperID{ex.invite, ex.search})
}

func TestDateTimesAndPeriods(t *testing.T) {
	e := newEnv(t)
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)

	// T20, T51: the items A, B and C of the spec's figure
	setValue(t, e, alice, ex, ex.invite, ex.due, "2026-12-10")
	setValue(t, e, alice, ex, ex.search, ex.due, "2026-12-11T00:30+09:00")
	setValue(t, e, alice, ex, ex.notify, ex.due, "2026-12-10/2026-12-12")
	setValue(t, e, alice, ex, ex.x, ex.due, nil)
	a, b, c := ex.invite, ex.search, ex.notify
	page := listItems(t, e, alice, ex, usecase.ItemsInput{})
	gt.Equal(t, valueIn(page.Items[1], ex.due), any("2026-12-10T15:30Z"))
	cond := func(op, date string, tz string) []model.PaperID {
		return filtered(t, e, alice, ex, usecase.FilterCondition{Property: ex.due, Op: op, Date: date, TZ: tz})
	}
	sameIDs(t, cond(usecase.FilterOn, "2026-12-11", "Asia/Tokyo"), []model.PaperID{b, c})
	sameIDs(t, cond(usecase.FilterOn, "2026-12-11", ""), []model.PaperID{c})
	sameIDs(t, cond(usecase.FilterOn, "2026-12-10", ""), []model.PaperID{a, b, c})
	sameIDs(t, cond(usecase.FilterBefore, "2026-12-10", "Asia/Tokyo"), []model.PaperID{a, c})
	sameIDs(t, cond(usecase.FilterAfter, "2026-12-12", "Asia/Tokyo"), []model.PaperID{c})
	sameIDs(t, cond(usecase.FilterAfter, "2026-12-11", "Asia/Tokyo"), []model.PaperID{b, c})
	between := filtered(t, e, alice, ex, usecase.FilterCondition{Property: ex.due, Op: usecase.FilterBetween, From: "2026-12-11", To: "2026-12-13", TZ: "Asia/Tokyo"})
	sameIDs(t, between, []model.PaperID{b, c})

	// T21: periods sort by their start, timed values by their UTC date
	setValue(t, e, alice, ex, ex.invite, ex.due, "2026-12-10T09:30Z")
	setValue(t, e, alice, ex, ex.search, ex.due, "2026-12-10")
	setValue(t, e, alice, ex, ex.notify, ex.due, "2026-12-09/2026-12-20")
	sorted := listItems(t, e, alice, ex, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: ex.due}})
	gt.Equal(t, itemIDs(sorted), []model.PaperID{ex.notify, ex.search, ex.invite, ex.x})
}

func TestAutoProperties(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice, bob := e.user(t, "alice"), e.user(t, "bob")
	ex := newExample(t, e, alice)
	created := addProp(t, e, alice, ex, "Created at", model.PropertyCreatedAt)
	createdBy := addProp(t, e, alice, ex, "Created by", model.PropertyCreatedBy)
	updated := addProp(t, e, alice, ex, "Updated at", model.PropertyUpdatedAt)
	updatedBy := addProp(t, e, alice, ex, "Updated by", model.PropertyUpdatedBy)

	// T24: one of each per database
	_, err := e.uc.Apply(ctx, alice, wsA, ex.db.ID, usecase.BatchInput{Ops: []usecase.Op{{Kind: usecase.OpAddProperty, Name: ptr("again"), PropertyType: model.PropertyCreatedBy}}})
	isInvalid(t, err)

	// T26: they cannot be written
	for _, op := range []usecase.Op{
		{Kind: usecase.OpSetValues, Item: string(ex.invite), Set: map[string]any{string(created): "2026-12-10"}},
		{Kind: usecase.OpSetValues, Item: string(ex.invite), Set: map[string]any{string(updatedBy): nil}},
		{Kind: usecase.OpInsertItem, Set: map[string]any{string(createdBy): "x"}},
	} {
		_, err := e.uc.Apply(ctx, alice, wsA, ex.db.ID, usecase.BatchInput{Ops: []usecase.Op{op}})
		isInvalid(t, err)
	}

	// T25: the values come from the item's record; there are no value
	// documents and the REST values leave them out
	page := listItems(t, e, alice, ex, usecase.ItemsInput{})
	for _, row := range page.Items {
		for _, v := range row.Values {
			gt.False(t, v.PropertyID == created || v.PropertyID == createdBy || v.PropertyID == updated || v.PropertyID == updatedBy)
		}
	}
	item := e.paper(t, wsA, ex.invite)
	vals := usecase.ValueMap(e.paper(t, wsA, ex.db.ID).Properties, item, page.Items[0].Values)
	gt.Equal(t, vals[created], any(item.CreatedAt))
	gt.Equal(t, vals[createdBy], any(item.CreatedBy))
	gt.Equal(t, vals[updated], any(item.UpdatedAt))
	gt.Equal(t, vals[updatedBy], any(item.UpdatedBy))
	stored := gt.R1(e.repo.GetPropertyValues(ctx, wsA, []model.PropertyValueRef{{PaperID: ex.invite, PropertyID: created}})).NoError(t)
	gt.A(t, stored).Length(0)

	// T28: a value write after PaperTouchInterval touches the item, with
	// an item_put
	e.clock.Advance(2 * time.Minute)
	since := e.clock.Now()
	setValue(t, e, bob, ex, ex.invite, ex.due, "2026-12-11")
	touched := e.paper(t, wsA, ex.invite)
	gt.Equal(t, touched.UpdatedAt, since)
	gt.Equal(t, touched.UpdatedBy.UserID, bob.User.ID)
	evs := gt.R1(e.repo.ListEvents(ctx, wsA, ex.db.ID, since)).NoError(t)
	gt.True(t, slices.ContainsFunc(evs, func(ev *model.Event) bool { return ev.Type == model.EventItemPut && ev.Paper.ID == ex.invite }))

	// T29: within the interval it does not
	e.clock.Advance(30 * time.Second)
	setValue(t, e, alice, ex, ex.invite, ex.due, "2026-12-12")
	gt.Equal(t, e.paper(t, wsA, ex.invite).UpdatedBy.UserID, bob.User.ID)

	// T32: created_by matches people and agents acting for them, not
	// papers itself
	agent := &model.Principal{User: alice.User, Token: &model.APIToken{ID: model.NewTokenID(), Kind: model.TokenAgent, Scope: model.ScopeWrite, AgentName: "Claude"}}
	e.clock.Advance(time.Minute)
	byAgent := e.apply(t, agent, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpInsertItem, Title: ptr("by agent")}).Items[0].ID
	bySystem := e.apply(t, alice, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpInsertItem, Title: ptr("by system")}).Items[0].ID
	sys := e.paper(t, wsA, bySystem)
	sys.CreatedBy = model.Actor{Kind: model.ActorSystem, Name: "papers"}
	putPaper(t, e, sys)
	e.clock.Advance(time.Minute)
	byBob := e.apply(t, bob, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpInsertItem, Title: ptr("by bob")}).Items[0].ID
	got := filtered(t, e, alice, ex, usecase.FilterCondition{Property: createdBy, Op: usecase.FilterContains, Users: []model.UserID{alice.User.ID}})
	gt.True(t, slices.Contains(got, byAgent))
	gt.True(t, slices.Contains(got, ex.invite))
	gt.False(t, slices.Contains(got, bySystem))
	gt.False(t, slices.Contains(got, byBob))
	gt.Equal(t, filtered(t, e, alice, ex, usecase.FilterCondition{Property: updatedBy, Op: usecase.FilterContains, Users: []model.UserID{bob.User.ID}}), []model.PaperID{ex.invite, byBob})

	// created_at and updated_at sort by the record's fields
	newest := listItems(t, e, alice, ex, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: created, Desc: true}})
	gt.Equal(t, itemIDs(newest)[0], byBob)
	oldest := listItems(t, e, alice, ex, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: updated}})
	gt.Equal(t, itemIDs(oldest)[len(oldest.Items)-1], byBob)
	_, err = e.uc.ListItems(ctx, alice, wsA, ex.db.ID, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: createdBy}})
	isInvalid(t, err)
}

func TestAutoDateFilters(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	created := addProp(t, e, alice, ex, "Created at", model.PropertyCreatedAt)
	at := func(id model.PaperID, ts time.Time) {
		q := e.paper(t, wsA, id)
		q.CreatedAt = ts
		putPaper(t, e, q)
	}
	cond := func(op, date, tz string) []model.PaperID {
		return filtered(t, e, alice, ex, usecase.FilterCondition{Property: created, Op: op, Date: date, TZ: tz})
	}

	// T30: the date in the condition's time zone
	at(ex.invite, time.Date(2026, 11, 28, 16, 0, 0, 0, time.UTC))
	gt.True(t, slices.Contains(cond(usecase.FilterOn, "2026-11-29", "Asia/Tokyo"), ex.invite))
	gt.False(t, slices.Contains(cond(usecase.FilterOn, "2026-11-29", ""), ex.invite))

	// T31: the boundary of a day
	at(ex.invite, time.Date(2026, 11, 28, 14, 59, 59, 0, time.UTC))
	at(ex.search, time.Date(2026, 11, 28, 15, 0, 0, 0, time.UTC))
	got := cond(usecase.FilterBefore, "2026-11-28", "Asia/Tokyo")
	gt.True(t, slices.Contains(got, ex.invite))
	gt.False(t, slices.Contains(got, ex.search))

	// T33: an unknown time zone; empty conditions do not fit
	for _, c := range []usecase.FilterCondition{
		{Property: created, Op: usecase.FilterOn, Date: "2026-11-28", TZ: "Mars/Base"},
		{Property: created, Op: usecase.FilterOn, Date: "2026-11-28", TZ: "Local"},
	} {
		_, err := e.uc.ListItems(ctx, alice, wsA, ex.db.ID, usecase.ItemsInput{Filter: []usecase.FilterCondition{c}})
		isInvalid(t, err)
	}
}

func TestRelationProperty(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	alex, priya := e.user(t, "alex"), e.user(t, "priya")
	ex := newExample(t, e, alex)
	related := addProp(t, e, alex, ex, "Related", model.PropertyRelation)
	notes := e.child(t, alex, wsA, "", "Search design notes")
	draft := gt.R1(e.uc.CreatePaper(ctx, alex, wsA, usecase.CreateInput{Title: "Alex's draft", Visibility: model.VisibilityPrivate})).NoError(t)
	old := e.child(t, alex, wsA, "", "Old roadmap")
	other := e.child(t, alex, wsB, "", "elsewhere")
	priv := gt.R1(e.uc.CreatePaper(ctx, priya, wsA, usecase.CreateInput{Title: "Priya's", Visibility: model.VisibilityPrivate})).NoError(t)

	setValue(t, e, alex, ex, ex.invite, related, []any{string(notes.ID), string(draft.ID), string(old.ID)})
	setValue(t, e, alex, ex, ex.search, related, []any{string(draft.ID)})
	gt.R1(e.uc.Trash(ctx, alex, wsA, old.ID)).NoError(t)

	// T46: each reader sees the papers they may see, never the trashed one
	byAlex := listItems(t, e, alex, ex, usecase.ItemsInput{})
	gt.Equal(t, len(byAlex.Papers), 2)
	gt.Equal(t, byAlex.Papers[notes.ID].Title, "Search design notes")
	gt.True(t, byAlex.Papers[old.ID] == nil)
	byPriya := listItems(t, e, priya, ex, usecase.ItemsInput{})
	gt.Equal(t, len(byPriya.Papers), 1)
	gt.True(t, byPriya.Papers[draft.ID] == nil)
	gt.Equal(t, valueIn(byPriya.Items[0], related), any([]string{string(notes.ID)}))
	gt.Equal(t, valueIn(byPriya.Items[1], related), nil)
	view := gt.R1(e.uc.GetPaper(ctx, priya, wsA, ex.invite)).NoError(t)
	gt.Equal(t, len(view.Papers), 1)

	// T43: contains and is_empty use only the papers the reader may see
	gt.Equal(t, filtered(t, e, alex, ex, usecase.FilterCondition{Property: related, Op: usecase.FilterContains, Papers: []model.PaperID{draft.ID}}), []model.PaperID{ex.invite, ex.search})
	gt.Equal(t, filtered(t, e, alex, ex, usecase.FilterCondition{Property: related, Op: usecase.FilterContains, Papers: []model.PaperID{notes.ID}}), []model.PaperID{ex.invite})
	gt.Equal(t, len(filtered(t, e, alex, ex, usecase.FilterCondition{Property: related, Op: usecase.FilterIsEmpty})), 2)
	gt.A(t, filtered(t, e, priya, ex, usecase.FilterCondition{Property: related, Op: usecase.FilterContains, Papers: []model.PaperID{draft.ID}})).Length(0)
	gt.True(t, slices.Contains(filtered(t, e, priya, ex, usecase.FilterCondition{Property: related, Op: usecase.FilterIsEmpty}), ex.search))

	// T44: a paper the writer may not see, a trashed one, a missing one and
	// one of another workspace are refused alike
	for _, id := range []model.PaperID{priv.ID, old.ID, model.NewPaperID(), other.ID} {
		_, err := e.uc.Apply(ctx, alex, wsA, ex.db.ID, usecase.BatchInput{Ops: []usecase.Op{{Kind: usecase.OpSetValues, Item: string(ex.notify), Set: map[string]any{string(related): []any{string(id)}}}}})
		isInvalid(t, err)
	}
	// an item of the same batch may be named
	res := e.apply(t, alex, wsA, ex.db.ID,
		usecase.Op{Kind: usecase.OpInsertItem, Title: ptr("new"), Ref: "n"},
		usecase.Op{Kind: usecase.OpSetValues, Item: string(ex.notify), Set: map[string]any{string(related): []any{"ref:n"}}},
	)
	gt.A(t, res.Values).Length(1)

	// T47: the stored value keeps the papers the writer may not see, the
	// trashed one and the missing one; whether they show is decided by each
	// reader's access
	storedIn := func(item model.PaperID) []string {
		t.Helper()
		got := gt.R1(e.repo.GetPropertyValues(ctx, wsA, []model.PropertyValueRef{{PaperID: item, PropertyID: related}})).NoError(t)
		if len(got) == 0 {
			return nil
		}
		l, _ := got[0].Strings()
		return l
	}
	sorted := func(ids ...model.PaperID) []string {
		out := make([]string, len(ids))
		for i, id := range ids {
			out[i] = string(id)
		}
		slices.Sort(out)
		return out
	}
	setValue(t, e, alex, ex, ex.invite, ex.due, "2027-01-01")
	gt.Equal(t, storedIn(ex.invite), sorted(notes.ID, draft.ID, old.ID))
	// Priya is shown only the notes; clearing the value keeps the rest
	setValue(t, e, priya, ex, ex.invite, related, nil)
	gt.Equal(t, storedIn(ex.invite), sorted(draft.ID, old.ID))
	setValue(t, e, priya, ex, ex.invite, related, []any{string(notes.ID)})
	gt.Equal(t, storedIn(ex.invite), sorted(notes.ID, draft.ID, old.ID))
	// Alex removes the draft they see; the trashed paper stays
	setValue(t, e, alex, ex, ex.invite, related, []any{string(notes.ID)})
	gt.Equal(t, storedIn(ex.invite), sorted(notes.ID, old.ID))
	// a missing paper stays too
	gone := model.NewPaperID()
	pv := gt.R1(e.repo.GetPropertyValues(ctx, wsA, []model.PropertyValueRef{{PaperID: ex.invite, PropertyID: related}})).NoError(t)[0]
	pv.Value = sorted(notes.ID, old.ID, gone)
	gt.NoError(t, e.repo.RunTx(ctx, wsA, func(tx interfaces.Tx) error { return tx.PutPropertyValue(pv) })).Required()
	setValue(t, e, alex, ex, ex.invite, related, nil)
	gt.Equal(t, storedIn(ex.invite), sorted(old.ID, gone))
	// a paper restored from the trash shows again
	gt.R1(e.uc.RestoreFromTrash(ctx, alex, wsA, old.ID)).NoError(t)
	gt.Equal(t, valueIn(listItems(t, e, alex, ex, usecase.ItemsInput{}).Items[0], related), any([]string{string(old.ID)}))
	setValue(t, e, alex, ex, ex.invite, related, []any{string(notes.ID), string(draft.ID)})
	gt.R1(e.uc.Trash(ctx, alex, wsA, old.ID)).NoError(t)

	// only the last value written in a batch is checked
	e.apply(t, alex, wsA, ex.db.ID,
		usecase.Op{Kind: usecase.OpSetValues, Item: string(ex.notify), Set: map[string]any{string(related): []any{string(old.ID)}}},
		usecase.Op{Kind: usecase.OpSetValues, Item: string(ex.notify), Set: map[string]any{string(related): []any{string(notes.ID)}}},
	)
	stored := gt.R1(e.repo.GetPropertyValues(ctx, wsA, []model.PropertyValueRef{{PaperID: ex.notify, PropertyID: related}})).NoError(t)
	gt.A(t, stored).Length(1)
	gt.Equal(t, stored[0].Value, any([]string{string(notes.ID)}))

	// a version's relation values show only what the reader may see
	v := gt.R1(e.uc.SaveVersion(ctx, alex, wsA, ex.invite, "")).NoError(t)
	byAlexV := gt.R1(e.uc.GetVersion(ctx, alex, wsA, ex.invite, v.Number)).NoError(t)
	gt.Equal(t, len(byAlexV.Papers), 2)
	byPriyaV := gt.R1(e.uc.GetVersion(ctx, priya, wsA, ex.invite, v.Number)).NoError(t)
	gt.Equal(t, len(byPriyaV.Papers), 1)
	gt.True(t, byPriyaV.Papers[notes.ID] != nil)
	for _, pv := range byPriyaV.Values {
		if pv.PropertyID == related {
			gt.Equal(t, pv.Value, any([]string{string(notes.ID)}))
		}
	}

	// sort is refused
	_, err := e.uc.ListItems(ctx, alex, wsA, ex.db.ID, usecase.ItemsInput{Sort: usecase.ItemSortSpec{Property: related}})
	isInvalid(t, err)
}

func TestRelationReads(t *testing.T) {
	// T40: automatic properties add no read; relation values add one batch
	// read of their papers per read of items and values
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	count := func() int {
		e.count.reset()
		listItems(t, e, alice, ex, usecase.ItemsInput{Limit: 50})
		return e.count.reads()
	}
	base := count()
	addProp(t, e, alice, ex, "Created at", model.PropertyCreatedAt)
	addProp(t, e, alice, ex, "Updated by", model.PropertyUpdatedBy)
	gt.Equal(t, count(), base)
	related := addProp(t, e, alice, ex, "Related", model.PropertyRelation)
	notes := e.child(t, alice, wsA, "", "notes")
	setValue(t, e, alice, ex, ex.invite, related, []any{string(notes.ID)})
	setValue(t, e, alice, ex, ex.search, related, []any{string(notes.ID)})
	gt.Equal(t, count(), base+1)
	_ = ctx
}

func TestMoveRelationValues(t *testing.T) {
	// T48
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	related := addProp(t, e, alice, ex, "Related", model.PropertyRelation)
	stays := e.child(t, alice, wsA, "", "stays")
	setValue(t, e, alice, ex, ex.invite, related, []any{string(ex.search), string(stays.ID)})
	setValue(t, e, alice, ex, ex.notify, related, []any{string(stays.ID)})
	gt.R1(e.uc.SaveVersion(ctx, alice, wsA, ex.invite, "")).NoError(t)
	gt.R1(e.uc.MovePaper(ctx, alice, wsA, ex.db.ID, usecase.MoveInput{Workspace: wsB, Parent: string(e.home(t, wsB))})).NoError(t)

	f := gt.R1(e.repo.GetForward(ctx, wsA, ex.db.ID)).NoError(t)
	page := gt.R1(e.uc.ListItems(ctx, alice, wsB, f.ToPaperID, usecase.ItemsInput{})).NoError(t)
	gt.A(t, page.Items).Length(4)
	newSearch := page.Items[1].Item.ID
	gt.Equal(t, valueIn(page.Items[0], related), any([]string{string(newSearch)}))
	gt.Equal(t, valueIn(page.Items[2], related), nil)
	stored := gt.R1(e.repo.GetPropertyValues(ctx, wsB, []model.PropertyValueRef{{PaperID: page.Items[2].Item.ID, PropertyID: related}})).NoError(t)
	gt.A(t, stored).Length(0)
	v := gt.R1(e.uc.GetVersion(ctx, alice, wsB, page.Items[0].Item.ID, 1)).NoError(t)
	for _, vv := range v.Values {
		if vv.PropertyID == related {
			gt.Equal(t, vv.Value, any([]string{string(newSearch)}))
		}
	}
}

func TestExportNewTypes(t *testing.T) {
	// T36
	e := newEnv(t)
	ctx := context.Background()
	alice := e.user(t, "alice")
	ex := newExample(t, e, alice)
	est := addProp(t, e, alice, ex, "Estimate", model.PropertyNumber)
	blocked := addProp(t, e, alice, ex, "Blocked", model.PropertyCheckbox)
	related := addProp(t, e, alice, ex, "Related", model.PropertyRelation)
	addProp(t, e, alice, ex, "Created at", model.PropertyCreatedAt)
	addProp(t, e, alice, ex, "Created by", model.PropertyCreatedBy)
	notes := e.child(t, alice, wsA, "", "Notes")
	e.apply(t, alice, wsA, ex.db.ID, usecase.Op{Kind: usecase.OpSetValues, Item: string(ex.invite), Set: map[string]any{
		string(est): 1200, string(blocked): true, string(related): []any{string(notes.ID), string(ex.search)}, string(ex.due): "2026-12-10/2026-12-12",
	}})
	created := e.paper(t, wsA, ex.invite).CreatedAt.UTC().Format(time.RFC3339)
	md := gt.R1(e.uc.Export(ctx, alice, wsA, ex.db.ID)).NoError(t)
	gt.S(t, md).Contains("| Name | 状態 | 期日 | Estimate | Blocked | Related | Created at | Created by |")
	gt.True(t, slices.ContainsFunc([]string{"Notes, 検索の改善", "検索の改善, Notes"}, func(s string) bool { return containsStr(md, s) }))
	gt.S(t, md).Contains("| 招待機能 | 進行中 | 2026-12-10/2026-12-12 | 1200 | true |")
	gt.S(t, md).Contains("| " + created + " | alice |")
	item := gt.R1(e.uc.Export(ctx, alice, wsA, ex.invite)).NoError(t)
	gt.S(t, item).Contains("- Estimate: 1200\n- Blocked: true\n- Related: ")
	gt.S(t, item).Contains("- Created by: alice")
}
