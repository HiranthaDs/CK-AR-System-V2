# CK and AR fingerprint attendance and payroll plan

**Scope** — One RS9n serves CK and AR. Each company manages its own shifts, attendance, leave and payroll. Staff can enter Daily Work by hand or review scans from the terminal. Both paths produce one record per employee and work date, with dated Late, No Pay and OT entries. Salary advances keep their own transaction dates.

**Existing features** — The ERP already has company-specific Shift & OT Settings, a Daily Work form, an employee Daily Log, OT entries and dated salary advances. Payroll already claims outstanding advances for the selected salary month. Extend those flows with the attendance decisions in [section 6](#6-attendance-decisions-and-payroll). The SDK and commented machine configuration are available locally. [Staff workflow](../src/components/StaffWorkflow.tsx) · [Payroll transaction](../supabase/migrations/20261123182242_add_staff_attendance_profiles_advances.sql)

**Delivery order** — Start with manual Daily Work, time calculations, leave, supervisor corrections and the payroll preview. Develop the collector against synthetic events in parallel with that workflow. Verify physical scans before enabling terminal import. Each company can use the attendance rules while operating manually.

## 1. Development and production guardrails

- **Treat the ERP's current Supabase project as production.** Point local development and automated tests at a separate local or staging database. Check the destination project reference before applying migrations or starting a pilot. Use synthetic CK and AR records for development. Use the release process for reviewed production migrations. [Supabase environment guide](https://supabase.com/docs/guides/deployment/managing-environments)
- **Protect existing workflows.** Use additive migrations, separate attendance tables and an independent collector. Run the same manual Daily Work, OT, advances, piecework, payroll, payments, reversals, paysheet and journal cases before and after integration. With attendance disabled, totals, access and posting behavior must match the baseline. Employee saves and ordinary ERP requests must work during a terminal outage.
- **Protect historical records.** Apply the new rules from each company's effective date. Retain the legacy `Absent / No Pay` checkbox value as a historical absence with unknown notice. Exclude it from automatic deductions and annual leave usage. Import verified opening leave usage separately. Any historical correction requires an explicit dated decision.
- **Separate capture from pay.** Start each company in `off`. Advance through `attendance only`, `payroll preview`, then `payroll enabled`. Only the last mode may create payroll claims or payable OT. In preview, compute a comparison alongside regular payroll. Keep the current manual payroll flow available during the pilot.
- **Limit data access.** The collector sends punch metadata to one ERP endpoint using its own credential. The ERP verifies employee ownership, payroll permissions and amounts. Keep database credentials on the ERP server. Exclude fingerprints, templates, photos, PINs and raw request bodies from storage, logs and exports.

## 2. Machine setup and environment

### What to use from Fingerprint

The reference archive is `sdk/SDK_Php_Mongo.zip`, copied from `../Fingerprint/sdk/SDK_Php_Mongo.zip`. Its SHA-256 is `ff32ffe4dbb6351be6c1cac24b865b7c99d9aa5c790a9a58ca22e535a838a8d5`. For a fresh checkout, copy the original archive into the local `sdk/` folder and verify the checksum. Keep it private because it contains sample enrollment photos, logs and database dumps.

Use the archive's `SDK_Php_Mongo/SDK_Php_Mongo/index.php` as a protocol reference. Build the collector and attendance rules in CK/AR. The only settings sourced from the sibling project's `.env` are the five machine settings below. Enrollment and finger verification happen on the terminal.

### Where to get each value

The project-root `.env` contains commented site values. The [shared template](../.env.example) explains how to fill them on another installation. Use a dedicated environment file on the collector host when the collector is built.

| Setting | Source and verification |
| --- | --- |
| `RS9N_DEVICE_IP` | Copy the terminal LAN address from `../Fingerprint/.env`. Check the terminal's network screen and the source of a test punch. |
| `RS9N_DEVICE_TCP_PORT` | The reference value is `5005`. Check the terminal's communications settings if performing a separate TCP diagnostic. |
| `RS9N_COLLECTOR_HOST` | Copy the receiver's LAN address. Verify that the site computer owns this address and that it matches the terminal's push server address. |
| `RS9N_COLLECTOR_PORT` | The reference push port is `8080`. Check that the terminal destination and the new listener agree. Only one listener can own that address and port. |
| `RS9N_TIMEZONE` | Use `Asia/Colombo`. Compare a known scan with the terminal display and an accurate local clock. |
| `RS9N_DEVICE_ID` | Obtain the actual `dev_id` from a controlled terminal message and match it to the installed unit. Record the verified value during device registration. |
| `ATTENDANCE_ERP_BASE_URL` | On a shared development computer use `http://127.0.0.1:8000/api/v1`. For a site pilot use the staging ERP's HTTPS origin plus `/api/v1`. Verify the destination with `GET /health/ready` and the deployment's Supabase project reference. |
| `ATTENDANCE_IMPORT_TOKEN` | Issue a new random credential when registering the collector in the target ERP environment. Show it once, store its digest on the server, and support revocation and rotation. |
| `ATTENDANCE_IMPORT_ENABLED` | Default to `false`. Start delivery only after verifying the destination, terminal identity and credential. Company payroll modes are managed in the ERP. |

### Verify the terminal before enabling live imports

1. Compare the installed model, firmware, clock, existing user list and server settings with the reference configuration. Record the original destination for rollback. Arrange a controlled listener handover if another program occupies the push port.
2. Capture metadata for a known arrival, departure, repeated scan, overnight departure and a reconnect. Check whether the terminal supplies a stable event ID, meaningful directions, timestamps to the second, and offline replay. Compare the counts and times with the terminal register. [RS9n specifications](https://realtimebiometrics.com/products/rs-9n)
3. The SDK sample routes on `request_code`. Inspect `realtime_glog` for `dev_id`, `user_id`, `io_time`, `io_mode` and `verify_mode`. Test the packed `YYYYMMDDHHMMSS` format, optional gzip, binary tails, continuation packets and the required acknowledgement on this firmware. Polls, command results, image fragments and enrollment callbacks must never count as punches.
4. Confirm whether the terminal can replay missing records after a LAN outage. Test the SDK's `GET_LOG_DATA` read path in isolation if needed. Document the working recovery procedure. Until a gap is reconciled, mark the affected time window incomplete and route it for review.

## 3. Company routing and employee enrollment

The proposed assignment gives each company 500 distinct IDs. Confirm the order against the existing roster before enabling capture.

| Company | Inclusive terminal IDs | Boundary examples |
| --- | --- | --- |
| CK Plastics | `00000001–00000500` | `00000001` and `00000500` belong to CK |
| AR Plastics | `00000501–00001000` | `00000501`, `00000999` and `00001000` belong to AR |

1. A group administrator registers the shared terminal and both ranges. Reject overlapping ranges. Show occupied IDs from the physical roster before suggesting an available ID. Reconcile existing users and test accounts individually.
2. In **Staff & payroll → Attendance → Setup**, a company admin sets the registered terminal and enables automatic profile sync for new employees. For an existing employee, use **Employees → Actions → Sync to machine**. The collector reads the current terminal roster, reserves the first free ID in the correct company range, creates an ordinary user, and verifies the ID and name on the terminal. The terminal ID is separate from the ERP employee number.
3. For someone already enrolled with the correct company range, use **Attendance → Setup → Machine UID** to link their existing ID. Enter the UID shown on the terminal. For example, enter `00000501` for an AR employee. The form also accepts `501` and formats it as `00000501`. After creating a new profile, enroll the employee's fingerprint at the terminal and confirm a test scan. Keep commissioning scans out of payroll.
4. Parse digit-only IDs and normalize leading zeros for matching. Keep the original ID for review. The range identifies the expected company. Only a matching device, ID, company and effective employee assignment at punch time can resolve an employee.
5. End-date assignments when staff leave or transfer. A transfer requires a new ID in the destination range. Resolve delayed punches using historical assignment intervals. Prevent overlapping assignments for a device ID or employee. Route unknown, inactive, conflicting and out-of-range records to restricted setup review.

For example, a punch with `00000501` can resolve only to a verified AR assignment for `501`. If that assignment is missing, keep the punch pending. Never guess an employee from a name or payroll number.

## 4. Capture, retry and reconciliation

```mermaid
flowchart LR
    T[RS9n on site LAN] --> C[CK/AR collector]
    C --> Q[(Durable local queue)]
    Q -->|HTTPS batch| I[ERP import API]
    I --> R[(Punch metadata)]
    R --> M{Verified assignment}
    M -->|Yes| D[Shift timesheet]
    M -->|Needs review| X[Setup review]
    X -->|Resolved| D
    W[Manual Daily Work] --> D
    D --> A[Attendance approval]
    A --> B[Late and No Pay register]
    A --> O[OT hours]
    B --> P[Payroll preview]
    O --> P
    S[Dated salary advances] --> P
    P -->|Enabled and confirmed| L[Payroll and journal]
```

- **Collector** — Run a separate service on the site computer. Validate the registered source, size limits, timestamp and fields. Persist the minimum punch fields and a stable delivery ID in a local SQLite queue before success acknowledgement. If storage fails, raise an alert and report failure using the verified device protocol.
- **ERP delivery** — Send bounded batches to `POST /api/v1/attendance/import`. Bind the token to its environment and device. Accept event metadata only. Resolve company and employee on the server. Record both the device time and receipt time. Retry with backoff after a timeout, restart or temporary outage.
- **Independent rollout** — When the shared device reports a punch in a disabled company's range, acknowledge it as skipped and count it separately. Use the company's activation date to keep older scans out of live payroll. Any intentional backfill must specify the company and dates and go through review.
- **Exactly-once payroll impact** — Enforce unique delivery IDs per source. Prefer a verified terminal event ID for device retries. If unavailable, compare device, normalized user ID, exact device timestamp, verification and direction. Preserve ambiguous collisions for review. Keep intentional rapid rescans distinguishable from network retries.
- **Receipts** — Return a result per event after commit. Retire saved, already-received, skipped and durably quarantined events from the queue. Keep failed events pending. Pause on revoked credentials and show the cause. Lost acknowledgements must be safe to retry.
- **Recovery** — Show terminal heartbeat, last punch, last upload, oldest unsent event, backlog, clock issues and rejected counts. Reconcile delayed messages by event time, including across month boundaries. Reprocess affected shifts only. A missing connection or punch is an exception requiring review.

## 5. Attendance and admin screens

Use the current company portal and add **Attendance** alongside **Daily Work** in [Staff & payroll](../src/pages/EmployeesPage.tsx). Scope queries and exports by company, date and permission. Keep financial details in payroll-authorized views.

| Screen | Main actions |
| --- | --- |
| Today | See scheduled, present, late, still working, absent, on leave and missing-punch counts. Open an employee's chronological punches and sync status. |
| Daily Work | Select employee, date and attendance. Show a live late calculation as soon as In Time is entered. Calculate worked time and OT when Out Time is available. |
| Late & No Pay | One register with filters for Late and No Pay. Automatically show dated deductions, manual adjustments, waivers, the source record and payroll claim. Supervisors can add or correct an entry with a reason. |
| Employee Daily Log | Show attendance, notice, covering, paid leave balance, actual lateness, deductible hours, OT and correction history. Open the same correction form from the selected date. Display monetary values by permission. |
| Salary advances | Keep the existing employee, advance date, amount and notes form. Show the reference, deduction month and claimed payroll. |
| Timesheets | Review shift date, scheduled hours, IN/OUT pairs, breaks, worked time, late minutes, early departure, proposed and approved OT, source and approval state. Filter by employee, date and exception. |
| Exceptions | Resolve missing or ambiguous scans, clock drift, manual conflicts, leave and holidays. Record the reason, original values, correction, actor and time. Bulk-approve complete reviewed rows only. |
| Employees | Assign a device ID, check enrollment status, verify a test scan and end a mapping. Show the effective shift and policy. |
| Shift & OT Settings | Reuse company day/night times. Add dated shift assignments, work calendars, late and OT policies, preview examples and activation dates. Keep financial settings admin-controlled. |
| Device setup | Group admins register the shared source, manage ranges, rotate credentials, inspect gaps and resolve unknown IDs. Company admins see only records for their authorized company. |
| Payroll and reports | Review monthly days, paid units, minutes late, OT by rate, exceptions, deductions and net impact. Trace each amount back to a work date, policy and approval. Show the same breakdown in paysheets and payroll exports. |

### Shift calculation

- In **Staff & payroll → Shift & OT Settings**, edit Day Start, Day End, Night Start and Night End for the selected company. The existing shifts are contiguous. Day End equals Night Start and Night End equals the next Day Start. Use the shift effective on the work date and snapshot it on save. Default the assignment from the employee profile. Resolve rotating or flexible shifts to the actual scheduled shift before calculating lateness.
- For a day worker, count only time worked after Day End as OT. Start at the later of Day End and the actual arrival, subtract applicable unpaid gaps, and stop at departure. Ending at 17:30 gives zero OT for a 17:30 Day End. Leaving at 18:45 gives 1 hour 15 minutes. Arriving at 18:00 and leaving at 18:45 gives 45 minutes. Never offset late minutes against OT.
- For a separately assigned night worker, compare arrival with Night Start. The scheduled night shift counts as regular time under the proposed roster policy. Keep the shift-start date through midnight, including month-end. A day worker continuing into the night earns OT for those extra hours.
- Sort by device timestamp. Apply approved early-arrival and late-departure windows and assign each punch to at most one shift. Use direction codes only after hardware verification. For directionless scans, propose IN and OUT for exactly two plausible punches. Send a single punch, overlapping shifts or ambiguous extra scans to review. Alternating every scan can turn a missed OUT into a false arrival the following day.
- Sum valid paired intervals. Apply unpaid breaks once, excluding gaps already recorded by OUT/IN pairs. Preserve exact timestamps, calculate elapsed time before rounding, and display regular and OT minutes separately. Require an explicit decision for a missed shift after checking sync, leave, holidays and the schedule.
- Move a timesheet from **Draft → Needs review or Ready → Approved → Claimed**. Keep immutable source events. Changes to unclaimed approved time create a revision and require fresh approval. A changed claimed shift opens a correction request against the original payroll. Preserve previous revisions and every decision.

## 6. Attendance decisions and payroll

The following rules apply equally to a supervisor's manual entry and a verified fingerprint record. The Daily Work preview, employee Daily Log, Late & No Pay register and payroll must show the same decision for a given revision.

### Daily Work form

| Attendance dropdown | What the operator does | What the system displays and saves |
| --- | --- | --- |
| Present | Enter In Time and Out Time, or check the proposed scans. Enter target details where applicable. | On In Time, immediately show actual late minutes, rounded deductible hours and amount. On Out Time, show total hours and OT. |
| Absent | Answer only **Was the absence reported?** with **Yes** or **No**. Require an explicit choice. | Show the applicable leave decision, balance change or **Covering pending**. Disable the time, work and target fields. |
| No Pay | Select the employee and work date, then choose **No Pay**. | Disable all remaining work, notice and covering inputs. Show one dated LKR 1,200.00 deduction and zero worked hours, targets and OT. |

On a status change, clear incompatible input and replace the previous calculated result. The server enforces the same combinations. Direct No Pay and an absence that becomes No Pay both have the same financial effect. Keep the original attendance choice and reason so a supervisor can explain the outcome.

### Late arrivals

Use the effective scheduled start, Basic Salary and Monthly Incentive for the work date. The proposed Basic Salary field is the employee's monthly rate (`monthly_rate`). Use the full monthly incentive (`monthly_incentive`), independent of the day's target achievement. An explicit zero incentive is valid. Flag a missing salary basis for review, especially for daily and piecework employees.

| Step | Calculation |
| --- | --- |
| Actual late minutes | `max(0, arrival minute − scheduled start minute)` using dated local times |
| Deductible hours | `ceil(late minutes ÷ 30) × 0.5` |
| Hourly deduction | `(Basic Salary ÷ 200) + (Monthly Incentive ÷ 200)` |
| Daily deduction | `round(deductible hours × hourly deduction, 2)` |
| Monthly late deduction | Sum each eligible day's rounded currency amount for that employee |

Apply zero grace minutes. Round **each arrival independently** up to the next half-hour block. Exact multiples of 30 minutes stay on their boundary. Retain the full precision of the hourly rate until rounding the daily amount. For device timestamps, the proposed minute precision matches the manual HH:MM entry. Preserve raw seconds for review.

**Example** — Sandeep has a basic salary of LKR 60,000 and a monthly incentive of LKR 10,000. His hourly deduction is LKR 300 + LKR 50 = **LKR 350**. For a shift starting at 08:30, the Daily Work preview at 09:05 reads **35 min late · 1.0 h deductible · LKR 350.00**. This appears before an Out Time is entered.

| Minutes late | Deductible hours | Deduction at LKR 350/hour |
| --- | --- | --- |
| 0 or early | 0 | LKR 0.00 |
| 1–30, including 5 and 20 | 0.5 | LKR 175.00 |
| 31–60, including 35 | 1.0 | LKR 350.00 |
| 61–90, including 75 | 1.5 | LKR 525.00 |
| 91–120 | 2.0 | LKR 700.00 |
| 121–150 | 2.5 | LKR 875.00 |

Continue the same rule for longer delays. The rounding applies only to the deduction. Worked hours, OT and the Daily Log use actual timestamps.

### Absence, annual leave and covering

Each permanent employee has **21 days per calendar year**, January 1 through December 31, in their company. Use the work date to select the leave year. The annual allowance renews on January 1. The 21st eligible day consumes the last day of leave. The next eligible absence becomes No Pay.

| Employee | Notice | Additional condition | Outcome | Days used from 21 | Deduction |
| --- | --- | --- | --- | --- | --- |
| Permanent | Yes | At least one day available | Paid leave | 1 | LKR 0 |
| Permanent | Yes | Balance exhausted | No Pay | 0 | LKR 1,200 |
| Permanent | No | Any balance | No Pay | 0 | LKR 1,200 |
| Non-permanent | No | Any covering status | No Pay | 0 | LKR 1,200 |
| Non-permanent | Yes | Awaiting supervisor | Covering pending | 0 | Pending |
| Non-permanent | Yes | Covering confirmed | Covered absence | 0 | LKR 0 |
| Non-permanent | Yes | Supervisor confirms no covering | No Pay | 0 | LKR 1,200 |
| Any | Direct No Pay | Explicit selection | No Pay | 0 | LKR 1,200 |

- Use the employee's employment type on the work date. Treat Contract, Temporary, Casual and Part time as non-permanent. Send missing or unrecognized types to review.
- When a non-permanent employee gives notice, create a separate **Covering pending** task. A supervisor selects **Covered** or **No covering** and can record the covering details. Save who decided and when. Keep the day pending until the decision, and block payroll completion for that employee and month in live mode while it is unresolved.
- Track opening usage, dated debits, restorations and remaining days. For a mid-year rollout, enter verified leave already used in that calendar year. A correction restores the prior debit before reassessing the replacement. Calculate in work-date order, serialize concurrent changes and show any later dates affected. Refer changes that touch posted payroll to the correction workflow.
- Keep a missing fingerprint scan in review until attendance is established. A missing log, incomplete sync or missing OUT cannot by itself create a No Pay charge or consume leave.

### Late & No Pay register and supervisor corrections

1. **Automatic entries.** Saving a complete Daily Work record or approving imported attendance updates the same dated register. Include employee, date, kind, notice, covering decision, minutes, deductible hours, rate, amount, source, reason and claim status. Show Late and No Pay totals separately.
2. **Manual entries.** A company-authorized supervisor can add a missing Late or No Pay event, correct the time, correct an absence decision, confirm covering or waive a charge. Enter employee, date, kind and reason. For Late, enter the actual arrival or late minutes and preview the same formula. For No Pay, preview LKR 1,200. A manual amount override records both the automatic and the authorized amount with the reason.
3. **One result per day.** Reopen the matching record when one exists. A full-day No Pay decision excludes Late, OT and a paid-leave debit for that date. Reconcile any conflicting work or OT claim before saving. If a scan arrives after a manual decision, preserve both sources for review and apply only the resolved charge.
4. **Daily Log.** Add date-level **Edit** and **Resolve covering** actions for authorized users. Show the original event, current outcome, reason, leave used and remaining, and linked payroll reference. Refresh Daily Work, the register, Daily Log and payroll preview together after a correction.
5. **Audit.** Store old and new values, editor, time and reason. Require a fresh preview when another user changes the same row. For claimed records, open the authorized payroll correction flow. Preserve the original receipt, paysheet and journal.

### Salary advances and the monthly deduction breakdown

Use **Employees → Record advance** or **Staff & payroll → Salary advances** to save employee, actual advance date, amount and optional notes. Each advance has a unique reference. Payroll selects the same company's employee and salary month using the advance date, even when the payment is processed next month. Multiple legitimate advances on one day stay distinct. Only outstanding, posted advances enter the calculation.

In **Payroll → Deductions**, automatically load the eligible dated lines for Late, No Pay and salary advances. Show individual dates, reasons, reference links, section subtotals and a combined total before posting. Keep other payroll deductions and employer contributions separate. Use the same amounts and dates in the saved paysheet, PDF and payroll reports.

**Example for December 2026** — These entries use Sandeep's LKR 350 hourly deduction. Assume an otherwise complete month with one salary advance.

| Date | Source | Calculation | Deduction |
| --- | --- | --- | --- |
| Dec 2 | Late | 5 min → 0.5 h | LKR 175.00 |
| Dec 4 | Late | 20 min → 0.5 h | LKR 175.00 |
| Dec 7 | Late | 35 min → 1 h | LKR 350.00 |
| Dec 9 | Late | 75 min → 1.5 h | LKR 525.00 |
| Dec 11 | No Pay | 1 day | LKR 1,200.00 |
| Dec 12 | Salary advance | Example advance | LKR 5,000.00 |
| **Total** | **Late 1,225 + No Pay 1,200 + advance 5,000** | | **LKR 7,425.00** |

Subtract LKR 7,425 from that month's gross earnings along with any other applicable employee deductions. The incentive used to compute the late rate continues to follow the existing target-based earning rules.

### Administration and activation

Keep the confirmed company policy as the starting configuration. Company admins manage shift times, OT rates and eligibility, the deduction parameters, leave allowance, activation date and supervisor permissions. Date and audit policy changes, show their effect on example records, and preserve previously posted amounts. Verify the applicable wage conditions for each employee category before switching on financial posting. [Department of Labour wage guidance](https://labourdept.gov.lk/salary-wages-leave/) · [Wages Boards gazettes](https://labourdept.gov.lk/extraordinary-gazettes-the-wages-boards-ordinance/)

### Integrate with current payroll

| Pay model | Calculation |
| --- | --- |
| Monthly | Use the contractual salary and eligible approved adjustments. |
| Daily | Pay approved units at the effective day rate, reconciling any existing wage claim for the date. |
| Hybrid | Apply monthly and daily components according to the employee's terms and charge each loss of time once. |
| Piecework | Use existing output claims and apply attendance adjustments only for eligible components. |

- **Daily Work** — The existing route posts incentive targets and requires a monthly incentive for present entries. Offer approved times as a prefill. Keep production targets, activity and incentive percentages under the current workflow. A worker with zero incentive must still be able to attend and earn eligible OT. [Staff workflow SQL](../supabase/migrations/20261123182242_add_staff_attendance_profiles_advances.sql)
- **OT** — The manual path derives OT from Daily Work and uses the employee's OT rate and incentive. Add a dedicated operation for approved attendance OT that writes to `overtime_entries` with a source link. Reconcile existing manual OT first. Use the existing `payroll_overtime_claims` exactly once. Preserve eligible target allowances separately and support zero incentive. Check the stored hour precision against minute-based pay before using fractional hours. [OT claims](../supabase/migrations/20260922130000_add_overtime_workflow.sql) · [Target hours](../supabase/migrations/20261122171034_add_adjustable_target_hours.sql)
- **Preview** — Server calculation returns approved timesheet revisions, proposed earning and deduction lines, reasons, blocking exceptions and total changes. Compare with manual entries and existing claims. In preview mode, keep simulated lines outside the payable earnings lists. [Payroll preview](../src/pages/employeesPayroll.ts)
- **Post** — Use `payroll.post` and the existing `erp_execute` transaction. Validate company, employee, salary month, policy, approval and revision. Lock eligible sources in deterministic order and recompute inputs. Require a refreshed preview for stale data. Claim each item once and write payroll details, claims, journal and audit together. Reconcile advances, contributions and manual deductions with the existing calculation. Reject duplicate or forged server-calculated lines.
- **Corrections** — Preserve the original pay and journal snapshots. Respect payment and period locks. Use existing `payroll.reverse` and `payroll.replace` semantics to release and reclaim linked items atomically. For a closed period, route the approved difference to the next permitted adjustment process. A later upload must never rewrite a paysheet.

## 7. Data model, permissions and API

Proposed additions are grouped by responsibility. Use company-aware foreign keys, explicit grants, RLS and the existing operation guards. Keep unassigned events and integration credentials in restricted server-side storage. [ERP architecture](ARCHITECTURE.md) · [Supabase API access controls](https://supabase.com/docs/guides/api/securing-your-api)

| Records | Required constraints and history |
| --- | --- |
| Devices, collectors and ranges | Registered terminal identity, credential digest, revocation, status, effective company ranges and single source ownership. |
| Device assignments | Device, numeric ID, company, employee UUID, effective interval and verification. Prevent concurrent and historical overlap. |
| Punches and import receipts | Stable source keys, original ID and timestamp, normalized instant, receipt time, device modes, resolution history and delivery results. Index by device, ID and time. |
| Shift assignments, calendars and policy versions | Company, employee or group, effective dates, shift times, holidays, approved leave and calculation inputs. Reject conflicting rules. |
| Daily attendance and revisions | Company, employee, local work date, shift snapshot, manual or device source, punch links, worked minutes, attendance choice, employment type, reported absence, final decision and revision. One active daily result. |
| Annual leave ledger | Company, employee, calendar year, opening usage, allowance, dated usage or restoration and source revision. Enforce one active debit per paid-leave day and serialize changes to the same balance. |
| Covering decisions | Absence revision, pending or confirmed outcome, supervisor, decision time and notes. A corrected absence supersedes its old covering decision. |
| Late and No Pay register | Work date, source, reason, actual late minutes, deductible half-hour blocks, basic salary, incentive, rate, calculated amount, authorized override, final amount and audit history. Enforce one active attendance deduction per employee, company and day. |
| Payroll links | Source revision, component, date, minutes, rate, amount, linked OT or wage claim, payroll ID and release metadata. Permit only one active claim per source component. |

### Proposed API surface

All paths below are relative to `/api/v1`. Use the existing [routes](../server/routes.js), [Zod schemas](../server/validation.js) and [database gateway](../server/gateway.js). Human requests use the signed-in user and selected company. Enforce each permission on the server and in the database. Require idempotency keys for writes and revision checks for edits.

| Route family | Purpose and authorization |
| --- | --- |
| `POST /attendance/import` | Authenticate the source credential, validate the bounded batch and call a narrowly scoped ingestion operation. Limit the response to receipts and errors. |
| `/attendance/devices` and `/attendance/ranges` | Group administrator manages shared source setup, credential rotation and ID boundaries. |
| `/attendance/assignments` and `/attendance/policies` | Company admin manages verified mappings and dated rules. Shared device changes require group scope. |
| Existing `/daily-work` and `/shift-settings` | Extend Daily Work with attendance choice and notice. Derive results and update leave and deductions in the same transaction. Support existing callers and retain company-specific shift settings. |
| Existing `/salary-advances` | Reuse dated posting, reversal, month filtering and payroll claims. |
| `GET /attendance/leave-balance` and `POST /attendance/days/:id/covering` | Read the employee's balance for the work year. Allow authorized supervisors to resolve a reported non-permanent absence. |
| `/attendance/deductions` | Read dated Late and No Pay entries and their sources. Limit manual additions, corrections and waivers to authorized supervisors. |
| `GET /attendance/days` and `GET /attendance/exceptions` | Authorized staff view paginated company records. Restrict unresolved cross-company records to group setup. |
| `POST /attendance/days/:id/correct` and `POST /attendance/days/:id/approve` | Designated attendance editors propose corrections. Authorized approvers accept a specific revision. Audit both operations. |
| `GET /attendance/payroll-preview` and existing `/payroll` writes | Require payroll read access for monetary previews and payroll write access for posting, replacement and reversal. |

Use company-specific attendance read, correction, covering and approval permissions. Grant supervisor actions to authorized accounts explicitly. The employee profile's job title alone confers no system permissions. Restrict monetary details to authorized users, including on the Daily Log. Include company ID in query cache keys. Test direct API requests, database policies and company switches independently.

## 8. Delivery plan and release checks

| Stage | Deliverable | Exit check |
| --- | --- | --- |
| 1. Establish baseline | Isolated database, synthetic CK and AR rosters, existing shift settings and payroll fixtures | Record current results for Daily Work, OT, dated advances, posting and reversal. |
| 2. Daily Work | Attendance dropdown, immediate Late preview, actual OT hours, notice, annual leave and supervisor covering queue | Confirm every row in the absence table and every half-hour boundary. |
| 3. Review and corrections | Late & No Pay register, editable Daily Log, authorized manual entries, audit and payroll preview | All screens show the same dated decision. Correcting an entry restores leave and replaces charges exactly once. |
| 4. Fingerprint integration | LAN collector, retry queue, import API, mappings and device status | Test both companies, repeated uploads, outages, late delivery and manual conflicts. Verify a physical shift from each company before enabling device import. |
| 5. Post in staging | Transactional payroll claims, paysheets, reports, journals, reversal and replacement | Reconcile a complete salary month per company. Verify retries, concurrent posting, settlement, period locks and manual workflow parity with flags off. |
| 6. Release | Reviewed migrations and application rollout with company modes off | Enable attendance, compare payroll previews, then activate payroll for each company individually. Verify balances and posted totals after the first cycle. |

### Acceptance cases

- **Identity** — Test `0`, `1`, `500`, `501`, `999`, `1000`, `1001`, zero padding, malformed IDs, duplicate assignment, transfer and delayed delivery after reassignment. A CK user must have zero access to AR records through screens, exports, APIs or database queries.
- **Time and OT** — Test exact shift start and end, early arrival, departure after Day End, changed shift settings, missing OUT, repeated scans, breaks and a shift crossing month-end. Confirm OT only covers time actually worked after Day End for a day worker.
- **Late** — Verify 0, 1, 5, 20, 30, 31, 35, 60, 61, 75, 90, 91, 120 and 121 minutes. Two five-minute delays on different dates cost LKR 350 in total at the example rate. Changing In Time back to the scheduled start removes the unclaimed Late entry.
- **Leave** — Start a permanent employee with 20 days used. A reported absence consumes day 21. The next reported absence costs LKR 1,200. An unreported absence always preserves the leave balance. Check December 31 and January 1, corrections, opening usage and two simultaneous requests for the last day.
- **Covering and No Pay** — Test reported non-permanent absence through pending, covered and no-covering outcomes. Test unreported absence, direct No Pay, manual corrections and switching back to Present. Check that no hidden hours or targets persist and one day produces at most one attendance deduction.
- **Payroll** — Verify the LKR 7,425 example, two advances on one day, a next-month advance, reversal before payroll, zero incentive and corrected Daily Work. Compare preview, saved lines, paysheet, report and balanced journal. A second concurrent claim must fail or return the original receipt. Reversing payroll releases claims while retaining the attendance and leave decisions.
- **Regression** — Run `npm run check`, the SQL checks in `supabase/tests/` on the isolated database, collector protocol and replay tests, and new attendance permission and payroll tests. Exercise existing company reset handling with synthetic records to verify the other company's history and shared terminal survive.
- **Rollback** — Return the affected company to attendance-only or off. Reconcile its pending claims before resuming manual payroll. Preserve accepted events, mappings, audit history and posted claims. If the shared receiver needs to stop, retain unsent events and reconcile both companies after recovery. Correct posted amounts through the authorized payroll workflow.

## 9. Decisions for the pilot

| Decision | Proposed starting point | Evidence needed before activation |
| --- | --- | --- |
| Company order and occupied IDs | CK `1–500`, AR `501–1000` | Reconciled terminal and ERP employee rosters |
| Device identity and direction | Match the registered terminal and review ambiguous punches | Observed `dev_id`, verified arrival/departure samples and reconnect test |
| Salary basis | Map Basic Salary to the monthly rate and use the full monthly incentive | Confirm the contractual basis for workers without a monthly rate |
| Shift and clock policy | A day worker earns OT after Day End. A scheduled night worker uses Night Start. Compare attendance at minute precision. | Verify separately rostered night staff and the handling of seconds on the physical machine |
| Leave rollout | 21 days per calendar year for permanent staff, with supervisor-confirmed covering for notified non-permanent staff | Verified opening usage and list of authorized supervisors for each company |
| Operations | Site receiver with a durable queue and independent company switches | Confirmed operator, staging URL, collector credential, recovery test and retention periods for local and ERP records |

## 10. Run the attendance pilot

- Use **Staff & payroll → Attendance → Setup** to set the company mode and effective date. Enter opening leave usage for the selected fiscal year before processing new absences.
- Register the terminal using its verified Device ID. Store the collector token in the site host's environment. Assign a terminal user ID to each employee after verifying the roster. The ERP validates CK IDs 1–500 and AR IDs 501–1000.
- Set `FINGERPRINT_PROFILE_SYNC_ENABLED=true` on the collector to enable profile jobs. In each company portal, save the registered terminal under **Attendance → Setup** and enable automatic sync for new employee profiles. The **Employees** table shows the reservation, terminal ID, verification status and any retryable failure.
- On the site host, uncomment the relevant RS9n settings in the local environment file. Set `ATTENDANCE_IMPORT_ENABLED=true` and `ATTENDANCE_ERP_BASE_URL` to the verified ERP API. Use `npm run attendance:collector` with Node 22. Set `ATTENDANCE_ENV_FILE` if the local settings are in a separate file. Preserve `ATTENDANCE_QUEUE_FILE` when restarting or updating the collector.
- Compare test punches with the terminal. **Fingerprint punches → Suggested IN / OUT** groups scans by employee and shift date. Ready pairs open Daily Work with both times and the scheduled shift filled in. Confirm the record and enter the Daily Work targets before saving. Use **Individual scans** for manual review or when an employee's rotating shift needs to be selected.
- Suggestions use the assigned Day or Night shift. Overnight dates change midway between the previous shift end and the next shift start, so an early evening IN and a morning OUT can share the same shift date. Same-minute repeats count as one scan. Extra distinct scans, incomplete pairs, and Day departures before the scheduled end stay available for manual review.
- A shift that ends on the same day needs an OUT scan from that day. A scheduled overnight shift can use a next-morning OUT. If the employee missed OUT, confirm the actual departure time before entering it in Daily Work.
- Open **Attendance records → All attendance** to see posted Daily Work, including dates recorded before attendance rules were enabled. Use **Present** to find worked days. Older Daily Work entries display their recorded times without creating payroll deductions.
- Compare payroll in **Payroll preview** mode. Approve eligible OT and resolve covering in **Attendance records**. In **Payroll enabled** mode, posting claims eligible deductions and OT for that salary month. Existing dated advances follow the standard payroll flow.

## 11. Production cutover

### Confirm the ERP database and deploy

CK and AR share one Supabase production project. The ERP scopes access and records by `company_id`. Verify both companies' records in the live ERP project before applying migrations. The schema creates both company codes, so the company names by themselves are insufficient. An authorized operator can compare employee and payroll record counts in that project's SQL Editor.

```sql
begin read only;
select companies.code,
       (select count(*) from public.employees where company_id = companies.id) as employees,
       (select count(*) from public.payrolls where company_id = companies.id) as payrolls
from public.companies
where companies.code in ('CK', 'AR')
order by companies.code;
rollback;
```

1. The live browser build uses Supabase project ref `wnutabervhntqceselwf`. Confirm that it contains the current CK and AR records, and check that the existing Vercel **Production** `VITE_SUPABASE_URL` and `SUPABASE_URL` (if set) both point to it. Confirm sign-in and a read-only employee lookup in each company. A readiness response checks the API's connection to its configured project. Public catalog image URLs can refer to a different Storage project.
2. Verify a recent restorable production backup. Review the linked migration history and dry run from the release checkout before applying the SQL. The attendance migrations are `20261213062633_attendance_and_payroll.sql` and `20261213072559_fingerprint_employee_sync.sql`. The release carries schema changes. Employee, user, attendance, payroll and queue data from development stay in their own environment.

   To use the [GitHub migration workflow](../.github/workflows/supabase-migrations.yml), create the GitHub environment named `production` and set its `PRODUCTION_SUPABASE_DB_URL` secret to the shared project's **Session pooler** Postgres URI on port `5432`. Fill in the database password in the URI, percent-encode reserved password characters, and add `?sslmode=require` (or `&sslmode=require` if the URI already has query parameters). The workflow checks that the URI targets `wnutabervhntqceselwf`. Use [Supabase connection settings](https://supabase.com/docs/guides/database/connecting-to-postgres) and [GitHub environment secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets).

   In GitHub **Actions → Apply production Supabase migrations → Run workflow**, choose `main` and keep **dry_run** enabled to verify the existing pending migrations. Run it again with **dry_run** disabled to apply them. Future pushes to `main` that change `supabase/migrations/` run the dry run and apply pending migrations automatically. Use one production migration mechanism. If the Supabase GitHub integration already applies migrations automatically, keep using that mechanism instead of configuring the workflow secret.

   An authorized operator can also apply the versioned migrations from the release checkout with the Supabase CLI.

   ```bash
   npx supabase@2.122.1 link --project-ref YOUR_CONFIRMED_PRODUCTION_PROJECT_REF
   npx supabase@2.122.1 migration list --linked
   npx supabase@2.122.1 db push --linked --dry-run
   npx supabase@2.122.1 db push --linked
   ```

3. Deploy the matching frontend and Node API together to the existing Vercel project. If Vercel watches this repository's `main` branch for production, a push or merge to `main` starts the release with the existing Production environment. Use `VITE_API_URL=/api/v1`, the confirmed Supabase project URL and publishable key in the browser build, and that project's `SUPABASE_SECRET_KEY` in the server environment. Redeploy after any environment change. [Environment template](../deploy.env.example) · [Vercel GitHub integration](https://vercel.com/docs/git/vercel-for-github)
4. Verify that Supabase applied both migrations and Vercel published the matching code. Check `/api/v1/health/ready` for HTTP `200` and `/api/v1/attendance/settings` for HTTP `401` when signed out. Sign in with a production account and open **Staff & payroll → Attendance → Setup** in both companies. A working authenticated lookup verifies table access. Leave payroll deductions disabled during the fingerprint check.

### Connect the site terminal

| Where | Value |
| --- | --- |
| RS9n Web Server URL | `http://LAPTOP_LAN_IP:8080` using the site's collector host address |
| Collector `ATTENDANCE_ERP_BASE_URL` | `https://ck-sys-v3.vercel.app/api/v1` |

Keep the collector running on the same LAN as the RS9n. Reserve the collector host's LAN address in the router. If the collector moves to another machine or its address changes, update the RS9n Web Server URL and `RS9N_COLLECTOR_HOST` to match. The collector connects outbound to the ERP over HTTPS. Keep port `8080` private to the site LAN.

Register the shared RS9n once in the production ERP. Both companies use the same collector URL and device token. The attendance import assigns punches to CK or AR using the terminal UID range and the employee assignment in that company.

1. In production **Attendance → Setup**, a group admin uses **Register / rotate token** with the actual terminal identifier. Save the production token as `ATTENDANCE_IMPORT_TOKEN` in the private site collector environment file.
2. Use a separate production `ATTENDANCE_QUEUE_FILE` on a persistent volume. Preserve the existing queue for reconciliation before the handover. Start with `ATTENDANCE_IMPORT_ENABLED=false` and `FINGERPRINT_PROFILE_SYNC_ENABLED=false`. Only one collector can bind the site LAN address and port at a time.
3. Reconcile the enrolled machine roster with the real production employees. Save the existing machine UIDs against the correct employees in **Attendance → Setup**. CK owns `1–500` and AR owns `501–1000`. Enable profile sync on the collector and in each company after reconciling the roster.
4. Select **Attendance only** and set the effective date in each company. Enable delivery, then scan a mapped employee from each company. Check `lastUpload` and `pending` at the collector's `/health` endpoint and verify the punch timestamp, employee and company in production **Fingerprint punches**.
5. Compare the first payroll cycle in **Payroll preview** with approved Daily Work entries, lateness, No Pay, OT and advances before enabling payroll deductions.

### Install the collector on the customer's laptop

1. Put the RS9n and the laptop on the same office LAN. In Windows, run `ipconfig` to find the laptop's IPv4 address for the connected office network. Read the terminal's IPv4 address and device identifier from its settings. Ask the network administrator to reserve both addresses in DHCP, or use the static addresses they assign. The example below uses laptop `192.168.10.20` and terminal `192.168.10.30`.
2. In the RS9n **Web Server** or **Push Server** settings, enter `http://192.168.10.20:8080` using the customer's laptop IP. If host and port are separate fields, enter `192.168.10.20` and `8080`. Set the machine clock to Sri Lanka time. On the private Windows network, allow inbound TCP `8080` from the terminal's IP. Keep the port inside the office LAN. [Windows Firewall rules](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule)
3. Install Node.js 22.13 or later in the Node 22 release line. Put [attendance-collector.mjs](../scripts/attendance-collector.mjs), [rs9n-protocol.mjs](../scripts/rs9n-protocol.mjs), and [rs9n-profile-sync.mjs](../scripts/rs9n-profile-sync.mjs) together in a folder the operator can write to. Create `.env.collector.local` beside those files and fill in the site's values.

   ```ini
   RS9N_DEVICE_ID=REPLACE_WITH_TERMINAL_ID
   RS9N_DEVICE_IP=192.168.10.30
   RS9N_COLLECTOR_HOST=192.168.10.20
   RS9N_COLLECTOR_PORT=8080
   RS9N_TIMEZONE=Asia/Colombo
   ATTENDANCE_ERP_BASE_URL=https://ck-sys-v3.vercel.app/api/v1
   ATTENDANCE_IMPORT_TOKEN=
   ATTENDANCE_QUEUE_FILE=./attendance-queue.sqlite
   ATTENDANCE_IMPORT_ENABLED=false
   FINGERPRINT_PROFILE_SYNC_ENABLED=false
   ```

4. Open PowerShell in that folder and run the collector. Use `Invoke-RestMethod http://192.168.10.20:8080/health` on the laptop to check traffic after the machine polls. Keep the collector and laptop running during attendance hours, and preserve the SQLite queue when restarting.

   ```powershell
   node --env-file=.env.collector.local .\attendance-collector.mjs
   ```

5. After production Attendance Setup is available, register the terminal once and put its token in `ATTENDANCE_IMPORT_TOKEN`. Match the existing machine UIDs to employees and set each company's attendance mode and effective date. Set `ATTENDANCE_IMPORT_ENABLED=true`, restart the collector, and verify a punch in each company. Enable `FINGERPRINT_PROFILE_SYNC_ENABLED=true` and the company's automatic sync setting when the employee roster has been reconciled. The laptop needs outbound HTTPS access to the ERP and the device token. Supabase keys stay on the ERP deployment.
