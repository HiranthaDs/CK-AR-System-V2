# CK SYS V3 – Client PC fingerprint collector

This package is for Windows PCs at the customer's office, where the RS9n machine supports HTTP. The collector accepts HTTP from the machine on the office LAN and sends attendance to the hosted ERP over HTTPS.

## 1. Files to install

Extract `CK_CLIENT_COLLECTOR.zip` into `C:\CK-Collector`. Keep this folder structure.

```text
C:\CK-Collector\
  scripts\
    attendance-collector.mjs
    rs9n-protocol.mjs
    rs9n-profile-sync.mjs
  server\
    listen.js
  package.json
  .env.collector.local
  run-collector.cmd
  README.md
```

| File | Purpose |
| --- | --- |
| `scripts/attendance-collector.mjs` | Local HTTP listener and SQLite attendance queue |
| `scripts/rs9n-protocol.mjs` | Fingerprint machine protocol |
| `scripts/rs9n-profile-sync.mjs` | Employee profile and optional machine synchronization |
| `server/listen.js` | Listener configuration and error handling |
| `package.json` | Identifies the JavaScript module format |
| `.env.collector.local` | Private customer-specific device and ERP settings |
| `run-collector.cmd` | Windows double-click launcher |
| `README.md` | These installation instructions |

Install Node.js 22.13 or later in the Node.js 22 release line on the client PC. The collector uses built-in Node.js modules, so no `npm install` or full ERP source checkout is required.

## 2. Configure the collector

Connect the client PC and the RS9n to the same office network. Run `ipconfig` in PowerShell and identify the PC's IPv4 address. Obtain the actual device IP and device ID from the RS9n. Reserve both IP addresses in the office network.

Sign in to the hosted ERP as Group Admin. Go to **Staff & payroll → Attendance → Setup**, register the actual terminal ID and obtain the collector token using **Register / rotate token**. For an existing terminal, reuse its current token if available. Rotating the token invalidates the old credential.

Open `.env.collector.local` in Notepad and edit the example values. Confirm the hosted ERP address at handover.

```ini
RS9N_DEVICE_ID=YOUR_TERMINAL_ID
RS9N_DEVICE_IP=192.168.10.30
RS9N_COLLECTOR_HOST=192.168.10.20
RS9N_COLLECTOR_PORT=8080
RS9N_TIMEZONE=Asia/Colombo
ATTENDANCE_ERP_BASE_URL=https://ck-sys-v3.vercel.app/api/v1
ATTENDANCE_IMPORT_TOKEN=YOUR_64_CHARACTER_COLLECTOR_TOKEN
ATTENDANCE_QUEUE_FILE=./attendance-queue.sqlite
ATTENDANCE_IMPORT_ENABLED=false
FINGERPRINT_PROFILE_SYNC_ENABLED=false
ATTENDANCE_HISTORICAL_RECOVERY=false
RS9N_CLOCK_SYNC_ENABLED=false
RS9N_INVENTORY_SYNC_ENABLED=false
```

The token must be the actual 64-character lowercase hexadecimal token issued by the ERP. Keep the configuration file private. The package contains placeholders only. Keep the initial import disabled while testing the connection and matching the enrolled employees to their ERP employee records.

## 3. Configure the fingerprint machine

In the RS9n network settings, set the Web Server / Push Server URL to the client PC's HTTP address, for example `http://192.168.10.20:8080`. If the machine uses separate fields, set the server IP to `192.168.10.20` and port to `8080`. Check the machine clock is set to Sri Lanka time.

On the client PC, open PowerShell as Administrator and allow port 8080 from the terminal on the private office network. Replace both example IP addresses with the actual values.

```powershell
New-NetFirewallRule -DisplayName "CK Fingerprint Collector" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8080 -LocalAddress 192.168.10.20 -RemoteAddress 192.168.10.30 -Profile Private
```

## 4. Run the collector

Double-click `run-collector.cmd`, or open PowerShell and run:

```powershell
Set-Location 'C:\CK-Collector'
$env:ATTENDANCE_ENV_FILE = '.env.collector.local'
node .\scripts\attendance-collector.mjs
```

Expected output (using the example address):

```text
Attendance collector listening on 192.168.10.20:8080
```

Leave the window open while the collector is running. Open a second PowerShell window to check health:

```powershell
Invoke-RestMethod 'http://192.168.10.20:8080/health' | Format-List
```

After confirming communication and reconciling employee-to-machine ID mappings, enable the relevant company attendance mode and effective date in the ERP. Set `ATTENDANCE_IMPORT_ENABLED=true` in the private configuration file, stop the collector with Ctrl+C and start it again. Perform a test fingerprint scan and verify the employee, timestamp, company and attendance record in the hosted ERP. Check that the pending queue drains. Enable optional synchronization features only after the machine roster and ERP setup have been verified.

## 5. Everyday operation

- Run the collector whenever fingerprint attendance is in use. Keep the PC powered on and connected to the office LAN.
- The collector creates `attendance-queue.sqlite` and may create companion `-wal` and `-shm` files. Preserve these files when restarting or updating the package.
- During an internet interruption, received punches are stored in the SQLite queue and delivery is retried when connectivity returns.
- To start the collector at Windows startup, create a Windows Task Scheduler task with an **At startup** trigger, run under an account with read/write access to the folder and Node.js on its PATH, and set the action to `C:\Windows\System32\cmd.exe` with arguments `/c "C:\CK-Collector\run-collector.cmd"` and Start in `C:\CK-Collector`. Enable restart on failure and disable the default execution time limit. Test the task and reboot before relying on automatic startup. If the task is used, keep only one collector instance running.
- Keep the private configuration and existing queue when replacing collector code with an updated revision.
