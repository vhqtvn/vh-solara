// Package e2e is a reusable in-process end-to-end harness for the vh-solara
// coordination stack: a real controller daemon + a real worker connected over an
// actual yamux tunnel + a fake OpenCode (pkg/fixtures). It exercises the full
// cross-machine path — controller /api/workers/{id}/* → tunnel → worker /vh/* →
// opencode — without docker, a real opencode binary, or an LLM.
//
// It is shared on purpose: other components (or future features) can import
// Cluster to drive the same real stack. Frontend/UI coverage stays in the
// Playwright lane (web/tests/e2e); this lane covers the backend coordination API.
package e2e

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"time"

	"github.com/vhqtvn/vh-solara/pkg/agent"
	"github.com/vhqtvn/vh-solara/pkg/aggregator"
	"github.com/vhqtvn/vh-solara/pkg/alerts"
	"github.com/vhqtvn/vh-solara/pkg/auth"
	"github.com/vhqtvn/vh-solara/pkg/fixtures"
	"github.com/vhqtvn/vh-solara/pkg/server"
	"github.com/vhqtvn/vh-solara/pkg/web"
)

// Cluster is a running controller + tunneled worker + fake opencode.
type Cluster struct {
	Fake          *fixtures.FakeOpenCode
	ControllerURL string // user edge, e.g. http://127.0.0.1:PORT
	WorkerVHURL   string // the worker's own --web vh server (loopback) — the pure-local path
	WorkerID      string
	APIToken      string
	// HostPattern is the controller daemon's host-based provisioning pattern
	// this cluster was started with ("" = none). Recorded for tests that
	// route requests through the per-worker subdomain proxy.
	HostPattern string
	// Daemon is the real controller daemon instance behind ControllerURL.
	// Exposed for tests that need direct access to the controller-side
	// Registry/Proxy (e.g. the S1 bounded-fetch transport-containment
	// tests, which call Proxy.FetchWorkerJSONBounded against the real
	// tunnel). Always set before StartCluster returns.
	Daemon *server.Daemon
	// DaemonAddr is the controller's agent-facing tunnel listener address
	// (the daemon edge; reserved in 1b). Tests that rebuild a WORKER stack
	// mid-test (the S3 worker-restart catch-up scenario) need it to dial
	// the tunnel and to mirror the AlertsOptions the enrollment posture
	// expects.
	DaemonAddr string

	// AlertsEngine is the worker-side alerts engine, set ONLY when the
	// cluster was started WithNotifyEnrollment (notify controller-hub S2):
	// its Source() spool is the private feed's record store, and tests use
	// it to append feed records directly (detection integration is
	// S1-proven; the feed tests need only durable records in the spool).
	AlertsEngine *alerts.Engine
	// NotifyToken is the worker's private-surface bearer token (set ONLY
	// with WithNotifyEnrollment) — the SAME value the controller's source
	// registry holds after enrollment. Tests use it to drive authenticated
	// fetches and to assert denial when it is withheld.
	NotifyToken string
	// NotifyStorePath is the controller's file-backed notify store path
	// (set ONLY with WithNotifyStore): the token registry file whose
	// derived anchors (.history/.sources/.ledger) carry the S2/S3 state.
	// Tests use it to simulate a controller restart (re-LoadNotifyStore).
	NotifyStorePath string

	// agent is the worker-side tunnel agent (kept for tests that need to
	// tear the WORKER down mid-test — the S3 worker-restart catch-up
	// scenario; the agent has no public stop, so the sanctioned kill is
	// HealthCheck=false + closing the worker web server, which makes the
	// agent self-cancel on its next raw-proxy dial).
	agent *agent.Daemon

	fakeSrv   *httptest.Server
	workerSrv *httptest.Server
	webSrv    *web.Server
	cancel    context.CancelFunc
}

const ringCap = 1000

// ClusterOption configures optional StartCluster behavior. The zero options
// reproduce the historical StartCluster() behavior exactly.
type ClusterOption func(*clusterOptions)

type clusterOptions struct {
	hostPattern  string
	passphrase   string
	notifyEnroll bool
	regSecret    string
	notifyStore  string
	notifyIngest time.Duration

	// userAddr, when non-empty, is used as the controller's user-facing
	// address as is — the boot then reserves no port for it. Test-only (see
	// withPinnedUserAddr); every exported option leaves it empty.
	userAddr string
}

// WithHostPattern sets the controller daemon's host-based provisioning
// pattern (e.g. "$ID.localhost" — the daemon compiles it to an anchored
// subdomain regex and routes matching Host headers to that worker through the
// raw tunnel proxy). Default "" keeps host interception OFF.
func WithHostPattern(pattern string) ClusterOption {
	return func(o *clusterOptions) { o.hostPattern = pattern }
}

// WithPassphraseAuth installs passphrase session auth on the cluster's
// controller user edge (default: no auth middleware). Needed by tests
// that must exercise the real login/401/CSRF ladder over real HTTP
// (e.g. the /vh/notify/* family). The coordination API
// (/api/coord/*, bearer-gated) is matched BEFORE session auth, so the
// harness's own readiness polling is unaffected.
func WithPassphraseAuth(passphrase string) ClusterOption {
	return func(o *clusterOptions) { o.passphrase = passphrase }
}

// WithNotifyEnrollment arms the worker's notify-hub S2 surface: the harness
// web server runs InitAlerts (durable source spool + ownership fence,
// grounded at VH_STATE_DIR) and EnableInternalNotify (the bearer-gated
// private /vh/internal/notify/* routes), and the tunnel agent attaches the
// live enrollment to EVERY registration — exactly the production wiring of
// cmd/client-daemon-vh.go, in-process. IMPORTANT: the caller must pin
// VH_STATE_DIR (t.Setenv) to a temp dir BEFORE StartCluster — the alerts
// config, spool, and ownership state ground there; without it the harness
// would touch the operator's real state directory.
func WithNotifyEnrollment() ClusterOption {
	return func(o *clusterOptions) { o.notifyEnroll = true }
}

// WithRegSecret sets the controller daemon's worker-registration secret
// (X-VH-Worker-Secret) AND arms the harness agent's dial with the matching
// header — the AUTHENTICATED registration posture (notify controller-hub
// B2: notify enrollment is recorded only from an authenticated
// registration). Default "" keeps the historical open-registration posture
// (existing clusters unchanged; under it a carried notify block is refused
// and the worker is marked notify-ineligible).
func WithRegSecret(secret string) ClusterOption {
	return func(o *clusterOptions) { o.regSecret = secret }
}

// WithNotifyStore arms the controller's file-backed notify stores at path
// (notify controller-hub S3): the token registry plus its derived anchors —
// .history (delivery history), .sources (enrolled-source registry), and
// .ledger (the central transactional ledger). Without it the controller
// runs the in-memory S2 posture (no durable ledger; the ingest loop cannot
// start). The parent directory must exist or be creatable.
func WithNotifyStore(path string) ClusterOption {
	return func(o *clusterOptions) { o.notifyStore = path }
}

// WithNotifyIngest starts the controller's notify pull loop
// (notify controller-hub S3) with the given poll interval (test cadence —
// production's default is 3s). Requires WithNotifyStore (the loop refuses a
// memory-only ledger); pair with WithNotifyEnrollment + WithRegSecret for a
// source to actually be pulled.
func WithNotifyIngest(poll time.Duration) ClusterOption {
	return func(o *clusterOptions) { o.notifyIngest = poll }
}

// withPinnedUserAddr makes the boot use addr as the controller's
// user-facing address instead of reserving a free port. It is the test-only
// seam behind TestStartClusterUserPortHeldSurfacesBindError: a test that
// already holds addr can drive the real startup path into the user-port bind
// failure. Unexported on purpose — no exported option reaches
// clusterOptions.userAddr, and an ordinary boot never sets it.
func withPinnedUserAddr(addr string) ClusterOption {
	return func(o *clusterOptions) { o.userAddr = addr }
}

// StartCluster brings the whole stack up and waits until the worker is online.
// It preserves the historical signature: identical to StartClusterWithOptions
// with no options.
func StartCluster() (*Cluster, error) {
	return StartClusterWithOptions()
}

// StartClusterWithOptions is StartCluster with optional knobs. Every option
// defaults to the historical StartCluster behavior.
func StartClusterWithOptions(opts ...ClusterOption) (*Cluster, error) {
	var cfg clusterOptions
	for _, opt := range opts {
		opt(&cfg)
	}

	filterStdLog() // the agent/controller log verbosely; drop the chatter, keep fatal/bind failures visible

	ctx, cancel := context.WithCancel(context.Background())
	c := &Cluster{WorkerID: "worker-e2e", APIToken: "e2e-token", cancel: cancel, HostPattern: cfg.hostPattern}

	// 1. Fake opencode.
	c.Fake = fixtures.New()
	c.fakeSrv = httptest.NewServer(c.Fake.Handler())

	// 1b. Reserve the controller's loopback ports up front (independent of
	// the worker section; the notify-hub S2 arming below needs the real
	// daemon address for the controller-mode posture). A pinned user
	// address (withPinnedUserAddr, test-only) is taken as is, so the test
	// that pinned it can be the one holding the port.
	var err error
	userAddr := cfg.userAddr
	if userAddr == "" {
		userAddr, err = freeAddr()
		if err != nil {
			return nil, err
		}
	}
	daemonAddr, err := freeAddr()
	if err != nil {
		return nil, err
	}

	// 2. Worker: vh-solara's own web server (--web vh) over the fake, aggregator
	//    running so the store hydrates from the fixture sessions.
	agg := aggregator.New(c.fakeSrv.URL, ringCap)
	go agg.Run(ctx)
	wsrv, err := web.NewServer(agg, c.fakeSrv.URL, ringCap)
	if err != nil {
		return nil, err
	}
	c.webSrv = wsrv

	// Notify-hub S2 option: arm the durable source + private surface on the
	// harness web server BEFORE the tunnel agent exists (the production
	// order — InitAlerts fences local FCM before agent.NewDaemon). The
	// enrollment provider is attached to the agent below, once it exists.
	if cfg.notifyEnroll {
		token := web.NewInternalNotifyToken()
		eng, aerr := wsrv.InitAlerts(ctx, web.AlertsOptions{
			ControllerURL: "ws://" + daemonAddr + "/vh-solara/ws",
			WorkerID:      c.WorkerID,
			WorkerName:    "worker",
		})
		if aerr != nil {
			return nil, fmt.Errorf("harness InitAlerts: %w", aerr)
		}
		wsrv.EnableInternalNotify(eng, token, true)
		c.AlertsEngine = eng
		c.NotifyToken = token
	}

	c.workerSrv = httptest.NewServer(wsrv.Handler())
	c.WorkerVHURL = c.workerSrv.URL
	webPort, err := portOf(c.workerSrv.URL)
	if err != nil {
		return nil, err
	}

	// 3. Controller daemon on free loopback ports (reserved in 1b).
	d := server.NewDaemon(userAddr, daemonAddr, cfg.hostPattern)
	d.APIToken = c.APIToken
	if cfg.regSecret != "" {
		// B2: the authenticated registration posture — handleWorkerWS then
		// requires the constant-time secret match before any enrollment is
		// recorded.
		d.RegSecret = cfg.regSecret
	}
	if cfg.passphrase != "" {
		a, err := auth.New(ctx, auth.Config{Mode: auth.ModePassphrase, Passphrase: cfg.passphrase})
		if err != nil {
			return nil, fmt.Errorf("cluster passphrase auth: %w", err)
		}
		d.Auth = a
	}
	// File-backed notify stores (notify controller-hub S3) — the production
	// order (cmd/server.go loads BEFORE the daemon starts serving): the
	// token registry, delivery history, enrolled sources, and the central
	// ledger journal all arm here. Set-but-bad fails the cluster.
	if cfg.notifyStore != "" {
		if err := d.LoadNotifyStore(cfg.notifyStore); err != nil {
			return nil, fmt.Errorf("harness LoadNotifyStore(%s): %w", cfg.notifyStore, err)
		}
		c.NotifyStorePath = cfg.notifyStore
	}
	c.Daemon = d
	c.DaemonAddr = daemonAddr
	c.ControllerURL = "http://" + userAddr
	if err := startController(d, c.ControllerURL+"/api/coord/workers", c.APIToken, controllerReadyTimeout); err != nil {
		return nil, fmt.Errorf("controller did not come up: %w", err)
	}

	// 4. Worker agent: dial the controller's tunnel endpoint, proxy to the worker
	//    vh server's port.
	proxy := agent.NewProxy(webPort)
	var dialHeaders map[string]string
	if cfg.regSecret != "" {
		dialHeaders = map[string]string{"X-VH-Worker-Secret": cfg.regSecret}
	}
	ag := agent.NewDaemon("ws://"+daemonAddr+"/vh-solara/ws", c.WorkerID, "worker", "test", dialHeaders, proxy)
	if cfg.notifyEnroll {
		// The live enrollment provider — every (re)connect advertises the
		// CURRENT source epoch/ownership state, exactly like production.
		ag.SetNotifyEnroll(wsrv.NotifyEnrollment)
	}
	go ag.Start()
	c.agent = ag

	// 5. Wait until the worker registers and shows online.
	if err := waitWorkerOnline(c, 15*time.Second); err != nil {
		return nil, err
	}
	// 6. Controller pull loop (notify controller-hub S3) — after the worker
	// is online so the first tick (immediate) already finds an enrolled,
	// reachable source.
	if cfg.notifyIngest > 0 {
		if err := d.StartNotifyIngest(server.NotifyIngestConfig{PollInterval: cfg.notifyIngest}); err != nil {
			return nil, fmt.Errorf("harness StartNotifyIngest: %w", err)
		}
	}
	return c, nil
}

// Close tears down the servers. The controller/agent goroutines are left to exit
// with the test process (neither exposes a stop hook); httptest servers and the
// aggregator context are closed here.
func (c *Cluster) Close() {
	if c.cancel != nil {
		c.cancel()
	}
	// Shut down the worker web Server's background lifetime so its
	// per-directory aggregators — each holding an always-on /event SSE
	// subscription to fakeSrv — cancel and release those connections. Without
	// this, a test that opened a non-default project leaves a fakeSrv /event
	// handler blocked on r.Context().Done(), and fakeSrv.Close() below then
	// hangs in httptest's per-connection wg.Wait() awaiting that handler. The
	// default aggregator is stopped by c.cancel() above (it runs under the
	// harness ctx); the per-directory ones run under the web Server's bgCtx, so
	// Shutdown is what reaches them. Bounded so a wedged teardown surfaces
	// instead of hanging the whole `go test` run.
	if c.webSrv != nil {
		shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = c.webSrv.Shutdown(shutdownCtx)
		shutdownCancel()
	}
	if c.workerSrv != nil {
		c.workerSrv.Close()
	}
	if c.fakeSrv != nil {
		c.fakeSrv.Close()
	}
}

// Do issues an authenticated request to the controller's coordination API.
// bearer="" omits the Authorization header (to test rejection).
func (c *Cluster) Do(method, path, body, bearer string, headers map[string]string) (*http.Response, []byte, error) {
	var r io.Reader
	if body != "" {
		r = bytes.NewBufferString(body)
	}
	req, err := http.NewRequest(method, c.ControllerURL+path, r)
	if err != nil {
		return nil, nil, err
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, b, nil
}

// --- standard-logger sink ---

// stdLogForwardMarkers are the substrings that mark a standard-logger record
// as worth surfacing in the test output: a fatal marker (log.Fatalf lines
// such as the agent's duplicate-worker "Fatal: Worker ID ...", the notify
// "FATAL — stopping ..." stop-the-loop lines, a panic-style record), a
// bind / listen failure ("listen tcp", "address already in use"), or the
// agent's tunnel-dial failure ("Dial failed"). Everything else is chatter
// and is dropped — including every record whose only signal is the bare
// word "failed". Matching is a plain case-sensitive strings.Contains over
// the whole record.
var stdLogForwardMarkers = [...]string{
	"Fatal", "fatal", "FATAL", "panic",
	"Dial failed", "address already in use", "listen tcp",
}

// testLogWriter is the harness's standard-logger sink: a record carrying a
// forward marker goes to out as "[stdlog] <record>"; every other record is
// dropped with no output.
//
// Why not io.Discard: the controller daemon's registration listener calls
// log.Fatalf on a bind failure (pkg/server/daemon.go — "Daemon registration
// server failed: listen tcp <addr>: bind: address already in use"), and the
// listen-then-release port reservation in freeAddr occasionally loses its
// port to a later ephemeral listener. log.Fatalf exits the test binary from
// a non-test goroutine, so `go test` prints a bare "FAIL .../tests/e2e
// <duration>" and nothing else. This sink keeps the verbose agent/controller
// chatter out of failing runs while letting the line that explains such a
// death reach stderr.
//
// Classification is by CONTENT only — the standard logger carries no level.
// WARN lines follow the same rule as every other line, so a warning whose
// only signal is the word "failed" is dropped like any other record:
// "Warning: failed to compile host-pattern regex" and the notify-store
// "... — repaired to 0600" warning both go. The vhlog journal ("stream
// open" / "stream baseline" / "stream close") and the "notify: local FCM
// fenced" line never reach this sink — vhlog writes to stderr directly, so
// they show in a failing run regardless.
//
// Forwarding is targeted, not conservative. Bare "failed" is deliberately
// NOT a marker. What it caught in a healthy run was teardown noise:
// Cluster.Close leaves each cluster's controller/agent goroutines running
// until the process exits, and those orphans keep logging "notify ingest:
// source ... fetch failed" and "lastAgent ... tail fetch failed" against
// their closed endpoints — in a failing run that buries the lines that
// matter. The cost is deliberate: a bare-"failed" record that is not
// teardown noise (the host-pattern regex warning above, a notify "...
// persist failed" line) is dropped along with the rest, and so is the
// "[AgentRawProxy] HealthCheck failed" exit of an agent whose worker a
// test shut down. "Dial failed" is the one retry line kept: it is the
// agent's own report that it cannot reach the controller's tunnel endpoint
// (pkg/agent/daemon.go — "Dial failed: <why> (sleeping <backoff>)"). The
// orphans emit it too, but it is what a worker that never connects looks
// like. Nothing here orders the output: an orphan's "Dial failed" line may
// land before or after the bind-failure line.
//
// The standard logger calls Write under its own mutex. Every call reports
// the whole record as consumed (a short write reads as a failed log call),
// including dropped records.
type testLogWriter struct{ out io.Writer }

// Write implements io.Writer.
func (w testLogWriter) Write(p []byte) (int, error) {
	if !forwardStdLog(string(p)) {
		return len(p), nil
	}
	line := "[stdlog] " + string(p)
	if !strings.HasSuffix(line, "\n") {
		line += "\n"
	}
	if _, err := io.WriteString(w.out, line); err != nil {
		return 0, err
	}
	return len(p), nil
}

// forwardStdLog reports whether the standard-logger record rec carries a
// forward marker.
func forwardStdLog(rec string) bool {
	for _, m := range stdLogForwardMarkers {
		if strings.Contains(rec, m) {
			return true
		}
	}
	return false
}

// filterStdLog installs testLogWriter on os.Stderr as the standard logger's
// output, process-wide for the rest of the test binary's life (the harness's
// historical io.Discard posture, minus the swallowed fatal lines). Every
// site that boots a cluster calls this instead of log.SetOutput(io.Discard).
func filterStdLog() { log.SetOutput(testLogWriter{out: os.Stderr}) }

// --- helpers ---

func freeAddr() (string, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	defer l.Close()
	return l.Addr().String(), nil
}

func portOf(rawURL string) (int, error) {
	_, port, err := net.SplitHostPort(strings.TrimPrefix(rawURL, "http://"))
	if err != nil {
		return 0, err
	}
	var p int
	_, err = fmt.Sscanf(port, "%d", &p)
	return p, err
}

func waitHTTP(url, bearer string, wantStatus int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var last error
	for time.Now().Before(deadline) {
		req, _ := http.NewRequest(http.MethodGet, url, nil)
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == wantStatus {
				return nil
			}
			last = fmt.Errorf("status %d", resp.StatusCode)
		} else {
			last = err
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("timeout waiting for %s: %v", url, last)
}

func waitWorkerOnline(c *Cluster, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		resp, body, err := c.Do(http.MethodGet, "/api/coord/workers", "", c.APIToken, nil)
		if err == nil && resp.StatusCode == 200 &&
			strings.Contains(string(body), `"`+c.WorkerID+`"`) && strings.Contains(string(body), `"online"`) {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return fmt.Errorf("worker %s did not come online within %s", c.WorkerID, timeout)
}

// --- controller boot ---

// controllerReadyTimeout bounds each cluster boot's wait for the
// controller's user edge to answer its readiness probe.
const controllerReadyTimeout = 10 * time.Second

// startController boots the controller daemon d and waits for its user edge
// to answer the readiness probe at url (GET → 200, bearer-authenticated). It
// is the controller step of all three cluster-boot sites.
//
// It replaces the boot sites' former
//
//	go func() { _ = d.Start() }()
//	… waitHTTP(url, bearer, 200, timeout)
//
// whose discard made a user-port bind failure invisible. Daemon.Start
// returns the error of the user-port listener (http.ListenAndServe on d.Addr)
// and nothing read it, so a rebound user port showed only as the readiness
// wait running out its whole timeout: "controller did not come up: timeout
// waiting for …: connection refused".
//
// How the error travels, and what stays as it was:
//
//   - Start blocks for the life of the user-port server — it returns only
//     when that server fails or stops — so it runs on its own goroutine,
//     never on the boot's. Its error goes to a one-slot buffered channel, so
//     that goroutine never blocks on the send; on a healthy boot Start never
//     returns and the channel stays empty.
//   - The readiness wait is the unchanged waitHTTP on a second goroutine;
//     awaitControllerStart returns whichever settles first. A Start error
//     therefore ends the wait at once, as the explicit cause, before the
//     timeout. (The poll goroutine is then left to finish on its own — at
//     its deadline, at most `timeout` after the boot. waitHTTP has no
//     cancellation, and those are the same probes the old boot made for the
//     whole timeout.)
//   - The server goroutine calls no testing method. The error is returned;
//     the caller owns the t.Fatal or the returned error.
//   - A successful boot behaves as before: the same probes at the same
//     cadence, nil on the first 200.
func startController(d *server.Daemon, url, bearer string, timeout time.Duration) error {
	startErr := make(chan error, 1)
	go func() { startErr <- d.Start() }()

	ready := make(chan error, 1)
	go func() { ready <- waitHTTP(url, bearer, 200, timeout) }()

	return awaitControllerStart(startErr, ready)
}

// awaitControllerStart resolves the controller step from its two
// settlements: ready carries the readiness wait's result, startErr the error
// Daemon.Start returned. It returns as soon as either arrives — the
// readiness result, except that a Start error is the outcome whenever one
// has landed. That includes settling together: a 200 that arrives with a
// Start error came from whatever else holds the user port (the
// released-reservation race, P2-HARNESS-003 item 4 — not fixed here), not
// from this controller, and reporting the bind failure beats a false
// "ready" against a foreign listener. The look at startErr after readiness
// is non-blocking, so a healthy boot pays nothing for it.
func awaitControllerStart(startErr, ready <-chan error) error {
	select {
	case err := <-startErr:
		return userPortStartFailure(err)
	case err := <-ready:
		select {
		case serr := <-startErr:
			return userPortStartFailure(serr)
		default:
		}
		return err
	}
}

// userPortStartFailure wraps the error Daemon.Start returned, naming the
// listener it came from.
func userPortStartFailure(err error) error {
	return fmt.Errorf("user-port server failed to start: %w", err)
}
