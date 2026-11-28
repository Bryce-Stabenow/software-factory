# Verification — 2026-11-24

Environment: macOS, Node 22.12.0, npm 10.9.0, Rust 1.99.1. Exact JavaScript and Rust dependencies are pinned in the lockfiles.

Passed:

- `npm run typecheck`.
- `npm test`: all 15 tests passed.
- `npm run build`: service compilation and Vue production build.
- `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --offline`.
- Browser UI smoke test: create request with acceptance criteria → create task → generate fake plan → request changes → observe revision 2 and feedback → approve exact revision → observe `QUEUED_FOR_BUILD` and persisted decision history → inspect Board.
- `npm run desktop` compiled and started the native development binary and its companion. The desktop SQLite database, WAL, fixtures, and service-owner lock were created.
- Stopping the development launch closed the companion, removed its owner lock, and checkpointed SQLite. Native window-close behavior still requires a UI check.

Native visual interaction was not verified: the available computer-use tool did not expose the unbundled Tauri development binary as an application surface. Browser UI interaction exercised the same Vue views and command dispatcher; it does not prove native IPC behavior or window-close behavior. These remain explicit verification work, along with signed companion packaging and real Codex integration.

The UI smoke test used the disposable playground only. No model calls or source execution occurred. Test fixtures use temporary repositories and preserve dirty source files. Real worktree isolation, validation, provider sandboxing, final evidence, and final acceptance are not claimed by this foundation.

## Real planner increment

Tested Codex CLI **0.153.4** against its generated experimental schema and the official app-server documentation. The completed inference used the CLI catalog default (`gpt-6-astra` in this environment); model access was verified by an actual successful turn, not a catalog listing.

Passed real-provider checks:

- CLI-managed sign-in via `account/read`, with no account email or credentials in app snapshots.
- Effective disabled-tool policy, including explicit overrides for inherited MCP servers.
- Fixed write probe denied by the read-only sandbox; original disposable source unchanged.
- Fixed HTTP probe to a live temporary loopback endpoint denied by `networkAccess: false`; endpoint received zero requests.
- Read-only repository tools were called during a real planning turn, final structured JSON validated, and the task reached `PLAN_REVIEW` with thread/turn/model references and no approval created.
- Browser UI: check connection → create a playground README request → choose real Codex → observe progress and repository list/read activity → view the resulting real plan at the human approval gate. The plan was left unapproved.

An early smoke test exposed an unsupported inherited CLI model; using the catalog default fixed it. Another exposed dynamic-tool dispatch dependence on the local code-mode host; that host remains available while model code-mode is disabled. The adapter now rejects completed proposals without repository-read evidence. A final configuration check caught empty-table MCP override merging; explicit per-server overrides are now verified before creating a thread.

Implementation, build/test execution, full implementation-worktree isolation, independent code review, and final acceptance remain unimplemented and are not claimed by these checks. The native shell compile check passes; native visual verification and signed packaging remain open.

Final regression checks: **35 tests passed**, TypeScript checks passed, and the production service/UI build passed. Tests include inherited-integration disabling, missing repository-read evidence, two-run concurrency, explicit model retry, immutable revisions, cancellation, and concurrent shutdown callers. The real-provider smoke test passed with the final verified tool policy and snapshot-integrity checks enabled.

Restart verification: the browser's real Codex plan and session/turn/model metadata survived a service restart. Vite 8 constructs the replacement server before closing the prior server; browser service initialization is now lazy, and shutdown callers share one drain promise. A source-change hot restart completed successfully without a database-lock conflict. The persisted real plan remains unapproved for inspection.

## Approved implementation increment

Passed **64 default tests**, TypeScript checks, the production service/UI build, and the offline locked Rust compile check. Default tests make no model calls. Added coverage includes exact approval before any worktree, dirty-main preservation, concurrent isolated branches, branch collisions, forbidden workspace roots, protected path/digest checks, cancellation, global two-worker scheduling with priority aging, validation failure/timeout/staleness, interrupted implementation/validation recovery, missing worktrees, credential-safe stdout/stderr streaming, and OS-released service ownership after an actual process crash.

The opt-in `npm run test:implementation` completed with real Codex CLI **0.153.4**:

1. The planner inspected disposable fixture source and produced an immutable proposal. No implementation worktree existed before its exact approval.
2. Approval dispatched an implementer in a separate branch/worktree. Only `greeting.cjs` changed; the authoritative test fixture remained byte-for-byte unchanged.
3. The service committed the real diff and ran the configured Node assertions using Codex `command/exec` with workspace-write/no-network policy. Checks passed for the exact recorded HEAD. Credential-like test output was redacted before persistence.
4. The main checkout’s source, dirty file, branch, and HEAD remained unchanged.
5. Sandbox probes allowed writes inside the worktree and denied both a write to the main checkout and an HTTP request to a live temporary endpoint (zero requests received).
6. Cancellation interrupted a running validation process and its descendant; a delayed descendant write did not occur.
7. Reopening and reconciling the data preserved `CODE_REVIEW` and the exact worktree/commit evidence. No final approval, merge, or deployment occurred.

The completed disposable run was also opened through the browser development bridge with its explicit data/workspace roots. Project trust/enable/check configuration rendered correctly; task detail showed its isolated path/branch, base/current commit, one-file diff, passing exit code, and redacted captured log. The UI continues to show independent review and final acceptance as pending. The normal `.factory/browser/` dataset was not modified by this fixture inspection.

Native visual interaction and signed/self-contained packaging remain open. Production execution of unknown/untrusted scripts, automatic dependency installation, unrestricted network access, automatic repair, independent review, final acceptance, and post-acceptance cleanup are not claimed by this milestone.

## Independent review and final acceptance increment

Milestone 4 adds a separate read-only Codex reviewer, structured exact-commit findings, up to three persisted repairs per approved plan, fresh validation/review after each repair, immutable final evidence, and exact-artifact human decisions. Production TypeScript/service compilation and Vue typechecking/build passed. **89 default regression tests passed.** They cover final acceptance and invalidation, blocked/contradictory reviews, repair exhaustion across restart, human-requested changes, source mutation during review, cancelled review/repair, orphaned stage recovery, legacy code-review continuation, and read-only reviewer protocol enforcement. No default tests call a model.

Two real-provider smoke runs used Codex CLI **0.153.4** and its catalog default `gpt-6-astra`. The complete repair run is retained at `.factory/build-smoke-1795553862309/`:

1. Real plan → explicit exact-plan approval → isolated implementation → commit → sandboxed checks → independent review → `FINAL_REVIEW`.
2. A disposable human-requested change asked for a short comment documenting the approved optional formal parameter. A fresh repair session changed only `greeting.cjs`, committed a new HEAD, passed the authoritative unchanged tests, and received a passing review in a second independent session.
3. New checks, review, and evidence matched the repaired commit `79d735f04590d3cd44596914f97519847780afa4`. The earlier review became stale. A final decision naming the wrong HEAD was rejected.
4. Exact-commit acceptance succeeded and survived service restart. The main checkout's HEAD, original source, and dirty file remained unchanged. No merge, push, or deployment occurred.
5. Workspace-write sandbox probes again allowed task-worktree writes and denied main-checkout writes and network requests. Validation cancellation stopped a child and descendant; no delayed descendant write appeared. Credential-like output was redacted.

Before API acceptance, the smoke test preserved a disposable database copy at `ui-preview/factory.db` for UI verification. Browser development was launched against that copy and the existing disposable worktree root. The Final Review screen showed implementation/repair limitations, full one-file diff, the repaired SHA, passing exit code and redacted log, current/superseded reviews, evidence digest, and final decision controls. Controls stayed disabled until clean-worktree inspection completed. After entering fixture feedback and clicking **Accept reviewed commit**, the UI showed `Accepted`, `Accepted change`, zero attention items, and a durable `final · Accept` decision with the supplied feedback. This was a disposable test decision; normal browser/desktop datasets were not changed.

Screenshot of the verified decision gate: [final-review-gate.png](final-review-gate.png). The screenshot was captured immediately before fixture acceptance and includes the reviewed diff, enabled final controls, and current independent review. It is not a native Tauri window screenshot. Native visual lifecycle verification, signed/self-contained packaging, request editing/archiving, and explicit worktree cleanup remain open.

## Daily-use request management, diagnostics, and native package

Passed **97 default tests**, production service compilation/Vue typechecking/build, and a release Rust/Tauri build with `--locked --offline`. The focused eight-operation test suite also passed after the final restore CLI fix. Added cases cover immutable edits, stale versions, archive/restore restrictions, original task scope/approval preservation, revised requests, report privacy, online backup consistency, non-overwriting restore, future-schema rejection, and migration 5 → 6 with original task inputs retained.

The final Apple Silicon macOS package includes Node **22.12.0**, its matching native SQLite addon, compiled service/contracts, runtime dependencies/licenses, the offline restore tool, and a **914-file SHA-256 resource manifest**. The generated app is approximately 133 MiB; its ZIP is approximately 40 MiB. `codesign --verify --deep --strict` passed for the app and its relocated copy. The ZIP checksum is recorded in `release/release.json` and the adjacent `.sha256` file.

The final `npm run test:package` passed from a relocated copy at a macOS temporary-directory path, with a clean HOME, PATH limited to `/usr/bin:/bin`, and no repository cwd, external Node/npm, NODE_PATH, or inherited credentials. It verified every resource hash, loaded the native addon, registered a disposable repository, created/edited/archived a request, preserved the task's original request criteria through fake planning, exported privacy-filtered diagnostics, made a consistent backup, shut down/reopened the companion with persisted state and released ownership, and restored using the bundled offline tool. An initial restore CLI check caught `/var` versus `/private/var` entry-path aliasing; comparing real paths fixed it.

Native UI verification used `.factory/native-ui-1795555178936/`, copied from disposable package fixtures. Normal browser/development/release application data was not substituted or migrated. The packaged `.app` launched via macOS Launch Services with PATH restricted to `/usr/bin:/bin`. Through its **private native stdio IPC**, the UI:

- Created a request, saved an edited revision, archived it, selected the archived filter, and restored it.
- Found the installed Codex CLI via native tool discovery, confirmed CLI sign-in, and populated its connection/catalog result without a model inference call.
- Displayed packaged runtime/schema/integrity/storage/worker diagnostics; exported a filtered report and database backup with hashes.
- Restarted the companion through Settings: uptime reset to zero and request state remained intact.
- Closed the window with Cmd-W, exiting the app and companion; `service.lock`, WAL, and SHM were absent afterward.
- Relaunched the final build **without diagnostic mode**, showing the edited/restored request and working diagnostics export, then closed cleanly again.

Native testing initially exposed a blank renderer/CSP eval violation. Frontend schema validation now explicitly uses Zod's interpreter; CSP still excludes unsafe-eval. Final native rendering and interactions were visually verified. Opt-in native diagnostics were used during investigation; the final normal launch does not install the diagnostic console hooks or emit raw renderer diagnostics to support reports.

Screenshots: [native requests](native-requests.png), [native operations](native-operations.png). These are actual packaged Tauri window captures, replacing the earlier browser-only visual verification limit. Native active-worker interruption is covered by the service cancellation/recovery suite; the window-close UI check itself used an idle fixture.

No Developer ID code-signing identity is installed (`security find-identity` found zero valid identities). The delivered app is **ad-hoc signed and locally verified, not notarized**. No notarization upload, installation into Applications, external publication, merge, or deployment occurred. Other CPU architectures/platforms and cross-machine Gatekeeper acceptance are not verified. Richer provider auto-assignment, optional notifications/PR integration, and explicit accepted-worktree cleanup remain separate work.


## Nuxt UI redesign verification

The redesigned renderer uses **Nuxt UI 4.13.1** with its Vue/Vite plugin, Tailwind 4, and locally bundled Lucide icons. The UI remains in the existing Vue/Tauri application; no backend protocol, execution authority, persistence schema, or native CSP was changed.

- **97/97 default tests passed**, covering the existing approval, worktree, validation, review/repair, cancellation/recovery, request-revision, and operational boundaries.
- Production service/renderer builds, Vue/TypeScript checks, and the release Rust/Tauri build passed. The renderer build reports a non-blocking bundle-size warning (about 819 KiB JavaScript / 225 KiB gzip before the separate toast chunk).
- `npm run test:package` passed again with **914 resource hashes**, relocated signature verification, bundled Node **22.12.0**, no external Node, and backup/restore/persistence checks.
- Browser interaction checks against the disposable `build-smoke-1795553862309/ui-preview` database exercised request creation, edited title persistence, archive/archived-filter/restore, task creation, explicit simulation planning, plan navigation, list/board switching, command search via Cmd-K, diagnostics loading, light appearance, and accepted-status filtering. No model inference was needed. Browser console inspection returned no warnings or errors.
- The rebuilt `.app` launched with PATH limited to `/usr/bin:/bin`, without native diagnostic mode, using an online backup in `.factory/ui-refresh-native-1795576336723/` and the original disposable worktree root. It rendered its own bundled assets through strict native CSP and private IPC. Cmd-K searched and opened the actual earlier Codex-reviewed fixture; task tabs displayed its clean worktree, current SHA, checks, colored diff, independent review, and exact evidence digest. Cmd-W closed the application. No normal user dataset was replaced.
- Native screenshots: [overview](screenshots/ui-refresh-native.png), [plan](screenshots/ui-refresh-plan.png), and [worktree diff](screenshots/ui-refresh-changes.png). The simulation fixture is visibly identified. The accepted greeting fixture contains the real Codex implementation/repair/review evidence from the prior milestone.

The refreshed ZIP remains locally ad-hoc signed and verified, without notarization. Its current checksum is recorded in `release/release.json` and the adjacent SHA-256 sidecar.


### Default neutral and amber palette

Nuxt UI now defaults to `neutral: 'neutral'` and `primary: 'amber'`. Shared layout tokens use neutral grays, amber 700 for light-theme primary controls, and amber 400 with dark text for dark-theme primary controls. Logo, project marks, selection, focus, and diff hunk accents use the same theme tokens. Both themes were visually verified in the browser; production renderer/typechecking and the signed native package build passed. Preview: [neutral and amber](screenshots/ui-amber-neutral.jpg).


### Ship identity and local fixture cleanup

Stopped the identified Vite preview service and cleared the entire workspace `.factory/` directory (approximately 5.2 MiB). All recorded test worktree Git references resolved inside disposable repositories under that directory. The folder is empty after verification; the packaged application's normal Application Support data was not changed. Historical fixture paths in this document describe completed runs and have now been removed. Development launches recreate their own local data as needed.

Replaced the layered logo with a simple amber ship bearing a path-drawn K on its sail. The SVG mark is shared by the sidebar and the reproducible `npm run icons` pipeline, which creates the browser icon, five PNG sizes, and explicit macOS ICNS. Production builds and native signing passed. The packaged ICNS exactly matches the source ICNS, and Info.plist references it. Browser inspection found no warnings/errors and confirmed the mark in the sidebar. That preview used temporary data outside `.factory/` and its service was stopped afterward. Screenshot: [ship logo in the workspace](screenshots/ui-ship-logo.jpg).


### Swept-sail logo refinement

Refined the mark to three curved, ascending sails over a low swept hull, following the requested nautical silhouette reference, with an inset K on the main sail. Regenerated the favicon/app SVG, all PNG sizes, and native ICNS from the same vector source. Inspected the rasterized icon for silhouette and K placement. The runtime data folder remains empty. Earlier ship screenshots show the superseded first design.


### Refined ship details and serif monogram

Added restrained amber tonal variation, curved sail seams, and two hull inlays. Replaced the thick square-ended K with a custom outlined, slightly slanted serif monogram that requires no external font. Adjusted seam spacing to keep the glyph clear. Regenerated SVG, PNG, and ICNS assets and inspected rasterized icons at 256 and 512 pixels.


### Simplified, tightly spaced amber ship

Removed the monogram and all line details. The current mark contains four solid paths in three amber shades. Enlarged the silhouette within its viewBox and tightened the spaces between sails and hull. Regenerated all browser/native icon assets and inspected the 256- and 512-pixel renders. The `.factory/` directory remains empty. Earlier logo images and descriptions above document superseded iterations.


### Approved identity applied consistently

The simplified three-amber ship is now the approved identity. Replaced the unused legacy green native SVG, added the approved logo to the README, refreshed the README screenshot, and documented the canonical artwork and palette in `branding.md`. Desktop packaging now regenerates all icons automatically. The final renderer/typecheck/native build and signature verification passed; the bundled ICNS matches its generated source byte for byte. Browser verification confirmed the current sidebar mark with no warnings/errors. The preview used temporary data, was stopped afterward, and `.factory/` remains empty. Current screenshot: [approved identity](screenshots/ui-final-brand.jpg).


## Direct task start and project setup

Passed **104/104 default tests**, including seven new cases for direct request starts, stale/archive/duplicate handling, reuse of unstarted tasks, enqueue rollback, validation command parsing and round trips, shell syntax rejection, named/unique checks, and planning-only versus enabled-execution settings. The focused operations/editor suite passed 15/15 tests. Production service/renderer builds and Vue/TypeScript checks passed.

The browser preview used disposable temporary data outside the workspace runtime folder. Verified Save for later without task creation; the direct Codex menu item; immediate simulated planning from both saved and new requests; automatic project-settings handoff after registration; helper text and example insertion; and persistence of a named check while trust and implementation remained off. Examples were not executed. No real model inference or production task was started by this verification. Screenshots: [request actions](screenshots/request-save-or-start.jpg), [project setup](screenshots/project-validation-setup.jpg). Vite reported transient ResizeObserver notifications during initial textarea sizing; the flows continued successfully.

Release packaging and signature verification passed. The relocated-package smoke test again verified 914 runtime resources, bundled Node 22.12.0, persistence, backups, and restore. Updated `/Applications/Kulumin.app` after confirming no active workers, then reopened it with the normal data directory. The installed native renderer displayed the new request controls. A SHA-256 fingerprint of stored projects, requests, and approvals matched exactly before and after the update. The existing blocked task and worktree were preserved; no retry or approval was issued.


## File selection task: dependency recovery and real validation

The real File selection task was blocked after four `npm test` attempts failed with `sh: tsx: command not found`. npm itself was present; the isolated Git worktree had no node_modules. The factory incorrectly treated this environment failure as repairable source defects, exhausting its three automatic repair attempts. A subsequent echo-only command passed but supplied no test evidence. Independent review correctly identified missing Cargo.lock resolution, unverified npm lock integrity, and absent native acceptance evidence.

Recovery preserved the original approved plan and repair history. Resolved both lockfiles using npm/Cargo, ran `npm ci --include=dev` in the task worktree, and fetched locked native crates. Reproduced an additional failure: the tsx CLI opens an IPC socket denied by the no-network check sandbox. Changed the test script to `node --import tsx --test tests/*.test.ts`, preserving the same suite while avoiding that socket; a sandbox probe passed all 15 workflow tests. The repaired task's host suite passed 97/97 tests, and its release package built with `--locked --offline` and passed native signature verification.

Native packaged UI verification used disposable data. Choose folder opened the OS picker; cancellation preserved the form; selecting a Git repository with spaces and Unicode populated the path and preserved the name; connecting stored its canonical path; and the project remained after restart. Browser verification confirmed manual entry, the desktop-only explanation, no inactive picker button, and successful registration. Captures: [native chosen folder](screenshots/file-selection-picked.png), [browser fallback](screenshots/file-selection-browser.jpg). Synthetic OS-dialog failures and dismissal races were inspected in source rather than forced.

Committed the recovery on the task's isolated branch as `32d7a29895cf5637b0e3ca952116a0a2759c86e5`, with no merge into the main checkout. Created a database backup through the service API, replaced the echo check with Tests (300 seconds), Typecheck (60 seconds), and Build (60 seconds), inspected the clean worktree, and resumed validation through the normal task.resume command. All three checks passed in the real sandbox, including 97 passing tests. Fresh independent Codex review passed with no findings. The task reached FINAL_REVIEW with immutable evidence bundle `79a02aea-4ef7-4288-8853-dc021818922d` for that exact commit. No repair counter was reset and no final acceptance was issued.

The factory now classifies missing check tools/dependencies and denied IPC-socket startup as VALIDATION_SETUP_REQUIRED, blocking for explicit environment setup rather than invoking the implementer or consuming repair attempts. Added dependency preparation help to worktree/project settings and moved Kulumin's own test script to Node's tsx import entry point. All 107 factory regression tests passed; production build/typechecking and signed packaging passed. Reinstalled the factory with those fixes while retaining user data. A prior regression attempt was interrupted by an extended host pause; its timing-sensitive failures were rerun successfully.

## Repository execution configuration

Project settings was exercised against disposable browser data: it imported legacy settings when `.kulumin.yml` was absent, created both command sections on Save, reloaded those commands when reopened, and flagged the uncommitted file. No production project configuration, request, approval or task was changed during these checks.

Automated coverage exercises strict versioned YAML parsing, unsupported YAML features and file types, optimistic file/version checks, atomic save and rollback after a SQLite failure, local authorization, committed-file checks, initialization ordering and per-worktree caching, setup failures and cancellation, restart recovery, explicit reinitialization, initialization source mutation, configuration tampering and exact evidence binding. Repeated setup failures do not exhaust implementation attempts or consume code repair attempts. Existing legacy workflow and evidence tests remain applicable.

The opt-in `npm run test:initialization` smoke passed against the real Codex app-server using a disposable Git worktree and a local npm fixture dependency. Sandboxed `npm ci --include=dev` succeeded with the initialization network policy enabled; subsequent `npm test` succeeded with network disabled. Git source remained clean. The smoke makes no inference calls or registry downloads; protocol tests separately assert that initialization alone can opt into network and that verification defaults to network disabled.

Desktop packaging includes the pinned YAML runtime dependency. Relocated package smoke checks YAML read/write, local permission defaults, resource hashes, checkout independence, request/history persistence, schema 7 and backup/restore. Local packaging remains ad-hoc signed; no notarization or publication was performed.


## Repository folder picker — recovered and verified

The desktop-only Choose folder control uses the Tauri dialog plugin with `directory: true` and `multiple: false`, registered in the native builder with only `dialog:allow-open` on the main window. Selection populates the existing editable path field and submits through project.add; browser development retains manual entry.

The original implementation stopped before dependency provisioning. Its npm checks failed with `sh: tsx: command not found` because this separate Git worktree had no node_modules. Four retries therefore never exercised tests. Both dependency lockfiles also needed real package-manager resolution. A later echo-only check was not test evidence.

Recovery resolved npm registry integrity metadata, generated the Rust dialog dependency graph and checksums with Cargo, installed locked npm development dependencies using `npm ci --include=dev`, and fetched the locked native crates. The existing npm test suite passed all 97 tests. Production service/Vue builds and typechecking passed; the Tauri release build succeeded with `--locked --offline`, and native code signatures were verified.

A second startup issue was reproduced in the no-network validation sandbox: the tsx CLI tries to create an IPC socket and receives EPERM. The test script now uses `node --import tsx --test tests/*.test.ts`, preserving the same test files and TypeScript transform without the CLI socket. A sandbox probe using that entry point passed all 15 workflow tests. The factory's final validation records rerun the complete suite, typecheck, and build for the committed recovery HEAD; those records remain authoritative for final review.

Native verification used the packaged app with a disposable data directory and PATH restricted to /usr/bin:/bin:

- Choose folder opened the operating-system directory dialog.
- Cancelling returned to the unchanged connection form without creating a project.
- Selecting a disposable Git repository whose path contains spaces and Unicode populated Repository path while preserving the project name.
- Connect repository registered that selection and Projects displayed the canonical path.
- After a complete app restart using the same test data directory, the selected project remained present.
- Blank required fields left submission disabled. Separate picker activity, duplicate-launch guards, error handling, and stale-result guards were inspected in source; synthetic OS-dialog errors and dismissal races were not forced.

Browser verification used separate disposable data. The connection form displayed manual path entry and its desktop-picker explanation, with no unusable Choose folder control. Entering the same Git repository path and submitting registered the project successfully. No model calls or real repository tasks were started by these UI checks. The factory app's ordinary project/request data was kept separate.

## Desktop notifications — implementation and verification checklist

Workspace settings → Notifications (also in the workspace menu) stores one opt-in preference in the local application settings database for every connected project. Legacy settings default to off. Limits and notification saves patch independent fields; backups include the preference.

The observer runs independently of selected projects, UI snapshots, and busy workflow commands. It baselines at startup and enablement, drains event pages with its own cursor, consumes silently while disabled, and coalesces related failures until a new run, check, or workflow attempt. Only predefined messages with issue identifiers are sent; task titles, prompts, source, paths, raw logs, and exception text are excluded. Deliberate cancellation is silent. Command failures without events and service-disconnection episodes use the same controller. Permission and native delivery failures remain inline and cannot recursively generate notifications.

OS permission is requested only on explicit enablement and rechecked on focus. A false grant query on a fresh install is shown as pending permission, not denial. The adapter remembers a completed grant or denial in local storage so subsequent false queries, including after restart or OS revocation, display denial. Failed requests do not record denial. If local storage is unavailable, this history lasts only for the current app session; clearing it makes an ambiguous false query show pending permission again. The saved preference and OS permission are displayed separately. Browser development explains that the native app is required. Closing the desktop app stops both the service and observer; it must stay running for minimized/unfocused alerts. Focus modes can suppress OS presentation.

Automated coverage in tests/notifications.test.ts uses fake event sources and native APIs for classification, pagination beyond 500 events, duplicate sequences, baseline/snapshot races, serialized polling, disabling during permission checks, subsequent attempts/revisions, permission failures, command correlation, and connection recovery. Settings coverage includes legacy JSON, independent patches, strict boolean validation, restart, and backup/restore.

Dependency recovery: the approved dependency-install tool completed npm installation and Cargo resolution/fetch successfully. Both lockfiles now include notification plugin **2.8.1** and package-manager-generated integrity/checksum metadata; Cargo added 23 packages without changing existing package versions. npm installed the new package with scripts disabled. npm also reported an engine warning for the existing `undici@8.13.1` dependency (requires Node >=22.19.0; the tool used 22.12.0). This installation was not a clean `npm ci`, and fetching crates is not Rust compilation. Exact-commit configured verification results are recorded by the service.

Verification still required, with disposable data:

- Capture clean locked npm and offline Cargo verification for the final commit through `request_dependency_install` with `operation: verify`. The npm check needs lifecycle scripts enabled for the existing `better-sqlite3` native addon. Cargo verification runs `cargo check --locked --offline`; it establishes native compilation, not a packaged release build or interactive OS behavior. These verification operations are now available even though the configured checks contain only npm tests, typecheck, and build. Their returned service records are authoritative; approval or a successful dependency fetch alone is not passing evidence.
- Build the packaged macOS release from that same commit using the existing locked/offline release path before the interactive checks below. Record the commit, macOS version, permission choices, and observed results with the verification evidence.
- In the packaged macOS app, grant permission, restart, and confirm preference persistence. Deny permission and confirm accurate inline status; change OS settings and refocus to confirm status refresh.
- Trigger planner questions, plan/final approvals, blocked work, denied agent permissions, validation/repair errors, and delivery-command failures in an unselected project. Check minimized and unfocused delivery.
- Confirm cancellation and ordinary progress stay silent, disabling cancels pending alerts, retries and revised reviews alert again, and service disconnect alerts only once until recovery.
- Verify keyboard switching, saved feedback, and browser fallback. No packaged-app or browser UI exercise has been performed by this implementation session.
