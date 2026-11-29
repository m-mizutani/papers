package firestore

import (
	"cmp"
	"context"
	"slices"

	"cloud.google.com/go/firestore"
	"github.com/m-mizutani/goerr/v2"
	"google.golang.org/api/iterator"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

func (r *Repository) commentsCol(ws model.WorkspaceID, paper model.PaperID) *firestore.CollectionRef {
	return r.paperDoc(ws, paper).Collection(colComments)
}

func compareComments(a, b *model.Comment) int { return cmp.Compare(a.ID, b.ID) }

// ListComments reads the paper's comments collection in one query.
func (r *Repository) ListComments(ctx context.Context, ws model.WorkspaceID, paper model.PaperID) ([]*model.Comment, error) {
	if !validKeys(string(ws), string(paper)) {
		return nil, notFound("paper", paper)
	}
	out, err := all[model.Comment](r.commentsCol(ws, paper).Documents(ctx), "comments")
	if err != nil {
		return nil, err
	}
	slices.SortFunc(out, compareComments)
	return out, nil
}

type commentKey struct {
	paper model.PaperID
	id    model.CommentID
}

func (t *fsTx) GetComments(paper model.PaperID, ids []model.CommentID) ([]*model.Comment, error) {
	var refs []*firestore.DocumentRef
	var out []*model.Comment
	seen := map[model.CommentID]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		if c, ok := t.comments[commentKey{paper, id}]; ok {
			if c != nil {
				cp := *c
				out = append(out, &cp)
			}
			continue
		}
		if validKeys(string(paper), string(id)) {
			refs = append(refs, t.r.commentsCol(t.ws, paper).Doc(string(id)))
		}
	}
	if len(refs) > 0 {
		snaps, err := t.tx.GetAll(refs)
		if err != nil {
			return nil, goerr.Wrap(err, "failed to get comments")
		}
		got, err := decodeSnaps[model.Comment](snaps, "comment")
		if err != nil {
			return nil, err
		}
		out = append(out, got...)
	}
	return out, nil
}

func (t *fsTx) ListCommentsOfBlocks(paper model.PaperID, blocks []model.BlockID) ([]*model.Comment, error) {
	found := map[model.CommentID]*model.Comment{}
	if validKeys(string(paper)) {
		var ids []string
		for _, b := range blocks {
			if validKeys(string(b)) {
				ids = append(ids, string(b))
			}
		}
		for start := 0; start < len(ids); start += maxIn {
			chunk := ids[start:min(start+maxIn, len(ids))]
			it := t.tx.Documents(t.r.commentsCol(t.ws, paper).Where("BlockID", "in", chunk))
			for {
				snap, err := it.Next()
				if err == iterator.Done {
					break
				}
				if err != nil {
					it.Stop()
					return nil, goerr.Wrap(err, "failed to list comments of blocks", goerr.V("paper_id", paper))
				}
				c, err := decode[model.Comment](snap, "comment")
				if err != nil {
					it.Stop()
					return nil, err
				}
				found[c.ID] = c
			}
			it.Stop()
		}
	}
	want := map[model.BlockID]bool{}
	for _, b := range blocks {
		want[b] = true
	}
	for k, c := range t.comments {
		if k.paper != paper {
			continue
		}
		if c == nil || !want[c.BlockID] {
			delete(found, k.id)
			continue
		}
		cp := *c
		found[k.id] = &cp
	}
	out := make([]*model.Comment, 0, len(found))
	for _, c := range found {
		out = append(out, c)
	}
	slices.SortFunc(out, compareComments)
	return out, nil
}

func (t *fsTx) PutComment(c *model.Comment) error {
	if err := c.Validate(); err != nil {
		return err
	}
	if c.WorkspaceID != t.ws || !validKeys(string(c.PaperID), string(c.ID)) {
		return goerr.Wrap(model.ErrInvalidArgument, "invalid comment")
	}
	if _, err := t.GetPaper(c.PaperID); err != nil {
		return goerr.Wrap(model.ErrInvalidArgument, "comment belongs to an unknown paper", goerr.V("paper_id", c.PaperID))
	}
	cp := *c
	t.comments[commentKey{c.PaperID, c.ID}] = &cp
	return nil
}

func (t *fsTx) DeleteComment(paper model.PaperID, id model.CommentID) error {
	if !validKeys(string(paper), string(id)) {
		return goerr.Wrap(model.ErrInvalidArgument, "invalid comment", goerr.V("comment_id", id))
	}
	t.comments[commentKey{paper, id}] = nil
	return nil
}

func (t *fsTx) flushComments() error {
	for k, c := range t.comments {
		doc := t.r.commentsCol(t.ws, k.paper).Doc(string(k.id))
		if c == nil {
			if err := t.tx.Delete(doc); err != nil {
				return goerr.Wrap(err, "failed to stage comment delete")
			}
			continue
		}
		if err := t.tx.Set(doc, c); err != nil {
			return goerr.Wrap(err, "failed to stage comment write")
		}
	}
	return nil
}
