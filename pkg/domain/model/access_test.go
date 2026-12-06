package model_test

import (
	"encoding/json"
	"testing"

	"github.com/m-mizutani/gt"

	"github.com/m-mizutani/papers/pkg/domain/model"
)

func TestNewWorkspaceAccess(t *testing.T) {
	gt.Equal(t, model.NewWorkspaceAccess(true, model.AccessDenials{}), model.FullAccess())
	gt.Equal(t, model.NewWorkspaceAccess(false, model.AccessDenials{}), model.WorkspaceAccess{})
	// a forbidden body forbids HTML too; comments stay
	gt.Equal(t, model.NewWorkspaceAccess(true, model.AccessDenials{Body: true}), model.WorkspaceAccess{Read: true, WriteComment: true})
	gt.Equal(t, model.NewWorkspaceAccess(true, model.AccessDenials{Comment: true}), model.WorkspaceAccess{Read: true, WriteBody: true, WriteHTML: true})
	gt.Equal(t, model.NewWorkspaceAccess(true, model.AccessDenials{HTML: true}), model.WorkspaceAccess{Read: true, WriteBody: true, WriteComment: true})
	gt.Equal(t, model.FullAccess().ReadOnly(), model.WorkspaceAccess{Read: true})
}

func TestWorkspaceAccessJSON(t *testing.T) {
	a := model.WorkspaceAccess{Read: true, WriteBody: true, WriteComment: false, WriteHTML: false}
	b := gt.R1(json.Marshal(a)).NoError(t)
	gt.Equal(t, string(b), `{"write":{"body":true,"comment":false,"html":false}}`)
	var back model.WorkspaceAccess
	gt.NoError(t, json.Unmarshal(b, &back))
	gt.Equal(t, back, a)
}
