# AI-driven exploration of the native application

This harness runs the actual Tauri executable with embedded Angular assets,
real IPC, real SQLite, native dialogs and separate PDF viewer windows. It never
substitutes browser persistence. An AI agent with terminal and local image-reading
tools can operate it through the CLI. An API key, AI SDK or MCP server is not
required; the agent supplies the exploration decisions.

## Start here

Use the Node.js, pnpm, Rust and native desktop prerequisites in [README_DEV.md](README_DEV.md).
From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm explore build
pnpm explore:smoke
pnpm explore start
pnpm explore snapshot
pnpm explore screenshot
```

`explore build` produces an opt-in instrumented debug executable in a separate
Cargo target directory, using a production Angular build. No development server
is needed. Rebuild after changing application code; stop an existing session
before rebuilding. The ordinary development and release builds omit the driver,
diagnostics and data-path override.

`explore:smoke` requires a built binary and no active exploration session. It
creates a macrocycle and named main competition through the UI, waits for autosave,
captures evidence, restarts the process and verifies the cycle survived. It then
closes the app. This verifies the harness, not the full product acceptance workflow.

`start` creates a new UUID-named run with its own SQLite directory. `restart`
keeps that directory. `stop` preserves the database and evidence. No operation
copies or replaces the trainer's normal workspace. Do not manually point an
instrumented binary at a real workspace. Prefer a dedicated desktop/test account
when exploring destructive workflows or native dialogs.

## Agent commands

Commands accept one JSON object as their final argument. Examples below use
POSIX shell quoting; an agent can also spawn Node with an argument array to avoid
shell quoting entirely. In PowerShell, pass the JSON as one literal string.
Run `pnpm explore help` for all command shapes.

```sh
pnpm explore start '{"port":4445}'
pnpm explore info
pnpm explore snapshot
pnpm explore click '{"selector":"button.new-cycle"}'
pnpm explore fill '{"selector":"input[placeholder=\"z. B. Landesmeisterschaft Halle\"]","text":"Testwettkampf"}'
pnpm explore keys '{"keys":"Tab"}'
pnpm explore saved
pnpm explore windows
pnpm explore switch '{"handle":"main"}'
pnpm explore screenshot
pnpm explore restart
pnpm explore stop
```

Take a fresh snapshot after every UI change and derive selectors from it. Controls
include their labels, values, disabled state, options and a unique structural CSS
selector. Structural selectors can change after adding/deleting rows. Ambiguous
selectors fail rather than choosing the first element. `select` accepts a select
control's option value or visible text. Screenshots and snapshots are written to
the run directory; use an image-reading tool to inspect PNG files.

`windows` lists real webview handles, including newly opened PDF viewers. Switch
to a viewer, inspect/capture it, then switch back to `main`. `request` exposes
session-relative WebDriver endpoints for scrolling/pointer actions, window sizing,
JavaScript dialog responses and other advanced operations. For example:

```sh
pnpm explore request '{"method":"POST","path":"/window/rect","body":{"width":1000,"height":750}}'
pnpm explore request '{"method":"GET","path":"/alert/text"}'
pnpm explore request '{"method":"POST","path":"/alert/dismiss","body":{}}'
```

`eval` is available for diagnostics. Avoid direct IPC writes, Angular service
calls or database edits as substitutes for user workflows. WebDriver's embedded
implementation uses DOM events for some interactions, including clicks and text
entry; these do not establish physical pointer behavior, trusted browser gestures
or native keyboard focus correctness. Use the native adapter for those checks.

`stop` and `restart` wait for **Lokal gespeichert** and refuse invalid/pending
edits. They destroy windows through WebDriver. They therefore test persistence
of completed saves, not the native close-flush behavior. Test pending-edit closure
using a real window-manager close action as described below. After that app has
exited, `restart` can relaunch the preserved session database.

## Native file, print and window interaction

WebDriver sees webviews. Native Open/Save/Print dialogs require OS desktop input
and desktop screenshots. These must remain real for native acceptance; do not
mock file paths or change production commands to bypass the picker.

The bundled `native` adapter supports Linux X11/XWayland. It needs Python 3,
libxdo, `xprop` and ImageMagick's `import` (system packages; no Python packages).
The launcher uses GTK's X11 backend, including in a Wayland desktop with XWayland.
For Fedora, the relevant packages are `python3`, `xdotool`, `xprop` and
`ImageMagick`; Debian/Ubuntu use `python3`, `xdotool`, `x11-utils` and `imagemagick`.
A headless environment also needs an X server and window manager; keep the same
display alive across CLI commands.

```sh
pnpm explore native '{"action":"windows"}'
pnpm explore native '{"action":"focus","window":"0x123456"}'
pnpm explore native '{"action":"screenshot","window":"0x123456"}'
pnpm explore native '{"action":"keys","window":"0x123456","keys":"ctrl+a"}'
pnpm explore native '{"action":"type","window":"0x123456","text":"/absolute/test/run/backup.ankerzug.zip"}'
pnpm explore native '{"action":"keys","window":"0x123456","keys":"Return"}'
pnpm explore native '{"action":"keys","window":"0x123456","keys":"Escape"}'
pnpm explore native '{"action":"close","window":"0x123456"}'
```

Run `pnpm explore:smoke --native` to check backup cancellation, a real native
backup save and normal window-manager closure/reopen in addition to the basic
smoke. This requires the Linux adapter prerequisites and an interactive desktop.

Replace the example window ID with one from `native windows`; use an actual path
inside the run directory returned by `info`. Each command can activate its target
and verifies that the active window belongs to the isolated app process before
sending input. Save dialogs may initially select only the filename stem; use
Ctrl+A to replace the whole filename. Take another native screenshot before
accepting any overwrite or replacement. `close` sends a real window-manager close
request so the app's pending-save/close handling runs.

The native adapter refuses windows belonging to another process. A desktop
portal or external print service may own a dialog; in that case use a separately
configured OS desktop agent or a human tester and record the boundary. Native
WebDriver control is available on Windows/macOS, but this repository does not
bundle their OS-dialog adapters. Use Windows UI Automation or macOS Accessibility
with an appropriate desktop agent, or have a human handle these dialogs. Record
these steps as untested until they are actually performed. Actual printing and
packaged/installed behavior remain separate platform acceptance checks.

## Evidence and diagnostics

Each run retains:

- `session.json`: binary, process ID, platform/webview capabilities, port and paths.
- `actions.jsonl`: ordered commands, protocol requests and failures.
- `native.log`: native stdout/stderr, including failures before the UI loads.
- `snapshot-*.json`: visible text, controls, save state and up to 200 frontend
  warnings/errors/unhandled rejections for the current document.
- `screenshot-*.png` and `native-*.png`: webview and native-window evidence.
- `data/ankerzug.sqlite3`: the actual isolated persistent workspace.

All run files live under the gitignored `.exploration` directory. Actions and
screenshots contain entered data. Use synthetic planning data and fixture PDFs.
CLI-level failures are also recorded in `cli-errors.log`. A crash may leave
`session.json` or `command.lock`. Check that no command is running before removing
a stale lock. If the app was closed normally outside WebDriver, `stop` clears its
inactive session and `restart` retains its database. An unresponsive live process
requires inspection before cleanup; the CLI does not kill a recorded PID blindly.
If startup fails, it terminates only the child it just launched and retains the
run's evidence. If you need to revisit an older run, retain its data/evidence and
launch the instrumented binary manually with that dedicated directory and port;
the CLI manages one active run at a time.

The driver listens only on loopback and is enabled solely by the Cargo feature.
Keep exploration builds local and close them after testing. Do not package them
for users. The server is an unauthenticated local automation endpoint; do not
forward its port to a network or run untrusted content in the instrumented app.

## Exploration charter and reporting

Start from the authoritative acceptance workflows:

- [Release acceptance gates](#release-acceptance-gates).
- [Repeatable MVP acceptance fixture](#repeatable-mvp-acceptance-fixture).
- [Architecture and compatibility contracts](ARCHITECTURE.md).

For each charter, cover the normal workflow, boundaries, cancellation and recovery:

| Area               | Exploration targets                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Planning           | Macrocycle dates, VP1/VP2/WP/UWV/UEP proposals, multiple competitions, editable profiles                                         |
| Scheduling         | All holiday/recovery policies, three weekly slots, exclusions, repeat generation without duplicates                              |
| Timeline           | Boundary changes, split/merge/gap insertion, preview cancellation, preserving manual session decisions                           |
| Sessions/templates | Manual creation, cancellation and slot coexistence, warm-up removal, relative times, blocks, template copies                     |
| Navigation         | Calendar month/week, tables, filters, details, keyboard focus, smallest supported window, long German labels                     |
| Autosave           | Rapid changes, invalid input correction, write feedback, restart, native close while edits are pending                           |
| Exchange/recovery  | Native save/open cancellation and overwrite, macrocycle/template/game packages, invalid/future packages, backup/restore/recovery |
| Games/PDF          | CRUD and validation, attachments, session/template usage, multiple PDF windows, viewer save/cancel/print                         |
| Compatibility      | ZIP v3 and legacy JSON v1/v2, preserved retired fields, unknown versus zero values, absolute arrow counts above 100              |

Treat planned group data as the product scope. Do not invent individual measured
load, results evaluation, goal-achievement tracking or retired weekly comparisons.
No test may silently overwrite trainer decisions. Do not edit stored data to
manufacture successful UI acceptance. Record injected failures separately from
naturally occurring behavior.

Use this prompt with an agent that has terminal and image-reading tools:

> Read AGENTS.md and EXPLORATORY_TESTING.md. Build and start the isolated native
> application with the exploration CLI. Explore the repeatable MVP planning workflow
> and then the exchange/PDF/game workflows using synthetic data. Take fresh
> snapshots after UI changes and inspect screenshots for visual findings. Exercise
> native dialogs using the desktop adapter where supported. Verify saved edits
> after a real process restart. Compare behavior to the documented acceptance workflows and architecture contracts.
> For each suspected bug, reproduce it from a known state and report expected
> behavior, actual behavior, exact steps, severity, platform/build details and
> evidence paths. Separate confirmed defects, usability observations and untested
> steps. Do not modify application code during exploration. Preserve evidence and
> stop the test app when finished. Never claim another platform or packaged
> acceptance passed based on this run.

A report should name the tested commit and dirty worktree state, OS, binary build,
charters attempted, successful checks, reproducible findings and remaining gaps.
Attach screenshots and the relevant action/snapshot files to each finding. Promote
confirmed defects to focused deterministic regression tests after investigation.

## Infrastructure validation

```sh
pnpm explore:test
cargo test --manifest-path src-tauri/Cargo.toml --locked --features exploration exploration::tests
pnpm explore build
pnpm explore:smoke
```

CI runs the CLI contract tests and compiles/tests the optional Rust feature on all
three operating systems. Interactive exploration and OS-dialog acceptance require
a desktop session and are not claimed by those CI checks.

## ZIP backup acceptance

On Windows, macOS and Linux, use an isolated workspace with both a game PDF and
a shared training-content PDF. Save a `*.ankerzug.zip` backup and inspect
`backup.json` plus the separate PDF entries. Make a recognizable edit, restore
the ZIP via the native picker, and verify the restored PDFs and plannable data
after a process restart. Use **Stand vor Wiederherstellung** to verify the edit
and earlier attachments can be recovered. Repeat with the v1 and v2 JSON fixtures.
Cancel the picker and the confirmation, then try a ZIP with a damaged or missing
PDF and verify the active workspace and latest recovery copy are unaffected.

## Initial host validation (2026-10-22)

On Linux, the embedded build and native smoke passed, including a persisted
macrocycle across process restart, backup-dialog cancellation, backup save with
verified contents and real window-manager closure/reopen. The CLI contract tests,
180 frontend tests, 39 existing Rust tests, two exploration configuration tests,
Clippy with and without the exploration feature, rustfmt, production license
checks, changed-file formatting and local Markdown file links passed. The CLI
contract/native smoke also ran with Node.js 26.10.0 directly; this host's default
pnpm still selects Node.js 22 and emits an engine warning.

At that validation date, repository-wide Prettier reported formatting differences
in two Air plan documents. Those plans have since been removed during documentation
cleanup. Windows/macOS interactive runs, portal-owned dialogs, actual print output
and installed/package acceptance remain unverified. These infrastructure checks
do not close the product's release acceptance gates.

## Release acceptance gates

These gates retain the outstanding release obligations from the removed
implementation roadmaps. Documentation cleanup does not mark any gate passed.
Historical implementation and validation records remain in Git history; their
results apply only to the commit, platform and scope they actually tested.
The workflows below define acceptance checks, and ARCHITECTURE.md defines compatibility contracts.
Deferred features remain requirements rather than accepted implementation claims.

### In-app license documents

Open **Info** and select **Vollständige Projektlizenz**. Verify that the overview
slides left, **Info** stays selected in the sidebar, and the full license text
scrolls within its white panel. Select **Zurück** and verify that the document
slides right and focus returns to the original control. Repeat with
**Vollständige Drittanbieter-Hinweise**, then use the sidebar to switch pages
while the document is open. Reopen either document and close the application
using the operating system's window controls.

Version 1 covers macrocycle exchange, standalone session-template exchange,
Markdown/CSV exports, plan/session PDFs and printing, and calendar export on top
of the existing planning application. Training games are the separately specified
version-1.1 scope. Product versions do not change schema or backup-format versions.

### Version 1 checklist

- [ ] Each export/import workflow has recorded native acceptance, including an
      independent-store macrocycle round trip and single/all-template round trips.
- [ ] Imports preserve required records, template/game reference closure and
      compatibility data, remap identities safely, and reject corrupt/future,
      conflicting or stale packages without partial writes. Cancellation changes
      nothing; failed-save retry does not create duplicate copies.
- [ ] Native Open/Save dialogs, keyboard operation, selection, cancellation,
      overwrite and failure behavior pass on Windows, macOS and Linux.
- [ ] Readable exports preserve German/free text, escaping and local times.
      Actual PDFs retain wrapping, pagination, repeated headers and final lines;
      viewer opening, multiple windows, optional saving and actual print output
      pass on each supported platform. Unsupported glyphs fail explicitly.
- [ ] Calendar-client imports verify stable event identifiers, cancellation and
      moved-origin handling, floating local times across DST, Unicode/line folding
      and all-day competitions without requiring an account or network.
- [ ] Core and affected planning workflows pass, including the
      fixture below, installed offline restart, backup/restore and recovery.
- [ ] Locked frontend/native checks and packages pass. Record tested OS versions,
      architectures, Linux distributions/package formats, distribution and signing
      decisions. CI builds alone do not establish installed UI acceptance.
- [ ] Documentation agrees with actual evidence; no known data-loss defect or
      required unverified native gate remains open.

### Planning and compatibility regression

Exercise these planning and compatibility scenarios in addition to the baseline fixture:

- Preserve IDs, references, manual edits, exclusions, retained compatibility data
  and recovery records across upgrades, both backup readers, disk reopen and
  package exchange. Verify failed migration/restore rollback and stale-revision
  conflicts without recreating the database or manually repairing stored data.
  Retired material-change fields follow the explicit v3-to-v4 normalization;
  unrelated training-content material and compatibility records remain intact.
- Verify TypeScript/Rust serialization with shared v1/v2 fixtures, null versus
  zero, absolute arrow counts above 100, and preserved 0-100 legacy metadata.
  Reject unknown fields/enums and dangling references explicitly.
- Check independent load dimensions, unknown-aware totals counted once per shared
  session, partial coverage, cancelled/moved appointments and Monday boundaries.
  Retired weekly/goal editors remain absent while their stored records survive.
- Cover short/one-day cycles, leap days, DST weeks, repeated or same-day A peaks,
  post-main-competition UEP, overlapping periods/phases and missing UWV targets.
  Missing targets warn; supplied dangling references fail.
- Exercise all period modes, explicit reductions and preview overrides. Verify
  removable warm-ups, independent template copies, idempotent generation,
  persistent exclusions and explicit apply/dismiss decisions. Manual edits and
  dismissed unchanged suggestions survive saves and restarts.
- Exercise rapid/in-flight edits, invalid/failed autosave, stale previews,
  destructive confirmations and closing with pending/failed writes. Related
  operations commit atomically and never present failed persistence as saved.

### Training areas and unit types (Issue 34)

1. Generate a session from a recurring slot. Check the preview and the saved
   time and duration, then open the editor and verify that it starts with zero
   blocks.
2. Add 30 minutes of `ET`, 20 of `AHT` and 10 of `Aufwärmen/Einschießen`
   to a 90-minute session. Verify the three totals in its chart and verify 60%
   Techniktraining and 40% Taktiktraining in the mesocycle overview. Verify the
   leading area in the calendar and list.
   Set `AHT` to 30 minutes and confirm that both leading areas appear and
   either area filter includes the session.
3. In a phase with the competition-specific warning, check an eligible
   session containing `LK`, then change the block to `WKT`. Repeat with
   cancelled and moved entries. Check the diagram totals after each change.
4. Save a custom training-area color, restart and inspect both diagrams.
   Save a ZIP backup, restore an older backup and then restore the new ZIP.
   Import a template containing a retired type and verify the current
   block category, preserved notes and new imported IDs.
5. In a mesocycle, add Techniktraining and Taktiktraining at 0%. Enter 60% and
   41%. Check that the sum error appears on blur and blocks the overview and
   sidebar navigation. Lower the second target to 40%, then open the overview.
   With 54 minutes of `ET` and 46 of `AHT`, verify a muted upper bar with target
   shares of 60% and 40%, and a lower bar with planned shares of 54% and 46%.
   Check that both bars follow the same catalog order even when targets are
   added in reverse order, and that no percentages are printed on the bars.
   Restart and verify both bars. Remove a target and verify the corresponding
   share of the upper bar is unfilled.
6. Set 50% Techniktraining and 50% Athletiktraining as targets in a mesocycle
   with 300 planned minutes of `ET`, 300 of `AAT` and 200 without a training
   area. Verify that both bars show 50% for each named area. Restart and check
   both bars again.

### Individualtraining

Use the native exploration application and an isolated SQLite workspace. Create
three macrocycles. Start the second on the first cycle's end date and leave a
gap before the third. In the first cycle
add two archer profiles, then add open, started, and completed tasks. Use
different session types, one undated task, one partial date, a zero arrow count,
and dates outside the cycle. Check the archer list's dates and active count,
the boundary warnings, the card field values, and the slide transitions and
focus when entering a plan, opening a task, and returning.

- In **Aufgabe hinzufügen**, enter a valid task and select **Abbrechen**.
  Verify it does not appear in the task list. Add it again and select
  **Speichern**. Verify the form closes, the task appears once, and it survives
  a restart. Verify a task can be created with an empty description and that
  clearing an existing description persists without a save button. Reorder
  by drag and by keyboard, then restart and verify the saved order differs
  from date order. Verify that cancelling each delete preserves the item and
  that confirming removes it.
- Verify new tasks default to **Aufgabe** and reject a blank title or a title
  longer than 120 characters. Set a custom title and verify it appears on the
  task card and in the PDF, including after a restart.
- Check that each card's right edge contains the up, down, and delete buttons
  stacked across its full height, with only spacing between cards. Activate
  both reorder buttons and open and cancel the delete dialog. The task list
  stays open for all three actions. Activate the card content to open its details.
- Open **PDF Export** and verify the default bounds and status selections.
  In both **Von** and **Bis**, use the mouse to move one month back and one
  month forward. Verify the calendar stays open, the month heading changes
  each time, and the date field changes only after selecting a day.
  Toggle the undated and completed options, try inclusive boundary dates, and
  verify the filtered task order in the A4 portrait viewer. Include a long
  description to check wrapping and page breaks, with four writing lines per
  task. Cancel the options modal and verify no viewer opens.
- Add a same-name archer to the next cycle with a different bow class and an
  existing task. Cancel one transfer and confirm a second. Verify the cycle
  starting on the source end date is selected, the existing destination
  profile and task stay in place, moved tasks follow in order with unchanged
  dates, and the source retains completed tasks. From the second cycle, verify
  the third is offered despite the gap. Restart and check both saved plans.
- Export a macrocycle package and import into a separate isolated workspace.
  Compare the archer and task fields, choices, and order. Create a ZIP backup,
  change individual data, restore the backup, and verify it after restarting.
  Recover the pre-restore state and verify the change. Repeat with an older
  backup and macrocycle package that have no archer plans.

Record the platform, commit, evidence paths, and any unverified native dialogs
or print output. Renderer tests and transport mocks do not cover these steps.

### Training games and later releases

Training-game acceptance covers library
validation, single/team flags, four ratings, PDF attachments, native open/print,
standalone exchange, A4 instructions, optional session/template references and
names in exported plans. Verify attachment/reference closure, atomic imports,
backup/recovery, legacy compatibility and offline restart on all three platforms.
The game duration rating never replaces block duration in minutes.

Later feature acceptance must map the relevant requirement sections to observable
UI workflows and recorded evidence. Re-run the core fixture and affected export,
game and compatibility checks. When the full documented scope is delivered, cover
a realistic extended plan combining its competitions, holidays/camps, templates,
manual overrides, planned summaries and accepted/rejected suggestions. Do not
reintroduce retired measurement, weekly-comparison, structured-goal or
material-change workflows. A missing required platform check remains pending.

## Repeatable MVP acceptance fixture

Use a fresh test store and the following fixed data. No direct database editing
is allowed during the UI acceptance run.

1. Create "Hallensaison 2026" from 2026-09-28 to the named main competition on
   2026-12-06, discipline Halle.
2. Add school holidays from 2026-10-12 through 2026-10-25 inclusive, with the
   explicit suspended (no-training) policy; do not rely on the holiday default.
3. Preview the proposed mesocycles, record the selected configuration and
   resulting phase dates, then accept them. Move the first phase's end to 2026-10-12 and the next phase's start to 2026-10-13, leaving other phases intact.
4. Add Tuesday 18:00, Thursday 18:00, and Saturday 10:00 slots, each 120 minutes.
5. Preview 30 occurrences. The holiday policy excludes six; manually deactivate
   2026-10-29 as well. Generate the remaining **23 sessions**.
6. Verify every generated session's date-based mesocycle assignment and special
   period indicators. Verify no duplicate occurrence on repeated generation.
7. Open a session and observe the editable 30-minute warm-up. Delete it. Add
   Technik for 30 minutes, Scoring for 75, and Cool-down for 15; suggested offsets
   must be 0, 30, and 105 minutes. Autosave the complete 120-minute content.
8. Save the session as a template. Apply it to two other selected sessions using
   an explicit replacement preview. Verify content copies and untouched targets.
9. Wait for completed saves, restart the desktop app offline, and compare the
   complete saved business data, identifiers, relationships, and manual flags.
10. Back up and restore the store; repeat the restart comparison. Exercise a
    failed autosave and failed restore without accepting partial persistence.

This fixture provides deterministic dates, counts and observable results for
core planning acceptance. The former standalone requirements documents remain
available in Git history; their removal does not waive the release gates above.

## Release validation record

Retain evidence for each acceptance run. A harness smoke, mocked browser check,
automated disk-reopen test or build proves only its stated scope; none substitutes
for untested native dialogs, printing or installed platform acceptance.

```text
Release / workflow:
Test date, commit and dirty worktree state:
Requirements covered:
Decisions/documentation updated:
Actual commands and results:
Windows version, architecture, native/package/restart evidence:
macOS version, architecture, native/package/restart evidence:
Linux distribution, architecture, package format, native/package/restart evidence:
Migration, failure, and preservation checks:
Earlier acceptance checks re-run:
Evidence locations:
Outstanding checks or defects:
Completion gate: passed / pending
```

## Versioned welcome wizard acceptance

Use a fresh isolated store and the real main window. Capture the first page,
verify all six headings and body texts, navigate forward and backward, and check
the first/last button states and page counter. Check a small desktop window and
reduced-motion preferences. Verify focus remains inside the modal, Escape closes
it, focus returns to the main application and backdrop clicks do not dismiss it.

Close on an intermediate page, restart the process with the same data directory
and verify the dialog stays hidden. Repeat in a separate fresh run with the final
action and the close button. Open a PDF viewer and verify it has no welcome dialog.
The infrastructure smoke must dismiss the initial wizard before creating its cycle
and assert the wizard remains absent after restart.

For a version-increase check, acknowledge version 1, then build with
`WELCOME_MODAL_VERSION` increased to 2 and restart against the same isolated test
store. Verify the wizard reappears from page 1 and stays hidden after dismissal and
another restart. Record the temporary build configuration; restore the source
constant afterwards. Do not edit SQLite or call IPC directly as a substitute for
this UI acceptance check. Verify restoring a training backup does not reset the
acknowledgment.

Automated tests separately cover version comparison, monotonic acknowledgments,
invalid input, read/write failures and retry, old database upgrades and backup
independence. Label injected failures separately from native UI evidence. Native
keyboard/focus and packaged Windows/macOS/Linux behavior remain platform gates;
WebDriver checks alone do not establish them.

### Welcome wizard validation record — 2026-10-31

Tested the implementation on Fedora Linux 44, x86_64, with WebKitGTK, against
base commit `609a88f` plus the uncommitted welcome implementation. Independent
Angular and Rust reviews completed within two rounds each; the Rust preservation
evidence gap and the observed last-page button focus loss were corrected.

- `pnpm test`: 192 tests passed; `pnpm build`: passed.
- `pnpm rust:test`: 46 tests passed; `pnpm rust:check` and `pnpm rust:format`: passed.
- `pnpm explore:test`: 5 tests passed; touched-file Prettier and
  `git diff --check`: passed.
- `pnpm explore build` and `pnpm explore:smoke --native`: passed, including initial
  welcome dismissal, hidden-after-restart behavior, cycle persistence, native
  backup cancellation/save and window-manager close/reopen. Local evidence run:
  `6dc4a683-11ee-40cc-832e-c9638c83b32d`.
- Additional isolated native runs exercised all six pages, back/forward, final
  dismissal, intermediate-page native Escape, restart persistence and 800x600
  rendering. Evidence includes run `f7c44fa7-dec3-4d7f-a5fc-583b1b311b23`.
- A temporary version-2 build reopened the wizard at page 1 against the same
  acknowledged version-1 store. The persistent final button retained keyboard
  focus; final acknowledgment and a process restart kept the wizard hidden.
  The source constant was restored to 1 after this acceptance check, and a final
  native rebuild confirmed that acknowledgment 2 suppresses the dialog for
  version 1 as well.
- Native backup restoration during this run was canceled after desktop picker
  path autocompletion interfered with automated input; preference independence
  through both backup readers and recovery is covered by the Rust tests, not
  established by that canceled UI attempt.

The final constant-1 build passed `pnpm explore:smoke --native` again in local run
`8bd626f5-bedd-45ff-ae5b-259065b569c2`. Opening the real training-plan A4 PDF and
switching to its separate viewer confirmed no welcome dialog in that window;
the viewer screenshot was inspected. All managed test applications were stopped.

Windows/macOS, installed packages and screen-reader acceptance remain pending.
This scoped feature evidence does not establish complete product release acceptance.

For content PDFs, add a mixed-orientation A4 document and a second attachment
separated by an unattached block. Reorder the blocks, export both session layouts
and check the references, headings, page order, rotation and margins. Cancel
replacement and try an oversized file and a multi-page file with a non-A4 page.
Verify the previous preview survives. Restart after autosave and check the marker,
then export/import a template or cycle and inspect the PDF in the imported copy.

## Local MCP acceptance (Issue 27)

Build the native exploration executable and start an isolated run as described
above. In **Einstellungen → MCP**, check the disabled state, **Lesen** and the
enabled authentication default. Enable MCP and save. Check the displayed
`http://localhost:39227/mcp` endpoint and that a token is generated. Confirm
with the OS socket listing that the application listens on `127.0.0.1:39227`.
If the port is already in use, check the bind error and retry after it is free.

Use a logged-in Codex CLI for the client smoke test. Copy the test token from the
isolated app and place it in a temporary process environment variable named
`ANKERZUG_MCP_TOKEN`. Keep its value out of command arguments, screenshots and
logs. From a temporary working directory without project instructions, run:

```sh
codex exec --ephemeral --ignore-user-config --skip-git-repo-check --sandbox read-only --json \
  -c 'mcp_servers.ankerzug.url="http://localhost:39227/mcp"' \
  -c 'mcp_servers.ankerzug.bearer_token_env_var="ANKERZUG_MCP_TOKEN"' \
  -c 'mcp_servers.ankerzug.required=true' \
  'Confirm the discovered Ankerzug MCP tool and call get_version without arguments. Report its structured result.'
```

Verify that `tools/list` includes `get_version` with an empty input schema.
Check the read-only annotations on `list_macrocycles`, `list_mesocycles`,
`list_training_sessions`, `list_training_templates`, `list_competitions`,
`list_special_periods`, `list_training_slots`,
`list_individual_training_plans`, `list_individual_training_tasks` and the
three planning previews. Check the write annotation on
`apply_planning_preview` and its required `previewId`, `expectedRevision`
and `confirmed` fields.
The trace should contain a successful `mcp_tool_call` for
`get_version` with no arguments and structured content containing just
`version`. Compare it with the running application's version in **Info**.
Confirm that the tool works in both **Lesen** and **Lesen und Schreiben**.
Confirm that the read-only `list_recent_diagnostics` tool is discoverable in both
modes. Read `ankerzug://support/fehlerhilfe` before enabling diagnostic sharing.
Verify that the tool denies access while the **Fehlerdiagnosen für MCP freigeben**
setting is off. In authenticated write mode queue a games import for an absent
`.spiele.json` package and select the action to read and review it in Ankerzug.
After the missing-file error, enable diagnostic sharing and save. Call the tool
with `limit: 1` and verify the app version and the `mcp-game-import-review`
event. Check that the event contains only the UTC timestamp, operation and code in
both response representations. Switch to **Lesen** and repeat. Restart and verify
that the saved permission remains enabled and the event buffer is empty. Revoke
the permission, save and verify that the call is denied again. Repeat with
authentication disabled to verify that this also blocks access.

Run concurrent calls with distinct JSON-RPC IDs and verify both replies.
Verify that `import_training_session` returns a tool error in read-only mode.
With authenticated read-write access, prepare the MCP import directory from
**Einstellungen → MCP** and copy `fixtures/templates-package-v1.json` to it.
Call the tool with the basename and valid macrocycle and session IDs. Verify
that cancellation leaves the plan unchanged, then queue it again, click
**Paket prüfen** and append the blocks. Verify the appointment and template
library are unchanged. Restart after autosave and verify the imported block is
present. Try a different package type, a filename with a path component and a
stale preview. Each must fail without changing the plan.

Copy `fixtures/games-package-v1.json` into that directory as
`games.spiele.json` and call `import_training_games` with that basename. Verify
that the request is rejected in read-only mode and while another import awaits
review. In authenticated read-write mode, open the preview and cancel.
Submit again, approve the game, and restart after autosave. Verify a single new
game with a new identifier and its PDF attachment. Check that the input file
still exists.

With the same authenticated client in each access mode, list the resources
and read `ankerzug://domain/trainingsplanung`,
`ankerzug://domain/trainingseinheiten` and `ankerzug://domain/belastungsplanung`.
Verify that each returns German text with MIME type `text/markdown` and that an
unknown resource URI returns a protocol error. Start a fresh Codex CLI session
and ask “Wie plant Ankerzug zwischen zwei nahen A-Wettkämpfen?” without naming
MCP or the URI. Check the trace for a successful `resources/read` of
`ankerzug://domain/trainingsplanung` before any other source is consulted.
Verify that the answer describes the configurable WP/UWV proposal.

In the isolated workspace, save a dated macrocycle with a VP2, a future
A-priority competition, configured school holidays and several training
sessions. Include a completed Elementetraining block about Bogengriff and
planned, cancelled and moved dates. Check the following with the authenticated
client against the dates and statuses shown in Ankerzug.

- With the name-sharing setting cleared, save an individual plan with a fictional
  archer name and an open dated task. Append the task to a session block. Query
  the plan and the tasks using its `archerPlanId`; verify the planned fields,
  dates and status in both MCP response representations. Check that the name,
  task text and copied block text are absent. Try passing `shareArcherNames: true`
  in the tool arguments and verify validation rejects it.
- Select **Schützennamen und Planungstexte für MCP freigeben** and save. Repeat the
  queries with the valid token and verify the name, task text and copied block
  text are available. Restart and confirm that the explicit permission persists.
- Ask what is scheduled tomorrow and on next Tuesday. A cancelled or moved
  origin alone does not count as a session taking place.
- Request a summary of the next two weeks and ask whether a session next week
  is scheduled and whether its contents are individually planned.
- Save a training template with a distinct name, an exercise block and a
  planned duration. Query `list_training_templates` with its session type.
  Verify the duration and block timing in both MCP response representations.
  Verify that the name, description and exercise text appear with sharing
  enabled and are omitted with sharing disabled.
- Query `list_training_sessions` with `from` set to the local date,
  `status: "planned"` and `individuallyPlanned: false`. Check that it finds
  upcoming sessions whose contents still need planning, including sessions
  with copied blocks if their content-planning flag is still false.
- Ask for the last completed Elementetraining about Bogengriff, the end of VP2,
  the next school holidays, the next A competition and the active macrocycle's
  end date. Verify the tool trace and the dates in the answer.
- In the tool calls, cross a range boundary, try an invalid date and request
  a page with `limit: 1` followed by its `nextOffset`. Save an edit, restart
  the isolated application and confirm the same query sees the edited record.
- Clear the name-sharing option and save. Verify that names and free text are
  omitted again and session full-text search reports that permission is required.
  Grant sharing again before testing the authentication switch. Turning off
  authentication and saving clears the sharing option and the unauthenticated
  client receives only the restricted projection. Re-enabling authentication
  leaves sharing off until the user expressly grants it again.

With authentication active, verify 401 without a credential or with an invalid
credential. Rotate the token and verify the old value returns 401 and the copied
new value works. Edit and save a token, then verify that clearing the field while
authentication is active produces a validation error. Turn off authentication,
verify **Ihr MCP Endpunkt ist ungeschützt** appears in red, and repeat the
smoke with the Codex bearer-token option omitted. Verify a request carrying an
Origin header still returns 403.

Restart through the exploration CLI and verify the enabled state, endpoint, mode,
authentication and token survive. Disable MCP and confirm that the port stops
accepting connections. Re-enable, quit the app and confirm the port closes.
Run the ordinary exploration restart smoke as well. Use an isolated test token
and release it from the shell environment when finished.

The production build embeds the SDK and uses each platform's system webview and
clipboard. Check the locked CI packaging matrix and repeat the native smoke on
installed Windows, macOS and Linux builds for release acceptance. On Linux,
include the clipboard session types targeted by the distribution, including X11
and supported Wayland compositors.

### Conversational session creation and PDF

Use an isolated native workspace with a macrocycle and a recurring slot.
In authenticated **Lesen und Schreiben** mode, ask the connected client to
plan a session for tomorrow and confirm a proposed date and time. Also try an
exact time without a slot and check that the client asks before creating a
manual session. Verify that suspended and excluded occurrences are absent from
suggestions. Finish the draft with ordered blocks including a break and check
the appointment, contents and block times in the app after restarting it.

Repeat for the same appointment. Decline replacement and compare the saved
session. Approve replacement and verify the same appointment ID and status
with the updated blocks. Change the workspace after the appointment lookup,
then submit the older revision and verify that the call requests a fresh check.
Check that read-only access denies the write.

After saving, decline the PDF once, then request it and check that the client
asks for portrait or landscape before export. With planning-text sharing off,
verify the export is denied. With it enabled, export both orientations and
check that each named A4 PDF has the expected page dimensions and saved contents. Open the attachment directly
from the intended chat client and record whether it exposes the embedded
resource as a downloadable PDF.

### Individual training over MCP

In an isolated native workspace, create a macrocycle and enable authenticated
**Lesen und Schreiben** with planning-text sharing. Confirm an archer profile,
create it with `create_individual_training_plan`, then use the returned
`archerPlanId` to create a confirmed task with `create_individual_training_task`.
Check that the task is open in the desktop Individualtraining view and with
`list_individual_training_tasks`. Restart and verify both records and their IDs.
Try a duplicate name, a reversed date range, a plan ID from another cycle and
calls without confirmation. Verify that read-only access and disabled planning-text
sharing deny writes and that rejected calls leave the plan unchanged.

### Macrocycle planning from an empty workspace

Build the real native application with `pnpm explore build`, start a fresh run
and enable authenticated **Lesen und Schreiben** in **Einstellungen → MCP**.
Use the isolated endpoint and token as described above. Keep the fixture data,
trace, screenshots and SQLite database in the exploration run, with the token
out of evidence. On a host already using the fixed MCP port, use a separate
test environment. On Linux, a private network namespace with loopback and
access to the test display can isolate the endpoint. Run the application,
exploration client and MCP calls in the same namespace. Keep native dialog smoke
separate if the desktop dialog backend requires the regular user session.

Use the default saved planning template. Read
`ankerzug://domain/trainingsplanung` and `ankerzug://domain/trainingseinheiten`
with the connected client. For each acceptance, show the final preview and
obtain explicit confirmation before calling `apply_planning_preview` with
its `previewId`, `expectedRevision` and `confirmed: true`. Record the
committed revision and returned IDs.

1. Call `preview_macrocycle` with the contents of
   [fixtures/mcp-planning.json](fixtures/mcp-planning.json) as arguments.
   Verify that the persisted workspace is empty before acceptance. Accept the
   preview and use `list_macrocycles`, `list_competitions`,
   `list_special_periods` and `list_training_slots` to check the new cycle,
   resolved main competition and Tuesday retained slot. Verify that the end
   date remains 2027-03-03, after the main event on 2027-02-28. Try a call in
   **Lesen** and verify that it cannot write. After returning to write access
   create a fresh preview for any pending decision. Check that results with
   planning-text sharing off omit fixture names while preserving permitted
   structural fields.
2. Call `preview_mesocycles` with the saved `macrocycleId`. Compare the
   proposal with the desktop phase preview and dismiss the desktop preview.
   Check these inclusive dates and verify that the B event adds no split.

   | Phase | Start      | End        |
   | ----- | ---------- | ---------- |
   | VP1   | 2027-01-04 | 2027-01-17 |
   | VP2   | 2027-01-18 | 2027-02-07 |
   | WP    | 2027-02-08 | 2027-02-21 |
   | UWV   | 2027-02-22 | 2027-02-28 |
   | UEP   | 2027-03-01 | 2027-03-03 |

   Accept via MCP and compare the saved phases and target IDs with
   `list_mesocycles`.

3. Call `preview_training_schedule` with `macrocycleId` and a small `limit`,
   such as 5. Continue using the same `previewId` and each `nextOffset`.
   Compare against the desktop date preview and dismiss the desktop preview.
   Check stable row IDs and counts across repeated pages. Expect 17 rows,
   15 selected for 1,323 minutes, and 63 minutes on 2027-02-09. The skip on
   2027-02-11 has reason `retainedSlotFilter` and the skip on 2027-03-02 has
   reason `periodSuspended`. Accept the defaults. Retry the identical
   confirmation and verify the same result and a single revision increment.
   Confirm 15 saved records and their phases through `list_training_sessions`.
4. Call `find_training_session_appointments` with the same `macrocycleId`,
   `from` and `to` both set to `2027-02-25` and `startTime: "18:00"`.
   The exact appointment belongs to UWV and suggests volume 1, intensity 2
   and competition specificity 5. Check the stored values separately.
   Confirm the session draft and call `create_training_session` with
   [fixtures/mcp-training-session.json](fixtures/mcp-training-session.json)
   plus the matching `macrocycleId`, `expectedRevision` and
   `target: { kind: "existing", sessionId }` from the exact lookup. Include
   `confirmOverwrite: true` in the target only after explicit authorization
   when the appointment requires it. Verify the same session ID, 90 minutes,
   UWV phase ID, profile 1/2/5 and `plannedArrows: { total: 48, partial: 48 }`.
   Repeat with a fresh exact lookup and the required overwrite confirmation,
   omitting `plannedArrowCount` from the pause block. Verify a `null` total
   and a partial sum of 48, then restore the explicit zero if checking the
   complete total in the final PDF.
5. Wait for the save, restart the app using `pnpm explore restart` and
   re-read the cycle, phases, slots and sessions through MCP. Compare their
   IDs, assignments, profile, blocks and totals with the saved results.
   An earlier preview ID must be unavailable. If an acceptance outcome is
   unknown after restart, verify these saved records first.
6. If the trainer declines the PDF, verify no export call occurs. With
   consent, choose the A4 orientation and call
   `export_training_session_pdf` with `macrocycleId`, `sessionId` and the
   selected `orientation`. Verify denial with planning-text sharing off.
   With sharing enabled, inspect the embedded PDF and saved contents. Use
   `pdfinfo` or the desktop PDF viewer to check dimensions of about
   595 × 842 points in portrait or 842 × 595 in landscape. Record file
   dimensions and whether the intended client can download it.

### Continue an existing macrocycle

Use the saved fixture cycle in the same isolated run. Open a phase preview and
verify that applying it requires an explicit replacement decision. Inspect its
retained phases and old and proposed assignments, including further assignment
pages. Continue with `previewId` and `replacement: "replace"` after approval.
Try a phase profile edit using `edits` keyed by `phaseId`. Verify that the
edited draft receives a new ID and that an earlier version cannot be applied.
Leave the edited draft unapplied so the schedule test starts from the original
saved phases and appointments.
In a compatibility fixture with an existing manually assigned phase and
mesocycle goal reference, verify that both references survive replacement.

For regeneration, start from the 15 accepted appointments. Edit the
2027-01-05 occurrence with `create_training_session` and an exact lookup,
giving it concrete training content. Also create an explicitly confirmed
manual session on 2027-01-06 at 20:00. Use `preview_macrocycle` with
`macrocycleId` and `changes` to move the Tuesday slot to 20:00, add a Friday
slot at 18:00 valid only on 2027-01-08, and add an unavailable suspended
period from 2027-01-07 through 2027-01-08. Verify schedule impact and accept
the inputs. Verify that `preview_training_schedule` rejects initial mode and
proposes regeneration.

Compare its conflict and reason data with the desktop regeneration preview.
The edited 2027-01-05 session requires a decision, the manual session offers
only `keep`, and the untouched 2027-01-07 session is proposed for removal.
Check the two saved exclusions and the suppressed Friday slot separately.
The suppressed row reports `temporarySuppression` without
`willPersistExclusion`. Verify that an unresolved preview cannot be accepted
and an invalid override of the manual row is denied. Submit
`overrides: [{ rowId, choice: "keep" }]` for the edited session and confirm
the new preview. Check that the old ID is refused and the effective edited
time stays 18:00. After restart, check that the edited content and manual
session remain, the untouched suspended session was removed and the two
saved exclusions persist without a new Friday exclusion. Where present in
the fixture, compare cancelled and moved records and linked replacements
before and after regeneration.

For the batch profile opt-in, use a separate initial preview with
`acceptSuggestedProfile: true` and verify that the chosen values match the
effective phase and date. Regenerate again after a slot adjustment and
verify that saved dimension values are preserved. For a realistic paging
check, use a separate eight-year cycle with two weekly slots, record timings
on the first and last pages and submit a compact override by the last page's
`rowId`. Keep arguments under 16 KiB, and report page and apply times against
the native transport timeout.

Record the tested revision, OS, webview, tool trace, fixture and before and
after screenshots. This workflow exercises the native build and SQLite
restart on the tested host. Use the
[release acceptance gates](#release-acceptance-gates) for packaged and
cross-platform checks.

### macOS MCP validation — 2026-11-28

On Apple Silicon macOS 26.7.3, the native exploration executable passed the
regular SQLite restart smoke. An isolated transport run covered missing and
invalid credentials, rejection of browser origins, and parallel requests.
The listener was observed on IPv4 loopback only. The isolated run
verified bind failure and retry, access mode enforcement, token rotation and
editing, clipboard copy, the unauthenticated warning, persistence after restart
and socket closure on disable and quit. The CLI evidence and screenshot were
retained in the isolated exploration run directory. The locked macOS debug
build also produced an Apple Silicon `Ankerzug.app` with the exploration
feature disabled. Interactive acceptance on Windows and Linux remains pending.

For the version-tool revision, native `tools/list` returned only
`get_version`, and parallel parameterless calls returned the version shown
in **Info** in both access modes. Codex CLI 0.171.0-alpha.13.2 completed a
`get_version` call with empty arguments and structured content
`{"version":"0.2.2"}`. The isolated test build used loopback port 39228 to
avoid the running installation. Direct HTTP checks used bearer authentication.
The CLI call succeeded with authentication disabled on the isolated build
after the CLI's authenticated startup attempts returned 401.
