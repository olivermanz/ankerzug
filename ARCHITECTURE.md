# Application Architecture

## Scope and governing decisions

Ankerzug is a local desktop application built with Angular, Rust, and Tauri for Windows, macOS, and Linux. The approved technologies are defined in TECHSTACK.md; product scope and compatibility contracts are documented below, with acceptance workflows in EXPLORATORY_TESTING.md. The former standalone requirements documents remain available in Git history.

- Angular conducts business operations and owns domain rules.
- Rust owns the local database and all create, read, update, and delete (CRUD) operations.
- Angular and Rust communicate using business models.
- Rust mappers translate between persistence models and business models.
- SQLite with bundled rusqlite stores versioned workspace aggregates; see the implementation contract below.

## Group and individual planning scope

The business model describes a shared group plan and, within each macrocycle,
optional plans for named archers. Load profiles, arrow quantities, durations and
free-text descriptions are planned instructions. Individual measurements,
performance/results evaluation, goal-achievement tracking and measured-load
recommendations are outside scope. Group session status describes the group
appointment. Individual task status describes progress on a planned assignment.
Material scope is planned topics/shared equipment.

The weekly comparison and structured-goal UI has been removed. The strict v2
serialization contract remains unchanged. Superseded fields and protection
behavior are retained
as compatibility details until a safe code adaptation. Preserve existing stored
values, backups and recovery. Group views and summaries use the shared plan.

## Retired weekly comparison and structured-goal features — 2026-10-07

Navigation and templates no longer expose `weeks` or `goals` screens. Their
component helpers and service CRUD methods are removed, as are structured goal
lists in mesocycle details and timeline previews. Calendar weeks, planned phase
summaries, quantities, phase load dimensions and free-text descriptions remain.
`WeeklyRecord`, `TrainingGoal` and their macrocycle arrays retain the existing
TypeScript/Rust contract and validation. No schema or backup version changes.
Existing profile-dependent suggestions/warnings and goal-reference handling
remain for compatibility; removing their influence would require a separate
planning-behavior change. Retained records continue through autosave, recovery
and both backup readers.

## Responsibility split

| Layer | Responsibilities |
| --- | --- |
| Angular components | User interaction, form binding, and rendering |
| Angular business services | Use cases, domain validation, calculations, planning rules, and orchestration of CRUD calls |
| Business models | Domain vocabulary and data exchanged between Angular and Rust |
| Angular data-access services | Typed Tauri calls, response handling, and translating transport failures into application errors |
| Rust command handlers | Deserialize inputs, validate boundary data, delegate CRUD requests, and serialize results |
| Rust CRUD services and repositories | Database queries, writes, transactions, and persistence integrity |
| Rust persistence mappers | Convert persistence models to business models and business models to persistence data |
| Local database | Durable storage and database constraints |

Business rules belong in Angular services rather than components or Rust repositories. Rust performs structural validation and enforces storage integrity, including valid references, uniqueness, and transaction consistency. Rust does not calculate training plans or duplicate Angular domain rules.

## Layer flow

```mermaid
flowchart TD
    UI[Angular components] --> Business[Angular business services]
    Business --> Access[Angular data-access services]
    Access <-->|Business models through Tauri commands| Commands[Rust command handlers]
    Commands --> CRUD[Rust CRUD services]
    CRUD --> Mappers[Persistence mappers]
    CRUD --> Repositories[Rust repositories]
    Mappers <-->|Persistence models| Repositories
    Repositories --> DB[(Local database)]
```

Components call business services. Business services operate on business models and use data-access services to load or save data. Angular has no direct database access and does not receive database rows, SQL, or ORM entities.

## Business operations in Angular

Angular business services implement operations such as:

- Creating and editing a macrocycle, including validation of its planning dates.
- Suggesting mesocycles and applying training-load rules.
- Expanding recurring training slots into dated training sessions.
- Assigning sessions to mesocycles and considering holidays and special periods.
- Copying training content and applying templates.

Keep calculations and transformations in testable TypeScript functions where practical. Services orchestrate these functions, persistence calls, and application state.

A business operation reads the required business models, validates the intended change, computes the result, and submits the changes to Rust. Rust stores those results and returns the persisted business models, including generated identifiers where applicable. Angular updates the visible state after successful persistence or explicitly rolls back an optimistic update on failure.

## Business model contract

The business model is the shared conceptual contract between Angular and Rust, represented by matching TypeScript types and serializable Rust structs. It is not a shared in-memory object or a database entity.

- Use domain concepts such as macrocycle, mesocycle, training slot, training session, and training content.
- Exchange plain serializable data through Tauri commands. Keep Angular framework objects and Rust/database implementation types out of the contract.
- Define consistent field names, identifiers, enum values, optional fields, and collection shapes on both sides.
- Represent identifiers as strings at the boundary. Define date-only values as YYYY-MM-DD strings; distinguish these from local times and timestamp values explicitly.
- Use explicit create/update input types where persisted identifiers or backend-managed fields must not be supplied by the caller.
- Reads, creates, and updates return business models; deletes return a documented acknowledgement. Define typed error responses for invalid input, missing records, conflicts, and storage failures.
- Update both language representations together when the contract changes. Automated type generation may be considered later, within the dependency policy in TECHSTACK.md.

Business models may contain domain-oriented relationships and calculated values that do not map directly to columns. Document which values are persisted and which Angular derives. UI-only state, such as selection or expanded panels, stays in Angular.

## Persistence models and mappers

Persistence models exist only in Rust and describe storage details such as table fields, foreign keys, and database-specific representations.

Mappers provide explicit conversions:

- Persistence model to business model when loading records.
- Business create/update input to persistence data when writing records.

Mapping handles naming differences, date/enum conversion, nullability, and storage representation. It must not generate training plans, choose mesocycle assignments, or apply other business policies. Invalid stored values produce explicit mapping errors rather than silent defaults.

Repositories query and write persistence models. CRUD services coordinate repositories and mappers and return business models to command handlers. Schema changes and migrations stay in Rust. A storage-schema change must not leak into Angular unless the business contract itself changes.

## CRUD and transaction boundary

Rust exposes explicit, typed CRUD commands for the required domain resources. Read commands may support documented filters and pagination. Do not expose arbitrary SQL or unrestricted database access to Angular.

A single database transaction cannot span multiple independent frontend command calls. When a business operation must save several related changes atomically, provide a typed batch CRUD command or aggregate-save command in Rust.

Angular determines the intended changes; Rust applies the supplied changes in one transaction and rolls back the entire write on failure. The batch command provides persistence coordination and does not perform business planning. Define conflict handling for writes that could overwrite newer data before introducing concurrent editing.

## Example: generating training sessions

1. Angular loads the macrocycle, mesocycles, recurring slots, and relevant special periods as business models.
2. An Angular business service validates the inputs, generates dated sessions, and assigns their mesocycles.
   The preview uses the slot's scheduling and organizational defaults. New sessions
   start with no training blocks. Preview edits and protected trainer decisions
   remain intact. Historical slot classification and camp-only fields remain stored.
3. Angular submits the resulting session-create inputs through its data-access service.
4. Rust validates the request structure and references, maps the inputs to persistence models, and inserts the batch in one transaction.
5. Rust maps the saved records back to business models and returns them.
6. Angular displays the saved sessions. If persistence fails, it reports the error without presenting the batch as successfully saved.

## Validation strategy

When implementation begins:

- Test Angular domain rules and business operations independently of Tauri and the database.
- Test Angular data-access services against the agreed command and error contracts.
- Test Rust mappers, CRUD behavior, database constraints, migrations, and transaction rollback with the selected database.
- Verify contract serialization across the TypeScript/Rust boundary, including optional values, enums, identifiers, and dates.
- Validate complete workflows and local persistence on Windows, macOS, and Linux.

Dependency decisions and versions are recorded in TECHSTACK.md.

## Revised training-planning implementation

The application implements the version-2 aggregate and planning policies described
below. Repeatable acceptance and outstanding native release gates are maintained
in [EXPLORATORY_TESTING.md](EXPLORATORY_TESTING.md). Product release labels are
independent of database schema, backup and exchange-format versions.
Native installed/offline/restart acceptance on all three platforms remains open.
Angular owns configurable planning, summaries and warnings; Rust owns strict
version readers, conversion, reference validation and transactional storage.
The pre-release simplification below is historical and superseded by this contract.

## MVP implementation contract

`src/app/models.ts` and `src-tauri/src/models.rs` define the matching serializable
version-2 contract. `fixtures/workspace-v2.json` is shared by TypeScript and Rust tests;
`fixtures/workspace-v1.json` remains immutable migration/backup input.
The workspace boundary exposes typed operations:

- `load_workspace() -> Snapshot { revision, workspace }`.
- `save_workspace({ input: { expectedRevision, workspace } }) -> Snapshot`.
- `create_backup() -> string | null` (the trainer-selected backup file location, or cancellation).
- `restore_backup({ contents, expectedRevision }) -> Snapshot`.
- `recover_previous({ expectedRevision }) -> Snapshot`.
- `read_game_attachments({ ids }) -> AttachmentBytes[]` for an explicit viewer or package export.

`Workspace` owns macrocycles and global templates. Template navigation and editing
are available without a selected or existing macrocycle. New workspaces start
with an empty template collection; loading does not seed templates or alter
existing templates. A macrocycle owns competitions with A/B/C priorities, its main A competition
reference, independent end date, periods, phases, slots, sessions, compatibility
weekly profiles/scoped goals, proposal/warning decisions and
generation exclusions.
Contents are ordered arrays owned by sessions/templates. This implements ownership
without leaking persistence entities. IDs are UUID strings assigned by Angular
when preparing a new aggregate; input revision is never trusted as the stored
revision. Empty optional text is `""`; optional numeric values and absent phase/slot
references are `null`. Arrays are always present. All dates are ISO date-only
strings and local times are `HH:mm`. Derived counts, warnings, selection and previews
are never stored. Migrated mesocycle `legacyArrowCount` retains its original 0-100 meaning as
internal compatibility metadata; it has no editor field. Nullable
Mesozycles store independent volume and specificity 1-5 scales. Intensity is not an
editable mesocycle value; historical values remain compatibility data and do not affect
new session suggestions. Session profiles use independent volume, intensity and
specificity scales. Templates retain these fields for data compatibility. Absolute session/block
planned arrow counts are nullable u32 integers (0-4294967295), matching
TypeScript bounds. The unchanged v2 DTO also contains superseded measurement
fields and goal statuses; these are compatibility data, not the target model.
Mesocycles store a `color` enum (`grey`, `lightGreen`, `darkGreen`, `blue`,
`orange`, `red`), independent of phase type. New manual/proposed phases default to
`grey`; Rust defaults missing colors in existing v2 documents/backups and v1
conversion to `grey`, while rejecting unknown or null colors. No schema or backup
version change is needed for this additive field. The editor displays German
labels and uses the selected color for the card marker.
SQLite schema v12 stores six training areas in `training_areas`. The current
`session_types` catalog stores concrete unit types (Einheitentypen) with a nullable
`training_area_id` foreign key. The shared [training areas](src/app/training-areas.json)
and [unit types](src/app/unit-types.json) seeds define stable UUIDs. Established
unit types keep their UUIDs. Angular receives both catalogs in the workspace
snapshot. **Trainingsbereiche** settings save six colors atomically with the
workspace revision. Older workspaces start with the seeded area palette. The
gray used for blocks without an area is a presentation color.
The optional mesocycle field `trainingAreaTargets` stores an ordered list of
`{ trainingAreaId, percent }` in the workspace document. Each catalog area may
appear once. Targets accept 0 through 100 with up to two decimal places. They
may sum to at most 100. Older documents and backups without the field have an
empty list. Workspace autosave, backup and macrocycle exchange carry the field
with the phase and require no format or SQLite schema change.

Schema v11 introduced `content_category_refs.fk_category` as a foreign key to
the unit type. The key combines owner kind, owner ID and block ID, so session,
template and generation baseline blocks retain separate references. Schema v12
validates old references, migrates block and task codes and rebuilds those
references in the same transaction. The document retains portable `category`
text. Empty and unrecognized strings have null references. Rust validates the
references on load and updates them atomically on save and restore.

Sessions, slots, templates and generation baselines carry the historical
`sessionType` field for compatibility. New blank records use the historical wire
default `BAT`. Individual tasks still use `sessionType` for their concrete unit
type. Backups and recovery snapshots carry both the current
`trainingAreaColors` map and the historical `sessionTypeColors` map.
Older documents with missing maps receive the corresponding seeded palette.
Present incomplete or invalid maps are rejected. The seed in
[session-types.json](src/app/session-types.json) remains available for legacy
palette handling and migrations.
**Mesozyklen** contains the shared phase template and its warning
parameters.
Completion is the `completed` status; no separate completion boolean exists.

`PlannerService` owns business operations and serialized autosave; `planning.ts`
contains deterministic functions. Components bind forms, navigation, confirmation
and preview state. DataAccessService wraps only explicit typed IPC operations.
Errors have `code` (`invalidInput`, `conflict`, `storage`, `invalidStoredValue`) and
`message`. Deserialization errors from Tauri are normalized as transport failures.

The current SQLite schema is `user_version=12`. Business documents remain version 2.
Backup container versions are independent. In the original SQLite `user_version=2` layout, the private
`StoredDocument` validates schema, safe integer revision and business payload.
A version-1 upgrade validates and converts every live and recovery document before
rebuilding both tables in the same immediate transaction. IDs, revisions, names,
manual flags, contents and origin exclusions survive. Old realization/taper
instances remain separate UWVs targeted at the migrated main competition;
foundation maps to VP1, build to VP2, specific to WP, realization/taper to UWV,
and recovery to UEP, preserving their IDs, dates and names;
repeated WP/UWV instances are numbered chronologically. Unknown historic load
values remain null, old arrow values become legacy metadata and endDate includes
retained record endpoints. Migration notes explain the compatibility mapping and
profiles requiring trainer review; the mapping does not assert equivalent loads.
Old category text is retained where area mappings are ambiguous. New cycles default
their end date to the main competition date; a migrated end date must not truncate
retained phases, sessions or special periods. Failed conversion leaves original
live and recovery documents, revisions and schema versions unchanged.
`legacy.rs` contains the strict v1 DTO reader, original structural validator and
explicit conversion boundary; Angular never converts persistence payloads.
Corrupt/future data fails without replacement. The aggregate and backup size limit is 200 MiB.

SQLite `user_version=3` keeps game-PDF bytes in a private `game_attachments` BLOB table.
The workspace document and ordinary autosave contain attachment metadata only; newly selected
or imported bytes are submitted once with the matching aggregate save. Reads for viewing and
game-package export fetch only the requested attachment IDs. Backups and recovery snapshots
still include complete attachment bytes, while the v2-to-v3 migration atomically extracts
existing document bytes into the BLOB table before replacing the document payload.

SQLite `user_version=4` retires planned shared-equipment changes and material warnings.
The v3-to-v4 upgrade normalizes live and recovery payloads in one immediate transaction,
discarding only those retired fields. Training-content material remains free text.

Every workspace write uses `BEGIN IMMEDIATE`, compares the expected revision, and replaces
the entire aggregate atomically. An older window's write is rejected. Autosave
captures a deep copy, serializes requests, tracks edits during an in-flight write,
and never replaces newer form values with an old response. Invalid and failed
edits remain in the UI. Closing the native window flushes pending changes; the
user must confirm discarding a failed write.

### Backup and recovery

New backups are Deflate-compressed `*.ankerzug.zip` archives. The UTF-8
`backup.json` manifest has `formatVersion: 4` and contains the complete workspace
with attachment metadata and no embedded PDF bytes. Each referenced ID maps to
one archive entry `attachments/<lowercase hex of the UTF-8 ID>.pdf`. Encoding the
ID also supports older workspaces whose IDs are not UUIDs. Display filenames
remain in the manifest. The manifest limit is 200 MiB. Per-PDF limits are
5 MiB for games and 1 MB for training content. Archives can contain at most
20,000 distinct PDFs and 4 GiB of uncompressed PDF bytes.

Rust owns both native file dialogs and the file handles. Export reads a
consistent SQLite snapshot one PDF at a time and replaces the selected file
only after the temporary sibling ZIP has been completed and synced.
Restore recognizes ZIP formats 3 and 4 and legacy JSON by content. Existing v1 JSON uses
explicit conversion, and v2 JSON uses the existing normalization and validation
path. Their 200 MiB file limit remains in effect. Future formats are rejected.

For ZIP restore, Rust validates the manifest and archive index and returns a
preview containing counts and PDF metadata. After confirmation Angular requests
each PDF individually and applies the existing PDF rendering and page-size
checks. Rust validates actual entry sizes and CRC on read, stages those exact
bytes in a private temporary file and uses them in the restore transaction.
Duplicate, missing and unexpected entries are rejected. The selected paths and
ZIP bytes stay in Rust. Canceling either dialog leaves the workspace untouched.

Restore checks the expected revision and commits the workspace, attachments,
and previous state in one transaction. SQLite schema v7 adds a marker on
`recovery` and a `recovery_attachments` table for new snapshots. SQLite copies
the prior BLOBs directly and stores the previous workspace metadata separately.
Existing recovery rows retain their inline JSON bytes and remain readable.
`recover_previous` restores the latest copy and saves the current state for
recovery in turn. Any failed restore rolls back workspace and recovery together.

## Individual training plans

Each macrocycle may contain an ordered `individualPlans` collection. An archer
plan has a string ID, a name unique within its macrocycle after trimming, a
bow class of up to 120 Unicode characters, and one of the eight supported age
classes. Names are matched case-sensitively. Tasks have their own IDs, use the
concrete unit types, and carry a required title of up to 120 Unicode
characters, an optional description, optional start and end dates, and an
optional integer planned arrow count from 0 to 5000. The description uses the
existing text field, with an empty string for omitted descriptions. The
task status is `open`, `started`, or `completed`, with new tasks defaulting
to `open`. Task order follows the array, independently of dates. The overview
derives date spans, active task counts, and warnings for dates outside the
macrocycle. A task may have either date independently. If both are supplied,
the start must be on or before the end.
In the add-task view, the one-, two-, and four-week presets fill both dates.
The start is the end date of the last task with an end date in the archer's
list order, or the macrocycle start if no task has an end date. The end is
7, 14, or 28 calendar days after that start.
New tasks stay in the form until the trainer selects **Speichern**. Cancelling
discards the draft. Existing tasks continue to save valid changes as they are made.
The task list and individual training PDF use the task title. New tasks and
tasks loaded from older data without a title default to **Aufgabe**.
The session content editor can append individual training tasks to a content
block. It uses the first open or started task in each archer's list for the
current macrocycle and lists the archers alphabetically. Each entry contains the
archer's name, task title and description on separate lines, with a blank line
between entries.

SQLite schema v8 adds private archer-plan and task tables. Rust hydrates the
workspace from a consistent read, maps array order to stored ordinals, and uses
the existing revision-checked transaction for writes. The live document holds
non-default titles by task ID, leaving the v8 table layout unchanged. Backup and recovery
serialize the complete business workspace, including the task order. Older
workspaces and backups with an absent collection load as empty. Macrocycle
packages containing archer plans use format 4, with versions 1 through 3 still
supported for their original content. Imports assign fresh archer-plan and
task IDs alongside the other imported IDs. The ZIP container and business
data versions stay at 3 and 2 respectively.

Angular selects the next cycle by the earliest start on or after the
source cycle's end date. On confirmation, it moves open and started tasks as a
single workspace write. Tasks retain their IDs, dates, and relative order.
The destination profile wins a same-name match, and its existing tasks come
before the moved tasks. The source retains its profiles and completed tasks.

The dedicated A4 portrait PDF includes the archer's name and ordered tasks.
Below each task title, the unit type is left-aligned and the dates and arrow
count are right-aligned on the same row. The description is followed by four
unlabelled writing lines. The date bounds default to the
earliest known start and latest known end among open or started tasks. Filtering
uses inclusive overlap. A task with one date uses that date for both endpoints.
Tasks with neither date follow the undated checkbox. The default status selection
includes open and started tasks. The export waits for successful persistence and
opens the existing PDF viewer. Group-readable exports use the shared plan.

## MVP planning policy

- Date intervals include both endpoints. Date iteration uses UTC day arithmetic,
  while slot start times remain local wall-clock strings (including DST weeks).
- Phase proposals use an ordered catalog of editable phase definitions. Each entry
  owns its stable code, label, role, proposal order/weight, default profile and
  applicable phase warning/template parameters; shared warning thresholds remain
  explicitly cross-phase. The shipped catalog preserves VP1, VP2, WP, UWV and UEP
  semantics, while entries such as VP3 or WP2 require no UI or Rust shape change.
  Legacy fixed records are normalized before strict validation and saved in catalog
  form after the next successful write. Phase proposals use editable weights, UWV maximum duration, short-cycle and
  close-peak thresholds. Whole days are allocated by largest fractional remainder
  with chronological tie order. Zero-length phases are omitted and explained.
  Close A peaks continue WP/UWV; same-day A events share one UWV targeted at the
  first event in deterministic date/ID order. B/C events do not restart preparation.
  End dates after the last A peak receive UEP. All starter values are editable
  recommendations, not DSB rules; the technical horizon remains 3660 days.
- VP1/VP2/WP/UWV/UEP are manually available with target editing.
  Repeated phases retain internal sequence metadata; the editor exposes no instance-number field. A null
  UWV target warns; dangling competition, goal, phase and slot references fail.
  Replacing phases requires deliberate confirmation and previews every assignment.
  Phases referenced by manual sessions or phase goals are retained; overlaps warn.
- Holiday modes use normal/reduced/suspended/camp and retain unchanged as a manual
  no-change policy. School holidays initially use normal with visible mode guidance;
  no youth profile is inferred from free text. Reduced periods may explicitly retain
  slots and/or set remaining duration percent. No configuration means a visible
  reduced marker. Suspended periods initially deselect rows; trainer overrides
  remain possible. Camp-only slots run in explicitly configured camp periods.
- Slot generation starts with zero blocks. Phase/week content and load
  suggestions require apply/dismiss decisions keyed by their context.
  Opening a session does not change it.
- Historical mesocycle `defaultTemplateId` values remain compatibility data in
  older v2 documents and both backup readers without a schema-version change.
  They are neither edited nor applied to sessions. Previous-session reuse copies
  planned contents only and keeps target date, duration, profile and status
  and clears copied compatibility observations.
  Content suggestions append a chosen phase/week alternative; optional profile
  application fills only unknown dimensions, preserving trainer values.
- Monday weeks aggregate each session once. Explicit session arrow counts take
  precedence; otherwise only complete block sums are totals. Incomplete block
  values contribute visible partial sums with session coverage. Moved origins
  are omitted; cancelled plans remain visible. Target summaries use current
  planned values and never multiply them by
  group membership. Legacy measurement/snapshot handling remains compatibility
  behavior in unchanged code, not an obligation for new planning views.
- Templates copy type, block planning values and retained compatibility data with new
  IDs and independent arrays. Template application preserves the target session's
  volume, intensity, specificity and organizational appointment status.
- Structured goals are retained only for compatibility; no goal CRUD or display
  workflow remains. Existing reference transformations continue to maintain storage
  integrity during phase/session operations. Planned load/content/phase gaps warn
  using visible configured thresholds. Shared-equipment change records and their
  warnings are retired by the v3-to-v4 migration described above.
  Acknowledgements store context keys, not calculated messages; unchanged context
  stays suppressed, changed context is evaluated again. Warnings never block saves.
- Slot occurrence identity is the original slot ID plus date, independent of edits to
  the generated session. A manually created session uses `manual:<session ID>`
  in the existing occurrence identity field. Manual sessions have no source slot,
  start with empty contents, and can coexist with generated slots at the same time.
  Their creation form defaults to today within the cycle or to the cycle start.
  It suggests the unique mesocycle covering the date and warns about dates outside
  the cycle and overlapping configured special periods, without changing duration.
  Creation uses the revision-checked aggregate save. A failed save keeps the
  input in the form and rolls back the new entry in memory so retry or cancellation
  cannot leave a duplicate. Deleting a manual session does not add an exclusion.
  Detached generated sessions retain their slot occurrence identity and exclusion behavior.
- Persisted exclusions prevent deleted or unchecked slot dates from being resurrected. Initial generation and unchanged regeneration are idempotent.
  `regeneration.ts` recomputes all source occurrences, compares existing origins,
  and previews additions, updates, removals, exclusions, assignments and conflicts.
  A stale preview is rejected by comparing its source snapshot to the current cycle.
  Accepted changes use the same validated, revision-checked aggregate save.
  Source-disabled/obsolete dates do not create permanent deletion exclusions;
  deliberately declined new dates do. Detached sessions survive regeneration.
- Optional `generationBaseline` records an independent copy of generated planning
  fields and contents, distinct from legacy snapshot metadata. This additive
  field stays within the unreleased v2 contract: missing/null baselines are accepted,
  absent values are omitted on Rust serialization, and v1/v2 readers remain supported.
  Historical snapshot content IDs and phase references are metadata, not live entities.
  No baseline is fabricated for migrated or older v2 sessions; they are protected.
  Manual flags, deviations from baseline, goals, suggestions and organizational
  status protect sessions. Existing compatibility safeguards also protect legacy
  data. Conflicts require explicit keep/apply choices; eligible planned sessions
  can accept scheduling/assignment changes, preserving
  their contents and load decisions. Sessions with stored blocks or protected edits
  are retained when regeneration would remove them. Keeping an automatic change
  or overriding an assignment records a trainer decision. Scheduling updates keep
  session, block and legacy classification identities. Destructive removals
  require confirmation; broader undo remains deferred product scope.
- Bulk session deletion confirms the selected count once and applies the existing
  single-session deletion semantics, including compatibility goal cleanup and
  occurrence exclusions, through the revision-checked aggregate save.
- Deleting a phase clears references and retains sessions. Slot deletion either
  retains all sessions or deletes only untouched generated sessions, as explicitly
  selected; retained sessions lose their slot reference but keep origin identity.
  Deleting a macrocycle removes its owned aggregate, preserving global templates.
- `manuallyModified` tracks trainer edits; `individuallyPlanned` tracks edited
  contents or template application.
  Template copies have independent content IDs. Empty-only mode fills zero-block
  sessions; append shifts offsets by the last block's end and extends duration to
  cover the appended template. Replace/append/empty targets are previewed as a
  table showing targets, block counts and duration changes; replacements require confirmation.
  The session editor warns about gaps and overlaps between blocks. Blocks can
  extend beyond the session's planned duration without a warning.

## Date-field presentation

New macrocycle drafts start on the latest end date in the workspace when a
macrocycle already exists. The draft's planning end and main competition date
both default to six calendar months after the start, using the last day of the
target month when needed. The draft dates remain editable.

All nine planning date fields use the shared standalone `DateFieldComponent`,
implemented with Angular, HTML and CSS. Its ControlValueAccessor displays German
`DD.MM.YYYY` text and accepts both that format and pasted ISO dates. Valid edits
emit the existing ISO date-only contract; calendar selection does not introduce
local timestamps or timezone conversions. The component reuses the pure domain
calendar-date validator. Unfinished or impossible typed values stay invalid in the
form and are rejected by workspace validation before autosave, including optional
slot dates, rather than silently clearing a previously entered date.

The month popup provides Monday-first weeks, selected/today indicators, month
navigation, clear/today controls, arrow/Home/End/PageUp/PageDown navigation, and
Escape dismissal with focus restoration. Popup navigation alone does not change
the model. The control handles disabled Angular forms and labels/errors for
assistive technology. No UI library or additional dependency was introduced.

## Historical version-1 pre-release data contract

Macrocycles omit description, bow class and performance level; the main competition
omits type, distance and target/format. Mesocycles omit intensity 1-5 and target
volume. `intensityPercent` becomes `arrowCount` with unchanged optional integer
0-100 validation. Sessions omit location, intensity, specificity and expected
volume and add an editable `name` string, initially copied from the training slot.
Slot and competition locations, mesocycle specificity and session notes,
and descriptions on mesocycles/templates retain their existing responsibilities.

TypeScript, Rust and the shared version-1 backup fixture change together. At that earlier stage there
was no deployed schema to support. The version-2 implementation above now converts
this strict version-1 format explicitly; no silent aliases are used.
Existing development payloads with removed fields fail explicit validation.

## Simplified session and content editors

Session editors omit planned arrows. Session and template editors omit
volume/intensity/specificity controls.
Session and template content editors omit subcategory, exercise reference and planned
arrow counts/load. Both content editors expose `notes` as a multiline “Anmerkungen”
editor with a maximum of 400 characters. Hidden planning fields remain stored.
Superseded measurement fields remain
solely for storage and backup compatibility; the target does not expose or evaluate
them. Blocks expose `material` as a free-text string and the existing `content` as a
large multiline “Inhalte” editor. Copies, templates and generation baselines retain
all three strings. Rust defaults missing
`material` to an empty string when reading existing v2 documents and backups or
converted v1 data; new payloads serialize it explicitly. Schema/backup version 2
and both backup readers remain unchanged.

### Library editors

Training games and session templates open in editor views within their existing
library tabs. Angular keeps the overview mounted while editing and restores its
scroll position, controls and trigger focus on return. The view switch respects
the system's reduced-motion preference and uses local UI state. New records are
held as drafts until explicitly saved. Once added to the workspace, they remain
open in the editor and use the same autosave and retry path as existing records.

## Consecutive content timing and pauses

Angular derives `startOffsetMinutes` from ordered block durations: the first starts
at zero and each subsequent block starts at the previous end. Session and template
editors omit start inputs. Loading/restoring/recovering a workspace and editing it
normalizes block offsets, including generation baselines, while retaining IDs,
order, durations and compatibility data. Template application also derives consecutive
offsets. Historical snapshot offsets are derived metadata under this rule.
The existing category contract adds `Pause`, displayed in the block type selector.
Pauses have a positive planned duration and participate in timing like other
blocks. Rust accepts the new category and keeps
structural validation; timing calculations remain in Angular.

## Training areas and unit types

A block may have a concrete unit type, and that type may belong to one
training area. The six areas and the current unit types are defined in
[TEMPLATE_IMPORT_FORMAT.md](TEMPLATE_IMPORT_FORMAT.md). New blocks begin with
an empty type. Copying blocks or applying a template retains their concrete types.

Angular sums positive planned block minutes by area. Every named area tied for
the largest positive total is leading. Untyped, unknown and unassigned blocks
contribute to the gray segment in the session diagram. They cannot lead.
The mesocycle overview combines planned and completed sessions and calculates
its actual shares using only block minutes assigned to a named training area.
Unplanned gaps and the overall appointment duration contribute zero minutes.
The competition-specific phase warning requires a positive-duration `WKT`
block in an eligible planned or completed session.

Schema upgrades, recovery, ZIP and both legacy JSON backups, and template and
macrocycle imports apply the documented historical aliases before remapping
retired codes. Blocks keep their IDs, order, timing and other values even when
their types converge. The historical `areas` arrays are preserved across the
same boundaries. Newly authored records initialize them to `[]`. They are
independent of the current catalog and derived areas.

## Session PDF export boundary

The early requirement-30.2 slice exports one selected training session.
`PlannerService` waits for successful autosave, captures a detached business-model
snapshot and loads the A4 renderer on demand. The renderer owns text wrapping,
ordered block timings and pagination; it never changes stored offsets or planning
values. PDF text uses the bundled Noto Sans font. The presentation uses time panels and continued-block labels to structure the plan.
In the landscape layout, the time column shows each block's clock-time range
above its duration and cumulative elapsed minutes.
Unsupported glyphs fail explicitly.

`DataAccessService.exportSessionPdf(filename, bytes)` wraps
`export_session_pdf({ filename, bytes }) -> void`. Rust validates a safe suggested
PDF filename and a PDF payload capped at 20 MB, then opens the viewer directly.
Both `export_session_pdf` and the PDF branch of `export_plan_file` delegate to
`pdf_export::export_pdf`. PDF plan export returns null after opening; its frontend
reports viewer success rather than interpreting this as file-dialog cancellation.
No Save As dialog or filesystem write is part of opening a PDF.

The shared operation opens a uniquely labelled Tauri window at the embedded
`index.html?pdfViewer` entry. Each export creates its own window. The backend holds
the generated bytes and filename in a window-scoped in-memory map;
`read_pdf_viewer()` derives the key from the calling window, never a supplied path
or identifier. Closing the window removes its entry; failed window creation also
removes it and reports an error.

**Speichern unter …** in the viewer calls `save_pdf_viewer() -> string | null`.
Rust derives the document from the calling window, opens the native Save As dialog
on a blocking worker, and writes only the user-selected PDF path. Cancellation
returns null; storage failures use the existing `AppError` contract. A temporary
sibling file is synced before replacement so failed writes preserve an existing
destination. Saving does not reopen or replace the viewer; cancellation or failure
leaves it printable. No frontend filesystem paths or general filesystem permissions
are accepted. Exports are presentation documents, not restorable backups; the
workspace schema and backup versions are unchanged.

The viewer bootstraps a separate standalone Angular component and loads the local
PDF.js legacy renderer/worker on demand. It renders the exported bytes as 150-dpi
A4 page canvases and enables **Drucken** only after every page is rendered.
The button and Ctrl/Cmd+P call the window-scoped native Tauri print command;
this uses the WebView print operation and reliably opens the dialog on macOS.
Print CSS hides controls and places each page on a separate A4 sheet without
additional margins. Loading or rendering failures disable printing and ask the trainer to restart the PDF export. The viewer does not load or modify the workspace. Worker assets and
the Apache-2.0 license are embedded; CSP permits same-origin workers and asset
requests. No additional native plugin permissions are required.

## Mesocycle timeline operations

`timeline.ts` computes detached, validated previews for date boundaries, split,
merge, insertion and deletion. A source fingerprint rejects previews after any
cycle edit. The component renders previews and assignment choices; PlannerService
applies phases, goals and assignments together through the existing revision-checked
workspace autosave. No IPC, schema or backup version changes are required.

Dates are inclusive. Splitting keeps the original ID and goals on the first part,
creates a new ID for the second, and copies profile, description, compatibility
metadata and training-area targets. Legacy load values retain their original
meaning. Merging requires chronological neighbors with exactly adjacent dates,
keeps all first-phase settings and ID, and transfers the second phase's goals and
assigned sessions to the first. Insertion requires a gap before the next phase,
leaves neighbors intact, and creates a grey VP1 phase with unknown load values
and an empty training-area target list. Deletion promotes scoped goals to
macrocycle scope and initially leaves affected sessions unassigned.

Other automatic assignments follow unique date matches; existing manual assignments
remain selected when their phase survives. Every assignment is editable before
application. Changed assignments become manual decisions for regeneration; baseline
references remain historical metadata. Contents, compatibility data, session/slot identities,
exclusions and templates remain intact. Spatial planning warnings, including retained
assignments outside phase dates, remain ignorable. Invalid ranges and missing live
references block application. Persistence failures retain the intended transformation
for retry and expose the existing failed autosave state. Historical per-phase
template defaults follow the compatibility policy above and are not applied to sessions.


## Derived planning views

`planning-views.ts` provides persistence-independent session filtering, calendar
ranges/navigation and mesocycle planning summaries.
`PlanningViewsComponent` renders the month/week calendar and
mesocycle detail; AppComponent renders the filtered table and owns navigation to
its existing session editor. All views use the same live business aggregate and
emit business objects, never storage rows. Calendar mode/anchor and table filters
are transient UI state; returning from the editor preserves them.

Filters combine phase, source slot, inclusive start/end dates, organizational
status, individually planned content and leading training area. Calendar and list
views display all tied leading areas.
Sorting uses ISO dates followed by local HH:mm and stable identifiers. Calendar
weeks begin on Monday, include neighboring month days and mark dates outside the
macrocycle. Mesocycle ribbons span their inclusive dates in each visible week;
continuations have square ends and overlapping phases use separate grid rows.
`calendarWeeks` derives these spans without changing phase or session data.
Date-only calculations/formatting use UTC to avoid timezone drift;
local appointment times are displayed as stored, without timestamp conversion.

Phase totals include planned and completed sessions. Planned appointment duration comes from the
current session; an explicit planned arrow count takes precedence over content
counts. Complete content counts are summed once; incomplete content counts retain
partial totals and coverage, and no entries are distinct from a known zero.
The overview shows metadata with inclusive duration and two stacked composition
bars on the same 0–100% scale. The upper bar uses muted colors and the configured
target shares. Unallocated target space stays empty. The lower bar uses the
training area colors and shares of planned block minutes. Both bars follow the
training area catalog order, with unassigned content last. Shares are available
to assistive technology through segment labels. The editor validates target
drafts on blur and blocks navigation while any draft is invalid. Autosave
receives the changes to a phase once its targets are valid.
It has no date-positioned elements and therefore does not restore the removed
macrocycle timeline.
Compatibility observations, original-plan snapshots, legacy 0-100 phase values
and goal-achievement fields do not participate in these summaries. Periods overlap
phase intervals inclusively; competitions use their dates. Structured goals are
not included in detail summaries. Derived views require no storage migration.

## Macrocycle exchange and readable exports

A macrocycle package is `{ kind: "ankerzug-macrocycle", formatVersion,
dataVersion: 2, cycle: MacroCycle, templates: Template[], games?: Game[] }`.
Format 1 carries cycles without game closure or individual training plans.
Format 2 adds game closure. Format 3 supports individual training plans and
optional game closure. Format 4 carries the current unit types in individual
tasks, with the same aggregate shape. Package versions are independent of product releases
and backup versions. Include the complete cycle,
compatibility records, generation baselines/exclusions and templates referenced
by mesocycle defaults. Copies already embedded in sessions remain independent.
Rust deserializes strictly and validates this closed business-model aggregate;
unknown versions/fields, malformed values and dangling references fail explicitly.

Angular constructs an import preview, assigns fresh IDs to all imported entities
and remaps main/target competitions, default templates, session phase/slot links,
retained slots, scoped compatibility goals and generation snapshots. Generated
slot@date origins and exclusions follow the remapped slot IDs. Manual occurrence
identities follow the remapped session IDs. Historical slot origins without a live
reference remain historical. The preview lists collisions and ID
mappings. Imported cycles/templates are appended, never replace existing records.
A stale preview fails. The existing revision-checked aggregate save commits the
import atomically; failed writes retain the intended import for explicit retry.

Native commands `read_macrocycle_package`, `validate_macrocycle_package` and
`export_plan_file` exchange typed business packages or bytes, never paths supplied
by Angular. Rust opens scoped dialogs, limits reads/writes to 20 MB and writes via
synced temporary sibling files. Cancellation returns null; errors use AppError.
Export waits for successful autosave and renders a detached plan snapshot.

Markdown, CSV, plan PDF and the print view show shared planned data, competitions,
phases, special periods, session/block instructions, material and trainer notes.
Readable plans include derived leading training areas.
They omit retired goals, individual measurements and results. CSV uses UTF-8 BOM,
quoted semicolon fields and protection against spreadsheet formula interpretation.
Readable exports are not backups or lossless import formats.

ICS uses CRLF, UTF-8 octet-aware folding, escaped TEXT, stable cycle/entity UIDs
and a UTC export DTSTAMP. Sessions use floating local DTSTART and planned-duration
DURATION; competitions use DATE DTSTART (one day). Cancelled and moved origins
use STATUS:CANCELLED; completed describes the appointment and exports CONFIRMED.
There is no timezone conversion or UTC guess, including at DST boundaries. Importing
an ICS file is calendar-client behavior, not synchronization; deleted records are
absent rather than exported as cancellation tombstones.


## Standalone training-session template exchange

A template package is `{ kind: "ankerzug-templates", formatVersion: 1,
dataVersion: 2, templates: Template[] }`, with at least one complete template.
Users export one template or all current templates independently of a macrocycle.
Rust strictly validates package versions, template/block IDs, values and enums.
`read_template_package` opens a native file picker; `export_plan_file` accepts
format `templates` and validates the same package before saving. Both use a
100 MiB limit, scoped dialogs, UTF-8 handling and safe file replacement.

Angular previews template names/counts and identifier collisions, remaps every
imported template/block ID, and appends independent copies with the existing
revision-checked aggregate save. Existing template defaults and session copies
remain untouched. Stale previews fail; cancelled imports do not write; failed
saves retain intended copies for retry. Package contents preserve all planning,
material/free-text and compatibility fields. Storage/schema and backup readers
remain unchanged. Training-game storage, attachment lifecycle and exchange
contracts are documented in the following section.

## Version 1.1 game contracts (2026-10-07)

Workspace adds an optional `games` collection, defaulting to empty in existing
v2 documents. Content adds optional `gameId`; absent/null means no selection.
`Game` exchanges string ID/name/description, boolean `single` and `team` flags (at least one true), four
integer ratings (`effort`, `fun`, `duration`, `competitionProximity`) and an
`attachments` array of `{ id, filename, bytes: number[] }`. Rust stores this entire
aggregate in the existing SQLite transaction; attachments have no external path.
Empty collections and absent references are omitted from Rust serialization to
preserve old fixtures. Schema/backup version 2 and transactional v1 conversion
remain supported. Older strict readers reject new fields rather than discard them.

The exclusive game `kind` is retired. When reading stored workspaces, recovery
records or backups, its presence causes it to be removed and both `single` and
`team` to be set to true, irrespective of its former value. New games default
to both forms; subsequent edits retain the selected flags. This is a hard reset
of the former classification, with no database migration or version increment.
New exchange packages require both boolean flags; old game-kind packages must
be regenerated. The package envelope `kind` remains unchanged.

Game packages use `kind: ankerzug-games`, format/data versions 1/2 and `games`.
Macrocycle/template packages with game closure use format version 2 (data version
2); format version 1 remains accepted only without game data. Closure includes
session contents, generation baselines and exported template contents. Import
remaps all game/attachment IDs and block references, appends independent copies,
and uses the existing revision-checked aggregate write. Angular validates all
PDF pages before showing the preview. Retry after a failed save reuses the intended
aggregate rather than creating a second import. Native attachment selection returns
bytes and basename only; Angular supplies fresh IDs after usability validation.
PDF viewing uses the existing window-scoped byte contract, with per-page print
sizes derived from the PDF dimensions instead of forcing attachment pages to A4.

Game deletion removes selected games and their attachments and clears their `gameId`
references in templates, session contents and generation baselines in one existing
aggregate save. The blocks and all other planning/compatibility fields are retained.
Failed saves retain the intended deletion for the normal retry workflow.

## Optional native exploration infrastructure

The `exploration` Cargo feature registers an embedded loopback WebDriver server
and frontend diagnostic capture. It requires a dedicated absolute storage path
and explicit port; normal builds contain neither the driver nor the override.
The Node CLI builds into a separate target directory and drives real Angular
forms, Tauri IPC and SQLite. The optional Linux desktop adapter handles app-owned
native dialogs and real window-manager closure. No business rule or persistence
command is replaced for testing. See [EXPLORATORY_TESTING.md](EXPLORATORY_TESTING.md)
for evidence, remaining OS-dialog boundaries and acceptance charters.


## Versioned welcome wizard

The main Angular application opens a six-page German welcome dialog when the
locally acknowledged version is absent or lower than `WELCOME_MODAL_VERSION`.
The constant starts at 1 and changes deliberately for important announcements,
independently of application releases, SQLite schema, business data and exchange
formats. Separate PDF viewer windows never initialize this workflow.

`WelcomeService` owns the version comparison and acknowledgment state; the
standalone dialog owns rendering, navigation and focus. Closing through the close
button, Escape or the final action acknowledges the current version. Displaying
the dialog and navigating pages do not acknowledge it. A failed acknowledgment
allows dismissal but leaves a visible retry action; a failed initial read also
reports an error and supports retry without blocking training planning.

Typed commands `load_welcome_modal_version() -> number | null` and
`acknowledge_welcome_modal({ version }) -> number` use the existing error contract.
Versions are positive unsigned 32-bit integers. SQLite schema v6 adds a private
singleton `app_preferences` table with `welcome_modal_version`; an absent row means
unseen. The v5-to-v6 migration is transactional and does not rewrite workspace or
recovery data. Acknowledgment stores the maximum of the existing and requested
versions atomically, so an older application cannot lower a newer acknowledgment.
Invalid stored values fail explicitly. Preferences do not participate in workspace
revisions, autosave, backup payloads, restore or recovery.

The dialog uses native HTML dialog semantics, keyboard focus containment and
restoration, a persistent close control, previous/next actions and a page counter.
Backdrop clicks do not dismiss it. Page transitions respect reduced motion. Each
page has one heading and a body of at most 300 characters. Progress describes
organizational session status, and AI import describes external conversion through
the existing import instructions rather than an embedded AI service. No dependency
or additional native permission is required.

## General settings

Settings opens on **Allgemein**, which stores **Ziele verwenden** through the typed
`load_use_goals() -> boolean` and `save_use_goals({ useGoals })` commands. SQLite
schema v9 adds the private singleton `general_preferences` table in one
transaction. The setting is enabled when the row is absent. The application loads
it on startup. Checkbox changes save immediately and persist across restarts.
Free-text goals appear in the session and template content editors and in both
session PDF layouts when enabled. The landscape layout assigns the goal column's
width to the content column while goals are hidden. Goals are hidden until the
setting loads successfully. Template application copies stored goal text in either
setting state. The setting is outside workspace revisions, backups, restore and recovery.

## External help

The sidebar's “Hilfe” action above “Info” calls the argument-free `open_help`
command. Rust opens only `https://www.ankerzug.net/help` in the system browser
using the platform handler (`start` on Windows, `open` on macOS, `xdg-open` on
Linux). Failures appear in the existing UI notice. No arbitrary URL or process
arguments cross IPC, and no dependency or plugin permission is added.

## PDFs attached to individual training contents

A content block in a session, template or generation baseline can carry one optional
`attachment` with an immutable ID and filename. Copies may share the same PDF.
Replacing a file allocates a new ID. The editor renders and validates every page
before accepting a selection (A4 in either orientation, ±5 mm per dimension,
at most 1,000,000 bytes). Draft template selections stay local to the draft.

Workspace reads and ordinary saves carry metadata. Newly selected bytes travel
in the existing save request alongside the metadata. Explicit previews, session
PDF exports, backups and portable packages can resolve the original bytes. Package
import assigns new IDs while preserving references shared within a package.
The two session PDF layouts number attachments in content order, then render
their pages below numbered headings at the end of the document.

## Local MCP proof of concept

The running desktop application can expose a stateless Streamable HTTP endpoint
at `http://localhost:39227/mcp`. Rust binds only IPv4 loopback and checks the
exact local Host and port. Requests carrying an Origin are rejected because the
endpoint serves native clients only. Rust checks the current Bearer token on
every request and rechecks after reading the body. HTTP is unencrypted on
loopback. The server uses one exchange per connection, up to 16 concurrent
connections and a 16 KiB request body limit. GET and DELETE return 405 because the
proof of concept uses finite POST exchanges without server-initiated streams or
MCP session IDs.

The Angular main window registers a dedicated Tauri channel after loading the
browser SDK. Rust sends the allowlisted HTTP headers, UTF-8 body, effective
access mode, effective name-sharing permission and a native correlation ID.
The Angular dispatcher reconstructs the web-standard request without making a
network call. The official TypeScript SDK registers the parameterless
`get_version` tool, saved planning queries, preview and acceptance tools,
session planning and PDF export, import requests and diagnostic reads.
The version handler reads the running application's version through Tauri's
existing app API and returns `{ version }` as structured content. Tool handlers
check access using the mode supplied through IPC. The caller cannot supply
that mode through HTTP. Internal tests exercise write denial with a handler
double. The SDK handles protocol validation,
2025-era initialization and modern per-request discovery. Angular returns the
finite response and its media type over a typed Tauri command. Rust returns
503 when the webview is unavailable and 504 after a five-second IPC timeout.
Pending requests are released on reply, timeout, window detach and shutdown.

The Angular dispatcher also registers three static German Markdown resources
under `ankerzug://domain/`: `trainingsplanung`, `trainingseinheiten` and
`belastungsplanung`. The Angular text loader embeds these product reference
files in the app bundle. Clients can list and read them in either access mode
through `resources/list` and `resources/read`. The server instructions direct
clients to read the matching resource first for Ankerzug training questions and
provide a URI and topic description for each. The resource URIs map to the
bundled text at build time, with no workspace or filesystem lookup when a client
reads a resource. Tool discovery also advertises the training-planning URI in the
version tool description.

The import resources under `ankerzug://import/trainingseinheit/` and
`ankerzug://import/trainingsspiele/` expose the existing skill instructions
(`skill`) and portable exchange references (`format`). Two selectable MCP prompts
include the corresponding resources. The chat converts the supplied source
document to an Ankerzug JSON package. Angular bundles the same source Markdown
used to build the standalone skill ZIPs. The desktop application embeds both
ZIPs in the native executable and saves the selected archive through a native
dialog in **Export & Import → KI-Import vorbereiten**. The download works
offline and has no dependency on the workspace or MCP.

### Macrocycle planning previews

The read tools calculate a detached draft from a persisted snapshot. Angular
uses the saved planning configuration and runs the same domain validation,
phase assignment, generation and regeneration as the desktop editor. Dates
use inclusive ISO date-only ranges, times use local `HH:mm` and durations use
minutes.

- `preview_macrocycle` accepts `newCycle` or `macrocycleId` with `changes`.
  A new cycle inherits the workspace planning template. The end date is
  independent of the main competition. Existing competitions, slots and
  special periods can receive targeted `add` and `update` operations. New
  entries use local `ref` values and saved entries use IDs. The main
  competition and retained-slot references resolve within the draft.
  The response reports overlaps, validation errors and schedule impact on
  saved sessions. Apply the inputs before previewing any resulting schedule
  changes. Omitted values remain saved, and the input API has no deletion
  operation.
- `preview_mesocycles` starts with `macrocycleId`. It returns phase dates,
  targets, profile fields, retained phases and paged old and proposed
  assignments. Continue with `previewId`, using `edits` keyed by `phaseId`
  to revise dates, types, targets or profile fields and `replacement: "replace"`
  to approve proposing replacement of saved phases. The shared desktop
  projection retains manually assigned phases and compatibility goal
  references. It leaves automatic assignments open for dates with several
  matching phases and reports gaps and overlaps.
- `preview_training_schedule` starts with `macrocycleId` and an optional
  `mode` of `initial` or `regeneration`. It returns whole-preview counts and
  paged rows with original, proposed and effective values, reason codes,
  choices and exclusion effects. Continue with `previewId` and use compact
  `overrides` keyed by `rowId`. Choose among the row's `allowedChoices`
  (`apply`, `keep` or `remove`) and change its phase, duration or type only
  when the shared scheduling rules allow it. Resolve conflicts before applying.
  The projection distinguishes `savedExclusion` from temporary suppression
  during regeneration and shows `willPersistExclusion` separately. The shared
  regeneration rules protect manual, cancelled and moved sessions, linked
  replacements, edited content and legacy references. An explicit
  `acceptSuggestedProfile` fills open load dimensions on selected new or
  automatically changed slot sessions using the effective phase and date.

Read further preview pages with `previewId` and set `offset` to the returned
`nextOffset`, nested under `assignments` for phase previews.
Ordering, row IDs and counts are stable across pages of the same draft.
Changing phase or schedule decisions issues a new preview ID and supersedes
the previous one. Decisions can therefore be spread over several requests
under the HTTP request limit, with a single final acceptance. The preview
uses the same planning-text permission as saved queries. It redacts saved
names, free text and custom codes from results, warnings and conflicts, and
rejects decisions that require hidden values.

The running Angular main window owns preview state across stateless requests.
Opaque IDs bind each draft to an action, macrocycle, persisted revision and
effective read/write and sharing context. Drafts and successful results have
separate limits of 16 entries and ten-minute expiry windows. Saving MCP
settings or rotating the credential invalidates this state. A restarted
application has no remembered previews.

`apply_planning_preview` requires authenticated read-write access and
`{ previewId, expectedRevision, confirmed: true }` after the trainer
explicitly confirms the final draft. Angular waits for pending autosaves,
rechecks the revision and access, validates the detached workspace candidate,
and saves it with the existing typed, revision-checked `save_workspace`
transaction. The response includes the committed revision, change counts,
IDs and affected-record lookup tools. Desktop publication occurs after save
and preserves newer unrelated edits. A failure leaves the proposal
unpublished and preserves local pending changes. No database or exchange
format migration is needed.

Concurrent applies of the same draft share an in-flight save. A successful
apply consumes the draft and allows an identical retry to return the recorded
outcome without another workspace change. A stale, superseded or expired
draft needs a new review. Angular checks the webview's four-second abort
signal before dispatching `save_workspace` to Tauri. After dispatch, the save
may commit even if the client disconnects or loses the reply. After a restart
or if the result is no longer available, verify the saved records with the
read tools before creating another draft.

### Single-session planning

The conversational workflow uses three tools and the instructions in
`ankerzug://domain/trainingseinheiten`. `find_training_session_appointments`
returns exact or date-range candidates from the persisted plan and Angular slot
generation, with the current workspace revision. Range suggestions omit
inactive appointments. An exact date and start time also expose inactive
appointments to support conflict resolution. Slot candidates respect exclusions
and configured special periods. The result distinguishes `saved`, `suggested`,
`unassigned` and `ambiguous` phase assignments and exposes candidate phase
IDs, the stored profile where applicable and a separate suggestion. A saved
phase takes precedence over date-based candidates. Names and custom types
follow the saved MCP planning-text permission.

`create_training_session` requires authenticated read-write access. The chat
collects the draft and asks for confirmation before submitting it. The typed
target distinguishes a slot occurrence, confirmed manual creation and an existing
session. Replacing a protected existing plan additionally requires explicit
overwrite confirmation. The Angular planner waits for outstanding autosaves,
checks the expected revision and current appointment, then validates and saves
one workspace change through the same detached, atomic path as preview
acceptance. The optional `mesocycleId` explicitly assigns a phase from the
same macrocycle or leaves the session unassigned with `null`.
`acceptSuggestedProfile` fills only open dimensions using the effective phase
and the configured week profile. Volume, intensity and competition specificity
remain independent 1–5 values. Planned arrow counts remain separate. The
response includes the saved phase, profile and full or partial arrow sum.
MCP appointment, template and session queries return `leadingTrainingAreas`.
Session and template lists can filter by `trainingAreaId`. Their former
`sessionType` response/filter is available for historical metadata. The
appointment lookup includes the current `blockTypes` catalog with area UUIDs.
Schedule previews return effective leading areas for existing blocks. Deprecated
`sessionType` arguments for group writes and schedule overrides are accepted
for older clients and have no planning effect. Individual task writes still use
the field to select a concrete type.
Updating a session retains its identity, appointment and status. Replacing
blocks with recorded actual data is rejected.

`export_training_session_pdf` requires the existing planning-text sharing
permission. It renders a saved session, including its existing PDF attachments,
with the same A4 portrait and landscape layouts and goal-display setting as the
desktop viewer. The tool requires the selected `orientation` (`portrait` or
`landscape`). The chat asks for the orientation after PDF consent if the user
has yet to choose it. The tool returns the file directly as an embedded MCP `application/pdf` resource using
the existing 20 MiB PDF limit. It also exposes a static MCP Apps component with
a download button. Supporting hosts save the file through the MCP Apps download
request. The component receives the existing tool result through the host.

The `import_training_session` tool accepts the filename of a single-template
`.vorlagen.json` package and the target macrocycle and session IDs. It queues a
request in the main window only in authenticated read-write mode. The local
user prepares the `mcp-import` directory under the app data directory from
**Einstellungen → MCP** and reviews the queued package in Ankerzug. Only the
local review action reads the file. The filename must be a basename starting
with an ASCII letter or digit and containing only ASCII letters, digits, dots,
hyphens and underscores. Rust rejects linked paths outside the import directory
and uses the native package parser and size limit. No file is deleted.

Angular checks the package and attachments using the existing template import
logic. On confirmation, the existing template application rules append or
replace blocks in the selected session while retaining its appointment. The
import creates no library template. Packaged game dependencies are copied with
new identifiers as part of the same workspace save. A changed workspace
invalidates a prepared preview. Requests are held in memory and can be
cancelled without altering the plan. Authentication off gives MCP read access.

The `import_training_games` tool uses the same queue and import directory. It
accepts a `.spiele.json` basename and uses the existing native game package
parser, Angular PDF validation and game import preview. Confirming creates
independent copies and saves them with their attachments. Cancelling leaves
the workspace untouched. Only one MCP import request can await review.

The saved planning queries read a fresh persisted business snapshot through the
existing typed Angular data-access service. Each call filters and projects the
snapshot in Angular. Both access modes can call these tools without changing
the plan. Unsaved editor changes are visible after autosave commits them.

| Tool                             | Saved data                                     | Additional filters                |
| -------------------------------- | ---------------------------------------------- | --------------------------------- |
| `list_macrocycles`               | Cycle dates and main competition ID            |                                   |
| `list_mesocycles`                | Phase dates, profile and priorities            | `phaseType`                       |
| `list_training_sessions`         | Dates, times, status, phase, planned profile, arrow sums, planning flag and blocks | `status`, `trainingAreaId`, legacy `sessionType`, `individuallyPlanned`, `search` |
| `list_training_templates`        | Global template library, durations and blocks  | `trainingAreaId`, legacy `sessionType` |
| `list_competitions`              | Dates, priority, location and main marker      | `priority`                        |
| `list_special_periods`           | Dates, type and training policy                | `type`                            |
| `list_training_slots`            | Saved recurring slots, including weekday, start, duration, validity and camp restriction | |
| `list_individual_training_plans` | Archer plan ID, age class and task count        |                                   |
| `list_individual_training_tasks` | Planned tasks, dates, status and arrows         | `archerPlanId`, `status`          |

All nine accept optional `limit` (25 by default, up to 100) and `offset`.
Templates follow library order and are shared across macrocycles. Slots require
`macrocycleId` and follow plan order. The other seven queries accept optional
`macrocycleId`. Archer plans follow saved order.
The six dated tools also accept
inclusive ISO date-only `from` and `to` bounds and `order` (`asc` by default).
A date range matches session and competition dates and overlaps macrocycle,
mesocycle, special period and individual task intervals. A task with just one
date matches on that date. Undated tasks come last and appear only without date
bounds. Child records identify their owning macrocycle. Individual tasks identify
their archer plan and use the statuses `open`, `started` and `completed`.
`create_individual_training_plan` and `create_individual_training_task` append
one confirmed record to a selected macrocycle or archer plan. Both require
write access and permission to share planning text. They reuse desktop domain
validation and the revision-checked workspace save. The responses return IDs
and the saved revision. Tasks start open and are created independently of group
sessions. After a lost response, read the saved plan before retrying.
Session results include the recorded status even for cancellations and moved
origins. The optional boolean `individuallyPlanned` filters by the stored
content-planning flag independently of appointment status and block count.
Use `status: "planned"`, `from: today` and `individuallyPlanned: false` to find
upcoming sessions that still need content planning. MCP queries expose planned
data and omit measurements and attachments.

Archer names and user-entered planning text, including template names,
descriptions and block text, require the
user to select **Schützennamen und Planungstexte für MCP freigeben** in the main
window's MCP settings and save. This includes shared free text because copying
an individual task to a session block can embed a name in ordinary text. The
projection also withholds user-defined type codes and labels when sharing is off.
Session full-text search requires sharing and then matches all search terms
case-insensitively across the session and blocks. Tool arguments and HTTP headers
cannot grant sharing. Existing settings with no permission field and new
installations default to sharing off. Turning off authentication clears the
saved permission and all unauthenticated requests receive the restricted
projection. Revoking sharing affects subsequent requests, and Rust rejects a
name-enabled response if sharing was revoked or the request's credential changed
while the webview handled it. HTTP replies use `Cache-Control: no-store`.

The results include the app's local date as `today`, the total match count,
`items` and `nextOffset`. Clients can use `today` to resolve relative dates
and `nextOffset` to fetch more of the current selection. Each page uses the
snapshot available at the time of its request. Planning results are available
as structured content and JSON text. A failed storage read yields a tool error.

The bundled German resource `ankerzug://support/fehlerhilfe` explains app error
codes and MCP connection failures. The server advertises it through MCP
instructions and resource discovery in both access modes.

The read-only `list_recent_diagnostics` tool returns the running app version and
selected errors from the main window, newest first. It defaults to 10 events and
accepts an integer limit between 1 and 25. The main window keeps at most 25 events
in memory until it closes or reloads. The allowlist covers workspace and backup
operations, reading exchange packages, and local review and application of MCP
imports. Each event contains a UTC timestamp, a fixed operation identifier and an
allowlisted application error code or `operationFailed`. Native messages, paths,
credentials and plan data are excluded before the event is recorded.

Diagnostic sharing is off by default, including for settings files created
before the feature. A user can enable **Fehlerdiagnosen für MCP freigeben** under
**Einstellungen → MCP** and save with token authentication on. Rust checks the
saved permission and credential before dispatch and again before returning a
response. Turning off authentication clears the saved permission. The buffer
operates independently of sharing and has no persistent storage.

MCP is disabled by default, with read mode and token authentication selected.
The main window starts the listener if the saved preference is enabled. Saving
settings can start or stop the listener without restarting the application.
A bind failure is shown in the settings and saving again retries the bind.
Disabling MCP or exiting the app closes the listener and cancels active
connections. Changes to access mode and authentication apply to new requests
on the same endpoint. Version lookup makes no persistent changes.

MCP settings occupy a separate atomically replaced file in the per-user
application data directory. Unix enforces private file permissions and Windows
inherits the user-profile directory ACL. This proof of concept uses file access
controls for protection at rest. The editable token is available to the local
user account, including through the explicit copy action. Ankerzug requests
the platform's clipboard-history exclusion where supported. The settings file
is outside the SQLite workspace, its recovery snapshots, exports and backups.
Credentials are excluded from HTTP diagnostics and from the IPC request sent
to the dispatcher.
