package cmd

// Registration-secret wiring tests for the client daemon (backlog P1-AUTH-003).
//
// The operator's decision on --controller-secret: the flag is KEPT for
// compatibility and the daemon warns ONCE when it is set, because the value
// stays readable in the daemon's process arguments by other processes of the
// same user. Resolution is unchanged: a non-empty VH_CONTROLLER_SECRET wins
// over the flag.
//
// Per the established boot-seam pattern (client_daemon_dispatch_test.go), the
// decision is extracted into resolveControllerSecret(flagValue, getenv, warn)
// and proven here at the exact seam newClientDaemonRuntime calls it, with the
// warning observed through the injected sink — not by swapping the
// process-wide logger. The wiring around it (real cobra binding → package var
// → real environment → the X-VH-Worker-Secret header the runtime builds) is
// proven through the real flag set and the real constructor.

import (
	"strings"
	"testing"
)

// controllerSecretCase is one input combination of the two secret routes.
type controllerSecretCase struct {
	name string
	flag string // --controller-secret value
	env  string // VH_CONTROLLER_SECRET value ("" = unset or empty; os.Getenv cannot tell them apart)
	want string // the X-VH-Worker-Secret header value ("" = no header)
	warn bool   // the flag is set → the daemon warns, even when the environment overrides it
}

// controllerSecretCases states the contract once; both seams below run it.
// The fixture values are distinctive so a leaked secret cannot pass unnoticed.
var controllerSecretCases = []controllerSecretCase{
	{name: "flag only", flag: "FLAG-value-do-NOT-print", env: "", want: "FLAG-value-do-NOT-print", warn: true},
	{name: "environment only", flag: "", env: "ENV-value-do-NOT-print", want: "ENV-value-do-NOT-print", warn: false},
	{name: "both, environment wins", flag: "FLAG-value-do-NOT-print", env: "ENV-value-do-NOT-print", want: "ENV-value-do-NOT-print", warn: true},
	{name: "neither", flag: "", env: "", want: "", warn: false},
}

// TestResolveControllerSecret: the four input combinations → the secret that
// becomes the X-VH-Worker-Secret header, plus exactly one warning iff the flag
// carries a value. The warning names the flag and the environment variable,
// states the exposure, and never carries the secret.
func TestResolveControllerSecret(t *testing.T) {
	for _, tc := range controllerSecretCases {
		t.Run(tc.name, func(t *testing.T) {
			var warns []string
			got := resolveControllerSecret(tc.flag, func(key string) string {
				if key != "VH_CONTROLLER_SECRET" {
					t.Fatalf("environment lookup of %q, want VH_CONTROLLER_SECRET", key)
				}
				return tc.env
			}, func(msg string) { warns = append(warns, msg) })

			if got != tc.want {
				t.Fatalf("resolveControllerSecret() = %q, want %q", got, tc.want)
			}
			if !tc.warn {
				if len(warns) != 0 {
					t.Fatalf("--controller-secret unset: got %d warnings, want none (first: %q)", len(warns), warns[0])
				}
				return
			}
			if len(warns) != 1 {
				t.Fatalf("--controller-secret set: got %d warnings, want exactly 1", len(warns))
			}
			assertControllerSecretWarning(t, warns[0], tc.flag, tc.env)
		})
	}
}

// assertControllerSecretWarning checks the operator-facing contract of the one
// warning: it names the flag, says where the value is visible and to whom,
// recommends the environment variable, and prints no secret it was given.
func assertControllerSecretWarning(t *testing.T, msg, flagValue, envValue string) {
	t.Helper()
	for _, want := range []string{
		"--controller-secret",              // names the flag
		"this process's arguments",         // where the value is visible
		"other processes of the same user", // to whom
		"VH_CONTROLLER_SECRET",             // the recommended route
	} {
		if !strings.Contains(msg, want) {
			t.Errorf("warning %q does not mention %q", msg, want)
		}
	}
	for _, secret := range []string{flagValue, envValue} {
		if secret != "" && strings.Contains(msg, secret) {
			t.Errorf("warning prints the secret value %q", secret)
		}
	}
}

// TestClientDaemonRuntimeControllerSecretHeader: the same contract through
// the real cobra binding (flag string → daemonControllerSecret), the real
// environment and the real constructor — the header the runtime hands the
// tunnel daemon is the flag's value, the environment's value, or absent.
// The warning itself is observed at the resolver seam above.
func TestClientDaemonRuntimeControllerSecretHeader(t *testing.T) {
	fl := clientDaemonCmd.Flags().Lookup("controller-secret")
	if fl == nil {
		t.Fatal("client-daemon has no --controller-secret flag")
	}
	prev := daemonControllerSecret
	t.Cleanup(func() { daemonControllerSecret = prev })

	for _, tc := range controllerSecretCases {
		t.Run(tc.name, func(t *testing.T) {
			if err := fl.Value.Set(tc.flag); err != nil {
				t.Fatalf("setting --controller-secret: %v", err)
			}
			t.Setenv("VH_CONTROLLER_SECRET", tc.env)

			got, ok := newClientDaemonRuntime().headerMap["X-VH-Worker-Secret"]

			if tc.want == "" {
				if ok {
					t.Fatalf("X-VH-Worker-Secret header = %q with neither route set, want no header", got)
				}
				return
			}
			if !ok || got != tc.want {
				t.Fatalf("X-VH-Worker-Secret header = %q (present=%v), want %q", got, ok, tc.want)
			}
		})
	}
}

// TestControllerSecretFlagCompatibility: --controller-secret stays a visible,
// non-deprecated flag whose help records the decision — kept for
// compatibility, the daemon warns when it is set, prefer VH_CONTROLLER_SECRET.
// Deprecating or refusing the flag was explicitly declined, and cobra's
// MarkDeprecated would both hide the flag and add a second warning.
func TestControllerSecretFlagCompatibility(t *testing.T) {
	fl := clientDaemonCmd.Flags().Lookup("controller-secret")
	if fl == nil {
		t.Fatal("client-daemon has no --controller-secret flag")
	}
	if fl.Hidden || fl.Deprecated != "" {
		t.Fatalf("--controller-secret hidden=%v deprecated=%q; it is kept for compatibility, not deprecated", fl.Hidden, fl.Deprecated)
	}
	for _, want := range []string{"compatibility", "warns", "VH_CONTROLLER_SECRET"} {
		if !strings.Contains(fl.Usage, want) {
			t.Errorf("--controller-secret help %q does not say %q", fl.Usage, want)
		}
	}
}
