# Shift roster, fingerprint decisions and payroll

Implementation status: Day and Night policy configuration, date-range roster assignments, weekly/monthly roster views, scheduled half days, monthly late allowance, deduction ranges, OT rates and approval, scheduled attendance preparation, and both print formats are implemented. The new migration and its attendance prerequisites were applied to the local development database. The production project is awaiting migration and deployment.

Choose an effective date on the first day of a future month when setting the monthly allowance. Enable automatic preparation in Attendance Setup using an authorized administrator account. Review Half Day, Early Out and ambiguous scan pairs before posting daily work. Configure the 80 mm roll in the printer driver when printing the receipt.

Named reusable templates now support custom Day or Night start/end times, half-day cutoffs, deduction ranges, OT rules, dated versions and roster assignments. Day and overnight template pairing, payroll and roster copying pass SQL tests. Browser print output was verified with sample payroll data on A4 and an 80 mm receipt page. Physical printer verification and production deployment remain pending. The local SQL tests exercise monthly allowance allocation, waiver recalculation, half-day deduction, roster assignment and copy, scheduled half days, Night OT with rate bands, and the scheduled preparation function.

## 1. Extend the existing roster

Keep employee_shift_roster as the employee and work date assignment. Add a company-scoped, versioned shift policy with an effective date. Resolve an explicit roster assignment first, then the employee's default shift and company policy for that work date. Show unresolved shifts for review. Preserve current behaviour until a company activates a policy.

Give supervisors a weekly grid with bulk assignment, copy week, and a per-date exception. Let admins maintain reusable templates, preview results against sample scans and see which employees a change affects. Restrict pay settings to authorized compensation managers. Save the applied policy version, rates, scan IDs and decision reason with each attendance record.

| Setting | Day | Night |
|---|---|---|
| Scheduled hours from existing UI defaults | 08:30–17:30 | 17:30–08:30 next day |
| Half-day boundary | 12:00 exclusive | 00:00 next day as an example |
| Early departure until | 17:30 exclusive | 08:30 next day exclusive |
| OT starts | 17:30 by default | 08:30 next day if enabled |
| OT ends and processing delay | Set before activation | Set before activation |

Store day offsets explicitly. Validate start < half-day boundary < end <= OT start <= OT end. If OT is disabled, close at scheduled end plus sync delay. Keep the last eligible scan time separate from when the server processes it. Use Asia/Colombo and the shift start date throughout. Include an arrival window for early arrivals. Check adjacent assignments for overlap. A scan cannot close one shift and start the next.

## 2. Classify scans once for every screen

Implement a shared SQL decision function used by attendance_punch_pairs, attendance history, Daily Work and payroll preparation. Replace the current day-only OT calculation in src/lib/attendance.ts and server-side attendance posting with the same rules. Keep raw scans and existing same-minute deduplication. Use device event time for ordering.

1. Resolve the shift and a valid IN. Respect confirmed manual decisions. Hold ambiguous shift matches and missing IN for review.
2. Until the processing deadline, show the latest candidate and a provisional status. An ordinary OUT can be displayed immediately. Do not finalize while a later OT scan can change it.
3. At close, use the latest distinct scan after IN through the inclusive OT cutoff. If none exists, mark Missing OUT. With no scans, request an absence check. Neither case automatically implies No Pay.
4. A scan at or after scheduled end is a normal OUT. Only the eligible portion after OT start earns OT. If no normal OUT exists, classify the last scan before the half-day boundary as Half Day and one from that boundary until scheduled end as Early Out. Keep earlier scans visible. Do not deduct breaks from intermediate scans.
5. Flag suspiciously short pairs, device outages, scans beyond cutoff and possible next-shift scans for review. Do not silently discard potential OT. Support supervisor confirmation of an early OUT before close, recording the reason. Later conflicting scans reopen review without overwriting a confirmed record.

Run a scheduled server job independent of the browser. Reprocess overdue shifts after downtime. Use a unique company, employee and work date key, transactional locking and repeat-safe writes. Recompute unapproved drafts on late sync. Route changes to posted or payroll-claimed records through audited corrections. Make the existing auto-prepare action respect the same close and review checks.

## 3. Separate attendance from pay

Configure each shift and time range independently. Allow more than one early departure band. Reject overlaps and missing coverage. Keep an explicit Review option. Show the proposed amount, formula, payable minutes and reason before approval.

| Decision | Configurable pay action |
|---|---|
| Half Day | Paid, half of configured daily rate, fixed deduction, or No Pay with approval |
| Early Out | Paid, deduct missed working minutes, fixed deduction, or No Pay with approval |
| Missing or ambiguous scans | Supervisor review |
| OT | Disabled, employee hourly OT rate, shift hourly rate, or a multiplier on an explicitly selected base rate |

For missed minutes use the scheduled working intervals remaining after OUT, excluding configured unpaid breaks. Apply grace and rounding once. Combine late arrival and early departure without charging overlapping minutes. Half-day and full No Pay replace time deductions by default. Cap the total at the configured daily deduction limit. Preserve actual hours even when the pay action is No Pay.

Calculate OT from eligible minutes within each configured band, starting no earlier than IN. Apply minimum minutes and rounding as configured. Multiply approved hours by the resolved rate once. Missing required rates block approval. Keep approval separate from attendance confirmation. Show a payroll preview and log adjustments with actor, timestamp, old and new values and reason.

## 4. Monthly late allowance

Add **Monthly late allowance (minutes)** under Attendance → Setup → Deduction Rules. Default to 30 for a newly activated policy. Accept whole minutes of zero or more, with zero disabling the allowance. Keep this separate from daily grace and deduction rounding. Authorized admins select an effective month. Show the old and new limits before saving and keep an audit history. Existing companies keep their current calculations until activation.

Proposed defaults give each employee one balance per company per calendar month across Day and Night shifts. Use the Asia/Colombo shift start date even for overnight shifts crossing month end. Reset on the first of each month with no carryover.

1. Keep actual late minutes visible. Apply any daily grace first. Only lateness that would otherwise incur a time deduction consumes the allowance. Exclude waived lateness, Early Out, OT and days where Half Day or No Pay replaces the late deduction.
2. In work-date order, automatically cover the smaller of eligible late minutes and remaining allowance. Only the excess enters the existing deduction rounding calculation. Never charge previously covered minutes when the balance runs out.
3. Show actual lateness, minutes covered, remaining balance, excess, rounded deductible minutes and amount in attendance review and payroll preview. Show the monthly limit, used and remaining minutes in Late & No Pay.

| Work date | Late after grace | Covered | Remaining | Excess before rounding |
|---|---:|---:|---:|---:|
| 2 Dec | 10 | 10 | 20 | 0 |
| 6 Dec | 15 | 15 | 5 | 0 |
| 9 Dec | 8 | 5 | 0 | 3 |

With a 30-minute upward rounding rule, the final 3 minutes produce a 30-minute deduction. With one-minute rounding they produce a 3-minute deduction. Preview both the excess and the rounded result before approval.

Replace the per-row late calculation in private.apply_attendance_rules with a shared server-side monthly calculation used by previews and posting. Derive usage from active records ordered by work date. Serialize writes per company, employee and month. Recompute affected later entries after backdated scans, edits, waivers or reversals. Previews never spend minutes. Snapshot the policy and allocation at posting and route changes to posted or locked amounts through audited corrections.

## 5. Print monthly paysheets on A4 or thermal paper

EmployeesPage.tsx already has an A4 portrait print layout and an Open / print paysheet action after posting. payrollPaysheetPdf.ts generates the A4 PDF for sharing. Keep A4 as the default and preserve PDF download and WhatsApp sharing.

From the monthly paysheet or post-payroll action, show the employee and salary month, then offer **A4** and **Thermal 80 mm** with a preview and Print button. Remember only the preferred paper format on this device. Disable printing while the selected month loads or has no eligible payroll. Use the browser print dialog and show a brief reminder to select the matching printer and paper size.

Use one monthly data model for preview, print and PDF. Include only the selected company, employee and month's active postings. Exclude reversed payments. Read posted amounts and attendance snapshots so reprints retain the original rates and allowance decisions. Omit unavailable historical attendance details. Never recalculate pay during printing.

| Format | Layout |
|---|---|
| A4 portrait | Keep the detailed earnings, deductions, employer contributions and payment tables. Repeat headers across pages and keep totals together. |
| Thermal 80 mm | Use a monochrome receipt with left-aligned labels, right-aligned amounts, compact sections and a prominent net pay total. Wrap long names and references, keeping amounts intact. |

Both layouts identify company, employee name and number, month and payroll references. Show earnings, allowances, approved Day and Night OT hours and pay, deductions including Late, Half Day, Early Out and No Pay where applicable, gross, net, paid and balance due. Show monthly late minutes, allowance used against the limit, remaining minutes and rounded deductible minutes. Present employer contributions separately from employee deductions.

Render only the chosen document in an isolated print view. Apply the existing A4 page rule only for A4. For receipt rolls use the driver's roll length, configurable printable width and safe side margins. Avoid fixed A4 heights, app controls, blank trailing pages and clipped amounts. Wait for fonts and branding to load before opening print. Printing, cancelling and reprinting must leave payroll and payment status unchanged.

## 6. Delivery and checks

1. Add policies, roster references, monthly allowance settings, permissions, validation and preview API. Retain the existing employee compensation snapshots and attendance_rules defaults.
2. Implement SQL classification, scheduled processing and review queue. Test SQL and API against the same fixtures.
3. Extend AttendanceOperations.tsx, AttendanceWorkspace.tsx, AttendanceReview.tsx and StaffWorkflow.tsx with the grid, policy editor, provisional results, approvals and pay preview.
4. Connect approved decisions and monthly allowance allocations to payroll. Compare a sample pay period in preview mode, reconcile differences, then enable by company and effective date. Never recalculate old payroll automatically.
5. Add the paper selector and receipt templates. Extend payrollPaysheetPdf.test.ts and browser print tests to compare totals for both formats, including multiple postings, partial and reversed payments, long names, large amounts, empty months and multi-page A4. Verify actual output on A4 paper and an 80 mm thermal roll with matching printer drivers before rollout.

Test allowance totals of 29, 30 and 31 minutes, zero and custom limits, different rounding intervals, separate employees and companies, Day and Night sharing a balance, overnight month boundaries, no carryover, effective-month changes, waived days, backdated edits, repeated previews, concurrent posting and locked payroll.

Acceptance cases include 08:30 IN followed by 11:59, 12:00, 17:29 and 17:30 as separate last scans. Expect Half Day, Early Out, Early Out and normal OUT respectively. A later 19:00 scan supersedes an 11:59 scan and yields 90 potential OT minutes if the band covers it. Test a single IN, same-minute duplicates, delayed uploads, exact OT cutoff, next-day midnight, 08:30 night OUT, rotating shifts, repeated job runs, missing rates, manual overrides, simultaneous approval and payroll locks.
