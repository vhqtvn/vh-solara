package fixtures

// Pins the "rungrp" assistant-run seed shape (pkg/fixtures/opencode.go New()).
//
// The seed reproduces — schema-accurately, at opencode v1.18.14 — the upstream
// row shape behind ONE logical assistant turn that the model split into TWO
// assistant message rows: both rows carry the SAME message-level `parentID`
// (the user row), step-start carries NO time, and step-finish tokens use the
// NESTED cache shape (with `total` present). The SPA's run grouping
// (web/src/components/chat/assistantRun.ts) is the only membership authority;
// this test only guards the FIXTURE CONTRACT web/tests/e2e/assistant-run.spec.ts
// relies on (the mounted unit tests build their rows in memory and never read
// this seed), so a later edit to the shared seed file cannot silently reshape it.
//
// Additive-only guard: the seed is a separate root session with no children,
// and every pre-existing fixture root stays present (two other cards share
// this file — they only ever ADD sessions).

import (
	"encoding/json"
	"net/http"
	"testing"
)

func rungrpSession(t *testing.T, f *FakeOpenCode) map[string]any {
	t.Helper()
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == "rungrp" {
			return s
		}
	}
	t.Fatalf("fixture seeds no \"rungrp\" session")
	return nil
}

func partTypes(m messageWithParts) []string {
	out := make([]string, 0, len(m.Parts))
	for _, p := range m.Parts {
		typ, _ := p["type"].(string)
		out = append(out, typ)
	}
	return out
}

func eq(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestRunGroupingSeedShape(t *testing.T) {
	f := New()

	// A plain root session (no parentID key) under the shared demo dir.
	s := rungrpSession(t, f)
	if _, hasParent := s["parentID"]; hasParent {
		t.Fatalf("rungrp must be a ROOT session, got parentID=%v", s["parentID"])
	}
	if s["title"] != "Assistant run" || s["directory"] != demoDir {
		t.Fatalf("rungrp session meta changed: title=%v directory=%v", s["title"], s["directory"])
	}
	// Additive-only: rungrp has no child sessions, and the pre-existing roots
	// are all still seeded.
	for _, other := range f.sessions {
		if pid, _ := other["parentID"].(string); pid == "rungrp" {
			t.Fatalf("rungrp must not perturb the session tree: found child %v", other["id"])
		}
	}
	for _, want := range []string{"demo", "sub", "other", "slow", "mdhard", "mermaid", "editpvw"} {
		found := false
		for _, other := range f.sessions {
			if id, _ := other["id"].(string); id == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("pre-existing fixture session %q missing — the seed must be purely additive", want)
		}
	}

	msgs := f.messages["rungrp"]
	if len(msgs) != 5 {
		t.Fatalf("rungrp message count = %d want 5 (user, assistant row 1, assistant row 2, user, answer)", len(msgs))
	}
	user, r1, r2, user2, answer := msgs[0], msgs[1], msgs[2], msgs[3], msgs[4]

	// user rows: no message-level parentID (the User schema has none).
	if user.Info["id"] != "aru1" || user.Info["role"] != "user" {
		t.Fatalf("row 0 = %v/%v want aru1/user", user.Info["id"], user.Info["role"])
	}
	if _, has := user.Info["parentID"]; has {
		t.Fatalf("user row must not carry parentID, got %v", user.Info["parentID"])
	}
	if user2.Info["id"] != "aru2" || user2.Info["role"] != "user" {
		t.Fatalf("row 3 = %v/%v want aru2/user", user2.Info["id"], user2.Info["role"])
	}
	// The second turn's answer is its own single-row run (parentID = aru2) in
	// the common [step-start, text, step-finish] shape.
	if answer.Info["id"] != "ara3" || answer.Info["parentID"] != "aru2" {
		t.Fatalf("row 4 = %v parentID %v want ara3/aru2", answer.Info["id"], answer.Info["parentID"])
	}
	if got := partTypes(answer); !eq(got, []string{"step-start", "text", "step-finish"}) {
		t.Fatalf("ara3 part types = %v", got)
	}

	// both assistant rows: same REQUIRED message-level parentID = the user row.
	for _, m := range []messageWithParts{r1, r2} {
		if m.Info["role"] != "assistant" {
			t.Fatalf("%v role = %v want assistant", m.Info["id"], m.Info["role"])
		}
		if m.Info["parentID"] != "aru1" {
			t.Fatalf("%v parentID = %v want aru1", m.Info["id"], m.Info["parentID"])
		}
	}
	if r1.Info["id"] != "ara1" || r2.Info["id"] != "ara2" {
		t.Fatalf("assistant row ids = %v,%v want ara1,ara2", r1.Info["id"], r2.Info["id"])
	}

	// part order: step-start, reasoning, tool, step-finish on BOTH rows.
	for _, m := range []messageWithParts{r1, r2} {
		if got := partTypes(m); !eq(got, []string{"step-start", "reasoning", "tool", "step-finish"}) {
			t.Fatalf("%v part types = %v", m.Info["id"], got)
		}
	}
	if r1.Parts[2]["tool"] != "task" || r2.Parts[2]["tool"] != "compress" {
		t.Fatalf("tool kinds = %v,%v want task,compress", r1.Parts[2]["tool"], r2.Parts[2]["tool"])
	}

	// step parts carry NO time (upstream StepStartPart/StepFinishPart have none).
	for _, m := range []messageWithParts{r1, r2} {
		if _, has := m.Parts[0]["time"]; has {
			t.Fatalf("%v step-start must carry no time key", m.Info["id"])
		}
		if _, has := m.Parts[3]["time"]; has {
			t.Fatalf("%v step-finish must carry no time key", m.Info["id"])
		}
	}

	// arf1 tokens: explicit buckets + NESTED cache + a `total` that the Step
	// chip must never surface. The pre-grouping label summed every top-level
	// number (cache map counted as NaN → skipped) and read 951,260.
	tok := r1.Parts[3]["tokens"].(map[string]any)
	cache, ok := tok["cache"].(map[string]any)
	if !ok {
		t.Fatalf("arf1 tokens.cache must be a nested map, got %T", tok["cache"])
	}
	if tok["input"] != 1234 || tok["output"] != 340 || tok["reasoning"] != 56 || tok["total"] != 949630 {
		t.Fatalf("arf1 token buckets changed: %v", tok)
	}
	if cache["read"] != 900000 || cache["write"] != 48000 {
		t.Fatalf("arf1 cache buckets changed: %v", cache)
	}
	// arf2: a zero bucket (reasoning 0) and a zero cache write — omitted by
	// the explicit label, never rendered as "0".
	tok2 := r2.Parts[3]["tokens"].(map[string]any)
	if tok2["input"] != 900 || tok2["output"] != 120 || tok2["reasoning"] != 0 {
		t.Fatalf("arf2 token buckets changed: %v", tok2)
	}

	// row elapsed = info.time.created -> info.time.completed: ara1 4900ms,
	// ara2 1000ms (the Step chip labels "elapsed 5s" / "elapsed 1s").
	for _, tc := range []struct {
		m    messageWithParts
		want float64
	}{{r1, 4900}, {r2, 1000}} {
		tm := tc.m.Info["time"].(map[string]any)
		created, _ := tm["created"].(float64)
		completed, _ := tm["completed"].(float64)
		if completed-created != tc.want {
			t.Fatalf("%v elapsed = %vms want %vms", tc.m.Info["id"], completed-created, tc.want)
		}
	}

	// the /fixture/reset baseline covers the seed (the serial e2e suite
	// restores it between specs).
	if len(f.baseline["rungrp"]) != 5 {
		t.Fatalf("baseline[rungrp] = %d entries want 5", len(f.baseline["rungrp"]))
	}
}

// The fake serves the seed VERBATIM over HTTP — the Go side stays a raw
// pass-through (no aggregator/store change): parentID, the time-less step
// parts and the nested-cache tokens all reach the SPA unchanged.
func TestRunGroupingSeedServedVerbatim(t *testing.T) {
	f := New()
	srv := startFixtureHTTP(t, f)
	resp, body := get(t, srv, "/session/rungrp/message")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /session/rungrp/message = %d want 200 (body=%s)", resp.StatusCode, body)
	}
	var out []struct {
		Info  map[string]any   `json:"info"`
		Parts []map[string]any `json:"parts"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(out) != 5 {
		t.Fatalf("served %d rows want 5", len(out))
	}
	for i, want := range []string{"", "aru1", "aru1", "", "aru2"} {
		if got, _ := out[i].Info["parentID"].(string); got != want {
			t.Fatalf("served row %d parentID = %q want %q", i, got, want)
		}
	}
	for i := 1; i <= 2; i++ {
		if _, has := out[i].Parts[0]["time"]; has {
			t.Fatalf("served row %d step-start gained a time key", i)
		}
		tok, _ := out[i].Parts[3]["tokens"].(map[string]any)
		cache, ok := tok["cache"].(map[string]any)
		if !ok {
			t.Fatalf("served row %d step-finish tokens.cache = %T want nested map", i, tok["cache"])
		}
		if _, has := tok["total"]; !has {
			t.Fatalf("served row %d step-finish lost its total bucket", i)
		}
		if cache["read"] == nil || cache["write"] == nil {
			t.Fatalf("served row %d step-finish cache buckets = %v want read+write", i, cache)
		}
	}
}
