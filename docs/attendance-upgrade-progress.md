# Attendance Upgrade Progress - Phase 01

## Verified findings
- Employee synchronization and assignment code remain separate from attendance event import.
- The persistent SQLite queue is receiving punches; production queue data contains deliveries marked `needs_review` with `invalid_timestamp` and unmapped punches.
- Queue payload timestamps showed the RS9n wall clock being trusted as an absolute UTC/offset timestamp, so valid terminal punches could be classified as future timestamps.
- Direct and hosted collectors both ACK a punch only after durable queue insertion, and hosted/direct delivery uses stable event IDs with ERP duplicate handling.
- CK uses UID 1-500 and AR uses UID 501-1000. Attendance reads are already company-scoped through the existing gateway.
- The Individual scans tab did not poll for newly delivered punches.

## Root cause
- `parsePunch` honored Z/UTC-style suffixes instead of consistently interpreting RS9n metadata as terminal wall-clock time in `Asia/Colombo`. This produced incorrect UTC instants and could trigger ERP `invalid_timestamp` receipts.

## Modified files
- `scripts/rs9n-protocol.mjs`
- `server/test/attendance-collector.test.js`
- `src/components/AttendanceWorkspace.tsx`
- `docs/attendance-upgrade-progress.md`

## Completed tests
- RS9n collector and route test: 8 tests passed.
- `npm run build`: TypeScript and Vite production build passed.
- Added parser coverage for packed, framed, gzip, Z-suffix and offset-suffix punch metadata.

## Remaining blockers
- No production database modification or deployment was performed.
- Existing queue entries already marked `needs_review` or `unmapped` require physical review or controlled replay before they can be reclassified.
- CK/AR employee UID assignments must be verified on the physical device.
- The terminal clock and RS9n push destination require physical confirmation.

## Context required for next phase
- Confirm one known CK punch and one known AR punch at the terminal display.
- Confirm terminal clock is `Asia/Colombo`.
- Confirm the live device `dev_id`, UID assignments and ERP attendance settings for both companies.

# Attendance Upgrade Progress - Phase 02

## Phase 02 verified findings
- CK and AR use the same `AttendanceWorkspace`, attendance routes, permissions, shifts, reports, payroll and synchronization UI.
- No separate AR-only component or company-specific gate was found.
- Attendance query keys include the active company ID, and individual scans already refresh every 15 seconds.
- The ERP import previously routed solely by UID range before looking at the device assignment. This could leave a legitimately mapped punch `unmapped` or conflict with the employee/company record.
- The active `attendance_assignments` row is now the authoritative mapping for a punch; UID ranges remain the fallback for unknown/unmapped punches and range validation.

## Phase 02 root cause
- No duplicate CK attendance implementation was missing. The parity gap was mainly import mapping precedence and the lack of a migration after Phase 01 for assignment-first routing.
- Company isolation is preserved by company-scoped query keys, API company headers, employee/attendance joins and existing RLS.

## Phase 02 implementation
- Added `20261220013000_validate_attendance_device_mapping.sql`.
- The import now:
  - maps by active/historical device assignment and employee company first;
  - rejects mapping/range conflicts as `identity_conflict`;
  - falls back to CK/AR UID range only when no assignment exists;
  - preserves stable event deduplication and unmapped review behavior.
- Added CK/AR UID and company-switch cache regression coverage.

## Phase 02 tests
- Final focused run: 31 tests passed across collector, attendance UID/payroll and unrestricted-access suites.
- Production build passed.
- Lint passed with existing Fast Refresh warnings.
- Browser `matchMedia` coverage was restored in the unrestricted-access test environment.

## Before/after feature parity
Before and after, both portals use the same shared attendance component. The difference is import correctness: CK and AR punches now use assignment-first routing, while unknown UIDs remain unmapped rather than being silently assigned.

## Remaining blockers
- No Supabase migration was applied to production.
- No physical RS9n verification was performed.
- Rejected historical records must not be replayed until UID assignments and terminal timestamps are verified.

# Attendance Upgrade Progress - Phase 03

## SDK capability matrix
| Capability | Verified command | Evidence | Request/response | Status | Physical verification |
|---|---|---|---|---|---|
| Realtime punch | `realtime_glog` | [scripts/rs9n-protocol.mjs](/home/binuthnenuka/Project/CK-AR-System-V2/scripts/rs9n-protocol.mjs) | JSON punch metadata, `OK`/`ERROR` | Implemented | Pending |
| Poll terminal command | `receive_cmd` | [scripts/rs9n-protocol.mjs](/home/binuthnenuka/Project/CK-AR-System-V2/scripts/rs9n-protocol.mjs) | Headers plus binary command body | Implemented | Pending |
| Correlate command result | `send_cmd_result` | [scripts/rs9n-protocol.mjs](/home/binuthnenuka/Project/CK-AR-System-V2/scripts/rs9n-protocol.mjs), [scripts/rs9n-profile-sync.mjs](/home/binuthnenuka/Project/CK-AR-System-V2/scripts/rs9n-profile-sync.mjs) | `trans_id`, `cmd_code`, `cmd_return_code`, bytes | Implemented | Pending |
| Retrieve enrolled UIDs | `GET_USER_ID_LIST` | Existing profile sync and packaged SDK PHP | Zero body; segmented length-prefixed response | Implemented | Pending |
| Retrieve user profile | `GET_USER_INFO` | Existing profile sync and packaged SDK PHP | Length-prefixed JSON, optional enrollment blocks | Implemented | Pending |
| Create/update employee metadata | `SET_USER_INFO` | Existing profile sync and packaged SDK PHP | Complete BSComm payload; preserves existing tail for renames | Implemented with readback | Pending |
| Historical attendance range | `GET_LOG_DATA` | Packaged SDK PHP archive and `admin.php` | `{"begin_time":"YYYYMMDDHHMMSS","end_time":"..."}` | Reusable parser added; not executed | Pending |
| Enrollment callback | `realtime_enroll_data` | Protocol allowlist and SDK archive | Binary callback; excluded from punch storage | Recognized | Pending |
| Device status/storage/serial/firmware/time | Not verified | No complete response format in repository evidence | None verified | Unsupported in this phase | Pending |
| Set device clock/timezone | `SET_TIME` or firmware-specific command | Packaged SDK contains an implementation example, but target format/firmware support is unverified | Not activated | Unsupported/read-only only | Pending |

## Phase 03 implementation
- Added an explicit safe-command allowlist for `GET_USER_ID_LIST`, `GET_USER_INFO`, `SET_USER_INFO`, and `GET_LOG_DATA`.
- Added device/command response correlation by target device, transaction ID, and command code.
- Added guarded historical attendance parsing for SDK `GET_LOG_DATA` JSON records, stable event IDs, and date-range filtering.
- Added employee/device comparison helpers for missing, unmatched, and conflicting UID mappings.
- Exported the existing complete-profile parser for tests.
- Preserved enrollment tails during metadata updates; no implementation sends empty enrollment data over an existing profile.

## Unsupported or unverified
- No verified serial, firmware, storage, timezone, or attendance-count response format was found.
- `SET_TIME` exists in the SDK archive but target-firmware support was not verified; it is not activated.
- No destructive reset, restart, deletion, clearing, or enrollment replacement command was activated.
- Historical retrieval is prepared only as a reusable service and was not executed.

## Phase 03 tests
- Final focused run: 41 tests passed across profile sync, protocol, routes, CK/AR attendance and isolation suites.
- Added user-list, profile, employee comparison, historical range, malformed response, and command-correlation coverage.
- Existing profile synchronization timeout and readback-before-update tests remain.
- TypeScript and Vite production build passed.
- ESLint passed with existing Fast Refresh warnings.

## Remaining blockers
- Physical firmware must confirm `GET_LOG_DATA` response framing and completion behavior.
- Physical firmware must confirm device status/time/storage response formats before read operations are activated.
- No migration or production database data change was made.

# Attendance Upgrade Progress - Phase 04

## Existing queue capabilities
- The direct SQLite queue durably stored punches before acknowledgement and retained stable event IDs.
- The hosted Supabase queue used a server-side pending queue, delivery receipts, and serialized ERP drain.
- The direct queue already classified held and confirmed receipts and could retry temporary failures.

## Reliability gaps identified
- Direct queue workers had no cross-worker delivery claims.
- Pending health counts included held/review records.
- Delivery retry scheduling had no jitter.
- Existing held records had no reusable reconciliation/replay service.
- Historical recovery lacked a complete-response checkpoint and explicit authorization gate.

## Phase 04 implementation
- Added SQLite worker claims with 120-second expiry and bounded 100-record batches.
- Claimed events are released on retry or delivery confirmation to prevent unsafe concurrent processing.
- Added jittered exponential backoff to direct and hosted collector delivery retries.
- Corrected direct queue pending counts to exclude confirmed and held statuses.
- Added [scripts/attendance-recovery.mjs](/home/binuthnenuka/Project/CK-AR-System-V2/scripts/attendance-recovery.mjs):
  - Receipt classification.
  - CK/AR assignment-first revalidation.
  - Reconciliation preview totals.
  - Existing/missing/eligible/invalid/unmapped/conflict/finalized-payroll classification.
  - Raw-payload-preserving replay preview and authorized replay audit.
  - Finalized-payroll protection.
- Kept `GET_LOG_DATA` disabled by default. It cannot complete or advance a checkpoint unless callers explicitly verify response completeness.

## Automated tests
- 48 focused tests passed across recovery, queue restart, concurrent delivery, profile sync, protocol, routes, CK/AR isolation and attendance behavior.
- TypeScript and Vite production build passed.
- ESLint passed with existing Fast Refresh warnings.

## Historical recovery status
- `GET_LOG_DATA` parsing and date-range preparation exist locally.
- It remains non-operational until physical firmware verifies response framing, multi-part completion, empty responses and error behavior.
- No `GET_LOG_DATA`, historical replay or physical device command was executed.

## Remaining blockers
- Phase 02 database migration remains unapplied.
- No production database or attendance record was modified.
- Existing rejected records must not be replayed until device mappings and terminal timestamps are verified.
- Physical firmware verification is required for Scenario B recovery.

# Attendance Upgrade Progress - Phase 05

## Device management implementation
- Added a shared CK/AR "Device management" section to `AttendanceWorkspace`.
- Reused existing attendance settings, monitor, fingerprint jobs, assignments, employee and punch queries.
- Added real connection, queue, employee-sync, attendance-sync and reconciliation-preview views.
- Added confirmation dialogs for bulk employee synchronization and delivery resume.
- Historical recovery and previously rejected replay actions remain disabled.

## New API endpoints
- `GET /attendance/device-management`
- `POST /attendance/fingerprint/bulk-sync`
- `POST /attendance/reconciliation/preview`
- `POST /attendance/reconciliation/replay`

## Authorization and isolation
- Dashboard reads use existing company-scoped gateway sources and permission checks.
- Bulk employee synchronization requires `employees.write`.
- Reconciliation preview/replay require `attendance.supervise`.
- Replay currently returns `recovery_verification_required` and performs no production replay.
- Shared terminal status is separate from company-specific employee and attendance counts.

## Test results
- 49 focused tests passed across dashboard parity, route manifest, recovery, queues, profile sync and CK/AR isolation.
- TypeScript and Vite production build passed.
- ESLint passed with existing Fast Refresh warnings.

## Deployment requirements
- Phase 02 database migration remains unapplied.
- No production migration, replay or physical device command was executed.

# Attendance Upgrade Progress - Phase 06

## Verified deployment topology
- The Docker web service is the frontend, Node API and optional hosted RS9n push receiver.
- Render cannot reach private LAN addresses by itself.
- The local collector is the LAN receiver for an RS9n that cannot reach the hosted HTTPS endpoint.
- The hosted collector stores events in Supabase; the local collector stores them in SQLite and forwards to the ERP API.
- Employee synchronization uses the existing profile-sync command poll from the active collector.

## Reliability improvements
- Added validated `APP_PORT`/`APP_PORT`-style listen values and `RS9N_COLLECTOR_PORT` validation.
- Added actionable `EADDRINUSE` and `EACCES` startup diagnostics without killing processes.
- Added Docker healthcheck, stop signal and public publishable-key build fallback.
- Added local collector environment examples and deployment/runbook documentation.

## Docker and Render assessment
- Dockerfile uses Node 22 Alpine and a non-root runtime user.
- Docker is available locally and ready for a build.
- Render is configured as a Docker web service on the free plan.
- Free instances may sleep; hosted collector availability is not guaranteed.
- The hosted queue survives service restarts, but terminal push replay remains firmware-dependent.

## Migration readiness
- [20261220013000_validate_attendance_device_mapping.sql](../supabase/migrations/20261220013000_validate_attendance_device_mapping.sql) adds assignment-first routing and preserves the UID fallback.
- Migration application remains manual and unexecuted.
- Pre/post migration checks and rollback guidance are in `docs/DEPLOYMENT_RUNBOOK.md`.

## Deployment runbook
- [docs/DEPLOYMENT_RUNBOOK.md](../docs/DEPLOYMENT_RUNBOOK.md)

## Remaining blockers
- Docker build verification and physical device verification remain pending final execution.
- Phase 02 migration remains unapplied.
- Historical recovery and replay remain disabled.

## Phase 06 final verification
- Full Vitest suite: 43 files, 162 tests passed.
- ESLint passed with existing Fast Refresh warnings.
- TypeScript and Vite production build passed.
- Local Docker image `ck-sys-v3:phase06-local` built successfully.
- Container liveness endpoint returned `status: ok`.
- Migration validation tooling for an isolated database was not available in this environment; no production migration was applied.

# Attendance Upgrade Progress - Phase 07

## Phase 07 audit findings
- The complete Phase 01–06 local diff was reviewed.
- A release-blocking ambiguity existed when overlapping CK/AR assignments matched one punch time.
- The Phase 02 migration now rejects multiple distinct assignment mappings as `identity_conflict`.
- Bulk employee synchronization idempotency keys were strengthened with employee-specific hashes.
- Dashboard matched-count and invalid-timestamp status fields were corrected to avoid fabricated values.
- Docker build now uses only the public publishable-key build argument.

## Migration verification
- Applied the ERP prerequisite migrations and complete attendance chain to disposable PostgreSQL 18.
- Applied `20261220013000_validate_attendance_device_mapping.sql`.
- Verified saved CK, saved AR, unmapped unknown UID, invalid timestamp, duplicate, invalid credential and conflicting-overlap behavior.
- No production database or data was modified.

## Release verification
- Full Vitest: 43 files, 162 tests passed.
- ESLint: 0 errors, 33 warnings.
- TypeScript and Vite build passed.
- Docker image `ck-sys-v3:phase07-local` built.
- Container liveness passed.
- Final release status: **CONDITIONALLY READY**.

## Final report
- [docs/ATTENDANCE_RELEASE_REPORT.md](ATTENDANCE_RELEASE_REPORT.md)
