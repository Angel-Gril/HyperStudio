package llmgateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"video-canvas/internal/provider/netguard"
)

const (
	defaultIdleTimeout  = 90 * time.Second // 默认的空闲超时：推理模型首个 Token 可能要等一会儿
	defaultStallTimeout = 3 * time.Minute  // 默认的正文停滞超时：思考型模型先思考几十秒很正常，超过 3 分钟还没正文就是跑飞或流已死
	defaultFinishGrace  = 5 * time.Second  // 收到 finish_reason 后等 [DONE] 的宽限：有的上游不发结束帧也不关连接，内容其实已完整
	maxIdleRetries      = 1                // 上游一个字节都没发就空闲超时时，最多自动重试几次
	maxErrBodyBytes     = 8 << 10          // 读错误响应体最多 8KB
	maxErrRunes         = 300              // 给用户看的上游报错最多 300 字

	// 长上下文放大：上下文越长，模型想得越久、正文首字越晚，固定阈值会在长上下文上误杀正常请求。
	// 阈值取自 Hermes 等网关的实践（>5 万上下文至少 240 秒、>10 万至少 300 秒），只加不减。
	stallScaleAt4Min = 50_000
	stallScaleAt5Min = 100_000
	// maxStallBudget 是停滞预算的上限，与模型配置 content_stall_timeout 的合法上限一致。
	maxStallBudget = 15 * time.Minute
)

// 触发超时的看门狗。写进调用日志：知道是哪一档收的，才知道该调哪个参数（idle 调 idle_timeout，
// stall 调 content_stall_timeout，grace 是正常收尾不报错）。
const (
	WatchdogIdle       = "idle"        // 上游一个字节都没发
	WatchdogFirstEvent = "first_event" // 连着、有心跳/空行，但一个事件都没有
	WatchdogStall      = "stall"       // 一直有事件（思考增量），正文不增长
	WatchdogGrace      = "grace"       // 收到 finish_reason 后等结束帧的宽限到点（按成功收尾）
)

// Options 是网关的可选项。
type Options struct {
	// IdleTimeout 是上游多久没发数据就判定超时，含等第一个字节的时间；0 取 90 秒。
	// 单个调用可以用 Target.IdleTimeout 覆盖它（Agent 模型在后台按模型配置）。
	IdleTimeout time.Duration
	// ContentStall 是收到数据之后正文多久没有增长就判定停滞；0 取 3 分钟。
	// 单个调用可以用 Target.ContentStall 覆盖它；实际生效值还会按输入上下文长度往上抬（见 StallBudget）。
	// 只按「字节来了没有」判断不够：上游一直吐思考增量或心跳时，空闲计时器会被反复重置，
	// 正文却可能永远不出（2026-11-27 短剧分镜线上事故）。
	ContentStall time.Duration
	// FinishGrace 是收到 finish_reason 之后等 [DONE] / 连接关闭的宽限；0 取 5 秒。
	// 上游少数情况下内容已经完整、但既不补 [DONE] 也不关连接，等太久会把一次成功当成失败。
	FinishGrace time.Duration
	// Dial 用于测试里替换拨号；生产不设。
	Dial func(ctx context.Context, network, addr string) (net.Conn, error)
	// IPAllowed 用于测试里放行回环等内网地址（假上游是本机 httptest 服务）；生产不设，默认拒绝全部内网地址。
	// 渠道上没有“允许访问内网”开关：任何渠道都不能让服务器访问内网。
	IPAllowed func(net.IP) bool
	// Observer 在每次请求尝试结束后收到一条记录（含空闲超时自动重试的那次），用来写运行日志和请求全文；为 nil 时不回调。
	Observer Observer
}

// Observer 观察每次发给上游的请求。实现方负责记日志，网关本身不依赖日志包。
type Observer interface {
	// OnCall 在一次尝试结束后调用（成功、上游报错、超时、取消都会调用）；没有发出请求的失败（目标或请求不合法）不调用。
	OnCall(ctx context.Context, rec CallRecord)
}

// CallRecord 是一次请求尝试的记录。Body、ErrorBody、Endpoint 里的渠道 Key 已遮成 ***；不含请求头（渠道自定义头可能带凭证）。
type CallRecord struct {
	ChannelKey    string
	UpstreamModel string
	Format        string // openai / gemini
	Endpoint      string // 实际请求的地址
	Attempt       int    // 网关内第几次尝试，从 1 开始；空闲超时自动重试的那次是 2
	Body          []byte // 实际发出的请求体
	Result        *Result
	Err           error
	Status        int    // 上游 HTTP 状态码；没收到响应为 0
	ErrorBody     string // 上游错误体原文（非 2xx 或流里的 error），最多 maxErrBodyBytes
	Latency       time.Duration
	TTFT          time.Duration // 首字耗时：第一次把内容交给调用方的时间；没交过为 0
	// 本次请求实际生效的三档预算（模型配置覆盖 + 按上下文放大后的值），用来对照日志调参。
	IdleFor     time.Duration
	StallFor    time.Duration
	FinishGrace time.Duration
	// Watchdog 是触发的看门狗（WatchdogIdle / WatchdogFirstEvent / WatchdogStall / WatchdogGrace）；没触发为空。
	// grace 与成功同时出现表示「上游没发结束帧，靠宽限正常收尾」。
	Watchdog string
}

// Gateway 向渠道的 OpenAI 兼容接口发流式对话请求。可以并发使用。
type Gateway struct {
	opts     Options
	limiters limiterSet
	outbound *http.Transport
	tmu      sync.Mutex
}

// New 创建网关。
func New(opts Options) *Gateway {
	if opts.IdleTimeout <= 0 {
		opts.IdleTimeout = defaultIdleTimeout
	}
	if opts.ContentStall <= 0 {
		opts.ContentStall = defaultStallTimeout
	}
	if opts.FinishGrace <= 0 {
		opts.FinishGrace = defaultFinishGrace
	}
	return &Gateway{opts: opts}
}

// Stream 发一次流式对话请求，每个增量通过 emit 回调给调用方，返回完整结果。
//
// 失败时仍会返回已经收到的部分结果（取消、断流、空闲超时），调用方据此按已产生的用量结算；
// 上游 HTTP 错误返回 *UpstreamError，被 SSRF 防护拒绝的请求满足 netguard.IsGuardError。
// 同一渠道的并发和速率受限于渠道配置，排队期间取消 ctx 会立即返回。
func (g *Gateway) Stream(ctx context.Context, tg Target, req Request, emit func(Event)) (*Result, error) {
	// 先校验：渠道地址、Key、上游模型名、消息
	base, err := validateTarget(tg)
	if err != nil {
		return nil, err
	}
	if len(req.Messages) == 0 {
		return nil, fmt.Errorf("%w: 没有消息", ErrInvalidRequest)
	}
	body, err := BuildBody(tg, req)
	if err != nil {
		return nil, err
	}
	switch tg.Format {
	case FormatGemini:
		body, err = ToGemini(body)
	case FormatOpenAIResponses:
		body, err = ToResponses(body)
	}
	if err != nil {
		return nil, err
	}
	return g.run(ctx, tg, base, body, emit, nil)
}

// StreamRaw 和 Stream 一样发一次流式请求，但请求体由调用方拼好（OpenAI 格式），响应的 SSE 行原样回调给 raw。
// 用于让 Node 里的 pi 把这里当作一个 OpenAI 兼容端点：请求体先经 SanitizeRaw 收紧（白名单字段、强制模型名和用量、
// 按 lim 封顶输出），然后和 Stream 走同一条路径，所以限流、SSRF 防护、用量解析、取消和断流的行为完全一致。
// 上游报错发生在流开始之前，此时 raw 一次都没有被调用，调用方可以据此返回 HTTP 错误码。
func (g *Gateway) StreamRaw(ctx context.Context, tg Target, body []byte, lim RawLimits, emit func(Event), raw func([]byte)) (*Result, error) {
	base, err := validateTarget(tg)
	if err != nil {
		return nil, err
	}
	clean, err := SanitizeRaw(body, tg, lim)
	if err != nil {
		return nil, err
	}
	switch tg.Format {
	case FormatGemini:
		clean, err = ToGemini(clean)
	case FormatOpenAIResponses:
		clean, err = ToResponses(clean)
	}
	if err != nil {
		return nil, err
	}
	return g.run(ctx, tg, base, clean, emit, raw)
}

// budgets 是一次请求实际生效的三档预算：模型配置 > 平台默认，正文停滞还要按输入上下文放大。
type budgets struct {
	idle  time.Duration
	stall time.Duration
	grace time.Duration
}

// firstEvent 是「连接建立了、有字节，但一个事件都没有」的预算：取空闲与停滞里大的那个。
// 不能比「完全没字节」那一档更早判死——心跳说明连接是活的，客户端的耐心只会更多，不会更少。
func (b budgets) firstEvent() time.Duration { return max(b.idle, b.stall) }

// budgetsFor 解析本次请求的三档预算：模型上的 idle_timeout / content_stall_timeout 覆盖平台默认值，
// 停滞再按请求体大小（≈输入上下文）往上抬，见 StallBudget。
func (g *Gateway) budgetsFor(tg Target, body []byte) budgets {
	idle := g.opts.IdleTimeout
	if tg.IdleTimeout > 0 {
		idle = tg.IdleTimeout
	}
	stall := g.opts.ContentStall
	if tg.ContentStall > 0 {
		stall = tg.ContentStall
	}
	return budgets{idle: idle, stall: StallBudget(stall, EstimatePromptTokens(body)), grace: g.opts.FinishGrace}
}

// fill 把预算写进调用记录，便于事后按模型核对「配了多少、实际用了多少」。
func (b budgets) fill(rec *CallRecord) {
	rec.IdleFor, rec.StallFor, rec.FinishGrace = b.idle, b.stall, b.grace
}

// StallBudget 返回一次请求生效的正文停滞预算：以模型配置（或平台默认 3 分钟）为基线，按输入上下文长度往上抬。
// 只加不减——管理员为长思考模型显式配了更大的值就按配置走；超过 maxStallBudget 按上限收。
func StallBudget(base time.Duration, promptTokens int) time.Duration {
	if base <= 0 {
		base = defaultStallTimeout
	}
	switch {
	case promptTokens >= stallScaleAt5Min:
		base = max(base, 5*time.Minute)
	case promptTokens >= stallScaleAt4Min:
		base = max(base, 4*time.Minute)
	}
	return min(base, maxStallBudget)
}

// EstimatePromptTokens 粗估请求的输入 Token 数，只用来挑停滞预算的量级，不参与计费：
// ASCII 按 4 字节 1 token，多字节字符（中文等）按 1 字符 1 token（UTF-8 里约 3 字节）。
// 中文占多数时会略微高估，方向上是「多给耐心」，不会把正常请求判死。
func EstimatePromptTokens(body []byte) int {
	ascii, wide := 0, 0
	for _, b := range body {
		switch {
		case b < utf8.RuneSelf:
			ascii++
		case b&0xC0 != 0x80: // 多字节字符的首字节；续字节不重复计
			wide++
		}
	}
	return ascii/4 + wide
}

// run 是 Stream 和 StreamRaw 共用的主体：渠道限流 → 发请求读响应（带三档看门狗）。
// 上游一个字节都没交出来就超时时，自动再发一次（只重试一次，占着同一个限流名额）。
func (g *Gateway) run(ctx context.Context, tg Target, base *url.URL, body []byte, emit func(Event), raw func([]byte)) (*Result, error) {
	// 渠道限流：同时在途数和速率；排队时可被取消
	release, err := g.limiters.get(tg.ChannelKey, tg.RPS, tg.MaxConcurrency).acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer release()

	b := g.budgetsFor(tg, body)
	fellBackResponses := false
	for attempt := 0; ; attempt++ {
		start := time.Now()
		var first time.Time
		out := g.attempt(ctx, tg, base, body, b, emit, raw, &first)
		g.observe(ctx, tg, base, body, attempt+1, start, first, b, out)
		if !fellBackResponses && !out.delivered && (tg.Format == "" || tg.Format == FormatOpenAI) && isResponsesOnlyError(out.err) && ctx.Err() == nil {
			if converted, cerr := ToResponses(body); cerr == nil {
				fellBackResponses = true
				tg.Format = FormatOpenAIResponses
				body = converted
				continue
			}
		}
		if errors.Is(out.err, ErrIdleTimeout) && !out.delivered && attempt < maxIdleRetries && ctx.Err() == nil {
			continue
		}
		return out.res, out.err
	}
}

// observe 把一次尝试交给观察者；Key 在这里统一遮掉（明文、URL 转义、JSON 转义三种形式）。
func (g *Gateway) observe(ctx context.Context, tg Target, base *url.URL, body []byte, attempt int, start, first time.Time, b budgets, out attemptOut) {
	if g.opts.Observer == nil {
		return
	}
	rec := CallRecord{ChannelKey: tg.ChannelKey, UpstreamModel: tg.UpstreamModel, Format: tg.Format, Attempt: attempt,
		Endpoint: redactKey(endpointOf(tg, base), tg.APIKey), Body: []byte(redactKey(string(body), tg.APIKey)),
		Result: out.res, Err: out.err, Status: out.status, Latency: time.Since(start), Watchdog: out.watchdog}
	b.fill(&rec)
	if !first.IsZero() {
		rec.TTFT = first.Sub(start)
	}
	var ue *UpstreamError
	if errors.As(out.err, &ue) {
		ue.Body = redactKey(ue.Body, tg.APIKey)
		rec.ErrorBody = ue.Body
		if rec.Status == 0 {
			rec.Status = ue.Status
		}
	}
	g.opts.Observer.OnCall(ctx, rec)
}

// redactKey 把渠道 Key 的明文、URL 转义和 JSON 转义形式都换成 ***。
func redactKey(s, key string) string {
	if key == "" || s == "" {
		return s
	}
	quoted := strconv.Quote(key)
	for _, form := range []string{key, url.QueryEscape(key), quoted[1 : len(quoted)-1]} {
		s = strings.ReplaceAll(s, form, "***")
	}
	return s
}

// endpointOf 返回实际请求的地址。
func endpointOf(tg Target, base *url.URL) string {
	switch tg.Format {
	case FormatGemini:
		return geminiEndpoint(base, tg.UpstreamModel)
	case FormatOpenAIResponses:
		return strings.TrimRight(base.String(), "/") + normalizePathPrefix(tg.PathPrefix) + responsesEndpoint
	default:
		return strings.TrimRight(base.String(), "/") + normalizePathPrefix(tg.PathPrefix) + chatEndpoint
	}
}

// attemptOut 是一次尝试的结果：run 据此决定是否重试、观察者据此记日志。
type attemptOut struct {
	res       *Result
	delivered bool // 是否已经把内容交给调用方（emit 或 raw 被调用过）；没交过就还没有对外可见的副作用，可以放心重试
	status    int  // 上游 HTTP 状态码；没收到响应为 0
	err       error
	watchdog  string // 触发的看门狗，见 Watchdog* 常量
}

// attempt 发一次请求：四档看门狗各司其职，超时就取消请求，并把结局归类成对外错误。
// first 记下第一次把内容交给调用方的时间（首字耗时）。
func (g *Gateway) attempt(ctx context.Context, tg Target, base *url.URL, body []byte, b budgets, emit func(Event), raw func([]byte), first *time.Time) (out attemptOut) {
	ctx2, cancel := context.WithCancel(ctx)
	defer cancel()
	w := newStreamWatch(b, cancel)
	defer w.stop()

	mark := func() {
		if !out.delivered {
			*first = time.Now()
		}
		out.delivered = true
	}
	emitW := func(e Event) {
		mark()
		w.onEvent(e)
		emit(e)
	}
	var rawW func([]byte)
	if raw != nil {
		rawW = func(x []byte) { mark(); raw(x) }
	}
	out.res, out.status, out.err = g.do(ctx2, tg, base, body, emitW, rawW, w)
	out.err = w.verdict(ctx, out.res, out.err)
	out.watchdog = w.watchdog()
	return out
}

// streamWatch 是一次尝试的四档超时，合在一处免得 attempt 里堆满计时器。
// 分档依据是「沉默意味着什么」——没事件、没正文、没帧、跑太久，四种沉默四种预算：
//   - first_event：连着、有心跳/空行，但一个事件都没有。只靠空闲计时抓不住：心跳会把空闲计时反复重置；
//   - idle：上游多久没发数据（含等首字节），触发后若一个字节都没交付过就自动重试一次；
//   - stall：收到数据后正文多久没增长。思考增量与心跳不算进展，防的是「一直有动静、正文永不出、流也不结束」；
//   - grace：收到 finish_reason 后等 [DONE] 的宽限，上游不补结束帧也不关连接时按成功收尾，避免把成功判成超时。
type streamWatch struct {
	cancel     context.CancelFunc // 任一档到点都取消这次请求，由 verdict 判明是哪一档
	idleFor    time.Duration
	stallFor   time.Duration
	firstFor   time.Duration
	graceFor   time.Duration
	idle       atomic.Bool
	noEvent    atomic.Bool
	stalled    atomic.Bool
	graceHit   atomic.Bool
	idleTimer  *time.Timer
	firstTimer *time.Timer
	stallTimer *time.Timer
	graceTimer *time.Timer
}

func newStreamWatch(b budgets, cancel context.CancelFunc) *streamWatch {
	w := &streamWatch{cancel: cancel, idleFor: b.idle, stallFor: b.stall, firstFor: b.firstEvent(), graceFor: b.grace}
	w.idleTimer = time.AfterFunc(b.idle, func() { w.idle.Store(true); cancel() })
	return w
}

// touch 每读到一行（含注释行、心跳）重置空闲计时。
func (w *streamWatch) touch() { w.idleTimer.Reset(w.idleFor) }

// startFirstEvent 在响应头到、开始读流时起表：连接建立了却一直没有事件也要收。
// 预算取空闲与停滞的较大者（见 budgets.firstEvent）——心跳让连接看起来活着，但「活着」不等于「在生成」。
// 非流式整段响应不起这一档：那种响应本来就只有读完才有一个事件。
func (w *streamWatch) startFirstEvent() {
	w.firstTimer = time.AfterFunc(w.firstFor, func() { w.noEvent.Store(true); w.cancel() })
}

// onEvent 收到流式增量：第一个事件到就撤掉首事件看门狗；第一次收到数据才给正文停滞起表，
// 之后只有正文或工具调用有进展才重置。
func (w *streamWatch) onEvent(e Event) {
	if w.firstTimer != nil {
		w.firstTimer.Stop()
	}
	progress := e.Type == EventText || e.Type == EventToolDelta
	if w.stallTimer == nil {
		w.stallTimer = time.AfterFunc(w.stallFor, func() { w.stalled.Store(true); w.cancel() })
		return
	}
	if progress {
		w.stallTimer.Reset(w.stallFor)
	}
}

// onFinish 收到 finish_reason：正文已完整，停掉正文停滞与首事件看门狗，只等结束帧的宽限。
// 不停的话，最后一段正文到得早、结束帧迟到时，停滞会抢先取消一次已经成功的调用（宽限形同虚设）。
func (w *streamWatch) onFinish() {
	if w.graceTimer != nil {
		return
	}
	if w.stallTimer != nil {
		w.stallTimer.Stop()
	}
	if w.firstTimer != nil {
		w.firstTimer.Stop()
	}
	w.graceTimer = time.AfterFunc(w.graceFor, func() { w.graceHit.Store(true); w.cancel() })
}

// stop 收掉所有计时器。
func (w *streamWatch) stop() {
	for _, t := range []*time.Timer{w.idleTimer, w.firstTimer, w.stallTimer, w.graceTimer} {
		if t != nil {
			t.Stop()
		}
	}
}

// watchdog 返回本次触发的看门狗；宽限到点优先——它意味着「内容已完整，是上游没发结束帧」。
func (w *streamWatch) watchdog() string {
	switch {
	case w.graceHit.Load():
		return WatchdogGrace
	case w.stalled.Load():
		return WatchdogStall
	case w.noEvent.Load():
		return WatchdogFirstEvent
	case w.idle.Load():
		return WatchdogIdle
	}
	return ""
}

// verdict 把一次尝试的结局归类成对外错误；宽限到点且正文完整时算成功。
func (w *streamWatch) verdict(ctx context.Context, res *Result, err error) error {
	switch {
	case err == nil:
		return nil
	case w.graceHit.Load() && res != nil && res.FinishReason != "":
		return nil
	case w.stalled.Load():
		return ErrContentStall
	case w.noEvent.Load():
		return ErrFirstEvent
	case w.idle.Load():
		return ErrIdleTimeout
	case ctx.Err() != nil:
		return ctx.Err()
	}
	return err
}

// do 发请求并读响应；读流期间由 w 管四档超时。
func (g *Gateway) do(ctx context.Context, tg Target, base *url.URL, body []byte, emit func(Event), raw func([]byte), w *streamWatch) (*Result, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpointOf(tg, base), bytes.NewReader(body))
	if err != nil {
		return nil, 0, fmt.Errorf("%w: %w", ErrInvalidTarget, err)
	}
	// 渠道自定义头（过 WAF 的 UA、业务头等）先写，网关自己的协议头与鉴权头后写，覆盖不了
	for k, v := range tg.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Authorization", "Bearer "+tg.APIKey)
	if tg.Format == FormatGemini {
		req.Header.Set("x-goog-api-key", tg.APIKey)
	}

	// 白名单只有渠道自己的域名；重定向一律不跟随，否则带着 Key 的请求会被转到别处
	client := netguard.NewClient(g.transport(), []string{strings.ToLower(base.Hostname())}, 0)
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, redactErr(err, tg.APIKey)
	}
	defer resp.Body.Close()
	w.touch()
	status := resp.StatusCode
	if status < 200 || status >= 300 {
		if tg.Format == FormatGemini {
			return nil, status, geminiHTTPError(resp, tg.APIKey, body)
		}
		return nil, status, classifyHTTPError(resp, tg.APIKey)
	}
	var res *Result
	// 只有流式响应才起首事件看门狗：整段 JSON（含 Gemini 的非流式）本来就只有读完才有一个事件。
	streaming := !strings.Contains(resp.Header.Get("Content-Type"), "application/json")
	if streaming {
		w.startFirstEvent()
	}
	switch {
	case tg.Format == FormatGemini:
		res, err = readGeminiResponse(resp, emit, w.touch, raw, w.onFinish)
	case tg.Format == FormatOpenAIResponses:
		res, err = readResponsesResponse(resp, emit, w.touch, raw, w.onFinish)
	case !streaming:
		res, err = readWhole(resp.Body, emit, raw)
	default:
		res, err = readSSE(resp.Body, emit, w.touch, raw, w.onFinish)
	}
	return res, status, err
}

// transport 懒创建并缓存带 SSRF 拨号校验的传输层，所有渠道共用。
func (g *Gateway) transport() *http.Transport {
	g.tmu.Lock()
	defer g.tmu.Unlock()
	if g.outbound == nil {
		cfg := &netguard.Config{Dial: g.opts.Dial, IPAllowed: g.opts.IPAllowed}
		cfg.ApplyDefaults()
		g.outbound = netguard.NewTransport(cfg)
	}
	return g.outbound
}

// validateTarget 校验渠道配置，返回解析后的地址：必须是 http(s)、有主机、不带用户名密码。
func validateTarget(tg Target) (*url.URL, error) {
	u, err := url.Parse(tg.BaseURL)
	switch {
	case err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "":
		return nil, fmt.Errorf("%w: 地址必须是带主机的 http(s) 地址", ErrInvalidTarget)
	case u.User != nil:
		return nil, fmt.Errorf("%w: 地址不能带用户名密码", ErrInvalidTarget)
	case tg.APIKey == "":
		return nil, fmt.Errorf("%w: 渠道 Key 尚未设置", ErrInvalidTarget)
	case tg.UpstreamModel == "":
		return nil, fmt.Errorf("%w: 没有上游模型名", ErrInvalidTarget)
	}
	return u, nil
}

// classifyHTTPError 把上游的非 2xx 响应转成 *UpstreamError：上游错误体里有 error.message 就给用户看这句原文（遮掉 Key），
// 取不到时按状态码给通用说明；限流和上游故障可重试。
func classifyHTTPError(resp *http.Response, key string) error {
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrBodyBytes)) // 读不全也没关系，只用来提取一句说明
	e := &UpstreamError{Status: resp.StatusCode, Body: redactKey(string(raw), key)}
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		e.Message = "渠道 Key 无效或已失效，请联系管理员"
	case resp.StatusCode == http.StatusForbidden:
		e.Message = "渠道没有权限访问该模型，请联系管理员"
	case resp.StatusCode == http.StatusTooManyRequests:
		e.Message, e.Retryable = "上游请求太频繁，请稍后重试", true
	case resp.StatusCode >= 500:
		e.Message, e.Retryable = fmt.Sprintf("上游服务暂时不可用（HTTP %d）", resp.StatusCode), true
	default:
		e.Message = fmt.Sprintf("上游拒绝了请求（HTTP %d）", resp.StatusCode)
	}
	if msg := upstreamMessage(raw, key); msg != "" {
		e.Message = msg
	}
	return e
}

// upstreamMessage 从上游的错误体里取 error.message，脱敏并截断；取不到返回空串。
func upstreamMessage(raw []byte, key string) string {
	var b struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &b) != nil || strings.TrimSpace(b.Error.Message) == "" {
		return ""
	}
	if key != "" {
		b.Error.Message = strings.ReplaceAll(b.Error.Message, key, "***")
	}
	return truncate(strings.TrimSpace(b.Error.Message), maxErrRunes)
}

// redactErr 去掉错误里可能带出的 Key。
func redactErr(err error, key string) error {
	if key != "" && strings.Contains(err.Error(), key) {
		return errors.New(strings.ReplaceAll(err.Error(), key, "***"))
	}
	return err
}

// truncate 按字数截断，超出加省略号。
func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}
