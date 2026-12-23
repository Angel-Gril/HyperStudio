package service

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/studioplan"
)

const (
	shotSearchScanLimit     = 600
	defaultShotSearchLimit  = 30
	maxShotSearchLimit      = 60
	maxAutoLibraryAssetPick = 8
)

// SearchShots 按关键词与中文语义片段在当前用户的全部已拆镜镜头库中检索最匹配的镜头。
// 查询为空时按最近更新倒序返回，便于前端浏览全库镜头卡片。
func (s *Studio) SearchShots(ctx context.Context, uid uint64, query string, limit int) ([]model.StudioAssetShotView, error) {
	return s.SearchShotSelection(ctx, uid, query, limit, nil)
}

// SearchShotSelection 先限定本片可用素材再排序。nil 表示全库；显式空选区没有候选。
func (s *Studio) SearchShotSelection(ctx context.Context, uid uint64, query string, limit int, assetIDs []uint64) ([]model.StudioAssetShotView, error) {
	// 1. 校验剪辑工作室授权并规整返回上限。
	if !s.allowed(uid) {
		return nil, errcode.ErrForbidden
	}
	if limit <= 0 {
		limit = defaultShotSearchLimit
	}
	if limit > maxShotSearchLimit {
		limit = maxShotSearchLimit
	}
	// 2. 选区直接按素材编号读索引，不受全库扫描条数和排名影响。
	views, err := s.shotsInScope(ctx, uid, assetIDs)
	if err != nil {
		return nil, err
	}
	tokens := shotSearchTokens(query)
	if len(tokens) == 0 {
		if strings.TrimSpace(query) != "" {
			return []model.StudioAssetShotView{}, nil
		}
		return views[:min(len(views), limit)], nil
	}
	// 3. 按关键词命中分排序，仅保留有命中的镜头；无命中时返回空切片让调用方决定是否补镜。
	return rankMatchedShots(views, tokens, limit), nil
}

func (s *Studio) shotsInScope(ctx context.Context, uid uint64, ids []uint64) ([]model.StudioAssetShotView, error) {
	views := []model.StudioAssetShotView{}
	if ids != nil {
		grouped, err := s.ListShots(ctx, uid, ids)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			key := strconv.FormatUint(id, 10)
			views = append(views, grouped[key]...)
			delete(grouped, key)
		}
		return views, nil
	}
	if s.shots == nil {
		return views, nil
	}
	rows, err := s.shots.ListAllByUser(ctx, uid, shotSearchScanLimit)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		views = append(views, row.ToView())
	}
	return views, nil
}

// resolveLibraryAssets 素材召回只读本片主题。参考与剪法要求在规划阶段参与判断。
func (s *Studio) resolveLibraryAssets(ctx context.Context, uid uint64, r model.StudioRequest) []uint64 {
	if !r.UseLibrary || s.shots == nil || strings.TrimSpace(r.Topic) == "" || len(r.AssetIDs) >= studioplan.MaxAssets {
		return r.AssetIDs
	}
	matched, err := s.SearchShots(ctx, uid, r.Topic, maxShotSearchLimit)
	if err != nil || len(matched) == 0 {
		return r.AssetIDs
	}
	out := append([]uint64{}, r.AssetIDs...)
	seen := make(map[uint64]bool, len(out)+maxAutoLibraryAssetPick)
	// 参考视频只有在被明确列入 AssetIDs 时才会用于制作。
	seen[r.ReferenceID] = true
	for _, id := range out {
		seen[id] = true
	}
	added := 0
	for _, sh := range matched {
		if seen[sh.AssetID] || len(out) >= studioplan.MaxAssets || added >= maxAutoLibraryAssetPick {
			continue
		}
		seen[sh.AssetID] = true
		out = append(out, sh.AssetID)
		added++
	}
	return out
}

type scoredShot struct {
	view  model.StudioAssetShotView
	score int
	order int
}

func rankMatchedShots(views []model.StudioAssetShotView, tokens []string, limit int) []model.StudioAssetShotView {
	scored := make([]scoredShot, 0, len(views))
	for i, v := range views {
		if sc := scoreShot(v, tokens); sc > 0 {
			scored = append(scored, scoredShot{view: v, score: sc, order: i})
		}
	}
	sort.Slice(scored, func(i, j int) bool {
		if scored[i].score != scored[j].score {
			return scored[i].score > scored[j].score
		}
		return scored[i].order < scored[j].order
	})
	out := make([]model.StudioAssetShotView, 0, min(len(scored), limit))
	for _, s := range scored[:min(len(scored), limit)] {
		out = append(out, s.view)
	}
	return out
}

func scoreShot(v model.StudioAssetShotView, tokens []string) int {
	subject := strings.ToLower(v.Subject)
	summary := strings.ToLower(v.Summary)
	meta := strings.ToLower(v.ShotType + " " + v.Mood + " " + strings.Join(v.Tags, " "))
	score := 0
	for _, tok := range tokens {
		if strings.Contains(subject, tok) {
			score += 4
		}
		if strings.Contains(meta, tok) {
			score += 3
		}
		if strings.Contains(summary, tok) {
			score += 2
		}
	}
	return score
}

// shotSearchTokens 将中英文混合查询拆分为词元与二字中文片段，兼顾无分词器时的精准召回。
func shotSearchTokens(raw string) []string {
	raw = strings.ToLower(strings.TrimSpace(raw))
	if raw == "" {
		return nil
	}
	seen := map[string]bool{}
	tokens := make([]string, 0, 16)
	add := func(t string) {
		if t != "" && !seen[t] && len(tokens) < 40 {
			seen[t] = true
			tokens = append(tokens, t)
		}
	}
	for _, chunk := range strings.FieldsFunc(raw, isQuerySeparator) {
		extractChunkTokens(chunk, add)
	}
	return tokens
}

func isQuerySeparator(r rune) bool {
	return unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r)
}

func extractChunkTokens(chunk string, add func(string)) {
	runes := []rune(chunk)
	if len(runes) == 0 {
		return
	}
	if len(runes) <= 6 || !strings.ContainsFunc(chunk, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
		add(chunk)
	}
	var han []rune
	for _, r := range runes {
		if unicode.Is(unicode.Han, r) {
			han = append(han, r)
		} else {
			flushHanBigrams(han, add)
			han = han[:0]
		}
	}
	flushHanBigrams(han, add)
}

func flushHanBigrams(han []rune, add func(string)) {
	if len(han) == 0 {
		return
	}
	if len(han) <= 2 {
		add(string(han))
		return
	}
	for i := 0; i+1 < len(han); i++ {
		add(string(han[i : i+2]))
	}
}