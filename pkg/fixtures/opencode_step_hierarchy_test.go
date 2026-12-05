package fixtures

// Pins the opt-in "stephier" seed (pkg/fixtures/opencode.go New(), behind
// VH_FIXTURE_STEP_HIERARCHY=1): a deterministic mock of the step → message
// shapes the chat transcript shows for multi-step assistant runs, so a UI
// before/after comparison never needs a real transcript.
//
// The fixture contract guarded here:
//
//   - ABSENT by default. With the variable unset, the fake serves exactly the
//     default seeds: no "stephier" session, no messages, no reset baseline,
//     and the message endpoint returns no rows. Every default consumer of
//     New() (the aggregator tests, tests/e2e, the fixtureserver and the serial
//     Playwright lane) therefore stays unchanged.
//   - PRESENT with the variable set to "1": one new root session, sixteen
//     messages (six user rows, ten settled assistant rows) with the part
//     shapes listed in buildStepHierarchyMessages, and nothing else changed —
//     every pre-existing seed compares equal in both states.
//   - Covered by the /fixture/reset baseline, so a reset restores the mock
//     verbatim.
//
// The SPA's run and step grouping (web/src/components/chat/assistantRun.ts)
// is the only membership authority; this test only guards the FIXTURE shape.

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"
)

// stepHierarchyRowShapes are the ten assistant rows in transcript order:
// id, parentID (the user row), and the part types in order. A turn's rows are
// contiguous, so the expected transcript follows from this table.
var stepHierarchyRowShapes = []struct {
	id       string
	parentID string
	parts    []string
}{
	// Turn A — one run of five rows: four boxed tool steps, then prose.
	{"sha1", "shu1", []string{"step-start", "reasoning", "tool", "tool", "tool", "step-finish"}},
	{"sha2", "shu1", []string{"step-start", "reasoning", "tool", "tool", "tool", "step-finish"}},
	{"sha3", "shu1", []string{"step-start", "reasoning", "tool", "tool", "tool", "step-finish"}},
	{"sha4", "shu1", []string{"step-start", "reasoning", "tool", "tool", "tool", "step-finish"}},
	{"sha5", "shu1", []string{"step-start", "reasoning", "text", "step-finish"}},
	// Turn B — two step pairs in one row.
	{"shb1", "shu2", []string{"step-start", "reasoning", "tool", "step-finish", "step-start", "reasoning", "tool", "step-finish"}},
	// Turn C — a plain answer.
	{"shc1", "shu3", []string{"step-start", "text", "step-finish"}},
	// Turn D — prose after tool rows, inside one row.
	{"shd1", "shu4", []string{"step-start", "reasoning", "tool", "tool", "text", "step-finish"}},
	// Turn E — prose interleaved with tool rows.
	{"she1", "shu5", []string{"step-start", "reasoning", "text", "tool", "text", "tool", "text", "step-finish"}},
	// Turn E′ — tool rows, prose, a tool row, prose.
	{"she2", "shu6", []string{"step-start", "reasoning", "tool", "tool", "text", "tool", "text", "step-finish"}},
}

// stepHierarchyUserRows are the six user rows, in order.
var stepHierarchyUserRows = []string{"shu1", "shu2", "shu3", "shu4", "shu5", "shu6"}

func TestStepHierarchySeedAbsentByDefault(t *testing.T) {
	// Force the OFF state even when the variable is exported in the ambient
	// environment: the default lanes must never see the seed.
	t.Setenv("VH_FIXTURE_STEP_HIERARCHY", "")
	f := New()

	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == "stephier" {
			t.Fatalf("stephier session seeded with the variable unset")
		}
	}
	if _, has := f.messages["stephier"]; has {
		t.Fatalf("stephier messages seeded with the variable unset")
	}
	if _, has := f.baseline["stephier"]; has {
		t.Fatalf("stephier baseline seeded with the variable unset")
	}

	// Over HTTP the unknown session yields no rows (an unflagged capture fails
	// closed on an empty transcript, never on a stale mock).
	srv := startFixtureHTTP(t, f)
	resp, body := get(t, srv, "/session/stephier/message")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /session/stephier/message = %d want 200 (body=%s)", resp.StatusCode, body)
	}
	var rows []json.RawMessage
	if err := json.Unmarshal(body, &rows); err != nil {
		t.Fatalf("decode: %v (body=%s)", err, body)
	}
	if len(rows) != 0 {
		t.Fatalf("served %d stephier rows with the variable unset, want 0", len(rows))
	}
	_, list := get(t, srv, "/session")
	var sessions []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(list, &sessions); err != nil {
		t.Fatalf("decode /session: %v", err)
	}
	for _, s := range sessions {
		if s.ID == "stephier" {
			t.Fatalf("/session lists stephier with the variable unset")
		}
	}
}

func TestStepHierarchySeedShape(t *testing.T) {
	t.Setenv("VH_FIXTURE_STEP_HIERARCHY", "1")
	f := New()

	var session map[string]any
	for _, s := range f.sessions {
		if id, _ := s["id"].(string); id == "stephier" {
			session = s
		}
	}
	if session == nil {
		t.Fatalf("stephier session missing with the variable set")
	}
	if _, hasParent := session["parentID"]; hasParent {
		t.Fatalf("stephier must be a ROOT session, got parentID=%v", session["parentID"])
	}
	if session["title"] != "Step hierarchy" || session["directory"] != demoDir {
		t.Fatalf("stephier session meta changed: title=%v directory=%v", session["title"], session["directory"])
	}

	msgs := f.messages["stephier"]
	if len(msgs) != 16 {
		t.Fatalf("stephier message count = %d want 16 (six user rows, ten assistant rows)", len(msgs))
	}

	// Transcript order: each user row, then its assistant row(s).
	type wantRow struct{ id, role, parentID string }
	want := make([]wantRow, 0, 16)
	for _, user := range stepHierarchyUserRows {
		want = append(want, wantRow{user, "user", ""})
		for _, r := range stepHierarchyRowShapes {
			if r.parentID == user {
				want = append(want, wantRow{r.id, "assistant", user})
			}
		}
	}
	if len(want) != len(msgs) {
		t.Fatalf("expected transcript has %d rows, seed has %d", len(want), len(msgs))
	}
	shapeByID := map[string][]string{}
	for _, r := range stepHierarchyRowShapes {
		shapeByID[r.id] = r.parts
	}
	seenParts := map[string]bool{}
	for i, m := range msgs {
		w := want[i]
		if m.Info["id"] != w.id || m.Info["role"] != w.role {
			t.Fatalf("row %d = %v/%v, want %v/%v", i, m.Info["id"], m.Info["role"], w.id, w.role)
		}
		gotParent, _ := m.Info["parentID"].(string)
		if gotParent != w.parentID {
			t.Fatalf("row %v parentID = %q, want %q", w.id, gotParent, w.parentID)
		}
		for _, p := range m.Parts {
			if p["sessionID"] != "stephier" || p["messageID"] != w.id {
				t.Fatalf("part %v is bound to %v/%v, want stephier/%v", p["id"], p["sessionID"], p["messageID"], w.id)
			}
			pid, _ := p["id"].(string)
			if pid == "" || seenParts[pid] {
				t.Fatalf("part id %q empty or repeated", pid)
			}
			seenParts[pid] = true
		}
		if w.role == "user" {
			if got := partTypes(m); !eq(got, []string{"text"}) {
				t.Fatalf("%v part types = %v, want [text]", w.id, got)
			}
			continue
		}
		if got := partTypes(m); !eq(got, shapeByID[w.id]) {
			t.Fatalf("%v part types = %v, want %v", w.id, got, shapeByID[w.id])
		}
		// Every assistant row is settled: no row renders as in flight.
		tm, _ := m.Info["time"].(map[string]any)
		if completed, _ := tm["completed"].(float64); completed == 0 {
			t.Fatalf("%v has no time.completed", w.id)
		}
		// Step parts carry NO time (upstream StepStartPart/StepFinishPart have
		// none); a finish carries nested-cache tokens with a `total`.
		for _, p := range m.Parts {
			switch p["type"] {
			case "step-start":
				if _, has := p["time"]; has {
					t.Fatalf("%v step-start %v carries a time key", w.id, p["id"])
				}
			case "step-finish":
				if _, has := p["time"]; has {
					t.Fatalf("%v step-finish %v carries a time key", w.id, p["id"])
				}
				tok, _ := p["tokens"].(map[string]any)
				if cache, ok := tok["cache"].(map[string]any); !ok || cache["read"] == nil || cache["write"] == nil || tok["total"] == nil {
					t.Fatalf("%v step-finish %v tokens = %v, want explicit buckets + nested cache + total", w.id, p["id"], tok)
				}
			}
		}
	}

	// Row elapsed = info.time.created -> info.time.completed, i.e. the chip's
	// "elapsed" figure. Turn A mirrors a real multi-step run (40s, 8s, 42s,
	// 9s, then 52s for the prose row); turn B's single row spans both steps.
	for _, tc := range []struct {
		id   string
		want float64
	}{
		{"sha1", 40000}, {"sha2", 8000}, {"sha3", 42000}, {"sha4", 9000}, {"sha5", 52000},
		{"shb1", 14000}, {"shc1", 3000}, {"shd1", 12000}, {"she1", 55000}, {"she2", 35000},
	} {
		m := msgs[mustMessage(t, msgs, tc.id)]
		tm := m.Info["time"].(map[string]any)
		created, _ := tm["created"].(float64)
		completed, _ := tm["completed"].(float64)
		if completed-created != tc.want {
			t.Fatalf("%v elapsed = %vms, want %vms", tc.id, completed-created, tc.want)
		}
	}

	// Turn A: twelve tool rows across the four boxed steps, and the last row's
	// only non-step content is Thinking then prose.
	tools := 0
	for _, id := range []string{"sha1", "sha2", "sha3", "sha4"} {
		for _, p := range msgs[mustMessage(t, msgs, id)].Parts {
			if p["type"] == "tool" {
				tools++
				if name, _ := p["tool"].(string); name == "" {
					t.Fatalf("%v tool part %v has no tool name", id, p["id"])
				}
			}
		}
	}
	if tools != 12 {
		t.Fatalf("turn A tool rows = %d, want 12", tools)
	}

	// The run header shows the HEAD row's own figures: cost, and input+output
	// tokens (38,720 -> "38.7k tok").
	head := msgs[mustMessage(t, msgs, "sha1")].Info
	if head["cost"] != 0.0121 {
		t.Fatalf("sha1 cost = %v, want 0.0121", head["cost"])
	}
	tok, _ := head["tokens"].(map[string]any)
	in, _ := tok["input"].(int)
	out, _ := tok["output"].(int)
	if in+out != 38720 {
		t.Fatalf("sha1 input+output tokens = %d, want 38720", in+out)
	}

	// Chip figures: the step-4 finish renders
	// "in 3.1k · out 85 · reasoning 42 · cache read 50k · elapsed 9s".
	fin := lastPart(msgs[mustMessage(t, msgs, "sha4")], "step-finish")["tokens"].(map[string]any)
	cache, _ := fin["cache"].(map[string]any)
	if fin["input"] != 3100 || fin["output"] != 85 || fin["reasoning"] != 42 || cache["read"] != 50000 || cache["write"] != 0 {
		t.Fatalf("sha4 step-finish tokens changed: %v", fin)
	}
	// The step-1 finish has zero cache buckets, which the label omits.
	fin = lastPart(msgs[mustMessage(t, msgs, "sha1")], "step-finish")["tokens"].(map[string]any)
	cache, _ = fin["cache"].(map[string]any)
	if fin["input"] != 39000 || fin["output"] != 114 || fin["reasoning"] != 1900 || cache["read"] != 0 || cache["write"] != 0 {
		t.Fatalf("sha1 step-finish tokens changed: %v", fin)
	}
	// Thinking duration is time.end - time.start: 31s for the first row.
	r := msgs[mustMessage(t, msgs, "sha1")].Parts[1]["time"].(map[string]any)
	if r["end"].(float64)-r["start"].(float64) != 31000 {
		t.Fatalf("sha1 reasoning duration = %vms, want 31000ms", r["end"].(float64)-r["start"].(float64))
	}
	// Turn B: the second step-finish exists (the "round" wording) and the
	// row carries exactly two step-starts.
	if n := countParts(msgs[mustMessage(t, msgs, "shb1")], "step-start"); n != 2 {
		t.Fatalf("shb1 step-start count = %d, want 2", n)
	}

	if len(f.baseline["stephier"]) != 16 {
		t.Fatalf("baseline[stephier] = %d entries, want 16", len(f.baseline["stephier"]))
	}
}

// The seed sits in the reset baseline, so /fixture/reset restores it verbatim
// after a test mutates the transcript.
func TestStepHierarchySeedResetRestores(t *testing.T) {
	t.Setenv("VH_FIXTURE_STEP_HIERARCHY", "1")
	f := New()
	srv := startFixtureHTTP(t, f)

	// Pollute: append a row and strip the prose row down to its first part.
	prose := mustMessage(t, f.messages["stephier"], "sha5")
	f.messages["stephier"][prose].Parts = f.messages["stephier"][prose].Parts[:1]
	f.messages["stephier"] = append(f.messages["stephier"], messageWithParts{
		Info:  map[string]any{"id": "shx9", "sessionID": "stephier", "role": "user"},
		Parts: []map[string]any{textPart("shx9", "stephier", "shx9p", "stray", 1)},
	})

	resetViaHTTP(t, srv, "stephier")

	msgs := f.messages["stephier"]
	if len(msgs) != 16 {
		t.Fatalf("after reset stephier has %d rows, want 16", len(msgs))
	}
	if got := partTypes(msgs[mustMessage(t, msgs, "sha5")]); !eq(got, []string{"step-start", "reasoning", "text", "step-finish"}) {
		t.Fatalf("after reset sha5 part types = %v", got)
	}
	for _, m := range msgs {
		if m.Info["id"] == "shx9" {
			t.Fatalf("after reset the stray row shx9 is still served")
		}
	}

	// And the fake serves the restored seed verbatim over HTTP.
	_, body := get(t, srv, "/session/stephier/message")
	var out []struct {
		Info  map[string]any   `json:"info"`
		Parts []map[string]any `json:"parts"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(out) != 16 {
		t.Fatalf("served %d rows after reset, want 16", len(out))
	}
	for i, want := range wantStepHierarchyParents() {
		if got, _ := out[i].Info["parentID"].(string); got != want {
			t.Fatalf("served row %d parentID = %q, want %q", i, got, want)
		}
	}
	if len(out[5].Parts) != 4 || out[5].Parts[2]["type"] != "text" {
		t.Fatalf("served sha5 parts = %d, want 4 with prose third", len(out[5].Parts))
	}
}

// The flag adds the one session and changes nothing else: with the variable
// unset and set, every default session and its messages compare equal (times
// normalised), and the flagged build carries exactly one extra session.
func TestStepHierarchySeedLeavesDefaultSeedsIdentical(t *testing.T) {
	t.Setenv("VH_FIXTURE_STEP_HIERARCHY", "")
	off := New()
	t.Setenv("VH_FIXTURE_STEP_HIERARCHY", "1")
	on := New()

	if len(on.sessions) != len(off.sessions)+1 {
		t.Fatalf("sessions: %d off vs %d on, want exactly one more", len(off.sessions), len(on.sessions))
	}
	if id, _ := on.sessions[len(off.sessions)]["id"].(string); id != "stephier" {
		t.Fatalf("the one extra session = %q, want stephier", id)
	}
	for i := range off.sessions {
		if !reflect.DeepEqual(seedFingerprint(t, off.sessions[i]), seedFingerprint(t, on.sessions[i])) {
			t.Fatalf("session %v changed under the flag", off.sessions[i]["id"])
		}
	}
	if len(on.messages) != len(off.messages)+1 {
		t.Fatalf("message sets: %d off vs %d on, want exactly one more", len(off.messages), len(on.messages))
	}
	if _, has := on.messages["stephier"]; !has {
		t.Fatalf("the flagged build has no stephier messages")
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

// wantStepHierarchyParents is the served rows' parentID sequence: a user row
// (no parentID), then the assistant rows that answer it.
func wantStepHierarchyParents() []string {
	out := make([]string, 0, 16)
	for _, user := range stepHierarchyUserRows {
		out = append(out, "")
		for _, r := range stepHierarchyRowShapes {
			if r.parentID == user {
				out = append(out, user)
			}
		}
	}
	return out
}

// mustMessage returns the index of the row with the given id.
func mustMessage(t *testing.T, msgs []messageWithParts, id string) int {
	t.Helper()
	for i := range msgs {
		if msgs[i].Info["id"] == id {
			return i
		}
	}
	t.Fatalf("stephier seeds no row %q", id)
	return -1
}

func lastPart(m messageWithParts, typ string) map[string]any {
	var found map[string]any
	for _, p := range m.Parts {
		if p["type"] == typ {
			found = p
		}
	}
	return found
}

func countParts(m messageWithParts, typ string) int {
	n := 0
	for _, p := range m.Parts {
		if p["type"] == typ {
			n++
		}
	}
	return n
}

// seedFingerprint returns v as generic JSON with every epoch-millisecond
// number rewritten as its offset from the smallest one, so two New() builds
// taken at different wall-clock times compare equal.
func seedFingerprint(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var g any
	if err := json.Unmarshal(b, &g); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	const epochFloor = 1e11
	base, first := 0.0, true
	var scan func(any)
	var rewrite func(any) any
	scan = func(x any) {
		switch tv := x.(type) {
		case map[string]any:
			for _, e := range tv {
				scan(e)
			}
		case []any:
			for _, e := range tv {
				scan(e)
			}
		case float64:
			if tv > epochFloor && (first || tv < base) {
				base, first = tv, false
			}
		}
	}
	rewrite = func(x any) any {
		switch tv := x.(type) {
		case map[string]any:
			for k, e := range tv {
				tv[k] = rewrite(e)
			}
			return tv
		case []any:
			for i, e := range tv {
				tv[i] = rewrite(e)
			}
			return tv
		case float64:
			if tv > epochFloor {
				return tv - base
			}
			return tv
		default:
			return x
		}
	}
	scan(g)
	return rewrite(g)
}
