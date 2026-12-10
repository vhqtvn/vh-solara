package e2e

// TestTestLogWriter pins the harness's standard-logger sink (harness.go,
// testLogWriter): the records that explain a silent test-binary death reach
// stderr behind a "[stdlog] " prefix, and the verbose agent/controller
// chatter is dropped with no output at all. The sink exists because the
// controller daemon's registration listener log.Fatalf's on a bind failure
// when the listen-then-release port reservation loses its port — under the
// old log.SetOutput(io.Discard) that line was swallowed and CI showed only a
// bare "FAIL .../tests/e2e <duration>".
//
// Forwarding is targeted: bare "failed" is NOT a marker, so the orphan
// retry traffic it used to let through is pinned here as dropped, while the
// agent's "Dial failed" line and every fatal / bind / listen marker stay
// forwarded — one case per marker, and where a record carries two markers
// (the crux line holds "listen tcp" and "address already in use") each of
// them also has a case whose record carries it alone.

import (
	"bytes"
	"errors"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/vhqtvn/vh-solara/pkg/server"
)

func TestTestLogWriter(t *testing.T) {
	cases := []struct {
		name    string
		record  string
		forward bool
	}{
		// --- forwarded: fatal markers (one case per marker, each record
		// carrying its marker alone) ---
		{
			name:    "Fatal marker (agent duplicate worker id)",
			record:  "2026/12/08 03:14:07 Fatal: Worker ID \"worker-e2e\" is already connected to the server. Please verify your --id flag.\n",
			forward: true,
		},
		{
			name:    "lowercase fatal marker",
			record:  "2026/12/08 03:14:07 notify: fatal stop requested\n",
			forward: true,
		},
		{
			name:    "uppercase FATAL marker (notify dispatcher stop)",
			record:  "2026/12/08 03:14:07 notify dispatch: FATAL — stopping the central dispatcher (restart required): ledger closed\n",
			forward: true,
		},
		{
			name:    "panic marker",
			record:  "2026/12/08 03:14:07 panic: notify ingest: take of unlocked lock\n",
			forward: true,
		},

		// --- forwarded: bind / listen failures. The crux record holds two
		// markers, so each of them also gets a record of its own — the
		// "listen tcp" one deliberately without the word "failed". ---
		{
			name:    "the swallowed bind failure (log.Fatalf in server.Daemon.Start)",
			record:  "2026/12/08 03:14:07 Daemon registration server failed: listen tcp 127.0.0.1:33911: bind: address already in use\n",
			forward: true,
		},
		{
			name:    "listen tcp alone (a different bind error, no failed)",
			record:  "2026/12/08 03:14:07 listen tcp 127.0.0.1:33912: bind: invalid argument\n",
			forward: true,
		},
		{
			name:    "address already in use alone (no listen tcp)",
			record:  "2026/12/08 03:14:07 bind 127.0.0.1:33913: address already in use\n",
			forward: true,
		},

		// --- forwarded: the agent's tunnel-dial failure, the one retry line
		// kept (it says the worker cannot reach the controller) ---
		{
			name:    "Dial failed (agent tunnel dial)",
			record:  "2026/12/08 03:14:07 Dial failed: dial tcp 127.0.0.1:33911: connect: connection refused (sleeping 1s)\n",
			forward: true,
		},

		// --- dropped: bare "failed" is not a marker. Every record below says
		// "failed" and carries no other marker — the retry traffic and
		// teardown exits a full lane run's orphans emit after Cluster.Close,
		// plus the warnings that share the word. ---
		{
			name:    "dropped bare-failed warning (host-pattern regex compile)",
			record:  "2026/12/08 03:14:07 Warning: failed to compile host-pattern regex: error parsing regexp: missing closing ]: `[a-z`\n",
			forward: false,
		},
		{
			name:    "dropped bare-failed retry (notify ingest fetch)",
			record:  "2026/12/08 03:14:07 notify ingest: source worker-e2e fetch failed: connection refused\n",
			forward: false,
		},
		{
			name:    "dropped bare-failed retry (lastAgent tail fetch)",
			record:  "2026/12/08 03:14:07 lastAgent worker-e2e tail fetch failed: connection refused\n",
			forward: false,
		},
		{
			name:    "dropped bare-failed exit (AgentRawProxy health check)",
			record:  "2026/12/08 03:14:07 [AgentRawProxy] HealthCheck failed: connection refused\n",
			forward: false,
		},
		{
			name:    "dropped bare-failed (operation failed)",
			record:  "2026/12/08 03:14:07 operation failed\n",
			forward: false,
		},

		// --- dropped: the stream journal (emitted through vhlog, which
		// writes to stderr directly — pinned here in case that routing ever
		// changes; the sink must never forward it) ---
		{
			name:    "stream open",
			record:  "time=2026-12-08T03:14:07.000Z level=INFO msg=\"stream open\" dir=/repo ua=playwright\n",
			forward: false,
		},
		{
			name:    "stream baseline",
			record:  "time=2026-12-08T03:14:07.000Z level=INFO msg=\"stream baseline\" dir=/repo head=42 cursor=40 fresh=false\n",
			forward: false,
		},
		{
			name:    "stream close",
			record:  "time=2026-12-08T03:14:07.000Z level=INFO msg=\"stream close\" dir=/repo reason=client_gone dur=1.5s\n",
			forward: false,
		},

		// --- dropped: WARN lines carry no forward marker (content-only
		// classification — a level never forwards a line by itself) ---
		{
			name:    "local FCM fenced WARN",
			record:  "time=2026-12-08T03:14:07.000Z level=WARN msg=\"notify: local FCM fenced\" controller_mode=true healed=true disposition=\"controller mode: local FCM fenced (central delivery owns dispatch)\"\n",
			forward: false,
		},
		{
			name:    "standard-logger Warning without a forward marker",
			record:  "2026/12/08 03:14:07 Warning: notify store /state/.notify was mode 0644 (group/other bits set on a file holding raw FCM bearer tokens) — repaired to 0600\n",
			forward: false,
		},

		// --- dropped: agent/controller chatter the standard logger emits ---
		{
			name:    "agent connecting",
			record:  "2026/12/08 03:14:07 Connecting to controller at ws://127.0.0.1:33911/vh-solara/ws...\n",
			forward: false,
		},
		{
			name:    "agent connected",
			record:  "2026/12/08 03:14:07 Connected successfully.\n",
			forward: false,
		},
		{
			name:    "daemon registration server starting",
			record:  "2026/12/08 03:14:07 Starting vh-solara daemon registration server on 127.0.0.1:33911\n",
			forward: false,
		},
		{
			name:    "worker registered",
			record:  "2026/12/08 03:14:07 Worker registered: worker-e2e (worker) [Original ID: worker-e2e]\n",
			forward: false,
		},
		{
			name:    "notify source enrolled",
			record:  "2026/12/08 03:14:07 notify sources: enrolled worker-e2e (worker worker-e2e) epoch 3f2a cap 3 mode \"fcm\" fenced=true (new source identity)\n",
			forward: false,
		},
		{
			name:    "worker disconnected",
			record:  "2026/12/08 03:14:07 Worker worker-e2e disconnected: websocket: close 1006 (abnormal closure): unexpected EOF\n",
			forward: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := forwardStdLog(tc.record); got != tc.forward {
				t.Fatalf("forwardStdLog = %v, want %v for record %q", got, tc.forward, tc.record)
			}

			var buf bytes.Buffer
			n, err := testLogWriter{out: &buf}.Write([]byte(tc.record))
			if n != len(tc.record) || err != nil {
				t.Fatalf("Write = (%d, %v), want (%d, <nil>): every record, dropped or not, must be reported as fully consumed",
					n, err, len(tc.record))
			}
			if !tc.forward {
				if buf.Len() != 0 {
					t.Fatalf("dropped record produced output: %q", buf.String())
				}
				return
			}
			if want, got := "[stdlog] "+tc.record, buf.String(); got != want {
				t.Fatalf("forwarded output = %q, want %q", got, want)
			}
		})
	}
}

// TestTestLogWriterTerminatesForwardedLine: log.Output always ends a record
// with a newline, but the sink must not depend on that — a forwarded record
// without one still lands as a whole line so the prefix of the NEXT stderr
// line cannot be glued onto it.
func TestTestLogWriterTerminatesForwardedLine(t *testing.T) {
	var buf bytes.Buffer
	w := testLogWriter{out: &buf}

	const fatal = "2026/12/08 03:14:07 Daemon registration server failed: listen tcp 127.0.0.1:33911: bind: address already in use"
	if n, err := w.Write([]byte(fatal)); n != len(fatal) || err != nil {
		t.Fatalf("Write = (%d, %v), want (%d, <nil>)", n, err, len(fatal))
	}
	// A dropped record after it must add nothing.
	if n, err := w.Write([]byte("2026/12/08 03:14:07 Connected successfully.\n")); n == 0 || err != nil {
		t.Fatalf("Write(dropped) = (%d, %v), want (full, <nil>)", n, err)
	}
	if want, got := "[stdlog] "+fatal+"\n", buf.String(); got != want {
		t.Fatalf("output = %q, want %q", got, want)
	}
}

// TestFilterStdLogInstallsWriter: the helper the cluster-boot sites call
// installs testLogWriter on the process-wide standard logger. Type only —
// no content assertion, because goroutines from earlier clusters in this
// process may still be logging while the test runs.
func TestFilterStdLogInstallsWriter(t *testing.T) {
	prev := log.Writer()
	t.Cleanup(func() { log.SetOutput(prev) })

	filterStdLog()

	if _, ok := log.Writer().(testLogWriter); !ok {
		t.Fatalf("filterStdLog left the standard logger on %T, want testLogWriter", log.Writer())
	}
}

// TestStartClusterUserPortHeldSurfacesBindError pins what the cluster boot
// reports when the controller's user port cannot be bound: the boot fails
// with Daemon.Start's own error as the cause, well before the readiness
// timeout — not with a bare "controller did not come up: timeout waiting
// for …" after the full controllerReadyTimeout.
//
// The conflict is forced through the real startup path. The test holds the
// user port itself and pins it on the boot with withPinnedUserAddr (no
// exported option, no pkg/ seam, no change to how an ordinary boot reserves
// its ports): the registration port binds normally and only the user-port
// ListenAndServe fails — the rebound-port shape of P2-HARNESS-003 item 4.
//
// The holder closes every connection at once (holdUserPort), so a readiness
// probe against it fails fast instead of parking in a request that is never
// answered. That is what lets the pre-fix boot (Start's error discarded) run
// out its readiness timeout and show the contrast this test exists to pin:
// there the same boot returned only "controller did not come up: timeout
// waiting for http://127.0.0.1:<port>/api/coord/workers: EOF" after 10s.
//
// Cost, by design: the boot stops at the controller step and returns no
// Cluster, so the worker-side servers it had already started (fake opencode,
// worker web server, aggregator) stay up for the rest of the test binary —
// the orphans every controller-boot failure has always left, on loopback and
// idle.
func TestStartClusterUserPortHeldSurfacesBindError(t *testing.T) {
	held := holdUserPort(t)

	start := time.Now()
	c, err := StartClusterWithOptions(withPinnedUserAddr(held))
	elapsed := time.Since(start)
	if err == nil {
		c.Close()
		t.Fatalf("boot against held user port %s succeeded; want the bind failure", held)
	}
	if c != nil {
		t.Fatalf("failed boot returned a Cluster alongside its error")
	}
	t.Logf("boot against held user port %s failed after %v: %v", held, elapsed, err)

	assertUserPortBindFailure(t, err, held)
	if strings.Contains(err.Error(), "timeout waiting for") {
		t.Errorf("boot error is still the readiness timeout, not Start's cause: %v", err)
	}
	if elapsed >= controllerReadyTimeout/2 {
		t.Errorf("boot took %v; want the bind failure well before the %v readiness timeout", elapsed, controllerReadyTimeout)
	}
}

// TestStartControllerForeignReadyDoesNotMaskStartError is the sharper half
// of the rebound-port race: the user port is now held by something that
// ANSWERS, with 200, so the readiness probe on its own would pass. With the
// error discarded such a boot went "ready" against a listener that is not
// its controller and only failed further on: observed on the pre-fix boot,
// it returned "worker worker-e2e did not come online within 15s" after 15s,
// with the bind failure nowhere in sight. startController must report the
// controller's own Start failure instead.
//
// The helper is driven directly — the question is its choice between the
// two settlements, not the cluster. The foreign holder holds each 200 back
// until the test is over (or two seconds pass), so Start's error is already
// waiting when readiness arrives: the test pins that choice, not a
// scheduler race. (The settle-together tie is TestAwaitControllerStart's to
// pin.) The daemon's registration listener binds normally and stays up for
// the rest of the test binary, like every S1 daemon.
func TestStartControllerForeignReadyDoesNotMaskStartError(t *testing.T) {
	holder, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("hold a loopback port for the user edge: %v", err)
	}
	release := make(chan struct{})
	foreign := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The head start: no request is answered while the boot is being
		// measured.
		select {
		case <-release: // the test is over — nothing left to answer for
			return
		case <-time.After(2 * time.Second):
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte("[]")) // another controller's empty worker list
	}))
	foreign.Listener = holder // serve on the held port
	foreign.Start()
	t.Cleanup(func() {
		close(release)
		foreign.Close()
	})
	held := holder.Addr().String()

	daemonAddr, err := freeAddr()
	if err != nil {
		t.Fatalf("freeAddr: %v", err)
	}
	d := server.NewDaemon(held, daemonAddr, "")

	start := time.Now()
	err = startController(d, "http://"+held+"/api/coord/workers", "e2e-token", controllerReadyTimeout)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatalf("startController returned nil %v after booting against a foreign 200 on %s; want the controller's Start failure", elapsed, held)
	}
	t.Logf("boot against a foreign 200 on %s failed after %v: %v", held, elapsed, err)

	assertUserPortBindFailure(t, err, held)
	if strings.Contains(err.Error(), "timeout waiting for") {
		t.Errorf("startController reported the readiness timeout, not Start's cause: %v", err)
	}
	if elapsed >= controllerReadyTimeout/2 {
		t.Errorf("startController took %v; want the bind failure well before the %v readiness timeout", elapsed, controllerReadyTimeout)
	}
}

// TestAwaitControllerStart pins the resolver behind startController with
// both settlements under the test's control:
//
//   - a Start error ends the wait while readiness is still pending — the
//     "before the timeout" half of the contract;
//   - with no Start error the readiness result passes through untouched
//     (nil on success, the wait's own timeout error otherwise) — the
//     unchanged-success-path half;
//   - with both settlements already in place the Start error is the outcome
//     on every draw. With both channels ready the outer select picks one at
//     random, so across the draws each branch runs and each must report the
//     Start error: the look at startErr after readiness is what turns the
//     foreign-200 tie from a coin flip into the bind failure.
func TestAwaitControllerStart(t *testing.T) {
	bindErr := errors.New("listen tcp 127.0.0.1:39101: bind: address already in use")
	timeoutErr := errors.New("timeout waiting for http://127.0.0.1:39101/api/coord/workers: connection refused")

	// resolve runs one resolution under a watchdog: awaitControllerStart
	// must return as soon as a settlement is available, so a regression
	// that waits for the other one fails in seconds, not at the go-test
	// timeout.
	resolve := func(t *testing.T, startErr, ready <-chan error) error {
		t.Helper()
		done := make(chan error, 1)
		go func() { done <- awaitControllerStart(startErr, ready) }()
		select {
		case err := <-done:
			return err
		case <-time.After(5 * time.Second):
			t.Fatalf("awaitControllerStart did not return within 5s")
			return nil
		}
	}
	// pending is a settlement that never arrives.
	pending := func() chan error { return make(chan error) }
	settled := func(err error) chan error {
		ch := make(chan error, 1)
		ch <- err
		return ch
	}

	t.Run("start error ends the wait while readiness is pending", func(t *testing.T) {
		got := resolve(t, settled(bindErr), pending())
		if !errors.Is(got, bindErr) {
			t.Fatalf("outcome %v, want it to carry the Start error %v", got, bindErr)
		}
		if !strings.Contains(got.Error(), "user-port server failed to start: ") {
			t.Errorf("outcome %v does not name the user-port server", got)
		}
	})

	t.Run("readiness passes, Start has not returned", func(t *testing.T) {
		if got := resolve(t, pending(), settled(nil)); got != nil {
			t.Errorf("healthy boot: outcome %v, want nil", got)
		}
	})

	t.Run("readiness times out, Start has not returned", func(t *testing.T) {
		if got := resolve(t, pending(), settled(timeoutErr)); got != timeoutErr {
			t.Errorf("readiness result must pass through unchanged: outcome %v, want %v", got, timeoutErr)
		}
	})

	t.Run("both settled: the Start error wins every draw", func(t *testing.T) {
		for _, readyErr := range []error{nil, timeoutErr} {
			for draw := 0; draw < 32; draw++ {
				got := awaitControllerStart(settled(bindErr), settled(readyErr))
				if !errors.Is(got, bindErr) {
					t.Fatalf("readiness result %v, draw %d: outcome %v, want it to carry the Start error %v", readyErr, draw, got, bindErr)
				}
			}
		}
	})
}

// holdUserPort takes a loopback port for the test and closes every
// connection that reaches it, so a readiness probe against it fails fast
// instead of parking in a request that is never answered. The listener is
// closed when the test ends.
func holdUserPort(t *testing.T) string {
	t.Helper()
	holder, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("hold a loopback port for the user edge: %v", err)
	}
	t.Cleanup(func() { holder.Close() })
	go func() {
		for {
			conn, err := holder.Accept()
			if err != nil {
				return // holder closed
			}
			conn.Close()
		}
	}()
	return holder.Addr().String()
}

// assertUserPortBindFailure fails the test unless err carries this OS's own
// text for binding heldAddr a second time. Derived, not spelled out, so the
// assertion holds wherever the lane runs.
func assertUserPortBindFailure(t *testing.T, err error, heldAddr string) {
	t.Helper()
	probe, probeErr := net.Listen("tcp", heldAddr)
	if probeErr == nil {
		probe.Close()
		t.Fatalf("second listen on held %s succeeded; the port is not held", heldAddr)
	}
	if !strings.Contains(err.Error(), probeErr.Error()) {
		t.Errorf("error does not name the user-port bind failure\n got: %v\nwant it to contain: %v", err, probeErr)
	}
}
