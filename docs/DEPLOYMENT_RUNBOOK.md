# Deployment and Collector Runbook

## 1. Pre-deployment checks

- Back up the target Supabase project and record the migration timestamp.
- Verify the target project URL and publishable key in a non-secret environment file.
- Verify CK and AR employee UID ranges and active attendance assignments.
- Confirm `RS9N_DEVICE_ID`, terminal IP, terminal clock, and the production push destination.
- Enable LAN historical recovery only for the verified RS9n 32-byte log format, after confirming the machine clock and employee mappings.
- Preserve the existing local SQLite queue file until pending entries are reconciled.

## 2. Environment matrix

| Variable | Required | Local collector | Hosted collector | Frontend/build | Secret |
|---|---:|---:|---:|---|---|
| `VITE_SUPABASE_URL` | yes | no | no | build/public | public |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | yes | no | no | build/public | public |
| `SUPABASE_BROWSER_PUBLISHABLE` | Docker build alias | no | no | build/public | public |
| `SUPABASE_URL` | hosted runtime | optional override | yes | runtime API | public |
| `SUPABASE_PUBLISHABLE_KEY` | hosted runtime | optional override | yes | runtime API | public |
| `SUPABASE_SECRET_KEY` | server operations | no, unless local API | yes | runtime API | secret |
| `APP_ENV` | yes | no | yes | runtime | public |
| `APP_HOST` | no | no | yes | runtime | public |
| `APP_PORT` or `PORT` | no | no | yes | runtime | public |
| `STATIC_DIR` | container | no | yes | runtime | public |
| `HOSTED_COLLECTOR_ENABLED` | no | no | yes | runtime | public |
| `RS9N_DEVICE_ID` | hosted/local | yes | yes | runtime | identifier |
| `RS9N_PUSH_SECRET` | hosted | no | yes | runtime | secret |
| `ATTENDANCE_IMPORT_TOKEN` | local/hosted | yes | yes | runtime | secret |
| `ATTENDANCE_IMPORT_ENABLED` | no | yes | yes | runtime | public flag |
| `FINGERPRINT_PROFILE_SYNC_ENABLED` | no | yes | yes | runtime | public flag |
| `RS9N_DEVICE_IP` | local | yes | no | runtime | identifier |
| `RS9N_COLLECTOR_HOST` | local | yes | no | runtime | identifier |
| `RS9N_COLLECTOR_PORT` | local | yes | no | runtime | public |
| `RS9N_TIMEZONE` | local | yes | no | runtime | public |
| `ATTENDANCE_ERP_BASE_URL` | local | yes | no | runtime | URL |
| `ATTENDANCE_QUEUE_FILE` | local | yes | no | runtime | path |

Employee synchronization and attendance import are independent flags. Historical recovery has no deployment flag and remains disabled in code.

## 3. Database migration sequence

1. Confirm every deployed ERP process is on the existing attendance import RPC contract.
2. Review [supabase/migrations/20261220013000_validate_attendance_device_mapping.sql](../supabase/migrations/20261220013000_validate_attendance_device_mapping.sql).
3. Apply through the approved Supabase migration workflow; do not execute it through this runbook.
4. Pre-check active devices, duplicate assignments, active CK/AR mappings, and UID-range conflicts.
5. Post-check that duplicate event imports still return `duplicate` and unknown UIDs remain unmapped or conflict-reviewed.
6. Preserve existing attendance rows and RLS policies.
7. Reference verification: the assignment-first migration and attendance chain were applied successfully to a disposable local PostgreSQL 18 database. This is not a production migration result.

## 4. Docker build

From the repository root:

```bash
docker build \
  --build-arg VITE_SUPABASE_URL="https://YOUR_PROJECT.supabase.co" \
  --build-arg SUPABASE_BROWSER_PUBLISHABLE="sb_publishable_replace_me" \
  --build-arg VITE_API_URL="/api/v1" \
  -t ck-sys-v3:local .
```

Do not place `SUPABASE_SECRET_KEY`, `ATTENDANCE_IMPORT_TOKEN`, or `RS9N_PUSH_SECRET` in build arguments.

Run locally with server-only runtime variables:

```bash
docker run --rm -p 10000:10000 \
  -e PORT=10000 \
  -e APP_ENV=production \
  -e SUPABASE_URL="https://YOUR_PROJECT.supabase.co" \
  -e SUPABASE_PUBLISHABLE_KEY="sb_publishable_replace_me" \
  -e SUPABASE_SECRET_KEY="sb_secret_replace_me" \
  ck-sys-v3:local
```

Manual Docker Hub execution only:

```bash
docker tag ck-sys-v3:local YOUR_DOCKERHUB_USER/ck-sys-v3:VERSION
docker login
docker push YOUR_DOCKERHUB_USER/ck-sys-v3:VERSION
```

## 5. Render

- Service type: Docker web service.
- Health check: `/api/v1/health/live`.
- Bind: `0.0.0.0:$PORT`.
- The blueprint uses one HTTPS service for frontend, API and hosted fingerprint push routes.
- Free instances may sleep; inbound HTTP traffic can trigger cold starts.
- The hosted Supabase queue survives service restarts, but the terminal must retry pushes if the push request is interrupted.
- Render cannot reliably reach private LAN device addresses. Use the hosted collector only if the terminal can reach HTTPS paths; otherwise use the local collector.

Do not change Render settings or deploy as part of this phase.

## 6. Local collector

Install Node.js 22 and keep the SQLite queue on a persistent local volume.

```bash
node scripts/attendance-collector.mjs
```

Use an environment file through:

```bash
ATTENDANCE_ENV_FILE=.env.collector.local node scripts/attendance-collector.mjs
```

Typical listeners:

```bash
ss -ltnp | grep ':8080'
curl http://127.0.0.1:8080/health
curl http://COLLECTOR_LAN_IP:8080/health
```

Do not run duplicate LAN collectors. If port 8080 is occupied, inspect the process and choose a new configured port. Do not kill unrelated processes.

Graceful stop:

```bash
kill -TERM COLLECTOR_PID
```

Preserve `ATTENDANCE_QUEUE_FILE`; do not remove its SQLite WAL/SHM companions while the process is running.

## 7. Health verification

```bash
curl https://YOUR_SERVICE/api/v1/health/live
curl https://YOUR_SERVICE/api/v1/health/ready
curl http://COLLECTOR_LAN_IP:8080/health
```

Verify:

- Process liveness.
- Supabase auth, JWKS and schema readiness.
- Collector heartbeat timestamp freshness.
- Terminal traffic timestamp freshness.
- Pending, failed, unmapped and duplicate queue counts.
- Separate employee and attendance import flags.

## 8. Physical verification

No device commands or replay are needed for deployment activation.

Verify:

- Terminal IP and `dev_id`.
- `Asia/Colombo` clock.
- CK UID `1–500` and AR UID `501–1000`.
- One known mapped employee punch for CK and one for AR.
- The LAN collector supports `ATTENDANCE_HISTORICAL_RECOVERY=true` for the verified RS9n 32-byte format. The collector downloads complete calendar-day log arrays and commits the queue and next recovery date together. It revisits the current day every five minutes.
- Set `ATTENDANCE_RECOVERY_START=YYYY-MM-DD` before first activation to cover the required offline interval. The default is yesterday in Sri Lanka. Subsequent restarts use the persisted checkpoint.
- Verify the device clock and compare known scans before activation. A terminal with an incorrect clock can return incorrect historical timestamps. Existing held records require separate review.
- On Linux, run the LAN collector as a systemd user service with the project working directory, an absolute Node executable path, restart on failure, and user lingering enabled if it must start before login.
- Check local `/health` for `lastRecovery`, `recoveryNextDay`, and `recoveryError`. Employee profile sync uses the existing claim queue and readback verification.
- Set `RS9N_CLOCK_SYNC_ENABLED=true` to synchronize the Sri Lanka wall clock on startup and periodically. Confirm a real scan after the first acknowledgement.
- Set `RS9N_INVENTORY_SYNC_ENABLED=true` for periodic read-only roster and enrollment summaries. The updated API accepts these status fields through the existing authenticated heartbeat. Older API versions receive the original heartbeat and the local health endpoint retains the extended details. Refer to [the device management plan](FINGERPRINT_DEVICE_MANAGEMENT_PLAN.md) for the verified lifecycle command limitation.

## 9. Rollback

- Stop the collector or hosted collector before changing mappings.
- Preserve the SQLite and hosted queue.
- Set `ATTENDANCE_IMPORT_ENABLED=false`.
- Set `FINGERPRINT_PROFILE_SYNC_ENABLED=false`.
- Restore the previous Docker image or Render release.
- Do not delete queues, pending rows or attendance punch rows.
- Re-enable only after heartbeat, queue and known-punch verification.

### Render health requests from Supabase

Run [keep_alive.sql](../supabase/render/keep_alive.sql) once in the production Supabase SQL editor. It enables pg_cron and pg_net and schedules a public GET every ten minutes, even when browsers are closed. Keep the URL aligned with the API destination in vercel.json. Continuous uptime consumes up to 744 shared Render instance hours per 31-day month.

The script returns an immediate request ID. After up to 90 seconds, replace 123 below with that ID. Check for HTTP 200 and a JSON body with status ok. A successful cron run only confirms submission. A 429 or a challenge page can mean the request never reached Render.

```sql
select status_code, timed_out, error_msg, left(content, 200)
from net._http_response where id = 123;

select r.start_time, r.status, r.return_message
from cron.job_run_details r join cron.job j using (jobid)
where j.jobname = 'ck-render-health'
order by r.start_time desc limit 5;
```

Stop requests with `select cron.unschedule('ck-render-health');`. Leave shared extensions enabled.
