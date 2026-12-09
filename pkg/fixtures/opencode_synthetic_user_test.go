package fixtures

// Pins the opt-in "synthuser" seed (pkg/fixtures/opencode.go New(), behind
// VH_FIXTURE_SYNTHETIC_USER=1): a deterministic mock of the two user-row
// shapes a transcript has once upstream wrote text the operator never typed,
// so a UI before/after comparison never needs a real stored session.
//
// The fixture contract guarded here:
//
//   - ABSENT by default. With the variable unset, the fake serves exactly the
//     default seeds: no "synthuser" session, no messages, no reset baseline,
//     and the message endpoint returns no rows. Every default consumer of
//     New() (the aggregator tests, tests/e2e, the fixtureserver and the serial
//     Playwright lane) therefore stays unchanged.
//   - PRESENT with the variable set to "1": one new root session, four
//     messages (two user rows, two settled assistant rows) with the shapes
//     listed in buildSyntheticUserMessages, and nothing else changed — every
//     pre-existing seed compares equal in both states.
//   - `synthetic` is the boolean true on exactly two parts, the flagged
//     expansion of the mixed row and the single part of the injected-only
//     row, and is ABSENT everywhere else: an authored part omits the key, as
//     upstream does.
//   - Covered by the /fixture/reset baseline, so a reset restores the seed
//     verbatim, flag included.
//
// The SPA's authored projection (web/src/lib/msgText.ts,
// web/src/components/chat/MessageParts.tsx) is the only authority on what a
// row shows; this test only guards the FIXTURE shape.

import (
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// syntheticUserRows is the seed's transcript in order: row id, role, and the
// user row an assistant row answers.
var syntheticUserRows = []struct {
	id       string
	role     string
	parentID string
}{
	{"syu1", "user", ""},
	{"sya1", "assistant", "syu1"},
	{"syu2", "user", ""},
	{"sya2", "assistant", "syu2"},
}

// syntheticNudge is the auto-compaction followup upstream writes as a flagged
// text part on a user row (session/compaction.ts); it is the whole content of
// the injected-only row.
const syntheticNudge = "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed."

func TestSyntheticUserSeedAbsentByDefault(t *testing.T) {
	// Force the OFF state even when the variable is exported in the ambient
	// environment: the default lanes must never see the seed.
	t.Setenv("VH_FIXTURE_SYNTHETIC_USER", "")
	f := New()

	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == "synthuser" {
			t.Fatalf("synthuser session seeded with the variable unset")
		}
	}
	if _, has := f.messages["synthuser"]; has {
		t.Fatalf("synthuser messages seeded with the variable unset")
	}
	if _, has := f.baseline["synthuser"]; has {
		t.Fatalf("synthuser baseline seeded with the variable unset")
	}

	// Over HTTP the unknown session yields no rows (an unflagged capture fails
	// closed on an empty transcript, never on a stale mock).
	srv := startFixtureHTTP(t, f)
	resp, body := get(t, srv, "/session/synthuser/message")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /session/synthuser/message = %d want 200 (body=%s)", resp.StatusCode, body)
	}
	var rows []json.RawMessage
	if err := json.Unmarshal(body, &rows); err != nil {
		t.Fatalf("decode: %v (body=%s)", err, body)
	}
	if len(rows) != 0 {
		t.Fatalf("served %d synthuser rows with the variable unset, want 0", len(rows))
	}
	_, list := get(t, srv, "/session")
	var sessions []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(list, &sessions); err != nil {
		t.Fatalf("decode /session: %v", err)
	}
	for _, s := range sessions {
		if s.ID == "synthuser" {
			t.Fatalf("/session lists synthuser with the variable unset")
		}
	}
}

func TestSyntheticUserSeedShape(t *testing.T) {
	t.Setenv("VH_FIXTURE_SYNTHETIC_USER", "1")
	f := New()

	var session map[string]any
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == "synthuser" {
			session = s
		}
	}
	if session == nil {
		t.Fatalf("synthuser session missing with the variable set")
	}
	if _, hasParent := session["parentID"]; hasParent {
		t.Fatalf("synthuser must be a ROOT session, got parentID=%v", session["parentID"])
	}
	if session["title"] != "Synthetic user rows" || session["directory"] != demoDir {
		t.Fatalf("synthuser session meta changed: title=%v directory=%v", session["title"], session["directory"])
	}

	msgs := f.messages["synthuser"]
	if len(msgs) != len(syntheticUserRows) {
		t.Fatalf("synthuser message count = %d want %d (two user rows, two assistant rows)", len(msgs), len(syntheticUserRows))
	}

	// Transcript order, part bindings and unique part ids.
	seenParts := map[string]bool{}
	for i, m := range msgs {
		w := syntheticUserRows[i]
		if m.Info["id"] != w.id || m.Info["role"] != w.role {
			t.Fatalf("row %d = %v/%v, want %v/%v", i, m.Info["id"], m.Info["role"], w.id, w.role)
		}
		gotParent, _ := m.Info["parentID"].(string)
		if gotParent != w.parentID {
			t.Fatalf("row %v parentID = %q, want %q", w.id, gotParent, w.parentID)
		}
		for _, p := range m.Parts {
			if p["sessionID"] != "synthuser" || p["messageID"] != w.id {
				t.Fatalf("part %v is bound to %v/%v, want synthuser/%v", p["id"], p["sessionID"], p["messageID"], w.id)
			}
			pid, _ := p["id"].(string)
			if pid == "" || seenParts[pid] {
				t.Fatalf("part id %q empty or repeated", pid)
			}
			seenParts[pid] = true
		}
	}

	// The MIXED row: the operator's text, then a file part, then a flagged
	// expansion. The file part carries the upstream FilePart fields.
	mixed := msgs[0]
	if got := partTypes(mixed); !eq(got, []string{"text", "file", "text"}) {
		t.Fatalf("syu1 part types = %v, want [text file text]", got)
	}
	if text, _ := mixed.Parts[0]["text"].(string); text == "" {
		t.Fatalf("syu1 authored text is empty")
	}
	file := mixed.Parts[1]
	if file["mime"] != "text/plain" || file["filename"] != "notes.txt" {
		t.Fatalf("syu1 file part = mime %v filename %v, want text/plain / notes.txt", file["mime"], file["filename"])
	}
	if url, _ := file["url"].(string); !strings.HasPrefix(url, "data:") {
		t.Fatalf("syu1 file part url = %q, want a data: URL", url)
	}
	if text, _ := mixed.Parts[2]["text"].(string); text == "" {
		t.Fatalf("syu1 flagged expansion is empty")
	}

	// The INJECTED-ONLY row: one flagged text part, the compaction nudge.
	if got := partTypes(msgs[2]); !eq(got, []string{"text"}) {
		t.Fatalf("syu2 part types = %v, want [text]", got)
	}
	if text, _ := msgs[2].Parts[0]["text"].(string); text != syntheticNudge {
		t.Fatalf("syu2 text = %q, want the compaction nudge", text)
	}

	// Both assistant rows are settled single-row answers.
	for _, m := range msgs {
		if m.Info["role"] != "assistant" {
			continue
		}
		if got := partTypes(m); !eq(got, []string{"step-start", "text", "step-finish"}) {
			t.Fatalf("%v part types = %v, want [step-start text step-finish]", m.Info["id"], got)
		}
		tm, _ := m.Info["time"].(map[string]any)
		if completed, _ := tm["completed"].(float64); completed == 0 {
			t.Fatalf("%v has no time.completed", m.Info["id"])
		}
	}

	// `synthetic` is the boolean true on exactly two parts and absent on every
	// other one (never `false`): upstream omits the key on an authored part.
	var flagged []string
	for _, m := range msgs {
		for _, p := range m.Parts {
			v, has := p["synthetic"]
			if !has {
				continue
			}
			if b, ok := v.(bool); !ok || !b {
				t.Fatalf("part %v carries synthetic = %v, want the boolean true", p["id"], v)
			}
			flagged = append(flagged, p["id"].(string))
		}
	}
	if !eq(flagged, []string{"syu1r", "syu2c"}) {
		t.Fatalf("parts flagged synthetic = %v, want exactly [syu1r syu2c]", flagged)
	}

	if n := len(f.baseline["synthuser"]); n != len(syntheticUserRows) {
		t.Fatalf("baseline[synthuser] = %d entries, want %d", n, len(syntheticUserRows))
	}
}

// The seed sits in the reset baseline, so /fixture/reset restores it verbatim
// after a test mutates the transcript.
func TestSyntheticUserSeedResetRestores(t *testing.T) {
	t.Setenv("VH_FIXTURE_SYNTHETIC_USER", "1")
	f := New()
	srv := startFixtureHTTP(t, f)
	if len(f.messages["synthuser"]) != len(syntheticUserRows) {
		t.Fatalf("synthuser serves %d rows with the variable set, want %d", len(f.messages["synthuser"]), len(syntheticUserRows))
	}

	// Pollute: replace the injected-only row's flagged part by an unflagged
	// one, and append a stray row. The baseline shares part maps with the
	// transcript, so the pollution swaps the slice instead of editing a map.
	f.messages["synthuser"][2].Parts = []map[string]any{textPart("syu2c", "synthuser", "syu2c", "unflagged", 1)}
	f.messages["synthuser"] = append(f.messages["synthuser"], messageWithParts{
		Info:  map[string]any{"id": "syx9", "sessionID": "synthuser", "role": "user"},
		Parts: []map[string]any{textPart("syx9", "synthuser", "syx9p", "stray", 1)},
	})

	resetViaHTTP(t, srv, "synthuser")

	msgs := f.messages["synthuser"]
	if len(msgs) != len(syntheticUserRows) {
		t.Fatalf("after reset synthuser has %d rows, want %d", len(msgs), len(syntheticUserRows))
	}
	if text, _ := msgs[2].Parts[0]["text"].(string); text != syntheticNudge {
		t.Fatalf("after reset syu2 text = %q, want the compaction nudge", text)
	}
	for _, m := range msgs {
		if m.Info["id"] == "syx9" {
			t.Fatalf("after reset the stray row syx9 is still served")
		}
	}

	// And the fake serves the restored seed verbatim over HTTP, flag included.
	_, body := get(t, srv, "/session/synthuser/message")
	var out []struct {
		Info  map[string]any   `json:"info"`
		Parts []map[string]any `json:"parts"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(out) != len(syntheticUserRows) {
		t.Fatalf("served %d rows after reset, want %d", len(out), len(syntheticUserRows))
	}
	for i, want := range syntheticUserRows {
		if out[i].Info["id"] != want.id || out[i].Info["role"] != want.role {
			t.Fatalf("served row %d = %v/%v, want %v/%v", i, out[i].Info["id"], out[i].Info["role"], want.id, want.role)
		}
	}
	if len(out[0].Parts) != 3 || out[0].Parts[1]["type"] != "file" {
		t.Fatalf("served syu1 parts = %d, want 3 with the file part second", len(out[0].Parts))
	}
	for _, tc := range []struct {
		row, part int
		what      string
	}{
		{0, 2, "the flagged expansion"},
		{2, 0, "the injected-only row"},
	} {
		if b, ok := out[tc.row].Parts[tc.part]["synthetic"].(bool); !ok || !b {
			t.Fatalf("served %s = %v, want synthetic true", tc.what, out[tc.row].Parts[tc.part]["synthetic"])
		}
	}
	if _, has := out[0].Parts[0]["synthetic"]; has {
		t.Fatalf("served authored part carries a synthetic key, want the key absent")
	}
}

// The flag adds the one session and changes nothing else: with the variable
// unset and set, every default session and its messages compare equal (times
// normalised), and the flagged build carries exactly one extra session.
func TestSyntheticUserSeedLeavesDefaultSeedsIdentical(t *testing.T) {
	// The sibling opt-in seed stays off in both builds, so the comparison
	// isolates this flag.
	t.Setenv("VH_FIXTURE_STEP_HIERARCHY", "")
	t.Setenv("VH_FIXTURE_SYNTHETIC_USER", "")
	off := New()
	t.Setenv("VH_FIXTURE_SYNTHETIC_USER", "1")
	on := New()

	if len(on.sessions) != len(off.sessions)+1 {
		t.Fatalf("sessions: %d off vs %d on, want exactly one more", len(off.sessions), len(on.sessions))
	}
	if id, _ := on.sessions[len(off.sessions)]["id"].(string); id != "synthuser" {
		t.Fatalf("the one extra session = %q, want synthuser", id)
	}
	for i := range off.sessions {
		if !reflect.DeepEqual(seedFingerprint(t, off.sessions[i]), seedFingerprint(t, on.sessions[i])) {
			t.Fatalf("session %v changed under the flag", off.sessions[i]["id"])
		}
	}
	if len(on.messages) != len(off.messages)+1 {
		t.Fatalf("message sets: %d off vs %d on, want exactly one more", len(off.messages), len(on.messages))
	}
	if _, has := on.messages["synthuser"]; !has {
		t.Fatalf("the flagged build has no synthuser messages")
	}
	for sid, msgs := range off.messages {
		other, has := on.messages[sid]
		if !has {
			t.Fatalf("session %q lost its messages under the flag", sid)
		}
		if !reflect.DeepEqual(seedFingerprint(t, msgs), seedFingerprint(t, other)) {
			t.Fatalf("messages of session %q changed under the flag", sid)
		}
	}
}
