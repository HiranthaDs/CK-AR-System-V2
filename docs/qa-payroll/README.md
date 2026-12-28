**Follow-up:** [Release verification and outstanding gates](reverification.md) supersedes the initial SQL and test counts below.

# CK & AR stabilization and release assessment

**Hold release.** Local evidence from 28 December 2026 on `feature/payroll-production-stabilization`, based on `c1a0f97`. The initial working tree included changes in 13 files, including payroll screens, documentation and test 004. Those changes remain in place. No production connection, deployment, push, merge or salary engine switch occurred.

## Requirements and disposition

“Completed and verified” below refers to the local checks listed here. Browser evidence uses synthetic responses. Staging still needs an integrated application, API and database run.

| Area | Status | Outcome and evidence |
|---|---|---|
| Investigation, baseline and isolation | Completed and verified | Compared the working tree before and after, traced the payroll and Production paths and used network-isolated disposable databases. |
| Poya covering, leave and OT | Completed and verified | UI and SQL 018/023 exercise eligible full holidays, explicit leave, invalid or duplicate links, regular cutoff and payroll lock. Scans do not select leave. |
| Daily Record ordering and target breakdown | Completed and verified | Attendance precedes Day Type. Absent entries hide work fields. Saved regular and OT amounts have separate sources and status. |
| Daily Log, download and print | Completed and verified | Full month, long notes, missing days, component amounts and pagination tested locally. Report covers available daily components. It does not allocate unrelated monthly payslip items to dates. |
| Add OT and approval controls | Implemented but awaiting staging verification | Responsive summary, reasons, locks, spacing and callbacks checked with synthetic data. Exercise all roles through live staging approval and correction. |
| Production menus | Completed and verified | One product menu for Produce, Edit and Delete. Context actions across Products, purchases, bulk rates, conversions, rates and runs/history. Dashboard summary and page creation retain page-level controls. |
| Fiscal year and sidebar | Implemented but awaiting staging verification | 2026 through current year plus five, retaining valid future selections per user and company. Production transaction and dashboard requests checked. Master data stays undated. Check other modules and archival navigation in staging. Desktop sidebar close hidden above 900px. Mobile and modal controls retained. Browser window controls belong to the OS/browser. |
| Payroll preview consistency and shadow sample | Completed and verified | Shared wage base and cent sums, SQL fixtures and 45 comparisons below. |
| Half holidays, new multipliers and additional payroll holds | Blocked by a business-policy decision | Existing rules retained. See open questions. |
| Full independent salary candidate and exhaustive component comparison | Not implemented | Partial read-only reconciliation exists. No second posting path or activation flag was installed. |
| Physical fingerprint connectivity and engine activation | Deferred | Separate approval gates. No changes to device, collector, network, credentials, mappings, protocol or queue. |

## Findings and reproduction

| Severity | Reproduce and observe | Cause and resolution |
|---|---|---|
| High | Select a calendar-only full Poya day for an eligible worker and try covering an earlier weekday absence. | The legacy Sunday/holiday check missed the effective calendar template. The form and database validator now include the matching day roster and reject covering a full holiday as leave. |
| High | Cover a weekday with an 08:00–17:00 shift and eight paid hours. Enter 06:00–22:00 or the exact shift. Old OT was eight or one hour. | Preview and SQL used paid hours to derive a 16:00 cutoff. Save the actual shift boundary, use the saved end in attendance rules and separately cap eligible paid hours. |
| Medium | Review an OT-only day with a positive target rate, then post separate OT. | A regular-only field could show zero. The new view adds OT once, giving separate posted OT precedence even at zero. Display changes create no claims. |
| Medium | Correct an open record after an incentive change. | The preview could retain the old rate while the correction writer applied active terms. The correction shows the rate change. Saved history uses snapshots. |
| Medium | Load more than one page of employee records or interrupt the next fetch. | A visible page cannot establish a complete month. Verified pagination and query readiness now gate reports. Missing dates remain distinct from absence. |
| Medium | Change company after selecting a fiscal year and inspect Production requests. | Shared selection and inconsistent date filtering could show the wrong period. Scope storage and request dates per company. |
| Low | Open a narrow product card, approval group or Daily Log row. | Standalone buttons and combined notes/actions crowded the row. Shared menus, dedicated action cells and scoped spacing resolve this. |

## Calculation and controls

For fixture 023, the employee has leave on 22 December and an applicable full Poya template on 23 December. The operator explicitly links the leave. The validation and linking functions check company, employee, prior absence, availability and locks. The existing unique covering constraint and leave rebalance remain in force. Regular paid hours and elapsed shift duration are separate.

| Step | Fixture result |
|---|---|
| Early plus late OT | 120 + 300 = 420 minutes. Exact shift gives zero. Saturday 08:00–13:00 with 06:00–17:00 gives 120 + 240 = 360. |
| OT earnings and target | 7 × 225 = 1,575 and 7 × 50 = 350. OT total LKR 1,925. |
| Regular and combined targets | 8 × 50 at 100% less zero production offset = 400. Total target LKR 750. |
| Daily and monthly | Daily addition LKR 2,325. Monthly 60,000 + 2,325 = 62,325. Separate OT replaces attendance OT. Claimed reversal rejected. |

The rates above belong to fixtures. Full OT keeps the existing meal function. Saturday covering uses the configured Saturday cutoff subject to the effective shift. Overnight ends roll forward. Manual changes retain reason and approval checks. Open projections use saved minutes and rates. Reviewed or claimed attendance uses recorded amounts. Separate posted OT takes priority. Production cover reduces the regular incentive. No historical amounts are synthesized from current rates.

### Previous paths

```mermaid
flowchart LR
  Individual --> Seed[Employee defaults and estimate]
  Bulk --> Estimate[Bulk wage estimate]
  Daily[Daily Record estimate] --> Writer[Work writer and attendance trigger]
  Writer --> Claims[Attendance, target and OT claims]
  Seed --> Preview[ERP preview RPC]
  Estimate --> Preview
  Claims --> Preview
  Preview --> Verify[Verification ticket]
  Verify --> Post[Payroll posting and ledger]
```

### Implemented paths and proposed boundary

```mermaid
flowchart LR
  Individual & Bulk --> Shared[Shared wage base and draft helpers]
  Roster[Effective shift and holiday] --> Save[Saved cutoff and paid hours]
  Save --> Register[Attendance, leave and reviewed OT]
  Register --> View[Daily target projection]
  View --> Log[Work, log, PDF and print]
  Register --> Sources[Claims and offsets]
  Sources & Shared --> RPC[Existing ERP preview and verification]
  RPC --> Post[Atomic post per employee]
  Post --> Lines[Payroll lines and claims]
  Lines --> Shadow[Read-only reconciliation]
  Sources -. proposed .-> Candidate[Modular SQL calculation]
  Candidate -. compare only .-> Shadow
```

Individual and bulk drafts still use employee defaults. The client sums money in cents for the shared preview. PostgreSQL uses numeric amounts rounded to two decimals. The target check rounds hours × rate before applying the percentage and rounding again. Existing estimates and percentage calculations still use JS numbers. Treat them as provisional.

`POST /payroll/preview` reaches `public.erp_execute` and the existing preview wrapper. The posting simulation rolls back in a subtransaction. A 15-minute verification binds actor, company, draft and totals. Posting or replacement checks expected totals. Unique active source claims and employee/month posting guard against duplicate pay. Bulk processing posts per employee. Reconcile each result before retrying an interrupted batch.

Scan pairing, reconciliation and review precede claims. Pending OT and newly received linked scans have existing checks. The fixtures exercise advances, deductions, claim protection and preview rollback. A missing expected date appears in the log. A universal stop for missing attendance or unmatched earnings was not established. No new stop was added. Independent approval separation, paid adjustments, final settlements, payment reconciliation and period closure still need end-to-end verification. No confirmed double payment or cross-company breach was demonstrated.

### Remaining architecture and discrepancy report

Stages A and B have local fixes and synthetic golden cases, subject to the SQL failures below. Stages C–E are partial. [Read-only SQL](../../supabase/qa/payroll_shadow.sql) groups by company, payroll, line kind and component. It compares active claims and saved values with posted lines, recalculates priced wages and piecework from quantity and rate, reconstructs net regular targets and aggregates earnings, deductions, contributions and net. Unpriced or discretionary inputs can be carried. Attendance amounts come from the register. This cannot detect an erroneous source shared by both sides or earnings missing from both.

Stage F produced [45 component and total comparisons](shadow.csv) across four synthetic payrolls. All deltas were zero.

| Fixture | Company | Gross | Deductions | Net |
|---|---|---:|---:|---:|
| 008 | CK | 60,000 | 5,087.50 | 54,912.50 |
| 008 | AR | 60,000 | 5,087.50 | 54,912.50 |
| 018 | CK | 67,475 | 1,200 | 66,275 |
| 023 | CK | 62,325 | 0 | 62,325 |

- **Client-requested correction and legacy defect** — 018 previously expected one spurious hour. Correcting 20 to 19 hours reduces the old LKR 66,650 net by 375 to 66,275. This changes a test expectation for new calculations only.
- **Unexpected regressions** — none in the sampled comparisons. The two SQL failures below remain unresolved.
- **Unconfirmed policy** — holiday multipliers and partial holiday covering remain outside the comparison. No nonzero statutory case is in the sample.

For reproduction, run 008, 018 and 023 separately on an isolated migrated database with synthetic users. Insert the shadow SELECT immediately before each final rollback under an authorized fixture reader. Retain the rollback. For a committed fixture, run the SELECT inside a read-only transaction. Remove IDs before sharing results.

Remaining duplication includes TypeScript and SQL shift previews, payroll seed defaults, statutory estimates, historical wrapper functions and separate work, register and OT snapshots. For Stage C completion, resolve compensation by effective date in SQL, feed shift, leave and approved minutes into work earnings, then combine production, offsets, target, allowances, advances and deductions. Compute statutory contributions from approved historical bases and rates, then gross and net. Return itemized sources, rounding and exceptions through the existing preview boundary. Compare against frozen historical inputs before replacing estimates. Keep one posting authority.

## Verification record

| Check | Baseline | Final local result |
|---|---|---|
| npm run lint | 33 warnings | 0 errors, 33 warnings |
| npm test | 238/240. Public catalog quantity timing and correction preview 150 vs 225.06 | 248/248, 55 files |
| npm run build | Nullable values in PayrollRun and EmployeesPage | Passed, large chunk warnings remain |
| npm run test:api | — | 72/72, 10 files |
| PostgreSQL clean chain | — | All 77 migrations applied. 22/24 test scripts passed, including all scripts 006–023. |
| Upgrade | — | 76 migrations, committed synthetic 008, then new migration. All 22 sampled rows across payrolls, details, attendance days, daily targets and attendance claims identical before and after. 023 passed on upgrade too. |

Disposable Supabase PostgreSQL 17.11.0.006 used synthetic auth users and local storage schema only. SQL coverage included fingerprint processing, duplicate scans, shifts, hybrid OT, holidays, offsets, corrections and claims. Physical collection was excluded. The full manual adjustment matrix, every effective-date transition and paid reversal scenarios were not independently exercised.

**Open SQL failures** — 003 inspects the body of `private.perform_operation_v2` for a purge guard now in `perform_operation_before_target_incentives`. A disposable diagnostic following the wrapper reached a missing conversion type in its piecework fixture. 004 expects CK Plastics and AR Creation while the clean seed uses CK Plastic and AR Plastics. A temporary fixture matching those names also exposed a superadmin access expectation for `admin.user_access.set`. Reconcile the intended role and purge contracts before release. Neither assertion was disabled. No baseline SQL pass is assumed.

**Security** — 023 exercised an authenticated data-entry user who could see own-company work while new monetary fields were null. The invoker view and API check company rights for payroll reading, attendance supervision, employee management or system administration. The UI filters advances and actions. Company-scoped joins and wrong-employee checks supplement existing RLS. Legacy raw columns, attendance and overtime routes still require a full role-by-role review. Verify direct API, database and export access across both companies before sign-off.

## Visual evidence

Chromium used synthetic API responses at 1440, 820 and 390 pixels. CK 2027 and AR 2028 persisted across reload with corresponding Production date requests. Menu keyboard navigation, Escape and focus return were checked. Component tests cover callbacks and restricted actions.

- Products [before](before.png) and after at [desktop](after-1440.png), [tablet](after-820.png) and [mobile](after-390.png) widths.
- Employee Daily Log on [desktop](log.png) and [mobile](log-mobile.png). Add OT on [desktop](ot.png) and [mobile](ot-mobile.png).
- [Monthly download](monthly-download.pdf) has three pages. [Browser print output](browser-print.pdf) has four. Both retain 31 December dates, repeated headings, numbering and the end of a long note. Chromium rendered the print popup using CSS page size. The native printer dialogue and Sinhala font coverage remain unchecked.

## Changes and rollout

- `EmployeesPage`, `StaffWorkflow`, attendance components, `staffRows`, `dailyLogPdf` and API types handle attendance, OT, log data and reports. `employeesPayroll` and `PayrollRun` share draft arithmetic.
- `App`, `AppShell`, `fiscalYear`, `ActionMenu`, `ProductSetup`, `ProductionPage` and scoped styles handle permissions, navigation, menus and layout.
- `server/routes.js` filters projections. Tests include API routes, payroll, Production, fiscal years, unrestricted access, stabilization and SQL 018/023.
- [Forward migration](../../supabase/migrations/20261228100000_covering_and_target_projection.sql) transactionally updates three existing function definitions using guarded anchors and appends fields to the invoker view. It reloads the PostgREST schema and performs no historical data update. Apply once using migration tracking. Investigate any anchor mismatch before proceeding.

**Stage G plan, pending approval**

1. Resolve SQL failures, review role access and freeze approved policy cases. Back up staging and rehearse restoration. Record migration versions, function definitions and payroll/claim checksums per company.
2. Apply the forward migration on staging, then the matching API and UI. Verify role restrictions, historical comparisons, reversals, payment and closing flows separately for CK and AR. Recheck exported multilingual names and notes.
3. Keep the current engine active. Complete independent comparisons for daily, hybrid, piecework, statutory, settlement and reversal cases. Require signed component differences and separate business acceptance for each company. A future company switch should default off. Pilot one approved company and reconcile a full period before enabling the other.
4. On a discrepancy, halt affected posting, preserve audit evidence and revert application versions. Database rules are shared across companies. A UI rollback alone leaves the new SQL active. Use a reviewed forward corrective migration restoring prior behavior while retaining compatible columns. Reconcile any intervening posts through authorized reversal procedures. Never overwrite posted history. For a future engine pilot, disable its company switch and invalidate stale previews before resuming.

**Client decisions needed** — Which half-day or night holidays can cover leave? Which multiplier applies to each holiday and target? Should missing expected attendance or unclaimed earnings warn or block, and who can override? Which historical contribution base, final settlement and paid correction cases must finance approve for the candidate?
