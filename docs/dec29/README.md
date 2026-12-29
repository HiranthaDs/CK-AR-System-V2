# December 29 ERP hotfix

Based on main at 6b36925. Local candidate only. Production inspection was read-only. No merge, rollout, payroll modification, stock correction, collector or terminal change. The existing payroll engine remains authoritative.

## Incident evidence

Production had all three December 28 migrations. The definitions of attendance_history, attendance_register, daily_target_work_view and overtime_work_view matched the isolated baseline. The three payroll and attendance projections were owned by postgres, security-invoker and selectable by authenticated. Aggregate reads succeeded. The authenticated statement limit was eight seconds. Successful PostgREST queries were present in statement statistics. No missing column, revoked grant or stale schema cache was demonstrated.

The December CK-EMP-002 read-only check found one reversed paysheet, with a reversal journal and zero remaining active claims across attendance, daily targets, separate overtime and advances. No production replacement was attempted. These results do not establish that the reversal caused the loading failures.

In an isolated Supabase stack, 222 synthetic attendance rows across CK and AR and an authenticated December company read reproduced the exact 502. The browser reported request 9f8544aa-fcd5-4c26-a7e1-1774b282e065. PostgreSQL logged cancellation at the statement timeout. The API translated that upstream failure to the generic database-unavailable message. Repeated per-row permission checks in nested views were expensive. Attendance history expanded the entire payroll target projection, which itself joined the attendance register multiple times. Overtime alone remained available.

| Read for December 2026 | Before | After |
|---|---:|---:|
| /attendance/history | 502 after 8.05 s | 200 in 0.33 s |
| /attendance/days | 502 after 8.05 s | 200 in 0.18 s |
| /daily-work | 502 after 8.03 s | 200 in 0.36 s |
| /overtime | 200 in 0.05 s | 200 in 0.04 s |

These are individual local observations. A later baseline read completed successfully after warmup. The before screenshot comes from a repeat failure with 1,102 rows, reference 35ca9096-323c-4280-abfe-3df6aa38afb2. The same database upgraded with the production line endings reproduced locally, then returned HTTP 200 for history, days and targets in 0.25, 0.10 and 0.29 seconds respectively. The original production API logs, PostgREST error bodies and client correlation IDs were unavailable. Employee-filtered requests succeeded on the isolated baseline. A common timeout is plausible for the production monthly view, employee log and target allowance, but the cause of each original failure remains unconfirmed. Capture the request reference, company, time and endpoint if it recurs. Match it to API logs and PostgreSQL cancellation events without recording tokens or compensation payloads.

## Changes and acceptance

- The [forward migration](../../supabase/migrations/20261229010616_attendance_reads_day_and_refresh.sql) evaluates the existing permission lists across the company directory, preserves invoker views and removes the payroll projection from history. It keeps the scan branch, attendance JSON and compensation masking. The API identifies SQLSTATE 57014 as cancellation or timeout.
- Attendance and payroll fetch all pages, check completeness and reject repeated IDs. The employee log retains its full-month export guard. Attendance Excel waits for required sources. Individual verification checks work, OT, targets, advances, settings, applicable attendance and historical rates. Bulk posting requires the current successful snapshot. A browser-injected target 403 disabled individual verification.
- Payroll reversal previously called payment reversal automatically. The row-locked writer now rejects both reversal and replacement until separate authorized payment reconciliation. Never infer a cash return from a reversed ledger entry. Reversed payroll stays in history. Staff must re-enter discretionary amounts where appropriate.
- CK and AR December records reached page two through authenticated Chromium, Node, PostgREST and PostgreSQL. The directory distinguished missing days from recorded days. Both November requests returned empty lists. The AR PDF contained 31 dates and print contained 31 days plus totals. The shared report builder was retained. No physical printer was used.
- Bulk RM rate creation now mounts a fresh form each time. Chromium verified Add → Cancel → Add, Save → Add and Edit → Cancel → Add. Edit showed 100. New material, rate and notes were blank. Effective-date validation and purchase snapshots are unchanged.
- Production inventory inspection found separate chip masters. ABS Chip had 300 kg across recorded movements and Auto ABS Chip had no movements or conversion output references. The conversion default was ABS Chip. The exact creator of the alias remains unknown. Only new-run selection filters the zero-balance alias. Correction paths and master records remain intact. The disabled example has no UUID. A 275 kg isolated balance populated 275 in the run form. Setup and conversion name generation strip automatic prefixes.
- Admin-only attendance settings store 0 for off or 10, 15, 30 or 60 seconds. Default 15. The 10-second minimum limits load. Browser checks confirmed 30 after reload, off after reload, and separate AR default 15. One-second input returned 422. A 12.2-second delayed history request at a 10-second interval had peak concurrency one. Manual refresh remains available. Machine status uses the response check time. Collector timing, queue and credentials remain independent.
- The original AR.png is byte-identical to the supplied 2079 × 756 image. Browser checks found 2079 pixels for the AR sidebar and invoice logo and 865 for CK. Login, shell, favicon, titles, invoice PDFs and print use the branding resolver. AR no longer falls back to CK contact details. Production lists AR Plastics and the portal uses AR Creation. Confirm legal and customer-facing names before renaming anything. No company IDs or historical document snapshots changed.

## OT and payroll test matrix

| Scenario | Verified result |
|---|---|
| Mon Dec 21, 2026 | Browser disabled full OT and selected Normal. RPC rejected full OT. A separate Monday API request returned 422. |
| Day shift 08:00–17:00, worked 06:00–22:00 | 420 ordinary OT minutes |
| Sun Dec 27 | OT enabled and RPC accepted |
| Employee-specific Poya | Full OT accepted for assigned worker and rejected for excluded worker. Eligible covering retained 420 minutes. |
| Saturday, night, named templates, company calendar | Existing SQL regression suites passed. No multiplier changes. |
| Attendance OT in both companies | Released, reclaimed and verified at LKR 54,912.50 |
| Poya target and separate OT | LKR 62,325 net on original and replacement. Journal reversal, active claims and idempotent retry checked. |
| Wage and advance | LKR 1,250 less 250 yielded 1,000 again after reversal |
| Production and incentive | LKR 60,000 + 1,500 + 750 yielded 62,250 twice |
| Manual piecework, allowance and deduction | LKR 1,250 + 250 + 150 − 50 yielded 1,600 twice |
| Partial and full settlement | Reversal blocked at balances 600 and 0 with posted payroll intact |

## Regression and release

- 276 tests passed in 57 files with npm test -- --maxWorkers=2. The separate API run passed all 73 tests in 10 files, included in the 276. Concurrent builds and tests initially produced timing failures. The bounded run passed.
- All 25 SQL scripts passed on an isolated database with synthetic administrator fixtures. The full 80-migration chain passed. A populated December 28 database upgraded with 1,102 attendance records. Production function source used CRLF, so the migration also accommodates those line endings. Its payment guard anchor was checked read-only.
- TypeScript and Vite production build passed with large chunk warnings, including the inline logos. ESLint had 0 errors and 33 warnings. The checks include access isolation, confidential projections, inventory/accounting, payroll, action menus and fiscal years. Payroll settlement tests ran at the database layer. The browser opened payroll and tested source failure without submitting money movements.

### Deployment

1. Review the [file inventory](files.txt), confirm a recoverable backup and snapshot the existing view definitions, policies, grants and two private writer definitions. Verify the migration ledger ends at 20261228120000. Review any additional pending changes separately.
2. Rehearse on a production-like isolated database. Run the SQL tests there only. Coordinate a quiet period for DDL. Apply 20261229010616 through the normal migration pipeline. It runs in one transaction and requests PostgREST schema reload. Stop on drift or lock errors.
3. Deploy the API and then the web build including AR.png. Keep the existing payroll engine. Smoke-test both companies using authorized accounts and compare monthly counts, preview totals and permissions. Monitor 502/504 responses, request references, database latency and lock waits. Do not post test payroll in production.

### Rollback

An error before commit rolls the migration back. After commit, pause affected posting operations, roll back the UI and API together and keep the additive settings column and settlement guard. For a database regression, issue a reviewed forward repair restoring only affected definitions from the snapshot, retaining RLS, invoker mode, compensation masking and the payment guard. Reload PostgREST and repeat both-company checks before resuming. Never reset the production database, delete claims, undo settlements automatically or rewrite paid records.

## Browser evidence

All screenshots use isolated synthetic data. Record counts on screen include schedule-derived rows. The sample inventory quantity differs deliberately from production.

| Workflow | Evidence |
|---|---|
| Monthly attendance | [Before](before-month.png) · [CK after](month.png) · [AR after](ar-month.png) |
| Employee log and payroll | [Daily log](log.png) · [AR monthly PDF](ar-daily-log.pdf) · [Target selection](payroll.png) |
| Work date | [Monday](day-2026-12-21.png) · [Sunday](day-2026-12-27.png) |
| Production | [Fresh rate form](rate.png) · [Converted chips](chip.png) |
| Polling | [Setup](setup.png) · [Saved](saved.png) |
| AR | [Original login](before-ar.png) · [New login](after-ar.png) · [Sidebar](ar-staff.png) · [Invoice settings](ar-settings.png) |
| CK | [Original dashboard](before-ck.png) · [Original staff](staff.png) · [Staff workspace](after-ck.png) |
