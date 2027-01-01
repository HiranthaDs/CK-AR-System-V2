$ErrorActionPreference = 'Stop'
$taskName = 'CK Fingerprint Collector'
$install = Join-Path $env:ProgramData 'CK-Collector'
$nodePath = Join-Path $install 'node.exe'
$scripts = Join-Path $install 'scripts'
$files = @('attendance-collector.mjs', 'rs9n-profile-sync.mjs')

function Stop-CollectorTask {
    Stop-ScheduledTask -TaskName $taskName
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if ((Get-ScheduledTask -TaskName $taskName).State -ne 'Running') { return }
        Start-Sleep -Milliseconds 500
    }
    throw 'Timed out waiting for the collector to stop.'
}

function Start-CollectorTask {
    Start-ScheduledTask -TaskName $taskName
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Seconds 1
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2
            if ($null -ne $health.pending -and (Get-ScheduledTask -TaskName $taskName).State -eq 'Running') { return }
        } catch {
            # The listener may still be starting.
        }
    }
    throw 'Local collector health check failed.'
}

function Update-Collector {
    $task = Get-ScheduledTask -TaskName $taskName
    if ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $nodePath -or
        $task.Actions[0].WorkingDirectory -ne $install -or $task.State -ne 'Running') {
        throw 'This update requires the running CK V2.1 Windows installation.'
    }
    $portLine = Get-Content -LiteralPath (Join-Path $install '.env.collector.local') |
        Where-Object { $_ -match '^RS9N_COLLECTOR_PORT=\d+\s*$' } | Select-Object -First 1
    $port = [int]($portLine -replace '^RS9N_COLLECTOR_PORT=', '')
    if ($port -lt 1 -or $port -gt 65535) { throw 'Invalid collector port.' }
    $backup = Join-Path $install ('backup-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $backup | Out-Null
    foreach ($file in $files) {
        & $nodePath --check (Join-Path $PSScriptRoot $file)
        if ($LASTEXITCODE -ne 0) { throw "Invalid update file $file" }
        Copy-Item -LiteralPath (Join-Path $scripts $file) -Destination $backup
    }
    Write-Host "Previous scripts saved in $backup"
    Stop-CollectorTask
    try {
        foreach ($file in $files) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $scripts -Force
        }
        Start-CollectorTask
    } catch {
        $failure = $_.Exception.Message
        Stop-CollectorTask
        foreach ($file in $files) {
            Copy-Item -LiteralPath (Join-Path $backup $file) -Destination $scripts -Force
        }
        Start-CollectorTask
        throw "Previous scripts restored. $failure"
    }
    Write-Host 'Update complete. Check the next heartbeat and a new punch in the ERP.' -ForegroundColor Green
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments
    exit
}

try {
    $lock = [IO.File]::Open((Join-Path $install 'update.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try { Update-Collector } finally { $lock.Dispose() }
} catch {
    Write-Host ('Update failed. ' + $_.Exception.Message) -ForegroundColor Red
    Read-Host 'Press Enter to close'
    exit 1
}
Read-Host 'Press Enter to close'
