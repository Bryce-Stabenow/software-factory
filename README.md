<img src="apps/desktop/public/kulumin-icon.svg" width="80" height="80" alt="Kulumin amber ship" />

# Kulumin

A local, single-user software factory with deliberate human approval gates, built from [the product specification](software-factory-spec.md).

The app now supports **real Codex scope assessment → architectural design → exact design approval → implementation in an isolated Git worktree → a local commit → configured validation → independent review → final human acceptance**. Progress, decisions, worktrees, checks, and recoverable failures persist in SQLite. A fake planner remains available for simulation and cannot authorize real execution.

Passing checks starts a fresh read-only reviewer. Test failures or actionable findings trigger up to three repairs, each followed by fresh checks and review. A passing independent review produces `FINAL_REVIEW`; only your decision can mark the exact reviewed commit `ACCEPTED`. After acceptance, use the delivery controls in the task overview to merge into the project’s default branch, push the accepted task branch to a configured remote, or push the default branch after merging. Merge requires a clean registered checkout on the default branch and checks for conflicts before changing files. Push uses your existing Git credentials and never force-pushes. Delivery actions and commit IDs are recorded in Activity. Nothing is automatically merged, pushed, or deployed.

## Native app for daily use

The Apple Silicon macOS app bundles its Node runtime and SQLite addon. It runs without this source checkout, npm, or a separate Node installation. Git and Codex CLI (with your own sign-in) are still required for real tasks; checks need their own locally available dependencies.

To rebuild and install the current checkout as a local update, run:

```sh
make rebuild
```

This installs locked npm dependencies, fetches the locked native dependencies for your machine, builds and verifies the release package, and runs the relocated-package smoke test. It refuses to interrupt active or queued factory work. Once checks pass, it quits Kulumin, holds the data-directory lock, backs up the previous app and a consistent SQLite snapshot plus artifacts, replaces `/Applications/Kulumin.app`, and launches the update. The new app uses the same data directory and applies normal schema migrations on startup. Projects, requests, tasks, approvals, and local settings are retained. Unfinished work keeps its logs and worktrees; cancelled, rejected, and merged task files are cleaned at startup.

Temporary update backups are created under `~/Library/Application Support/Kulumin/updates/<timestamp>/` (`Kulumin.app` and `data/`). Successful updates delete all app-update backups. Installation failures restore the previous app before launch. A launch failure keeps the new app and backup available without automatically downgrading a potentially migrated database. The command does not pull Git changes or move development data into the release database.

Requires macOS, Node 22.12+, npm, Rust/Cargo, Xcode command-line tools, and network access for missing dependencies. It builds for the current machine; other operating systems are not supported by the packaging pipeline yet. To install in your personal Applications folder, use `KULUMIN_APPLICATIONS_DIR="$HOME/Applications" make rebuild`. If you already launch Kulumin with a custom `FACTORY_DATA_DIR` or `FACTORY_WORKSPACE_ROOT`, run the command with those same overrides; they are passed to the updated app. Otherwise the existing release data location below is used.

To build and verify a package without installing it:

```sh
npm run package:desktop
npm run test:package
```

Open `apps/desktop/src-tauri/target/release/bundle/macos/Kulumin.app`, or extract `release/Kulumin-0.1.0-macos-arm64.zip` and move the app to Applications. The ZIP has a SHA-256 sidecar and `release/release.json` with signing status. Runtime resources carry a separate verified manifest and licenses.

This machine has no Developer ID signing identity. The generated app is **locally ad-hoc signed and verified, not notarized**. Cross-machine distribution needs Developer ID signing and notarization. `APPLE_SIGNING_IDENTITY` selects an installed identity for local signing; the build never submits notarization automatically. Other CPU architectures/platforms are not claimed.

Release data lives at `~/Library/Application Support/local.kulumin.factory/`. Moving/replacing the app leaves that data intact. Release launches start empty, without demo repositories or enabled execution. Browser and development desktop databases are separate and are not silently moved. Use the backup workflow below if you want to move existing development data.

The native window uses private stdio IPC. Closing the window or quitting stops its service. Settings provides **Restart service** for a broken connection; interrupted work still needs explicit recovery. Finder launches search common local tool locations, including Homebrew and nvm, without running a login shell.

## Run from source

Requires Node **22.12+**, npm, and Git. Real workers require the locally installed Codex CLI and its existing sign-in (`codex login`). Native desktop development additionally needs Rust and the macOS Xcode command-line tools.

```sh
npm install
npm run dev
```

Open **http://127.0.0.1:1420**. The first launch creates a disposable sample repository, three requests, and two sample tasks. One task has a simulated proposal. Browser data lives in `.factory/browser/` and survives restarts.

```sh
npm run desktop
```

The desktop compiles and launches its Node companion over private stdio, with separate data in `.factory/desktop/`. Closing it drains workers and stops the companion; there is no background-running mode. This development shell needs the checkout and Node on PATH. Use the release package above for self-contained local use.

## Workspace interface

The desktop uses **Nuxt UI 4**, with a Linear-inspired neutral-gray layout, amber accents, and a persistent light appearance under **Settings → Appearance**. Requests open in an editor; issues open in a focused dialog with **Overview**, **Scope**, **Design**, **Changes & checks**, **Diff**, **Review**, and **Activity** tabs. Existing tasks retain their **Plan** tab. The properties rail keeps status and both human checkpoints visible.

Search lists by title or issue ID, filter by project/priority/provider, and switch Issues between list and board views. The Overview cards open matching issue filters. Request actions live in each row’s contextual menu.

- **Cmd/Ctrl-K** searches workspace actions, issues, and requests.
- **C** or **Cmd/Ctrl-N** opens a new request.
- **J / K** moves through the current list or board; **Enter** opens the focused item.
- **Esc** closes dialogs; **?** opens shortcut help.

Icons are bundled locally; the interface loads no remote fonts or icon services. Theme and reduced-motion preferences are respected without changing native CSP or approval requirements.

![Neutral and amber workspace with the ship logo](docs/screenshots/ui-final-brand.jpg)

The amber ship uses three closely spaced swept sails and a low hull in three shades of amber. It is defined in `apps/desktop/public/kulumin-mark.svg`. Run `npm run icons` after editing it to regenerate the favicon/app SVG, PNG sizes, and macOS ICNS. Generated native icons are checked in; desktop packaging also regenerates them automatically to keep every surface in sync. See [the branding guide](docs/branding.md).

## Requests and revisions

**Requests** offers **Edit request** and **Archive request** in the row menu, plus an active/archived/all filter. **Save for later** keeps a request in the backlog without starting work. **Start task** saves it and immediately queues planning with the selected provider/model. Saved requests also offer **Start task with Codex** in the row menu; no separate task-creation step is required. If starting fails, the saved request stays available for retry. Archived requests can be restored; archiving never cancels or hides their tasks from Issues or Overview. All updates use optimistic version checks and create immutable history.

Existing tasks continue to use the request version captured when they were created, including the original project and acceptance criteria. Editing the request does not alter an approved plan or implementation. **Create revised request** copies the latest request into a new identity so updated scope can receive its own task and approval.

## Diagnostics, backup, and recovery

Under **Settings → Operations & recovery**, inspect integrity, free storage, active/interrupted workers, heartbeat notices, and runtime/schema versions. **Export support report** saves a report under the data folder's `exports/`, excluding private paths, text, source, diffs, logs, account details, and credentials. **Open data folder** reveals the local files.

**Create database backup** saves a consistent online SQLite snapshot and shows its hash. Unlike a support report, a database backup contains private request text, captured diffs, and logs. It does not copy repositories or worktrees. Preserve those directories separately if moving machines.

Restore is offline and never overwrites existing databases. Quit the destination app, choose a new data directory, then run:

```sh
npm run restore -- --backup /absolute/path/backup.db --data-dir /absolute/path/new-data-directory
```

Without the source checkout, use the bundled runtime and restore tool:

```sh
kulumin_resources="/Applications/Kulumin.app/Contents/Resources/companion"
"$kulumin_resources/runtime/node" "$kulumin_resources/dist/scripts/restore-backup.js" --backup /absolute/path/backup.db --data-dir /absolute/path/new-data-directory
open -n /Applications/Kulumin.app --env FACTORY_DATA_DIR=/absolute/path/new-data-directory
```

Restore checks database integrity/schema and retains the original worktree paths. Keep the original service closed while using a restored copy. If the backup contains task worktrees, also pass `--env FACTORY_WORKSPACE_ROOT=/absolute/path/original-managed-worktree-root` when launching: a new data directory otherwise selects a new workspace namespace. The original managed root is the task worktree path with its final project-ID/task-ID directories removed. Missing or mismatched worktrees are blocked for inspection, never recreated or reset. Starting the app reconciles unfinished work as interrupted; it never dispatches recovered jobs automatically. To inspect a renderer startup failure locally, opt into `FACTORY_NATIVE_DEBUG=1` when launching the app and capture stderr. Those raw diagnostics are separate from the shareable support report.

## Use implementation and validation

1. Register a repository in **Projects**. Its default branch must have an initial commit. Dirty files in the main checkout remain untouched and are not copied into a task’s worktree.
2. Connecting a repository opens **Finish project setup**. Existing projects have a **Project settings** button. Save it for planning only, set it up later, or explicitly trust the repository and enable implementation.
3. Configure **Worktree initialization** and **Verification** with named commands and timeouts. Settings reads and writes `.kulumin.yml` at the repository root. Commit this file on the default branch before starting a new task worktree. Use commands your repository actually supports.

   | Check | Example command | Purpose |
   |---|---|---|
   | Tests | `npm test` | Verify expected behavior |
   | Lint | `npm run lint` | Find style problems and common mistakes |
   | Build | `npm run build` | Check compilation/build output |

   Every configured check is required. Each runs after implementation and repairs in the isolated task worktree, and must succeed for the exact commit before independent review. Set the timeout long enough for your suite (for example, 180 seconds for a two-minute test run). Add separate checks instead of shell chains such as `npm test && npm run build`; quoted arguments are supported. The helper examples are suggestions, not automatic detection of repository scripts. Implementation requires at least one check in the setup form; planning requires none.
4. Create a request and choose **Save for later** or **Start task**. Start task immediately queues read-only planning; Codex uses your local CLI sign-in and the selected model/catalog default. Planning clarifies the problem and independently scores complexity and risk from 0 (low) to 2 (high). Answer questions or use Revise scope or scores to provide planner feedback. A ready scope automatically starts a fresh read-only design session, using its separate design model. Complexity 0 gets a concise plan, 1 a detailed plan, and 2 exactly two complete alternatives with trade-offs. Risk adjusts validation guidance; configured project checks remain required at every risk. If design returns to planning twice without your input, provide direction from the Scope tab to continue. Simulation remains explicitly labeled and cannot authorize execution.
5. In Design review, approve the exact design revision. High-complexity work requires explicitly selecting one of the two alternatives before Approve selected design becomes available. Request design changes reruns design against the same scope; Revise scope or scores returns to planning. Approval materializes only the selected design as the execution plan, bound to the exact scope and design digests. Existing tasks retain their original plan approval workflow. If project execution is enabled, a worker starts automatically; otherwise the task remains queued until you explicitly start it. Existing queued tasks are not dispatched just because settings change. Simulated plans never start a real implementation.
6. The implementation agent builds and verifies in the same session using the configured-command tool. It reads captured failures, edits, and reruns checks before handing off. The service commits each checked version and retains its logs; a passing final version proceeds directly to independent read-only code review without repeating the suite. Edits after verification require fresh checks. Watch the task’s worktree, base/current commit, diff, progress, and verification logs. Older tasks already at `CODE_REVIEW` offer **Revalidate & review**.
7. Inspect **Final human review**: implementation/repair summaries, limitations, diff, required checks and captured logs, independent findings and history, base/current SHA, and evidence digest. Choose **Accept reviewed commit**, **Request changes**, or **Reject**. Changes/rejection require feedback. Requests for changes stay within the approved plan and use the same three-repair budget; new scope needs a new request and approval.

Failed or blocked implementation tasks also offer **Review failures & override**. The review identifies code/test defects, environment/setup problems, timeouts, provider failures, permission/configuration problems, stale evidence, review blockers, interruptions, and exhausted repairs, with recovery guidance. Findings separate severity from cause and mark whether a problem was introduced, pre-existing, or uncertain. Environment, evidence, scope, pre-existing, and explicitly uncertain findings do not automatically spend code-repair attempts.

To accept work with known failures, open the task’s **Review** tab, choose **Prepare override review**, inspect the captured diff/checks/logs/findings, enter an override reason, acknowledge the failures, and choose **Accept despite failures**. This accepts the exact clean commit even if checks failed, were not run, or independent review is missing or blocked. The failed outcomes stay intact and the human override is recorded separately from normal acceptance. Workers must stop first, the approved plan must still match, and uncommitted edits must be committed before acceptance. Changes to the commit, source, configuration, or captured evidence invalidate acceptance. Existing failed tasks can use this flow without rerunning agents. Acceptance leaves merging and pushing as separate actions.

Initialization runs in order before implementation in each new task worktree. Git does not copy ignored `node_modules` from your main checkout. For npm projects with a lockfile, configure `npm ci --include=dev` in initialization and request network access if downloads are needed. Each user must separately trust the repository, enable execution, and grant initialization network access locally; Git never transfers these permissions. Configured verification stays offline; separately approved dependency operations use the network scope displayed in their approval dialog.

During implementation and repair, builders can edit dependency manifests and call `request_dependency_install` for npm or Cargo. This pauses the builder, opens an app-wide approval dialog, and adds the issue to **Needs attention**. If you close the dialog, **Review package approval** in the toolbar reopens the pending request. The request remains waiting until you decide. Review the exact package-manager command, directory, manifests, reason, download access, and npm install-script permission. Choose **Approve & continue builder** or **Deny & send feedback**. The same agent receives your decision, feedback, exit code, and package-manager output. Npm scripts are disabled unless the request explicitly asks to run them and you approve that request. Cargo preparation resolves or fetches crates without running build scripts. Each approval covers one operation against the captured worktree; edited inputs, cancellation, or restart require a fresh request. Overlapping agent tool calls queue behind the pending decision; they cannot cancel the request or run ahead of it. Approval wait time does not consume the implementation deadline. Results and logs remain in **Activity**; downloaded package caches are scoped to the task and available to later offline verification.

The same tool supports `operation: verify` for checks missing from the configured suite: npm runs a clean `npm ci` against the committed lockfile, with download access and optional lifecycle scripts shown for approval; Cargo runs `cargo check --locked --offline`, including crate build scripts within the task sandbox. The service commits pending source before checking it, captures output and exit status against that SHA, and exposes these supplemental checks and their approvals to the independent reviewer and final review. Failed, interrupted, or stale approved checks block ordinary acceptance. Editing the source requires fresh supplemental checks. Required configured checks remain unchanged.

Manual packaged-app exercises, such as macOS notification permissions and unfocused delivery, are reported as **Manual verification required**. Use the packaged task build with a disposable `FACTORY_DATA_DIR`. Under **Changes & checks → Record manual verification**, enter the check name, result, steps, and actual observations for the inspected clean commit; the initial result is **Not run**. Reports are durable local-human observations, separate from machine-executed checks, and do not accept or restart the task. After the missing checks are complete, use **Revalidate & review** to send the reports and automated evidence to the independent reviewer without rerunning implementation. A failed, not-run, or stale human report blocks ordinary acceptance; repeat the same named check to supersede an earlier report. Reports for earlier approved plans do not authorize a later plan. Repeating unchanged implementation cannot supply interactive OS evidence. The overview shows the running check's name and links to its captured output while verification runs inside the builder session.

Builders that cannot continue return `blocked: true` with their limitations. The pipeline preserves their work and stops for explicit recovery. Repairs also stop if their final source tree is unchanged from the start of that repair, even if verification passed or intermediate commits were made. Existing changes from earlier attempts cannot qualify an empty repair for another review.

```yaml
version: 1
worktree_init:
  network: true
  commands:
    - name: Install dependencies
      run: [npm, ci, --include=dev]
      timeout_seconds: 300
verification:
  commands:
    - name: Tests
      run: [npm, test]
      timeout_seconds: 300
    - name: Build
      run: [npm, run, build]
      timeout_seconds: 300
```

Commands are literal argument arrays, without implicit shell expansion. Invoke custom hooks as scripts, for example `[node, scripts/setup.mjs]`. Hooks may prepare ignored dependencies/artifacts; source or HEAD changes block the task and preserve those changes for inspection. Commands are bounded to 12 per section, with initialization timeouts up to 1,800 seconds and verification up to 300 seconds. The file is strict versioned YAML (no aliases, custom tags, duplicate keys, symlinks, or unknown settings).

Successful initialization is remembered per managed worktree and initialization configuration. Failures, cancellations and service restarts preserve setup logs, block progression and do not consume code-repair attempts. Recovery retries unfinished setup; **Initialize & revalidate** explicitly reruns successful setup before fresh verification and review. Existing tasks/projects without YAML retain their previous local verification configuration until migrated through settings. A file changed outside settings must be reviewed and saved locally before execution; uncommitted configuration cannot authorize a new worktree. Verification and final evidence bind to the committed YAML version.

Missing tools block for setup without consuming code-repair attempts. If a `tsx` CLI script needs a sandbox-blocked IPC socket, use `node --import tsx --test` instead; Kulumin’s own test script uses this entry point. Missing verification commands are disclosed as **NOT RUN** and block code review. Verification nonzero exits and timeouts trigger bounded repairs, while source/HEAD changes or changed configuration require inspection.

Review and final evidence compare the task commit with its shared history on the project’s default branch. After merging the default branch into a task, inherited changes are excluded from the task diff. The original worktree creation base is preserved, and a changed review base invalidates existing evidence.

The implementer uses bounded list/read/write/delete tools confined to the task worktree. Shell, Git, network, plugins, and subagents are unavailable to the model. File edits require the digest from the latest read, and the service checks approval, task status, and run ownership before each operation. The service verifies and commits actual Git changes with hooks/signing disabled. Repositories with executable Git filters are currently blocked. Binary, symlink, protected metadata, and oversized file edits are unsupported.

All model stages can use literal repository search and bounded line reads. Search returns redacted snippets with file names and line numbers, capped at 100 matches and an 8 MiB scan budget. Builders can apply small exact-text patches against the latest read digest; each replacement must match once, and an invalid edit rejects the entire patch. Patches preserve unchanged source, including content hidden by redaction. Whole-file tools remain available for new files and larger changes.

Model prompts include only the newest relevant failed checks for the current commit, approved plan, arguments, and verification configuration. Stale results and passing logs are omitted; a successful suite is represented by `All checks passed: Tests, Typecheck, Build` (using the configured check names). Full logs remain in Changes & checks and final evidence. Long failure logs are excerpted in prompts.

The issue's **Activity → Token usage by stage** shows provider-reported input, cached input, output, reasoning, and total tokens, with per-attempt details. Failed and blocked model attempts retain their reported usage. Counts persist across restarts; repeated cumulative notifications are not added twice. Older runs and providers without telemetry show unavailable usage, and incomplete stage totals are marked partial. These token counts are separate from the shared subscription allowance. Initialization and validation run commands without model inference. No model calls are needed to collect or view usage.

Project code is sent to OpenAI through the signed-in Codex account. Snapshot/path exclusions and recognized credential redaction reduce exposure but do not guarantee arbitrary source is secret-free. Only use repositories suitable for that provider. Validation executes trusted project code under a no-network workspace sandbox and a restricted environment; worktrees are not disposable VMs.

## Cancellation and recovery

**Cancel task** and **Stop all workers** signal workers and terminate owned process groups as needed. Cancellation is final: after workers stop, task worktrees, partial edits, logs, planning/review snapshots, and dependency caches are deleted. Rejected and merged tasks receive the same cleanup, including existing finished tasks at startup. Task/approval history and Git branch/commit metadata remain; captured logs and final evidence bundles containing log copies are removed. Failed and blocked tasks retain their files for explicit recovery. Failed or blocked work can be recovered only after its worker stops. Resuming implementation includes the preserved worktree state, prior implementation summaries, check logs, reviewer findings, and human feedback so the agent continues from existing work.

On restart, unfinished runs, initialization and checks become interrupted, never successful. Missing or changed worktree metadata is surfaced without resetting branches or recreating missing worktrees. A prior live process PID blocks recovery until inspected/stopped. The service owns an OS-backed exclusive SQLite lock in `service-owner.db`; a diagnostic `service.lock` also prevents overlap with older service versions. OS ownership releases on process crash.

For a failed or blocked task, **Refresh changes**, inspect the current HEAD and diff, then choose **Resume implementation**, **Revalidate & review**, or **Initialize & revalidate**. Recovery binds to the displayed HEAD and worktree fingerprint; stale inspections are rejected. Implementation continues in the existing worktree using a fresh Codex session. Validation-only recovery requires a clean committed worktree and does not invoke an implementer; it runs fresh checks and independent review. Full provider-session resume is not promised.

In **Settings → Operations & recovery → Application limits**, configure one shared **worker limit (1–32)** across all projects and planning/build/check/review/repair stages, and **implementation attempts (1–20)** per approved plan. Both default to two and persist with the application database. Raising the worker limit starts queued work immediately; lowering it lets active work finish before starting more. The attempt limit includes attempts already used and applies to future explicit starts/retries, including existing tasks; repairs keep their separate budget. These application settings override legacy project attempt limits. Implementation defaults to a 15-minute model deadline, bounded file writes, and one-minute bounds on mutating Git operations. Check timeouts are per command. Project settings cannot change while that project has pending/active runs. Changing required checks invalidates prior passing evidence and acceptance. Worktree edits or later commits likewise revoke current acceptance on inspection/restart, preserving decision history. Final decisions always recheck the current HEAD and full evidence digest server-side.

## Data and service configuration

Database and artifact paths are local. Per-task worktrees default to `~/Library/Application Support/Kulumin/workspaces/` on macOS, under an instance/project/task namespace outside registered checkouts. Validation logs and scratch directories live under the selected data directory’s `artifacts/`. Worktrees are retained for active, failed, blocked, and accepted tasks. Cancelled, rejected, and merged tasks are cleaned after their workers stop; accepted tasks keep their worktrees until merged.

- `FACTORY_DATA_DIR`: alternate Node service/browser-development data directory.
- `FACTORY_WORKSPACE_ROOT`: alternate managed worktree root; it must be outside registered repositories and must match the root used when recovering existing tasks.
- `FACTORY_CODEX_BINARY`: select another installed Codex CLI executable.
- `CODEX_HOME`: forwarded explicitly when set; credentials remain Codex-managed.
- `FACTORY_DEMO=1`: seed sample fixtures in the standalone service only if no projects exist. Browser/desktop development seed empty data automatically.

```sh
npm run build:service
npm run service
```

The service accepts one JSON command per stdin line, e.g. `{"type":"snapshot"}`. Standalone data defaults to `.factory/desktop/`; do not use that directory concurrently with the desktop. Browser development binds only to loopback and rejects cross-origin commands with exact host/origin checks and a non-simple header. Desktop transport has no HTTP endpoint.

## Verification

```sh
npm run typecheck
npm test
npm run build
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline
```

Default tests use disposable repositories and protocol fixture subprocesses, **without model calls**. They cover approvals, concurrency, worktree isolation, local commits, validation truth/staleness, read-only review, bounded repairs, exact-commit final decisions, cancellation, process ownership, restart recovery, path protection, and credential-safe output streaming.

Build workflow tests are split across `tests/build*.test.ts` so Node can run the suites in parallel. Shared fixtures live in `tests/helpers/build.ts`; every test keeps its own repository, database, service, and worktrees. To run one area, use `node --import tsx --test tests/build-review.test.ts` (or another test file).

Opt-in real-provider checks use the existing Codex sign-in and disposable sample source:

```sh
npm run test:codex
npm run test:codex -- --probe-only
npm run test:implementation
npm run test:initialization
```

The implementation smoke test makes real planning, implementation, independent review, and human-requested repair turns, approves/accepts only its disposable fixture, verifies fresh commits/checks/reviews and exact final acceptance, preserves the main checkout, probes workspace-write/network restrictions, and checks validation process-tree cancellation. Tested with **Codex CLI 0.153.4**. A model catalog is not an entitlement guarantee; access is verified by successful inference. Models are selected before a run and never silently changed mid-run.

See [implementation status](docs/implementation-status.md), [verification record](docs/verification.md), [review/acceptance ADR](docs/architecture-decisions/0005-review-repair-and-final-acceptance.md), [daily-use desktop ADR](docs/architecture-decisions/0006-daily-use-desktop-and-request-history.md), and [worktree/execution ADR](docs/architecture-decisions/0004-approved-worktree-execution.md). Richer provider/auto-assignment policy, optional notifications/PR integration, notarized distribution, remain future work. Claude stays disabled.

`npm run test:initialization` verifies real app-server sandboxed dependency setup (`npm ci`) and offline verification (`npm test`) in a disposable Git worktree using a local fixture dependency. It makes no model calls or registry downloads.

`npm run test:dependencies` exercises builder package requests, simulated user approvals, real sandboxed npm/Cargo preparation, generated lockfiles, approved clean npm/Rust verification, exact-commit supplemental evidence, and subsequent configured offline checks. It uses only disposable local dependencies, with no model calls or registry downloads.

`npm run test:builder-protocol` makes one real ephemeral model call to check that Codex accepts the builder’s dependency tool and strict output schema. The probe intentionally returns a blocked result without invoking tools, editing files, installing packages, or consuming attempts on user tasks. Local parsing stays compatible with historical results that omit `blocked`; provider output requires that field explicitly.

## Agent behavior customization

Open **Projects → Project settings → Agent behavior customization**. The editor identifies the connected repository and selected role. General guidance starts read-only: choose **Edit General guidance…** and confirm before changing it. Cancel leaves the text unchanged. Nonessential guidance is immediately editable. **Save behavioral guidance** is independent of execution settings; it does not authorize commands, change models or invalidate completed evidence.

Four UTF-8 YAML documents live in the connected repository:

| Role | File |
| --- | --- |
| Scope assessment and legacy planning | `.kulumin/roles/scope-planning.yml` |
| Architectural design | `.kulumin/roles/design.yml` |
| Implementation and repair | `.kulumin/roles/implementation.yml` |
| Independent review | `.kulumin/roles/review.yml` |

Each file has exactly this shape (empty strings are allowed):

```yaml
version: 1
general: |
  Explain trade-offs using examples from this repository.
nonessential: |
  Prefer concise explanations.
```

These fields supplement built-in role/stage instructions, tools, output requirements and task context. General edits replace only the editable General behavioral defaults for the selected role, not the complete prompt. Nonessential guidance is a separate behavioral section subject to the same boundaries. Mandatory workflow boundaries, scoring/design contracts, output schemas, approvals, permissions, verification and review verdict rules remain application-owned. Role documents are natural-language behavior, never executable scripts or permission grants.

Missing files use defaults shipped with the installed app. Each real invocation captures fresh instructions after scheduler admission and preparation. Uncommitted filesystem changes and Git updates need no activation step, even for queued work, later stages, repair or explicit retries of existing tasks. A running invocation keeps its immutable capture. Review always loads its role from the connected repository; role files changed in a task worktree remain ordinary review evidence. Simulation does not follow custom instructions.

**Restore defaults…** requires confirmation and replaces only the selected role's two sections with the installed app's defaults. Saving or restoring resets general-edit confirmation. Switching role or repository and reloading also reset it. Role saves remain available while work is active or queued, unlike execution settings.

Files are limited to 64 KiB. Unsupported versions, unknown fields, duplicate keys, aliases, tags, malformed UTF-8, NUL bytes, symlinked paths and nonregular files are rejected. Invalid files stop the affected stage before agent action; the app does not silently apply defaults. Edit or restore a readable malformed file in settings. For unreadable/unsafe paths or oversized files, repair the reported filesystem path, then reload and explicitly retry the affected stage. Partial task work remains preserved; an instruction error does not trigger automatic code repair.

Conflicting external edits and failed saves retain the editor draft. Use **Reload / discard draft** explicitly to read the latest file before retrying. Writes move an existing entry aside and verify its identity and raw bytes before installing the draft with an atomic no-replace operation. New files also use no-replace installation. If a save fails after preserving prior content, the error identifies a private `.role-*.recovery` file in the role directory. A conflict may also retain the actual displaced file at `.role-*.displaced/document`; the error identifies that path. Inspect the current document and all reported recovery paths. Recovery restores a displaced entry only if the role path is still absent; it never overwrites a newer file. Local filesystem replacement is optimistic, so coordinate external editors during a save. Do not commit temporary or recovery files.

**Preview instruction context** is a native keyboard-operable disclosure showing a generic settings preview of application-owned layers. It reads saved filesystem guidance through the same protected reader as runtime; unsaved editor drafts are excluded and remain intact. The preview displays repository/role identity, observation time, source, raw-file digest and catalog version. Missing files show shipped defaults; invalid, unreadable, unsafe or oversized guidance is explicitly unavailable, while built-in content remains visible. Refresh rereads saved guidance, and a changed source/digest warns that the editor baseline differs until explicit reload. Opening or refreshing neither saves nor activates edits. The next invocation reads again; current invocations keep their capture.

The four selectable roles cover scope assessment and legacy planning, design, implementation and repair, and independent review. Shared runtime definitions supply developer policy, stage contracts/preambles, task-evidence templates, actual tool definitions (with conditional availability) and exact provider output schemas. Task-dependent values, including complexity/risk, request and acceptance criteria, scope/history, approved plans, clarification answers, feedback, checks, diffs, human reports and earlier findings, are labeled placeholders or explicitly inapplicable. No task records, repository source or historical prompt text are loaded for this view. Repository source is inspected through tools; planning/review snapshots are bounded, excluded entries are not inferred, and known credential patterns are redacted.

The saved behavioral JSON uses the same serialization, known-credential redaction and delimiter escaping as runtime submission; the preview indicates whether redaction changed it. Returned metadata is sanitized too. This is not an exact run transcript or a guarantee about a future invocation, and provider-owned instructions are outside the application's visibility. No raw prompt history or new persistence is introduced.

Run Activity records capture and provider-submission digests, source, catalog version and capture time without raw instructions. Existing credential redaction also applies to submitted role text; submission provenance reports whether redaction changed it. Historical runs retain their original provenance.
