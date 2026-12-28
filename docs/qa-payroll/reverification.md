# Release verification, 28 December 2026

**Hold the client release.** The database scripts pass. Browser-to-API-to-database acceptance, compensation access across dependent views, and finance policy sign-off remain open. Keep payroll posting on the existing engine. This update supersedes the SQL failure counts in the [initial assessment](README.md).

## Verification results

| Check | Result |
|---|---|
| Frontend and offline candidate | 268/268 in 56 files, including 16 new Production cases and four candidate tests. An earlier concurrent run missed the catalogue Add button. The complete rerun passed with four workers. |
| API | 72/72 |
| Lint and build | Zero lint errors, 33 warnings. Build passed with a chunk-size warning. |
| Clean PostgreSQL | 78 migrations and 24/24 scripts. Network-disabled PostgreSQL 17 Supabase image, local auth/storage schema bootstrap and two synthetic super admins. |
| Upgrade | Applied 76 migrations, committed test 008 for both companies, then applied the two December 28 migrations. Ordered JSON snapshots matched byte for byte for 22 rows. Repeated with full cash settlement and 24 unchanged rows including two payments. |
| Existing shadow | 45/45 zero differences across 008, 018 and 023. The isolated fixture owner ran the SELECT before rollback after resetting the restricted test role in 023. Carried inputs still limit this comparison. |

## SQL findings

003 checked the dispatcher after the purge implementation moved into a delegated function. Its shared rate fixture omitted a mandatory conversion type and its employee sentinel relied on an employee number now assigned by the company. The updated fixture tracks the additional preserved conversion type and verifies the other company's named employee. Lifecycle, protected accounts, purge authorization, audit, shared data and company-specific deletion checks still run.

004 assumed obsolete legal names. The seeded IDs and codes resolve to CK Plastic and AR Plastics. A later company-scoped dispatcher lost the disabled access-operation guard. With one administrator the request reached the last-admin constraint. With two it could change access. The forward migration restores SQLSTATE 42501 at the public RPC. The test still checks the denial, tenant-specific receipts, balanced journals and blocked control-account postings.

## Migration review

The original covering migration replaces function text using expected fragments. Missing fragments raise errors. Repeated anchors or unrelated changes elsewhere can escape detection. Compare installed function definitions against the reviewed chain before applying. The additional migration checks the dispatcher anchor and view shape and retains invoker execution. It depends on PostgreSQL view deparsing and the public schema being on the migration search path. Validate against a staging schema copy.

018 and 023 cover holiday eligibility, Saturday covering, explicit leave, custom cutoff, rejected and approved OT, posted priority, claims and locks. Shift and template scripts cover overnight attendance. Separate acceptance remains for overnight covering and special holiday multipliers. The follow-up migration aggregates posted OT by tenant, employee and date. The RPC normally blocks a second post. Test 023 inserts historical duplicates in a subtransaction, requires exactly one row with pay 1800 and target 800, then rolls back the extra entry. Finance must review whether multiple surviving historical entries represent payable amounts or corrections.

The projection masks pay, target and allowance fields for data entry and retains the availability flag required by Add OT. Test 023 checks direct authenticated view access and company isolation. A complete audit of direct reads from dependent relations, mixed claims, partial approvals and reversals is outstanding.

## Independent comparison

Run the offline cases with `npx vitest run supabase/qa/candidate.test.mjs`. The candidate uses BigInt minor units and rounds half away from zero. The three literal expected vectors each check 19 components including zeros, gross, deductions, contributions and net. All 57 fields matched in individual and bulk mode. Duplicate and already claimed inputs raised errors.

| Company and case | Gross | Deductions | Employer contributions | Net |
|---|---:|---:|---:|---:|
| CK monthly | 549.50 | 230.25 | 45.00 | 319.25 |
| AR daily | 59.00 | 3.45 | 6.00 | 55.55 |
| CK piecework | 8.52 | 0.85 | 1.13 | 7.67 |

The fixtures use effective rates, joining and leaving boundaries, regular and holiday OT, overnight work, covering, absence, lateness, production units, advances, allowances, manual adjustments, rejected and reversed inputs and nonzero EPF and ETF. Employee IDs overlap across companies. Covering here assumes an eligible link and uses the regular multiplier. The units, contribution base, calendar divisor and rates are fixture choices awaiting approval.

Run [attendance_candidate.sql](../../supabase/qa/attendance_candidate.sql) in a read-only session against the committed isolated 008 fixture. Each company returned one row. Monthly salary 60,000 plus incentive basis 10,000 at 200 hours produced 87.50 for 15 deductible minutes. Rejected OT paid zero. The 5,000 advance produced deductions 5,087.50 and net 54,912.50. Both independently specified vectors and both posted gross, deduction and net comparisons matched before and after settlement. Only the final comparison reads payrolls. This case relies on reviewed minutes and a full monthly entitlement.

The offline engine requires pre-authorized source snapshots. It has no live extraction or posting path. Full period proration, holiday and covering eligibility, target history, released claims, final settlement, statutory bases and rounding need approved examples from each company. No candidate switch is authorized.

## Client acceptance

Component tests exercise one menu per writable product with Produce, Edit and Delete, disabled inactive production and hidden reader controls. New tests click Invoice, Edit, Reverse and Deactivate where applicable across Bulk RM, Bulk RM rates, Conversions, Rate master and Production runs and verify reader restrictions. These tests reach dialogs with mocked API data. Database tests run against isolated PostgreSQL. The local database containers have no Auth or REST endpoints and the workspace application configuration has no designated staging tenant.

Before release, run authenticated browser sessions against an isolated API and database. Verify Add OT, pending adjustment and approval persistence, year isolation after reload, desktop close and mobile navigation, monthly download and print contents, and permitted and denied actions through persistence on each tab. Retain redacted results. Previous synthetic browser artifacts are listed in the initial assessment.

## Release and rollback

- [ ] Resolve policy and integrated acceptance gaps, check drift and grants, and rehearse restoring an encrypted staging backup.
- [ ] Record company-scoped payroll, payments, claims and journal snapshots. Review both forward migrations together and recheck snapshots and access after migration.
- [ ] Obtain client release approval. Require separate finance approval for any candidate activation.
- [ ] On discrepancy pause affected writes, preserve receipts and reconcile payments. Restore the prior application version and use a reviewed forward correction for affected SQL. Preserve the restored access guard and confidentiality. Reconcile posted corrections through authorized reversals.
