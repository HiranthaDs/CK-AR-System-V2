# Employee 360

[Before](before.png) · [Overview](overview.png) · [390px](overview-390.png) · [820px](overview-820.png) · [Dark](overview-dark.png) · [Attendance](attendance.png) · [Leave](leave.png) · [Entry](leave-form.png) · [Time and pay fixtures](time-pay-fixtures.png)

Open an employee and choose a month. Review work and OT against the daily log. In Leave, choose a date and enter a reason. Saving refreshes the register for the recorded month. Check the annual balance and covered dates separately. [Profile PDF](ckemp-profile.pdf) and [monthly log PDF](ckemp-log.pdf) use synthetic records.

The employee period endpoint reads existing attendance and leave records under company and employee scope. Recording an absence requires employees.write. Future requests need a separate approval policy. History depends on recorded audit events and operator links. Payroll access controls salary displays and exports. Metrics reuse saved totals and scheduled shift settings. Employer contributions stay separate from employee deductions. The test allowance of 30 minutes with 12 used left 18. Confirm leave carryover and any future approval workflow with HR.

## Release checklist

- Verify a restorable backup and run the [production preflight](../production-master/preflight.sql) before the shared migration chain.
- Apply pending migrations in timestamp order through 20261229124500_employee_activity_sources.sql. Release matching API and UI builds.
- Check company switching, restricted accounts, duplicate absence rejection, covered days, payroll reconciliation and PDF totals in staging.
- If checks fail, suspend affected writes and revert application builds together. Preserve attendance and payroll history. Reconcile recorded changes before applying a forward migration.

## Local verification for both upgrades

The build passed. npm test passed 290 tests across 58 files and npm run test:api passed 78. Lint reported 38 warnings and zero errors. The build warned about bundle size. All 27 SQL scripts passed after a fresh migration run with synthetic administrators in each company. PostgreSQL used local auth and storage stand-ins. Chromium used a simulated session with local routes and SQL. Checks included saving an absence, restricted payroll access, mobile widths and PDF text and pagination. Browser captures preceded the final leave-month navigation and PDF blank-cell adjustments.

Hosted authentication, image storage, biometric hardware, scheduled jobs, physical printing, screen readers and production-scale performance remain unverified. Deployment and client sign-off are pending.
