package queue_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
)

type studioStub struct{}

func (studioStub) Run(_ context.Context, _ uint64, _ int64, req model.StudioRequest) (json.RawMessage, error) {
	if req.Action == "fail" {
		return nil, errors.New("private upstream diagnostic")
	}
	return json.RawMessage(`{"canvas":"example"}`), nil
}

func TestStudioJobIsolationAndRecovery(t *testing.T) {
	r := newRig(t, queueDB(t), rigOpts{noStart: true, studio: studioStub{}})
	uid := newUserID()
	ctx := t.Context()
	submit := func(action string) string {
		id, err := r.rt.SubmitStudio(ctx, uid, model.StudioRequest{Action: action, Topic: "测试"})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	id := submit("produce")
	if submit("produce") != id {
		t.Fatal("同一个进行中的请求被重复提交")
	}
	if _, err := r.rt.StudioStatus(ctx, uid+1, id); !errors.Is(err, errcode.ErrStudioNotFound) {
		t.Fatalf("跨用户访问：%v", err)
	}
	if _, err := r.rt.StudioStatus(ctx, uid, "-1"); !errors.Is(err, errcode.ErrInvalidParams) {
		t.Fatal("无效任务号")
	}
	bad := submit("fail")
	if id == bad {
		t.Fatalf("不同操作错误去重 %s", id)
	}
	r.start(t)

	waitFor(t, 15*time.Second, "关页后可按编号恢复结果", func() bool {
		a, err := r.rt.StudioStatus(ctx, uid, id)

		if err != nil || a.Status != "succeeded" {
			return false
		}
		b, err := r.rt.StudioStatus(ctx, uid, bad)
		return err == nil && b.Status == "failed"
	})
	ok, err := r.rt.StudioStatus(ctx, uid, id)
	if err != nil || !json.Valid(ok.Result) {
		t.Fatalf("没有结果 %v", err)
	}
	failure, err := r.rt.StudioStatus(ctx, uid, bad)
	if err != nil || failure.Message != "剪辑任务失败，请检查服务配置" {
		t.Fatal("原始诊断不应泄露")
	}
}
