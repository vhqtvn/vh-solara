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
	"log"
	"testing"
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
