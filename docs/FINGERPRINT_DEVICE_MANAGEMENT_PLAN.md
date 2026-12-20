# Fingerprint device management

The ERP owns employee identities and employment status. The terminal owns scan events and enrolled biometric templates. The shared CK and AR UID ranges remain enforced.

| Phase | Deliverable | Acceptance |
| --- | --- | --- |
| 1 | Automatic terminal time synchronization and offline attendance recovery | Set Sri Lanka wall time on startup and periodically, confirm terminal acknowledgement, compare a new physical scan against the actual time, and reconcile old punches without changing their original times. |
| 2 | Device management and enrollment visibility | Show recent device contact, recovery progress, roster count, missing mappings and verified fingerprint, face, card and PIN enrollment status. Send summary metadata only. |
| 3 | Employee lifecycle and remote profile controls | Verify the SDK validity command on a dedicated test UID. Disable inactive employees, restore reactivated employees, and support explicit validity dates while preserving UID and the enrollment data. Queue changes during outages and verify readback. |
| 4 | Employee photo synchronization and additional device roles | Verify the photo command preserves fingerprints and other enrollments. Require explicit administrator authorization for device privilege changes and restrict access to enrollment records. |
| 5 | Multiple devices | Expand the shared-device configuration to device-specific settings, assignments, queues and health, preserving CK/AR company boundaries. Verify duplicate and late punches across terminals. |

## Implementation sequence

- First verify clock and recovery behavior against the connected RS9n. Keep existing invalid timestamps and unmapped scans available for review.
- Reuse the authenticated collector heartbeat and command queue. Publish enrollment counts and booleans without template contents, photos, PIN values or card numbers.
- The SDK validity form queues `SET_USER_PROFILE` while its command handler lists `SET_USER_VALIDITY`. Establish the working firmware command and confirm the resulting profile before enabling lifecycle writes.
- Validate queued changes and recovery across terminal disconnect, collector restart, ERP outage and lost acknowledgements.
- Complete each phase with API and UI checks and a physical-device acceptance test before enabling unverified write operations.


## Current implementation and physical verification

- Phase 1 is active on the LAN collector. The RS9n acknowledged SET_TIME, and a subsequent physical scan used the corrected Sri Lanka wall time. Historical recovery completed successfully and the pending queue reached zero. The earlier 17 invalid timestamps and unmapped punches remain available for review.
- Phase 2 is implemented in the collector, API and existing attendance device management screen. A physical inventory returned 17 device users, including three with fingerprint enrollment. The dashboard requires the updated API and frontend deployment. Older API versions still receive the original heartbeat shape.
- Phase 3 was tested with authorized test UID 1001, outside both company ranges and without enrollment data. The terminal ignored changes to user_enabled in SET_USER_INFO and refused SET_USER_VALIDITY and SET_USER_PROFILE (ERROR_NOT_SUPPORTED for the latter). The test UID remains enabled and must be removed or disabled through the terminal menu. Lifecycle writes remain unavailable for this firmware. The dashboard identifies inactive ERP employees still enabled on the device for manual review.
- Phase 4 requires physical verification of the photo and privilege commands without changing an existing user's fingerprint enrollment.
- Phase 5 requires a migration out of the current shared single-device configuration before a second collector is connected.


## ERP employee lifecycle

The staff directory removes an employee from active staff through the existing deactivation operation. Historical attendance and payroll records remain available. Reactivation opens the employee editor with active status and the previous left date cleared. The reactivation migration queues employee profile synchronization in the same transaction when shared auto-sync is enabled. Individual synchronization can also requeue a previously verified job.

The device management screen tracks each linked inactive employee. A device inventory acquired after the employee change confirms whether the UID is still present, disabled or removed. Group administrators can request a fresh inventory using the existing authenticated monitor command. Remote validity and deletion writes remain unsupported by the tested firmware. After removing an inactive UID on the machine, refresh inventory before marking the work complete. A restored employee whose machine account is disabled needs manual enablement, and a removed account may require re-enrollment after synchronization.

Apply the reactivation migration before deploying the updated API and frontend. The LAN collector uses existing environment flags for profile, clock, inventory and historical synchronization. No new deletion environment flag is required.
