# Performance rollout

## Deployment order

1. Record the current payroll and customer order load times, API 5xx count and pending punch count. Keep a sample of the request references for comparison.
2. Apply the Supabase migrations in order after the existing schema migrations. `20270101130000_collector_heartbeat.sql` adds inventory acknowledgements and job hints. `20270102080000_order_position.sql` adds a company-scoped sales summary.
3. Deploy the Node API and frontend together. Check the order totals against the same company and period, including a partially paid invoice, an advance, a pending cheque and an empty search. Switch companies and verify the selected company's data.
4. On the client PC running the V2.1 scheduled task, extract `CK_SMART_COLLECTOR_V2_1_UPDATE.zip` into a new folder. Run `Update-Collector.cmd` between punches. The updater backs up the two installed scripts in the collector directory, restarts the task and checks local health. A failed startup triggers a restoration attempt. The installed settings and SQLite queue are reused.
5. Confirm a new ERP heartbeat, a physical punch and its matching employee record. Check the pending count after interrupting and restoring network access in a test environment. Confirm that the same punch appears once. Verify a queued employee sync and a manual inventory refresh.

## Expected behavior

- Attendance screens poll from 06:00 to 10:00 and 16:00 to 23:00 Sri Lanka time when company auto-refresh is enabled. Use Refresh outside these windows. Opening a screen, changing filters and saving data still fetch current records. The collector works throughout the day.
- The local collector checks its queue every four seconds and attempts delivery on receipt of a punch. Its heartbeat is due after 30 seconds. New job hints wake the next available sync cycle. Full profile reconciliation runs every five minutes when idle, or every minute on an older server. Newly renamed profiles can take until the next reconciliation.
- The order summary returns company-wide totals, filtered stage counts and payment and stock details for the visible orders. During a staggered deployment, the frontend falls back to the previous list APIs if the endpoint or database function is missing.
- The API logs the request reference, route, HTTP status and duration for requests taking at least two seconds or returning a 5xx. A database response can also supply the upstream status and database error code. Match these with the Supabase logs if a payroll request fails.

## Local comparison

The collector simulation used 900 four-second cycles with continuous local terminal polls, an empty delivery queue, successful responses and no profile jobs. The API simulation used four simultaneous payroll reads per token with a simulated 50 ms profile lookup. Counts are per run.

| Scenario | Previous calls | Updated calls |
| --- | ---: | ---: |
| One simulated hour of heartbeats and job claims | 1,125 | 125 |
| Payroll profile and list reads, 2 users | 16 | 10 |
| Payroll profile and list reads, 5 users | 40 | 25 |
| Payroll profile and list reads, 10 users | 80 | 50 |
| Payroll profile and list reads, 20 users | 160 | 100 |
| Order summary refresh, one page per source | 5 | 1 |

Compare live median and 95th-percentile request times, error rates, and queue age over equivalent shifts. Check both payroll preview and the posted totals. If the client needs to revert after a successful update, stop the scheduled task, restore both scripts from the printed backup directory into its scripts folder, restart the task and check the heartbeat and queue again.
