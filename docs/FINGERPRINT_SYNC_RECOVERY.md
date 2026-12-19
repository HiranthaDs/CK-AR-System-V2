# Fingerprint sync recovery plan

## Objective and boundaries

Recover employee profile changes and attendance punches after a network outage, without silently losing events or overwriting a different terminal user. ERP is authoritative for employee profiles; the terminal is authoritative for scan events. Fingerprint enrollment remains on the terminal. Never delete existing users or templates as part of recovery.

## Current behavior

- New employees can be queued when company auto-sync is enabled. Existing employees require a manual sync. Employee edits and removals are not propagated automatically.
- A terminal command timeout now leaves the job lease to expire, so the existing claim operation can recover it. Permanent failures still require review. The existing ID reservation and readback prevent blindly repeating an uncertain write.
- Received punches are acknowledged only after a durable queue write, and delivery to ERP is retried. This does not establish that the terminal replays punches that were never received by the collector.
- Attendance import can hold records for review; an unknown UID must never be guessed from an employee name.

## Remaining implementation

1. Establish the terminal's supported protocol and firmware behavior using the SDK and an actual device. Determine whether it retries unacknowledged realtime punches and whether historical logs can be retrieved with a stable cursor, retention limits, and record identity. Implement and test retrieval only against a verified protocol. If neither is available, report an unrecoverable gap instead of claiming all punches synced.
2. Add durable employee desired-state synchronization for each registered company and terminal. Enabling auto-sync should enqueue active existing employees as well as subsequent creates and edits. Track versions so a change made during a write is not lost; retry transient failures with bounded backoff and expose permanent conflicts for review. Verify identity before updating a pre-existing UID and preserve enrolled templates. Define and validate terminal support before propagating deactivation or deletion.
3. Add reconciliation for terminal roster changes and device resets. Reconcile assignments and company UID ranges without silently assigning occupied IDs to a different employee. Surface conflicts and provide an audited resolution path. Do not silently overwrite enrolled users.
4. For offline attendance, persist a replay cursor and events transactionally; advance the cursor only after durable storage. Use stable device event identities for deduplication across realtime, replay and retry. Handle late and unmapped punches by event time without changing approved payroll automatically.
5. Show last successful device contact, queue counts, oldest pending item, last successful reconciliation and actionable failure details. Distinguish connected from fully synchronized, and expose any unverified offline interval.

## Acceptance checks

- Disconnect the device while creating and editing employees; reconnect and confirm each latest profile exactly once, including after collector restart and a lost write acknowledgement.
- Disconnect ERP while punches arrive; restart the collector and verify the complete queue is delivered without duplicates.
- Disconnect the terminal, record punches, reconnect, and compare the terminal's complete register against ERP, including repeated scans and a restart. Test beyond the documented retention window and explicitly report gaps.
- Test occupied UIDs, renamed and inactive employees, company ranges, stale leases, device reset, and configuration changes during an in-flight write. No existing user's fingerprint may be overwritten or reassigned silently.
- Run tests with both LAN and hosted collectors, and verify the production configuration and a physical terminal before declaring synchronization operational.
