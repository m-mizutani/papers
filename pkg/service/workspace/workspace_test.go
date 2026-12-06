package workspace_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/m-mizutani/goerr/v2"
	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
	"github.com/m-mizutani/papers/pkg/service/workspace"
)

func write(t *testing.T, dir, name, body string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	gt.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
	gt.NoError(t, os.WriteFile(p, []byte(body), 0o600))
	return p
}

const policy = `package papers.authz

allow if input.user.domain == "example.com"
allow if input.user.email == "guest@other.com"
`

func setup(t *testing.T) string {
	dir := t.TempDir()
	write(t, dir, "security.toml", `
[workspace]
id = "security"
name = "Security Team"
description = "incident notes"
emoji = "🛡️"
language = "ja"

[authz]
policy = ["policies/security.rego"]
`)
	write(t, dir, "policies/security.rego", policy)
	write(t, dir, "open.toml", `
[workspace]
id = "open"
`)
	return dir
}

func TestLoadAndAllow(t *testing.T) {
	ctx := context.Background()
	now := time.Unix(1000, 0)
	dir := setup(t)
	global := write(t, t.TempDir(), "global.toml", `
[[group]]
name = "Teams"
workspaces = ["security"]
`)
	r := gt.R1(workspace.Load(ctx, dir, global, workspace.WithClock(func() time.Time { return now }))).NoError(t)

	list := r.List()
	gt.A(t, list).Length(2)
	gt.Equal(t, list[0].ID, model.WorkspaceID("open")) // file name order
	gt.Equal(t, list[0].Name, "open")                  // name defaults to the id
	sec, ok := r.Get("security")
	gt.True(t, ok)
	gt.Equal(t, sec.Description, "incident notes")
	gt.Equal(t, sec.Group, "Teams")
	gt.Equal(t, r.Groups(), []model.WorkspaceGroup{{Name: "Teams", Workspaces: []model.WorkspaceID{"security"}}})

	alice := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	guest := &model.User{ID: model.NewUserID(), Email: "Guest@other.com"}
	mallory := &model.User{ID: model.NewUserID(), Email: "mallory@evil.com"}
	gt.True(t, gt.R1(readable(r, ctx, alice, "security")).NoError(t))
	gt.True(t, gt.R1(readable(r, ctx, guest, "security")).NoError(t))
	gt.False(t, gt.R1(readable(r, ctx, mallory, "security")).NoError(t))
	// no rule: every signed-in user
	gt.True(t, gt.R1(readable(r, ctx, mallory, "open")).NoError(t))
	// unknown workspace
	gt.False(t, gt.R1(readable(r, ctx, alice, "nothing")).NoError(t))

	// decisions are cached for a minute: a changed email does not matter yet
	alice.Email = "alice@evil.com"
	gt.True(t, gt.R1(readable(r, ctx, alice, "security")).NoError(t))
	now = now.Add(workspace.CacheTTL)
	gt.False(t, gt.R1(readable(r, ctx, alice, "security")).NoError(t))
}

func TestAccessAnonymous(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	write(t, dir, "guests.toml", "[workspace]\nid = \"guests\"\n[authz]\npolicy = [\"g.rego\"]\n")
	write(t, dir, "g.rego", "package papers.authz\n\nallow if input.user.anonymous\n")
	write(t, dir, "team.toml", "[workspace]\nid = \"team\"\n[authz]\npolicy = [\"t.rego\"]\n")
	write(t, dir, "t.rego", "package papers.authz\n\nallow if input.user.domain == \"example.com\"\n")
	r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)

	anon := model.NewAnonymousUser(time.Now())
	alice := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	// a rule on the anonymous flag admits anonymous users only
	gt.True(t, gt.R1(readable(r, ctx, anon, "guests")).NoError(t))
	gt.False(t, gt.R1(readable(r, ctx, alice, "guests")).NoError(t))
	// rules written with real domains keep anonymous users out
	gt.False(t, gt.R1(readable(r, ctx, anon, "team")).NoError(t))
	gt.True(t, gt.R1(readable(r, ctx, alice, "team")).NoError(t))
}

func TestLoadRejectsBadConfiguration(t *testing.T) {
	ctx := context.Background()
	cases := map[string]map[string]string{
		"bad id":           {"a.toml": "[workspace]\nid = \"Bad_ID\"\n"},
		"duplicated id":    {"a.toml": "[workspace]\nid = \"x\"\n", "b.toml": "[workspace]\nid = \"x\"\n"},
		"unknown key":      {"a.toml": "[workspace]\nid = \"x\"\nowner = \"me\"\n"},
		"emoji and color":  {"a.toml": "[workspace]\nid = \"x\"\nemoji = \"a\"\ncolor = \"red\"\n"},
		"missing policy":   {"a.toml": "[workspace]\nid = \"x\"\n[authz]\npolicy = [\"nope.rego\"]\n"},
		"bad rego":         {"a.toml": "[workspace]\nid = \"x\"\n[authz]\npolicy = [\"p.rego\"]\n", "p.rego": "package papers.authz\nallow if {"},
		"empty authz":      {"a.toml": "[workspace]\nid = \"x\"\n[authz]\n"},
		"sandbox not bool": {"a.toml": "[workspace]\nid = \"x\"\n[sandbox]\nexternal_resources = \"no\"\n"},
		"sandbox unknown":  {"a.toml": "[workspace]\nid = \"x\"\n[sandbox]\nnetwork = false\n"},
	}
	for name, files := range cases {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			for f, body := range files {
				write(t, dir, f, body)
			}
			_, err := workspace.Load(ctx, dir, "")
			gt.Error(t, err)
		})
	}

	t.Run("no workspace", func(t *testing.T) {
		_, err := workspace.Load(ctx, t.TempDir(), "")
		gt.Error(t, err)
	})
	t.Run("group with unknown workspace", func(t *testing.T) {
		g := write(t, t.TempDir(), "g.toml", "[[group]]\nname = \"x\"\nworkspaces = [\"nope\"]\n")
		_, err := workspace.Load(ctx, setup(t), g)
		gt.Error(t, err)
	})
}

func TestNonBooleanAllowIsAnError(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	write(t, dir, "a.toml", "[workspace]\nid = \"x\"\n[authz]\npolicy = [\"p.rego\"]\n")
	write(t, dir, "p.rego", "package papers.authz\nallow := \"yes\"\n")
	r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
	_, err := readable(r, ctx, &model.User{ID: model.NewUserID(), Email: "a@b.c"}, "x")
	gt.Error(t, err)
}

func TestSandboxExternalResources(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	write(t, dir, "closed.toml", "[workspace]\nid = \"closed\"\n[sandbox]\nexternal_resources = false\n")
	write(t, dir, "open.toml", "[workspace]\nid = \"open\"\n")
	write(t, dir, "explicit.toml", "[workspace]\nid = \"explicit\"\n[sandbox]\nexternal_resources = true\n")
	r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)

	closed, ok := r.Get("closed")
	gt.True(t, ok)
	gt.False(t, closed.Sandbox.ExternalResources)
	open, ok := r.Get("open")
	gt.True(t, ok)
	gt.False(t, open.Sandbox.ExternalResources) // T13: default is false
	explicit, ok := r.Get("explicit")
	gt.True(t, ok)
	gt.True(t, explicit.Sandbox.ExternalResources)
}

func ids(r *workspace.Registry) []model.WorkspaceID {
	var out []model.WorkspaceID
	for _, w := range r.List() {
		out = append(out, w.ID)
	}
	return out
}

func TestLoadReadsSubdirectories(t *testing.T) {
	ctx := context.Background()

	t.Run("files two levels down are read", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "a.toml", "[workspace]\nid = \"a\"\n")
		write(t, dir, "x/y/b.toml", "[workspace]\nid = \"b\"\n")
		r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
		gt.Equal(t, ids(r), []model.WorkspaceID{"a", "b"})
	})

	t.Run("a flat directory loads as before", func(t *testing.T) {
		r := gt.R1(workspace.Load(ctx, setup(t), "")).NoError(t)
		gt.Equal(t, ids(r), []model.WorkspaceID{"open", "security"})
	})

	t.Run("subdirectories without toml files configure nothing", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "policies/p.rego", policy)
		_, err := workspace.Load(ctx, dir, "")
		gt.Error(t, err)
	})

	t.Run("the id comes from the file, not the directory", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "team/ws.toml", "[workspace]\nid = \"alpha\"\n")
		r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
		gt.Equal(t, ids(r), []model.WorkspaceID{"alpha"})
	})

	t.Run("policies resolve from the directory of their file", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "sec/sec.toml", "[workspace]\nid = \"sec\"\n[authz]\npolicy = [\"sec.rego\"]\n")
		write(t, dir, "sec/sec.rego", policy)
		r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
		in := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
		out := &model.User{ID: model.NewUserID(), Email: "bob@other.com"}
		gt.True(t, gt.R1(readable(r, ctx, in, "sec")).NoError(t))
		gt.False(t, gt.R1(readable(r, ctx, out, "sec")).NoError(t))
	})

	t.Run("names starting with a dot are skipped", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "a.toml", "[workspace]\nid = \"a\"\n")
		write(t, dir, ".hidden/b.toml", "not toml")
		write(t, dir, ".c.toml", "not toml")
		r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
		gt.Equal(t, ids(r), []model.WorkspaceID{"a"})
	})

	t.Run("an id defined in two directories names both files", func(t *testing.T) {
		dir := t.TempDir()
		x := write(t, dir, "a/x.toml", "[workspace]\nid = \"same\"\n")
		y := write(t, dir, "b/y.toml", "[workspace]\nid = \"same\"\n")
		_, err := workspace.Load(ctx, dir, "")
		gt.Error(t, err)
		gt.Equal(t, goerr.Values(err)["files"], any([]string{x, y}))
	})

	t.Run("workspaces are ordered by relative path", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "z.toml", "[workspace]\nid = \"z\"\n")
		write(t, dir, "a/m.toml", "[workspace]\nid = \"m\"\n")
		write(t, dir, "a-b.toml", "[workspace]\nid = \"ab\"\n")
		r := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
		gt.Equal(t, ids(r), []model.WorkspaceID{"ab", "m", "z"})
	})

	t.Run("the directory itself may be a symbolic link", func(t *testing.T) {
		dir := t.TempDir()
		write(t, dir, "real/a.toml", "[workspace]\nid = \"a\"\n")
		link := filepath.Join(dir, "link")
		gt.NoError(t, os.Symlink(filepath.Join(dir, "real"), link))
		r := gt.R1(workspace.Load(ctx, link, "")).NoError(t)
		gt.Equal(t, ids(r), []model.WorkspaceID{"a"})
	})
}

func readable(r *workspace.Registry, ctx context.Context, u *model.User, ws model.WorkspaceID) (bool, error) {
	a, err := r.Access(ctx, u, ws)
	return a.Read, err
}

// loadPolicy loads one workspace "x" whose rule is the given Rego body.
func loadPolicy(t *testing.T, body string, opts ...workspace.Option) *workspace.Registry {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, "a.toml", "[workspace]\nid = \"x\"\n[authz]\npolicy = [\"p.rego\"]\n")
	write(t, dir, "p.rego", "package papers.authz\n\n"+body)
	return gt.R1(workspace.Load(context.Background(), dir, "", opts...)).NoError(t)
}

func TestAccessDenyWrite(t *testing.T) {
	ctx := context.Background()
	r := loadPolicy(t, `allow if input.user.domain != "evil.com"
deny.write.body if input.user.email == "reader@example.com"
deny.write.comment if input.user.email == "quiet@example.com"
deny.write.html if input.user.anonymous
`)
	full := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	reader := &model.User{ID: model.NewUserID(), Email: "reader@example.com"}
	quiet := &model.User{ID: model.NewUserID(), Email: "quiet@example.com"}
	anon := model.NewAnonymousUser(time.Now())
	out := &model.User{ID: model.NewUserID(), Email: "mallory@evil.com"}

	// T1: each user gets the permissions the rules give
	gt.Equal(t, gt.R1(r.Access(ctx, full, "x")).NoError(t), model.FullAccess())
	// T4: a forbidden body forbids HTML too; comments stay
	gt.Equal(t, gt.R1(r.Access(ctx, reader, "x")).NoError(t), model.WorkspaceAccess{Read: true, WriteComment: true})
	gt.Equal(t, gt.R1(r.Access(ctx, quiet, "x")).NoError(t), model.WorkspaceAccess{Read: true, WriteBody: true, WriteHTML: true})
	gt.Equal(t, gt.R1(r.Access(ctx, anon, "x")).NoError(t), model.WorkspaceAccess{Read: true, WriteBody: true, WriteComment: true})
	// T5: not allowed is nothing, whatever deny says
	gt.Equal(t, gt.R1(r.Access(ctx, out, "x")).NoError(t), model.WorkspaceAccess{})
}

func TestAccessWithoutDeny(t *testing.T) {
	ctx := context.Background()
	// T2 / T25: a policy with allow only gives everything to whom it allows
	r := loadPolicy(t, policy[len("package papers.authz\n\n"):])
	in := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	out := &model.User{ID: model.NewUserID(), Email: "bob@other.com"}
	gt.Equal(t, gt.R1(r.Access(ctx, in, "x")).NoError(t), model.FullAccess())
	gt.Equal(t, gt.R1(r.Access(ctx, out, "x")).NoError(t), model.WorkspaceAccess{})

	// T26: no [authz] is everything for everyone, anonymous users included
	dir := t.TempDir()
	write(t, dir, "open.toml", "[workspace]\nid = \"open\"\n")
	open := gt.R1(workspace.Load(ctx, dir, "")).NoError(t)
	gt.Equal(t, gt.R1(open.Access(ctx, model.NewAnonymousUser(time.Now()), "open")).NoError(t), model.FullAccess())
}

func TestAccessRejectsBadDeny(t *testing.T) {
	ctx := context.Background()
	u := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	cases := map[string]string{
		// T3
		"not a boolean": "allow := true\ndeny.write.html := \"yes\"\n",
		// T28
		"misspelt":        "allow := true\ndeny.write.htm := true\n",
		"not under write": "allow := true\ndeny.read := true\n",
		// T29
		"write is a boolean": "allow := true\ndeny.write := true\n",
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			// loading succeeds: the values depend on the input
			r := loadPolicy(t, body)
			a, err := r.Access(ctx, u, "x")
			gt.Error(t, err)
			gt.Equal(t, a, model.WorkspaceAccess{})
		})
	}

	t.Run("a misspelt rule that is undefined for this user is not an error", func(t *testing.T) {
		r := loadPolicy(t, "allow := true\ndeny.write.htm if input.user.anonymous\n")
		gt.Equal(t, gt.R1(r.Access(ctx, u, "x")).NoError(t), model.FullAccess())
	})
}

func TestAccessIsCachedWhole(t *testing.T) {
	// T27: one evaluation answers all four permissions for a minute
	ctx := context.Background()
	now := time.Now()
	r := loadPolicy(t, "allow := true\ndeny.write.html if input.user.domain != \"example.com\"\n", workspace.WithClock(func() time.Time { return now }))
	u := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	gt.Equal(t, gt.R1(r.Access(ctx, u, "x")).NoError(t), model.FullAccess())
	u.Email = "alice@other.com"
	gt.Equal(t, gt.R1(r.Access(ctx, u, "x")).NoError(t), model.FullAccess())
	now = now.Add(workspace.CacheTTL)
	gt.Equal(t, gt.R1(r.Access(ctx, u, "x")).NoError(t), model.WorkspaceAccess{Read: true, WriteBody: true, WriteComment: true})
}

func TestExampleConfig(t *testing.T) {
	// T25 with the example's own policy, and the handbook the e2e tests use
	ctx := context.Background()
	r := gt.R1(workspace.Load(ctx, "../../../examples/config", "../../../examples/global.toml")).NoError(t)
	member := &model.User{ID: model.NewUserID(), Email: "alice@example.com"}
	dev := &model.User{ID: model.NewUserID(), Email: "dev@localhost"}
	anon := model.NewAnonymousUser(time.Now())
	gt.Equal(t, gt.R1(r.Access(ctx, member, "security")).NoError(t), model.FullAccess())
	gt.Equal(t, gt.R1(r.Access(ctx, anon, "security")).NoError(t), model.WorkspaceAccess{})

	gt.Equal(t, gt.R1(r.Access(ctx, anon, "handbook")).NoError(t), model.WorkspaceAccess{Read: true, WriteComment: true})
	gt.Equal(t, gt.R1(r.Access(ctx, member, "handbook")).NoError(t), model.WorkspaceAccess{Read: true, WriteComment: true})
	gt.Equal(t, gt.R1(r.Access(ctx, dev, "handbook")).NoError(t), model.WorkspaceAccess{Read: true, WriteBody: true, WriteComment: true})
}
