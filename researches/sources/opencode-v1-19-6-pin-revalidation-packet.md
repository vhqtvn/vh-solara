---
research_question: |
  Do vh-solara's two OpenCode version pins — the unarchive coupling @ v1.18.14
  (pkg/opencode/db.go) and the session-list index @ v1.18.31
  (pkg/opencode/session_index.go) — still hold against the deployed writer
  opencode v1.19.6, and is a pin bump safe without code change? (P2-AGG-013)
scope: |
  Read-only source-level re-validation of every upstream surface the two
  couplings read or write (table, columns, indexes, SQL, DB path, pragmas,
  migrations, upstream write path), plus SSE/JSON read-surface deltas
  v1.18.14 -> v1.19.6. No repo or upstream code was executed; the live
  OpenCode database was not read.
confidence: |
  HIGH for the DB-surface verdicts (exact blob SHAs and file bytes at tag); MEDIUM
  for the read-surface (declared contracts exact; runtime not exercised). Live DB unread.
date: 2026-12-03
time_sensitive: TRUE — upstream tags and the deployed writer version move; re-derive section 7 before reuse.
source_policy: |
  Repo canon first (docs/architecture/opencode-sqlite-unarchive.md,
  researches/sources/opencode-sqlite-unarchive-spec.md, Go consumer code),
  then upstream primary source at exact tags: raw file bytes plus GitHub REST
  (git/commits, contents, git/trees, compare) on github.com/anomalyco/opencode.
artifact_type: sources
---

# OpenCode pin re-validation: v1.18.14 / v1.18.31 → v1.19.6 (P2-AGG-013)

## 1. Mission
Source-level re-validation of vh-solara's two OpenCode version pins against the
deployed writer `v1.19.6`: are **unarchive** or the **session-list index**
broken or at risk, and is a pin bump safe without code change? Backlog item
`P2-AGG-013`, `docs/planning/backlog.md:86`.

## 2. Method and evidence tiers
- **T1 (fact)**: file bytes read at a tag, or identical git blob/tree SHAs from the GitHub contents/trees API. **T2 (fact, reader-mediated)**: values a document reader extracted from GitHub API JSON or large files.
- **Inference**: "unchanged" also rests on `commits?path=…&sha=v1.19.6&since=<v1.18.14 commit date>` returning `[]` with a positive control; this assumes commit-date monotonicity on the main line.
- Web reads carry no line numbers (rule): upstream claims cite tag + path + symbol. Links are `https://github.com/anomalyco/opencode/blob/<tag>/<path>`.
- Blocked routes, not worked around: local mirror `refs/opencode` (exec-ro denied `git -C` with a relative path; `git tag -l` denied by shell-guard rule `git-mutation-bypass`), so v1.18.14 was read over the web as well; `opencode --version` (binary not in the exec-ro read-only set); the durable write to `researches/sources/` (session edit rules allow only `tmp/**`), so this packet is staged in `tmp/agent-runs/pin-revalidation/`.

## 3. Tag identities and ancestry (Q4)
| Tag | Commit | Committer date |
|---|---|---|
| v1.18.14 | `65cf14df16c191f3e9684f0d9a8bae69103ced6d` | 2026-08-05T20:58:38Z |
| v1.18.31 | `014614d35b397775e5d397a490fc72368c894ec2` | 2026-09-14T17:47:16Z |
| v1.19.6 | `f4e363c8295fa90a03dddc451882fffe8fbce357` | 2026-11-17T07:21:15Z |

- **v1.18.31 is NOT an ancestor of v1.19.6** (fact). `compare/v1.19.6...v1.18.31` → `status: diverged`, `ahead_by: 1`, `behind_by: 198`, merge base `a97622c8…` = v1.18.31's own parent (2026-09-14T17:24:08Z). The one commit v1.18.31 holds that v1.19.6 lacks is its own release commit: `bun.lock` plus `"1.18.30" → "1.18.31"` in 28 `package.json` files under `packages/` and in `sdks/vscode/package.json`; no source file. v1.18.31's source therefore equals the merge-base source, and the merge base is an ancestor of v1.19.6.
- **Session-index surfaces, v1.18.31 → v1.19.6: unchanged** (fact). Last changes all pre-date the merge base: `session/sql.ts` none since v1.18.14; `database/schema.gen.ts` and `database/database.ts` byte-identical to v1.18.14; `session/projector.ts` 2026-08-14 (`d8bf7922`, #42444); `session/session.ts` 2026-08-18 (`9b0dd36c`, #43248). The only later commit under `packages/core/src/session` is `e9f8a210` (#52370, 2026-09-30): two LLM request-header lines in `session/runner/llm.ts` and tests.

## 4. Q1 — Dependency inventory
| # | Surface the coupling depends on | vh-solara consumer | Upstream source at pin (v1.18.14) |
|---|---|---|---|
| A1 | DB file path = `Database.path()` (`OPENCODE_DB`, channel, `OPENCODE_DISABLE_CHANNEL_DB`, data dir) | `ResolveDBPath` `pkg/opencode/db.go:169-189`; `dbPathViaCLI` `:195-211`; `fallbackDBPath` `:217-247`; `opencodeDataDir` `:252-265`; `sanitizeChannel` `:269-284` | `packages/core/src/database/database.ts` `path()`; `packages/opencode/src/cli/cmd/db.ts` `PathCommand`; `packages/core/src/global.ts`, `flag/`, `installation/version.ts` |
| A2 | Open pragmas (WAL, `busy_timeout=5000`, `synchronous=NORMAL`) | `openDB` `db.go:340-348` | `database.ts` pragma block |
| A3 | Table `session` exists | `assertSessionSchema` `db.go:359-402` | `packages/core/src/session/sql.ts` `SessionTable`; `packages/core/src/database/schema.gen.ts`; `database/migration/20260127222353_familiar_lady_ursula.ts` |
| A4 | Column `session.time_archived`: declared type contains `INTEGER`, `notnull = 0` | consts `db.go:61-65`; checks `:379`, `:384` | `sql.ts` `time_archived: integer()`; `schema.gen.ts` |
| A5 | No NOT NULL / CHECK / index / trigger the UPDATE would violate | checklist `docs/architecture/opencode-sqlite-unarchive.md:171-176` | `sql.ts` `SessionTable`; `schema.gen.ts` |
| A6 | `session.id` is the row key (`WHERE id = ?`, exactly one row) | `db.go:314`, `:327-330` | `sql.ts` `id text primaryKey` |
| A7 | Statement `UPDATE session SET time_archived = NULL WHERE id = ?` | `db.go:314` | validated through A3–A6 |
| A8 | Upstream read/write path for the same row (clobber window) | checklist `opencode-sqlite-unarchive.md:177-178` | `packages/opencode/src/session/session.ts` (`get`, `list`, `patch`, `setArchived`); `packages/core/src/session/projector.ts` (`Updated`, `sessionRow`) |
| A9 | Migrations applied on open, tracked in `migration` | not read by vh-solara (`researches/sources/opencode-sqlite-unarchive-spec.md:596-614`) | `packages/core/src/database/migration.ts`, `migration.gen.ts`, `migration/` |
| B1 | Columns `session.project_id`, `session.time_updated` exist | `assertSessionIndexColumns` `pkg/opencode/session_index.go:255-280`; `sessionListIndexCols` `:83` | `sql.ts` `SessionTable`; `schema.gen.ts` |
| B2 | No upstream index whose leading key columns are exactly `(project_id, time_updated)` | `PRAGMA index_list(session)` `:284`; `PRAGMA index_xinfo` `:319` | `schema.gen.ts` session indexes |
| B3 | Upstream list query shape `WHERE project_id = ? … ORDER BY time_updated DESC LIMIT ?` | doc comment `:7-24`; coupling doc `:220-236`, `:267-270` | `session.ts` `listByProject` |
| B4 | DDL writes: `DROP INDEX IF EXISTS` (owned and retired names); `CREATE INDEX IF NOT EXISTS "vhsolara_session_project_updated_idx" ON session (project_id, time_updated)` | `:166`, `:190`, `:204`, `:214-221` | validated through B1 |

**What `assertSessionSchema` compares, exactly**: rows of `PRAGMA table_info(session)` whose name is `time_archived` — upper-cased declared type contains `INTEGER` (`db.go:379`) and `notnull == 0` (`:384`); a missing column or missing table raises `*SchemaError` (`:393-400`). It does **not** compare `cid`, `dflt`, `pk`, any other column, indexes, triggers, views, other tables, the DB path, or the running OpenCode version.

## 5. Q2 — Drift per surface, pin → v1.19.6
| # | Pinned | Verdict | Evidence at v1.19.6 |
|---|---|---|---|
| A1 | v1.18.14 | unchanged (fact) | [`database.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/database/database.ts) blob `d61adf04…` identical at both tags; `cli/cmd/db.ts` `path` prints `Database.path()`; `global.ts`, `flag/`, `installation/version.ts` no commits since 2026-06-30 (inference) |
| A2 | v1.18.14 | unchanged (fact) | same blob as A1; pragma block: WAL, `synchronous=NORMAL`, `busy_timeout=5000`, `foreign_keys=ON`, `wal_checkpoint(PASSIVE)` |
| A3 | v1.18.14 | unchanged (fact) | `schema.gen.ts` blob `ed60fde6…` identical; `sql.ts` no commit since v1.18.14; initial migration blob identical |
| A4 | v1.18.14 | unchanged (fact) | `time_archived: integer()` — nullable, no default, no CHECK |
| A5 | v1.18.14 | unchanged (fact) | `schema.gen.ts`: no `CREATE TRIGGER`, no `CREATE VIEW`; three `session` indexes, none on `time_archived` |
| A6 | v1.18.14 | unchanged (fact) | `id text PRIMARY KEY` |
| A8 | v1.18.14 | changed-but-compatible (T2) | `session.ts` #43248 (2026-08-18, "ignore malformed model costs"; patch not read); `projector.ts` #42444 (2026-08-14) removed an import and two `SessionContextEpoch.reset` lines only. `get` is a direct select; `patch` publishes the complete Info; the `Updated` projector still writes the full row — the clobber window is mechanically the same as validated |
| A9 | v1.18.14 | changed-but-compatible (fact) | same 37 migration ids; one file differs, `20260410174513_workspace-name.ts` (`b72b5000`, 2026-08-25), which rebuilds only the `workspace` table; `migration.ts` adds handling for legacy `__drizzle_migrations` journals lacking a `name` column. Neither touches `session` |
| B1 | v1.18.31 | unchanged (fact) | as A3 |
| B2 | v1.18.31 | unchanged (fact) | `session_project_idx (project_id)`, `session_workspace_idx (workspace_id)`, `session_parent_idx (parent_id)`; none led by `(project_id, time_updated)` |
| B3 | v1.18.31 | unchanged (T2) | `listByProject`: `eq(project_id)`, optional `workspace_id`, path, roots, start and search filters, `orderBy(desc(time_updated))`, `limit ?? 100`; `listGlobal` adds `isNull(time_archived)` unless archived |

A7 (the UPDATE statement) and B4 (the owned-index DDL) inherit A3–A6 and B1 and stay valid. `session` DDL at v1.19.6 ([`schema.gen.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/database/schema.gen.ts)): ``CREATE TABLE `session` (`id` text PRIMARY KEY, `project_id` text NOT NULL, `workspace_id` text, `parent_id` text, `slug` text NOT NULL, `directory` text NOT NULL, `path` text, `title` text NOT NULL, `version` text NOT NULL, `share_url` text, `summary_additions` integer, `summary_deletions` integer, `summary_files` integer, `summary_diffs` text, `metadata` text, `cost` real DEFAULT 0 NOT NULL, `tokens_input` integer DEFAULT 0 NOT NULL, …, `revert` text, `permission` text, `agent` text, `model` text, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `time_compacting` integer, `time_archived` integer, CONSTRAINT `fk_session_project_id_project_id_fk` FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON DELETE CASCADE)`` (remaining token columns elided; the file is byte-identical at v1.18.14).

## 6. Q3 — Read-surface deltas, v1.18.14 → v1.19.6
| Surface vh-solara consumes | Verdict | Evidence |
|---|---|---|
| Declared message info fields, part types, session info, event names | unchanged (fact) | `packages/schema/src` has no commit since 2026-06-27 at v1.19.6 (control: latest `93159bcc`, 2026-06-27); [`packages/core/src/v1/session.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/v1/session.ts) re-exports them from `@opencode-ai/schema/session-v1` |
| SSE `GET /event` (consumer `pkg/opencode/client.go:696-721`) | unchanged (fact) | [`groups/event.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/groups/event.ts) blob `6de22144…` and [`handlers/event.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/handlers/event.ts) blob `4f24fbb4…` identical at both tags. Frames: `event: message`, `data = JSON.stringify({id, type, properties})`; opens with `server.connected`, `server.heartbeat` every 10 s, ends on `server.instance.disposed` |
| Session HTTP routes, `public.ts` OpenAPI (consumer: the `/oc/session…` calls in `web/src`) | unchanged (fact) | `groups/session.ts` `959a303d…`, `handlers/session.ts` `66258502…`, `public.ts` `2a7266c5…` identical |
| Authorization middleware (on every route) | changed-but-compatible (fact) | [`middleware/authorization.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/middleware/authorization.ts): only the PTY-connect ticket exemption changed (now `route.route.path === PTY_CONNECT_PATH` with the ticket query present); `authorizationLayer` is line-for-line equal and passes through when the server has no auth configured. vh-solara's client sends no credentials (`client.go:85`) |
| `GET /provider` (consumer `web/src/models.ts:369-400`) | changed-but-compatible (fact) | [`handlers/provider.ts`](https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/server/routes/instance/httpapi/handlers/provider.ts) `list`: `connected` widened from `Object.keys(connected)` to every provider that is connected or holds stored credentials; same `string[]` type, can only add ids, and the consumer falls back to `all`. `all` and `default` unchanged in the handler; helper `packages/core/src/provider.ts` unchanged (latest `516cfe4e`, 2026-06-24) |
| `prompt.ts` run-loop exit condition; `processor.ts` step-finish | changed, behaviour and log only, not shape (T2) | exit v1.18.14: `!["tool-calls"].includes(finish) && !hasToolCalls && lastUser.id < lastAssistant.id`; exit v1.19.6: `!["tool-calls", "unknown"].includes(finish) && !hasToolCalls && lastAssistant.parentID === lastUser.id` (`57fa34f2`, #43892, 2026-08-21); step-finish adds `Effect.logWarning("thinking blocks dropped by provider", …)` (`3f39a329`, #46653, 2026-09-01) |
| `message-v2.ts` | changed after merge base (T2) | `ec80b0cc`, #62270, 2026-11-08: `boundImages()` caps image bytes re-sent from history inside `convertToModelMessages` — request shaping; no stored-part or SSE effect seen (inference) |
| Route files changed and NOT diffed | not checked | `httpapi/server.ts`, `middleware/error.ts`, `groups/global.ts`, `handlers/global.ts`, `groups/pty.ts`, `handlers/pty.ts`, `server/shared/`. A literal scan of `pkg/**/*.go` and `web/src/**/*.{ts,tsx}` found no consumer of `/global/*` or `/pty` |

## 7. Q5 — Deployed version
Re-derived 2026-12-03 (fact, sanctioned read-only log read): `version=1.19.6` appears 856 times in the last 200,000 lines of the host opencode log (6,065,710 lines total, about 3.3% sampled); the most recent occurrence is `1.19.6`. The only other match (2 lines) is a permission-evaluation entry quoting an earlier grep pattern. `opencode --version` was denied, so "the binary is exactly the v1.19.6 tag build" is not established — only that it reports `1.19.6`.

## 8. Decision inputs (Q6)
**a. Would both couplings pass on a v1.19.6-created DB?** Expected yes, for both (inference from the T1 DDL facts): `time_archived integer` nullable satisfies `assertSessionSchema`; `project_id` and `time_updated` exist and no upstream index pre-empts ours. **A pin bump to v1.19.6 is safe with no code-logic change.** The bump itself touches: the constant `pkg/opencode/db.go:50` and its comment literals (`db.go:26,28,57,58,75,213,351`; `pkg/opencode/db_test.go:29`; `pkg/opencode/session_index.go:17`; `pkg/fixtures/opencode_run_grouping_test.go:5`) and `docs/architecture/opencode-sqlite-unarchive.md:3,37,86,182,216`. Tests: no test asserts the tag literal (`db_test.go:220-221` only checks that the error names the constant); `mimickedSchema` (`db_test.go:29`) is a hand-written minimal table, not the captured v1.19.6 DDL — replacing it with that DDL is optional hardening, not a requirement. Re-run `go test ./pkg/opencode/` (checklist step 4). The index pin is a comment only; there is no constant to bump.

**b. What fails for a user on v1.19.6 today?** No source-level drift exists on either coupling, so nothing is expected to fail. If the live DB nevertheless differed from the tag: `POST /vh/unarchive` returns HTTP 502 with `opencode DB schema mismatch (validatedAgainst=opencode v1.18.14) …` (`pkg/web/archive.go:158-161`, `:180`; `db.go:86`). A wrong DB file surfaces as `expected exactly 1 row affected, got 0 (unknown session id or wrong DB file)`, also 502. A session-list index failure is non-fatal: one log line, retried on next attach (`pkg/web/session_index.go:33-43`).

**c. Not settleable by source reading:**
1. The live DB's actual DDL: `PRAGMA table_info(session)` for `time_archived`, and `PRAGMA index_list(session)` to see whether `vhsolara_session_project_updated_idx` already converged on a v1.19.6-written file. Reading it is an out-of-repo access; not attempted.
2. One end-to-end unarchive against a v1.19.6 database. The docker gold lane (`tests/e2e-docker/run.sh`) has real-DB `sqlite3` assertions, but which OpenCode version it installs was not located.
3. Whether the deployed binary is the exact tag build (see section 7).
4. Live SSE behaviour against the aggregator (the handler is byte-identical, but `prompt.ts` now continues the loop on `finish: "unknown"`), and the undiffed route files listed in section 6 plus `packages/server`, the tool registry, permission and question events, TUI and desktop.

**Release relevance (recommendation, my synthesis):** the bump does not have to precede a release. The constant is only rendered into the `SchemaError` text (`db.go:86-89`); nothing compares it with the running OpenCode version, so release behaviour is the same before and after the bump.

## 9. Q7 — `P2-AGG-013` row wording (`docs/planning/backlog.md:86`)
| Today | Problem | Corrected wording (facts only) |
|---|---|---|
| "runtime self-check `assertSessionSchema` compares the live DB and refuses writes loudly" | overstated: it compares one column | "runtime self-check `assertSessionSchema` compares the live `session.time_archived` column only (declared type contains `INTEGER`, nullable; `pkg/opencode/db.go:359-402`) and refuses the unarchive write loudly (`*SchemaError`) when it is missing, retyped, or NOT NULL" |
| "second coupling … is separately validated at `v1.18.31`" | true but incomplete | append: "(a release-only side branch, not an ancestor of `v1.19.6`; its source equals the `v1.19.6` merge base)" |
| "Researcher-reported 2026-12-03 (not re-derived): deployed OpenCode writer is `v1.19.6` (702 session-create log lines), with read-surface deltas …" | now re-derived and verified at tag | "Re-derived 2026-12-03: deployed OpenCode writer is `v1.19.6` (856 `version=1.19.6` occurrences in the last 200k log lines; no other release version in that sample). Read-surface deltas verified at tag: the prompt `runLoop` exit condition and a log-only "thinking blocks dropped" warning on step-finish; declared message, part and session schemas, the `/event` SSE handler and the session HTTP routes are byte-identical; `GET /provider` `connected` now also lists providers with stored credentials (same type)" |
| "Risk: any unvalidated `v1.19.6` schema/path change causes loud unarchive refusal, and read-surface changes may affect session/message handling." | wrong: the self-check covers only `session.time_archived`; no such change exists at v1.19.6; index failures are non-fatal; schema or path drift outside that column does not raise `*SchemaError` | "Risk: none found at source level — `session.time_archived` DDL, `session` indexes, DB path resolution, open pragmas, migrations touching `session`, and the upstream session read/write path are unchanged or compatibly changed between the pins and `v1.19.6` (researches/sources/opencode-v1-19-6-pin-revalidation-packet.md). `assertSessionSchema` detects only a missing, retyped, or NOT NULL `session.time_archived`; other schema or DB-path drift surfaces as a 0-row UPDATE or a file error. Session-list index failures are non-fatal. Not verified: the live DB's actual DDL." |
| "Recommended next action: Run a bounded read-only re-validation … then request an operator decision before any pin bump (do not bump opencodeValidatedTag without validation)." | the re-validation is done | "Re-validation done 2026-12-03 (packet above). Recommended next action: operator decision on the pin bump — a constant-plus-docs edit with no code-logic change (`pkg/opencode/db.go:50` and comment literals; `docs/architecture/opencode-sqlite-unarchive.md:3,37,86,182,216`; `pkg/opencode/session_index.go:17`), not required before a release. Optional first: read `PRAGMA table_info(session)` on the live DB." |
| "Evidence tiers: … deployed v1.19.6 version and v1.18.14→v1.19.6 deltas researcher-reported 2026-12-03 (not re-derived)." | stale | "Evidence tiers: pin + runtime self-check + checklists verified 2026-12-03; deployed v1.19.6 re-derived 2026-12-03 from the host opencode log; v1.18.14→v1.19.6 deltas verified at tag 2026-12-03; live-DB DDL and docker gold on v1.19.6 not verified." |

## 10. Findings
- **(finding)**: source=section 5, confidence=high, type=fact — every DB surface the unarchive coupling depends on is unchanged or compatibly changed between v1.18.14 and v1.19.6; `session.time_archived` is still a nullable `integer` with no default, CHECK, index, or trigger.
- **(finding)**: source=section 3, confidence=high, type=fact — v1.18.31 is not an ancestor of v1.19.6; the session-index surfaces did not change between them.
- **(finding)**: source=section 6, confidence=high, type=fact — declared wire contracts, the `/event` SSE handler and the session HTTP routes are byte-identical at v1.18.14 and v1.19.6; `GET /provider` `connected` and the PTY-connect authorization exemption changed in a compatible way.
- **(finding)**: source=sections 4 and 7, confidence=high, type=fact — `assertSessionSchema` checks only `session.time_archived`; the session-index check is non-fatal and existence-only; the deployed writer reports 1.19.6.
- **(inference)**: source=sections 5 and 8a, confidence=medium, type=inference — both couplings would pass on a v1.19.6-created DB; not exercised against a live database.
- **(recommendation)**: source=my synthesis, confidence=medium, type=inference — bump the pin in a small constant-plus-docs slice; it need not precede a release.

## 11. Contradictions
- **Backlog row `:86` risk sentence vs code**: resolved in section 9; the row overstates what the self-check detects and posits drift that does not exist at v1.19.6.
- **Coupling doc `:260` says the index check refuses "if any of the three columns disappeared"**; the code checks two (`project_id`, `time_updated`; `session_index.go:83`). Stale wording from the retired three-column index. Not edited here.
- **Upstream owner**: repo canon cites `sst/opencode`; the tags were resolved on `github.com/anomalyco/opencode`. Whether the old owner still redirects was not checked.
- **Settled background vs code**: the background lists two "validated-against" versions; only `db.go:50` is a runtime constant, and it is message text only. The v1.18.31 text is a comment (`session_index.go:17`). Both locators verified.
- **Earlier count**: "702 session-create log lines" and this packet's 856 measure different things (session-create lines vs every `version=` occurrence) over different windows; they do not conflict.

## 12. Confidence and gaps
| Finding | Confidence | Type | Basis |
|---|---|---|---|
| `session` table, `time_archived`, indexes, DB path and pragmas unchanged | high | fact | identical blob SHAs and file bytes at both tags |
| Migrations compatible | high | fact | all 37 files enumerated; the one differing file read |
| Upstream write path and list query compatible | medium | fact (T2) | reader-extracted code; #43248 patch not read |
| SSE handler and session routes unchanged; provider and authorization changes compatible | high | fact | identical blob SHAs; both versions of the provider and authorization files read |
| v1.18.31 not an ancestor | high | fact | compare API |
| Both couplings pass on a live v1.19.6 DB | medium | inference | not exercised |

Gaps / not verified: live DB DDL and indexes; end-to-end unarchive on v1.19.6; the docker gold lane's OpenCode version; the undiffed route files; `packages/server`; tool registry; permission and question events; `id/id.ts` and `packages/core/src/event.ts` (commit queries empty, existence not separately confirmed); the local mirror's tag inventory (route denied).

## 13. Promotion targets (not updated by this packet)
- `docs/planning/backlog.md:86` — `P2-AGG-013` row, per section 9.
- `docs/architecture/opencode-sqlite-unarchive.md:3,37,86,182,216` — pin text on a bump; `:260` — "three columns" → two.
- `pkg/opencode/db.go:50` and the comment literals listed in section 8a — on an approved bump only.
- `researches/sources/opencode-toks-source-packet.md` — re-validate if the pin moves past v1.18.14 (P2-DOCS-003): the `prompt.ts` loop-exit change affects turn boundaries.
- This packet itself: `researches/sources/opencode-v1-19-6-pin-revalidation-packet.md` (intended durable path; the write was denied, see section 2).

## 14. Status
This packet is an evidence base, not active repo policy. Recommended next step: a write-capable agent promotes this file to the path in section 13; `docs-steward` applies the section 9 wording and the `:260` fix; the operator decides on the pin bump; if live confirmation is wanted first, a `build` slice runs the docker gold lane pinned to v1.19.6 and one `PRAGMA table_info(session)` read.
