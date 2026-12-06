package usecase_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/interfaces"
	"github.com/m-mizutani/papers/pkg/domain/model"
	"github.com/m-mizutani/papers/pkg/repository/memory"
	"github.com/m-mizutani/papers/pkg/service/attachment"
	"github.com/m-mizutani/papers/pkg/service/workspace"
	"github.com/m-mizutani/papers/pkg/usecase"
)

type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// rules lets a test decide who may use which workspace.
type rules struct {
	*workspace.Registry
	deny   map[model.WorkspaceID]map[model.UserID]bool
	access map[model.WorkspaceID]map[model.UserID]model.WorkspaceAccess
	// none makes every workspace refuse everyone.
	none bool
}

func (r *rules) Access(ctx context.Context, u *model.User, ws model.WorkspaceID) (model.WorkspaceAccess, error) {
	if r.none || r.deny[ws][u.ID] {
		return model.WorkspaceAccess{}, nil
	}
	if a, ok := r.access[ws][u.ID]; ok {
		return a, nil
	}
	return r.Registry.Access(ctx, u, ws)
}

type env struct {
	repo  *memory.Repository
	count *counting
	store *attachment.Memory
	rules *rules
	uc    *usecase.UseCases
	clock *clock
	cfg   usecase.Config
}

// another is a second instance on the same storage.
func (e *env) another(t *testing.T) *usecase.UseCases {
	t.Helper()
	uc, err := usecase.New(e.count, e.rules, e.store, e.cfg, usecase.WithClock(e.clock.Now), usecase.WithoutBackgroundJobs())
	gt.NoError(t, err).Required()
	return uc
}

const (
	wsA model.WorkspaceID = "alpha"
	wsB model.WorkspaceID = "beta"
)

func newEnv(t *testing.T) *env {
	t.Helper()
	return newEnvWith(t, nil)
}

// newEnvWith builds an env whose config tune may change, with extra
// options for the use cases.
func newEnvWith(t *testing.T, tune func(*usecase.Config), opts ...usecase.Option) *env {
	t.Helper()
	repo := memory.New(memory.WithEventBuffer(256))
	count := &counting{Repository: repo}
	c := &clock{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}
	r := &rules{
		Registry: workspace.Static(&model.Workspace{ID: wsA, Name: "Alpha", Description: "write runbooks"}, &model.Workspace{ID: wsB, Name: "Beta"}),
		deny:     map[model.WorkspaceID]map[model.UserID]bool{},
		access:   map[model.WorkspaceID]map[model.UserID]model.WorkspaceAccess{},
	}
	store := attachment.NewMemory()
	cfg := usecase.Config{
		MaxOpsPerBatch: 300, PaperTouchInterval: time.Minute, TrashRetention: 30 * 24 * time.Hour, JobLease: time.Minute, JobStep: 200,
	}
	if tune != nil {
		tune(&cfg)
	}
	if len(opts) == 0 {
		opts = []usecase.Option{usecase.WithSyncJobs()}
	}
	uc, err := usecase.New(count, r, store, cfg, append([]usecase.Option{usecase.WithClock(c.Now)}, opts...)...)
	gt.NoError(t, err).Required()
	gt.NoError(t, uc.Init(context.Background())).Required()
	return &env{repo: repo, count: count, store: store, rules: r, uc: uc, clock: c, cfg: cfg}
}

func (e *env) user(t *testing.T, name string) *model.Principal {
	t.Helper()
	u := &model.User{ID: model.NewUserID(), Email: name + "@example.com", Name: name}
	gt.NoError(t, e.repo.PutUser(context.Background(), u))
	return &model.Principal{User: u}
}

func (e *env) deny(ws model.WorkspaceID, p *model.Principal) {
	if e.rules.deny[ws] == nil {
		e.rules.deny[ws] = map[model.UserID]bool{}
	}
	e.rules.deny[ws][p.User.ID] = true
}

// limit gives p the access a, as a workspace's deny rules would.
func (e *env) limit(ws model.WorkspaceID, p *model.Principal, a model.WorkspaceAccess) {
	if e.rules.access[ws] == nil {
		e.rules.access[ws] = map[model.UserID]model.WorkspaceAccess{}
	}
	e.rules.access[ws][p.User.ID] = a
}

func (e *env) home(t *testing.T, ws model.WorkspaceID) model.PaperID {
	t.Helper()
	rec := gt.R1(e.repo.GetWorkspaceRecord(context.Background(), ws)).NoError(t)
	return rec.HomePaperID
}

// child creates a public paper under parent (the home when empty).
func (e *env) child(t *testing.T, p *model.Principal, ws model.WorkspaceID, parent, title string) *model.Paper {
	t.Helper()
	if parent == "" {
		parent = string(e.home(t, ws))
	}
	paper := gt.R1(e.uc.CreatePaper(context.Background(), p, ws, usecase.CreateInput{Title: title, Parent: parent})).NoError(t)
	return paper
}

func (e *env) apply(t *testing.T, p *model.Principal, ws model.WorkspaceID, id model.PaperID, ops ...usecase.Op) *usecase.BatchResult {
	t.Helper()
	res, err := e.uc.Apply(context.Background(), p, ws, id, usecase.BatchInput{Ops: ops})
	gt.NoError(t, err).Required()
	return res
}

func (e *env) blocks(t *testing.T, p *model.Principal, ws model.WorkspaceID, id model.PaperID) []*model.Block {
	t.Helper()
	page := gt.R1(e.uc.ListBlocks(context.Background(), p, ws, id, "", 0)).NoError(t)
	return page.Blocks
}

func (e *env) paper(t *testing.T, ws model.WorkspaceID, id model.PaperID) *model.Paper {
	t.Helper()
	return gt.R1(e.repo.GetPaper(context.Background(), ws, id)).NoError(t)
}

func ptr[T any](v T) *T { return &v }

func para(content string) usecase.Op {
	return usecase.Op{Kind: usecase.OpInsert, Type: ptr(model.BlockParagraph), Content: ptr(content)}
}

// counting counts reads of papers and blocks, to pin down that reads are
// batched rather than one per item.
type counting struct {
	interfaces.Repository
	mu     sync.Mutex
	papers int // GetPaper + GetPapers calls
	blocks int
	// calls counts the other reads by method name.
	calls map[string]int
	// commentCalls counts reads of comments and of their blocks.
	commentCalls map[string]int
	// failChildren makes the next calls of ListChildrenOf fail.
	failChildren int
	// failTx makes the next transactions fail after their writes are
	// staged.
	failTx int
}

func (c *counting) RunTx(ctx context.Context, ws model.WorkspaceID, fn func(tx interfaces.Tx) error) error {
	c.mu.Lock()
	fail := c.failTx > 0
	if fail {
		c.failTx--
	}
	c.mu.Unlock()
	return c.Repository.RunTx(ctx, ws, func(tx interfaces.Tx) error {
		if err := fn(&countingTx{Tx: tx, c: c}); err != nil {
			return err
		}
		if fail {
			return errors.New("the transaction was aborted")
		}
		return nil
	})
}

func (c *counting) called(name string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.calls == nil {
		c.calls = map[string]int{}
	}
	c.calls[name]++
}

// reads is the number of repository reads since the last reset: papers,
// blocks and every counted call.
func (c *counting) reads() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := c.papers + c.blocks
	for _, v := range c.calls {
		n += v
	}
	return n
}

func (c *counting) callsOf(name string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.calls[name]
}

func (c *counting) GetWorkspaceRecord(ctx context.Context, ws model.WorkspaceID) (*model.WorkspaceRecord, error) {
	c.called("GetWorkspaceRecord")
	return c.Repository.GetWorkspaceRecord(ctx, ws)
}

func (c *counting) ListPapers(ctx context.Context, ws model.WorkspaceID, q model.PaperQuery) ([]*model.Paper, string, error) {
	c.called("ListPapers")
	return c.Repository.ListPapers(ctx, ws, q)
}

func (c *counting) GetPapersIn(ctx context.Context, keys []model.PaperKey) ([]*model.Paper, error) {
	c.called("GetPapersIn")
	return c.Repository.GetPapersIn(ctx, keys)
}

func (c *counting) ListFavorites(ctx context.Context, user model.UserID, ws model.WorkspaceID) ([]*model.Favorite, error) {
	c.called("ListFavorites")
	return c.Repository.ListFavorites(ctx, user, ws)
}

func (c *counting) GetRecent(ctx context.Context, user model.UserID, ws model.WorkspaceID) (*model.Recent, error) {
	c.called("GetRecent")
	return c.Repository.GetRecent(ctx, user, ws)
}

func (c *counting) GetRecents(ctx context.Context, user model.UserID, wss []model.WorkspaceID) ([]*model.Recent, error) {
	c.called("GetRecents")
	return c.Repository.GetRecents(ctx, user, wss)
}

func (c *counting) ListChildrenOf(ctx context.Context, ws model.WorkspaceID, parents []model.PaperID) ([]*model.Paper, error) {
	c.mu.Lock()
	fail := c.failChildren > 0
	if fail {
		c.failChildren--
	}
	c.mu.Unlock()
	if fail {
		return nil, errors.New("storage is unavailable")
	}
	return c.Repository.ListChildrenOf(ctx, ws, parents)
}

func (c *counting) reset() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.papers, c.blocks, c.calls, c.commentCalls = 0, 0, nil, nil
}

// commentRead counts the reads the comment tests pin down, apart from
// reads() so that other tests' counts stay as they are.
func (c *counting) commentRead(name string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.commentCalls == nil {
		c.commentCalls = map[string]int{}
	}
	c.commentCalls[name]++
}

func (c *counting) commentReads(name string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.commentCalls[name]
}

func (c *counting) ListComments(ctx context.Context, ws model.WorkspaceID, paper model.PaperID) ([]*model.Comment, error) {
	c.commentRead("ListComments")
	return c.Repository.ListComments(ctx, ws, paper)
}

func (c *counting) GetBlocks(ctx context.Context, ws model.WorkspaceID, paper model.PaperID, ids []model.BlockID) ([]*model.Block, error) {
	c.commentRead("GetBlocks")
	return c.Repository.GetBlocks(ctx, ws, paper, ids)
}

func (c *counting) GetVersion(ctx context.Context, ws model.WorkspaceID, paper model.PaperID, number int) (*model.Version, error) {
	c.commentRead("GetVersion")
	return c.Repository.GetVersion(ctx, ws, paper, number)
}

// countingTx counts the comment reads of a transaction.
type countingTx struct {
	interfaces.Tx
	c *counting
}

func (t *countingTx) GetComments(paper model.PaperID, ids []model.CommentID) ([]*model.Comment, error) {
	t.c.commentRead("Tx.GetComments")
	return t.Tx.GetComments(paper, ids)
}

func (t *countingTx) ListCommentsOfBlocks(paper model.PaperID, blocks []model.BlockID) ([]*model.Comment, error) {
	t.c.commentRead("Tx.ListCommentsOfBlocks")
	return t.Tx.ListCommentsOfBlocks(paper, blocks)
}

func (t *countingTx) GetBlocks(paper model.PaperID, ids []model.BlockID) ([]*model.Block, error) {
	t.c.commentRead("Tx.GetBlocks")
	return t.Tx.GetBlocks(paper, ids)
}

func (c *counting) GetPaper(ctx context.Context, ws model.WorkspaceID, id model.PaperID) (*model.Paper, error) {
	c.mu.Lock()
	c.papers++
	c.mu.Unlock()
	return c.Repository.GetPaper(ctx, ws, id)
}

func (c *counting) GetPapers(ctx context.Context, ws model.WorkspaceID, ids []model.PaperID) ([]*model.Paper, error) {
	c.mu.Lock()
	c.papers++
	c.mu.Unlock()
	return c.Repository.GetPapers(ctx, ws, ids)
}

func (c *counting) ListBlocksRange(ctx context.Context, ws model.WorkspaceID, paper model.PaperID, after string, limit int) ([]*model.Block, string, error) {
	c.mu.Lock()
	c.blocks++
	c.mu.Unlock()
	return c.Repository.ListBlocksRange(ctx, ws, paper, after, limit)
}

func (c *counting) ListBlocks(ctx context.Context, ws model.WorkspaceID, paper model.PaperID) ([]*model.Block, error) {
	c.mu.Lock()
	c.blocks++
	c.mu.Unlock()
	return c.Repository.ListBlocks(ctx, ws, paper)
}

func TestNewValidatesConfig(t *testing.T) {
	repo := memory.New()
	ws := workspace.Static(&model.Workspace{ID: "x"})
	store := attachment.NewMemory()
	good := usecase.Config{MaxOpsPerBatch: 1, PaperTouchInterval: 0, TrashRetention: time.Hour, JobLease: time.Minute, JobStep: 1}
	gt.R1(usecase.New(repo, ws, store, good)).NoError(t)
	bad := []usecase.Config{
		{MaxOpsPerBatch: 0, TrashRetention: time.Hour},
		{MaxOpsPerBatch: 1, PaperTouchInterval: -1, TrashRetention: time.Hour},
		{MaxOpsPerBatch: 1},
		{MaxOpsPerBatch: 1, TrashRetention: time.Hour, JobLease: time.Minute},
		{MaxOpsPerBatch: 1, TrashRetention: time.Hour, JobStep: 1},
	}
	for _, c := range bad {
		_, err := usecase.New(repo, ws, store, c)
		gt.Error(t, err)
	}
	_, err := usecase.New(nil, ws, store, good)
	gt.Error(t, err)
}

func TestInitCreatesOneHome(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	home := e.home(t, wsA)
	gt.NoError(t, e.uc.Init(ctx))
	gt.Equal(t, e.home(t, wsA), home)
	h := e.paper(t, wsA, home)
	gt.Equal(t, h.Title, "Alpha")
	gt.Equal(t, h.Visibility, model.VisibilityPublic)
}
