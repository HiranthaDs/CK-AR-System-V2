# Attendance and Fingerprint Release Report

## Executive summary

Release status: **CONDITIONALLY READY**.

The attendance, queue, fingerprint synchronization and CK/AR management implementation passed local automated and disposable-PostgreSQL verification. Production migration and physical RS9n verification remain required before unrestricted production attendance activation.

## Completed architecture

- RS9n realtime and profile command protocol is handled by the existing collector and profile-sync services.
- SQLite and hosted Supabase queues persist attendance before acknowledgement.
- Stable event IDs and database uniqueness prevent duplicate attendance rows.
- Employee mappings are assignment-first; UID ranges are fallback-only.
- Ambiguous or conflicting historical CK/AR mappings are held for review.
- CK and AR use the shared device management UI and company-scoped API queries.
- Historical `GET_LOG_DATA` and replay remain disabled.

## CK/AR feature parity

| Area | CK | AR | Status |
|---|---|---|---|
| Attendance workspace | Shared component | Shared component | Equivalent |
| Fingerprint scans | Company-scoped | Company-scoped | Equivalent |
| Employee synchronization | Shared service | Shared service | Equivalent |
| Collector status | Shared/filtered | Shared/filtered | Equivalent |
| Shift and payroll | Company-specific settings | Company-specific settings | Equivalent |
| Reconciliation preview | Company-scoped | Company-scoped | Equivalent |

## SDK capability matrix

Implemented and tested locally:

- `realtime_glog`
- `receive_cmd`
- `send_cmd_result`
- `realtime_enroll_data` recognition
- `GET_USER_ID_LIST`
- `GET_USER_INFO`
- `SET_USER_INFO` with enrollment-block preservation

Not activated:

- `GET_LOG_DATA`
- `SET_TIME`
- Restart/reset/delete/clear commands

## Security findings

- Authenticated API routes retain existing JWT, company-header and permission checks.
- Bulk synchronization requires `employees.write`.
- Reconciliation preview and replay require `attendance.supervise`.
- Replay is intentionally disabled and returns `recovery_verification_required`.
- The dashboard does not expose credentials or biometric template bytes.
- The safe RS9n command allowlist and command/target/transaction correlation remain enforced.
- Bulk idempotency keys are hashed per employee.

## Migration verification

Migration file:

- `supabase/migrations/20261220013000_validate_attendance_device_mapping.sql`

Verified locally against a disposable PostgreSQL 18 database after applying the required ERP and attendance migration prerequisites:

- Migration SQL and prerequisites applied successfully.
- CK UID 89 imported into CK.
- AR UID 502 imported into AR.
- Unknown UID 777 remained unmapped.
- Invalid future timestamps remained `needs_review`.
- Duplicate event delivery returned `duplicate`.
- Invalid collector credentials were rejected.
- Overlapping CK/AR assignment history now returns `identity_conflict` instead of choosing one mapping nondeterministically.

No production database was modified.

## Automated verification

- Full Vitest: 43 files, 162 tests passed.
- ESLint: 0 errors, 33 existing warnings.
- TypeScript and Vite production build: passed.
- Docker image `ck-sys-v3:phase07-local`: built successfully.
- Container liveness: `/api/v1/health/live` returned `status: ok`.
- `git diff --check`: passed.

## Physical acceptance checklist

The following remains untested physically:

1. Verify terminal IP and `dev_id`.
2. Verify terminal clock is `Asia/Colombo`.
3. Verify CK UID `1–500` and AR UID `501–1000`.
4. Perform one known CK fingerprint punch.
5. Perform one known AR fingerprint punch.
6. Verify both punches reach the collector queue.
7. Verify successful Supabase import.
8. Verify the correct CK/AR UI rows.
9. Verify cross-company isolation.
10. Repeat delivery and confirm no duplicate row.
11. Restart the collector and verify pending recovery.
12. Interrupt network delivery and verify retry recovery.
13. Verify employee synchronization remains operational.
14. Verify attendance and payroll calculations.
15. Keep historical recovery and replay disabled.

## Controlled GET_LOG_DATA procedure

Do not send `GET_LOG_DATA` until an authorized operator has:

- Verified the target firmware.
- Captured one controlled date-range request and complete response.
- Verified segmented response framing and completion/error indicators.
- Verified empty and malformed responses.
- Confirmed no partial response advances the recovery checkpoint.

## Deployment sequence

1. Back up Supabase and preserve local/hosted queues.
2. Apply the Phase 02 migration only after the isolated and target-environment checks.
3. Deploy the Docker image or Render release.
4. Set attendance import and employee sync flags independently.
5. Start with imports disabled if needed.
6. Verify heartbeat and queue health.
7. Perform the physical checklist.
8. Enable payroll after known-punch verification.

The complete commands and rollback procedure are in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md).

## Rollback

- Stop new attendance and employee synchronization.
- Preserve SQLite/WAL/SHM and hosted queue rows.
- Restore the previous application image.
- Do not delete punches or replay rejected records.
- Re-enable only after queue, mapping and known-punch verification.

## Remaining blockers

- Production migration still requires the approved deployment window.
- Physical RS9n and known CK/AR punch verification remains pending.
- Terminal response framing for `GET_LOG_DATA` remains unverified.
- Historical replay remains intentionally disabled.
