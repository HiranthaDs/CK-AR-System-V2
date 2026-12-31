# CK / AR operational changes · Phases 05–10

30 December 2026 · Local verification only. No hosted migration, live device change or deployment was performed.

## Phase 05 · Production and employee history

Production and conversion remain separate posting operations. Each accepts optional paired `start_time` and `end_time` in Colombo local time. Earlier ends indicate the following day. A posted run occupies a half-open interval, so a handover at the end minute is allowed. Legacy records without times remain visible in date reports. An exact-time lookup excludes them. The machine profile shows the full batch quantities, crew and product. Employee work history and the daily log show each worker's allocation separately. Elapsed machine time never generates wages.

The existing machine postings and employee production activity endpoints read the extended views. The new columns and overlap check are in `20261230171245_machine_work_intervals.sql`.

## Phases 06 and 07 · Finished stock and Sales

The physical quantity and inventory value remain in the existing owner balances. A machine's block is not a warehouse. For each owner and SKU, physical units equal packed plus unpacked plus unclassified. Reserved units are included in packed. Free packed units equal packed less reserved. New production adds unpacked units once. Packing transfers units without posting a second stock movement, changing inventory value or generating earnings.

Inventory → Packing starts with an explicit count of the unclassified units. Verifying the opening count enables the packed-only sales check for that owner and item. Legacy sales continue on the existing path until verification. A second operator must refresh after a stale count. Unpacking is disabled. Check counts carefully before verification, especially for stock already on site.

Sales → Order shortages uses the entire company backlog. The oldest order first estimate is for planning. It counts each physical unit once across the queue. A manual reservation holds packed units for a specific order line. Outstanding is ordered less net fulfilled for open orders. Shortage is the part without physical cover. Packing pending is the portion covered by unpacked units. Unclassified cover needs review. Unverified historical deliveries can overstate demand. Review each opening quantity against existing invoices before relying on the forecast.

Changing an order status alone does not issue stock. Dispatch explicitly creates an unpaid credit invoice for one reserved line at its order price on the current Colombo date. A partial dispatch consumes only that quantity. Order cancellation releases outstanding reservations. Reversing the linked invoice restores the stock and adjusts fulfilment. Use reversal and a new dispatch for linked corrections. Never dispatch an existing invoice again.

`20261230171441_finished_packing_orders.sql` adds the state, event history, order progress, dispatch links, protected views and stock guards. The API adds GET and POST `/inventory/packing`, GET `/inventory/packing-history`, GET `/customer-order-shortages` and POST `/customer-order-fulfilment`.

## Phases 08 and 09 · Attendance, profiles and pay

The existing path runs from accepted fingerprint punches through roster and dated shift resolution, punch pairs, Daily Work, attendance register and supervisor review to payroll preview, post and paysheet. Existing late allowance, rounding, no-pay and approved OT rules remain authoritative. Device communication, queues, UID mappings, receipts and scan history are unchanged.

Attendance → Settings → Leave policy stores drafts and explicit dated tracking periods. No period is created on installation. A system administrator can enable tracking with complete options and an approval reference. Each company has at most one tracking policy on a date. Category and shift limit eligibility. The proposed 120 minutes and 15 minutes appear in the editor. The operator must supply the period, minimum, increment and decisions. Carry-forward requires manual verification if permitted.

Employee Profile → Short leave accepts requests. Attendance → Approvals → Short leave shows the queue and event history. Pending and approved holds reserve minutes. Consumption replaces the hold once. Rejection or cancellation releases it. Supervisors can make dated, reasoned adjustments. A posted salary month is locked. Check actual attendance before confirming use. Mid-shift absences and unpaid breaks require human verification. Split requests around breaks. Ambiguous half days, holidays and off shifts require review. Recheck requests after roster or attendance corrections.

The segmented example compares grace, short leave, breaks, early departure and extra time in integer minutes. It does not infer a mid-shift absence from scans. With an 08:45 arrival and 08:00 start, the 15-minute grace overlaps 08:00–08:30 leave, leaving 15 minutes uncovered. Leave at 08:15–08:45 leaves zero. At 08:25 the excess and full alternatives are 10 and 25 minutes. The simulator shows minutes before the monthly allowance and rounding. It does not change attendance or payroll.

`20261230172000_short_leave_review.sql` adds the policy and append-only event tables, current-state view and guarded operations. Under `/attendance/` the new GET routes are `short-policies` and `short-events`. POST routes are `short-policy`, `short-request`, `short-review` and `short-adjust`.

### Enabling approved leave rules for payroll

Apply `20261231045531_approved_leave_payroll.sql` after the production molds migration, then deploy the matching server and frontend. Existing periods continue in tracking mode. No payroll rules are activated on installation.

1. Open **Attendance → Settings → Leave policy** in the correct company. Review the [periods](leave-preview/periods.png), [editor](leave-preview/editor.png) and [mobile layout](leave-preview/mobile.png). Copy an existing policy or create a draft. Check the effective dates, employee type, shift, request windows, increment and approval rules.
2. After the client approves tracking, select **Tracking only**, record the reference and start tracking. Use **Enable payroll** only with separate financial approval. An administrator must select a date inside the tracking period, enter the approval reference and confirm. Attendance must be in payroll mode. Activation recalculates open attendance from the selected date. It cannot be edited in place. A posted salary month in the interval blocks activation.
3. Check a representative day in **Attendance → Approvals → Late & No Pay**. Review **Employee profile → Short leave** for grace, paid and unpaid minutes. The new grace replaces existing shift late grace on eligible regular days. Daily and shift frequency each apply once per scheduled attendance day. Period frequency applies to the first eligible late arrival. The full method checks the raw late duration. Combining grace and leave counts an overlapping interval once. The leave-only option skips grace when leave overlaps lateness.
4. Confirm actual use after saving Daily Work. Paid leave removes the covered minutes from late or missing-hour calculations. Unpaid leave charges verified minutes once at the attendance hourly rate. The existing monthly allowance and rounding apply to remaining lateness. Manual overrides take precedence. Review a partial fixed early charge with a supervisor before confirming leave. Keep unpaid breaks outside requests. Verify mid-shift absence manually. Original scans and approved OT remain unchanged.
5. Resolve outstanding requests before posting. Recheck payroll preview after any change. Compare gross, attendance deductions and net against client-approved examples for each company. Never adjust a posted month through the policy screen.

## Phase 10 · Evidence and release decision

- All 96 migrations applied in sequence to isolated local Supabase PostgreSQL 17 with local Auth fixtures and storage schema stubs. All 31 SQL test files passed. Fixtures rolled back after each test.
- All 340 automated tests across 63 files passed, including existing paysheet checks. Type checking and build passed. Lint reported 40 warnings and no errors. The build flags large bundles.
- A 500 packed and 500 unpacked count became 700 and 300 after packing 200. Retry did not repeat it. Two orders of 800 against 1,000 units yielded a 600 shortage. Tests covered reserved direct sales, cancellation, reversal and partial dispatch.
- Two concurrent database sessions competed for the final 100 packed units. One succeeded. Two independent 75-minute requests against 120 minutes left a single 75-minute hold. An AR-only authenticated user could not read the CK test balances, orders or leave.
- A 30 + 90 minute test checked overlap, release, duplicate consumption and overnight timing. Attendance register data and payroll preview totals matched before and after leave tracking. Posted net matched the preview. An adjustment after posting failed.
- Chromium with mock API data checked 390 px and 1440 px layouts. Checks caught a clipped profile action, a conversion form ordering change, and ambiguous stock versus order data. Route tests caught a seconds-versus-minutes validation mismatch. These were corrected. Browser checks did not exercise hosted authentication or live hardware.

## Acceptance before live use

- [ ] Rehearse migration, rollback and restore on an authorized staging copy. Deploy database changes before the API and UI. Verify real CK and AR permission sets and cross-company switching.
- [ ] Trace a conversion, split worker quantities, post the finished run, correct it and reconcile stock, open earnings and machine history. Check overnight handovers and PDF output.
- [ ] Reconcile units and value by owner and SKU before verifying counts. Agree who may classify stock, when reservations are allowed, priority, dispatch and invoicing timing, returns and unpacking. There is no automatic production order or automatic reservation.
- [ ] Reconcile open orders, including prior partial deliveries. Confirm the single-line credit invoice workflow with Sales and Accounting before using it. Check actual warehouse counts and large backlogs.
- [ ] Obtain dated client decisions on allowance period, increments, eligibility, paid or unpaid treatment, approval, carry, grace frequency, full or excess treatment, combination with leave, breaks and OT. Leave tracking disabled until agreed.
- [ ] Compare representative CK and AR payroll previews, posted totals and paysheets against approved controls, including approved OT, absences, corrections and locked months. Verify real punch reconciliation separately. Activate automatic leave deductions only after the financial comparison and approval.

Ready for staging acceptance. Live payroll and stock rollout remain unverified.
