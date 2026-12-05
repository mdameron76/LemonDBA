<#
.SYNOPSIS
  LemonDBA demo helper (Windows PowerShell 5.1+ / PowerShell 7).

.EXAMPLE
  ./scripts/demo.ps1 up                 # build and start API, web UI and the synthetic database
  ./scripts/demo.ps1 blocking-start     # Scenario A: start live lock blocking
  ./scripts/demo.ps1 investigate        # investigate it and print the report
  ./scripts/demo.ps1 blocking-stop      # reset Scenario A (data is left unchanged)
  ./scripts/demo.ps1 status
  ./scripts/demo.ps1 down               # stop; "reset" also deletes the demo volumes
#>
param(
    [Parameter(Position = 0)]
    [ValidateSet('up', 'down', 'reset', 'status', 'blocking-start', 'blocking-stop', 'investigate')]
    [string]$Command = 'status',
    [string]$Question = 'Checkout is hanging. What is blocking it?'
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$ApiPort = if ($env:LEMONDBA_API_PORT) { $env:LEMONDBA_API_PORT } else { '8400' }
$WebPort = if ($env:LEMONDBA_WEB_PORT) { $env:LEMONDBA_WEB_PORT } else { '8410' }
$Api = "http://127.0.0.1:$ApiPort/api/v1"

function Invoke-Compose {
    docker compose @args
    if ($LASTEXITCODE -ne 0) { throw "docker compose $($args -join ' ') failed" }
}

function Get-DemoTarget {
    $target = (Invoke-RestMethod "$Api/targets") | Where-Object { $_.is_demo } | Select-Object -First 1
    if (-not $target) { throw 'The demo database is not registered. Run: ./scripts/demo.ps1 up' }
    $target
}

switch ($Command) {
    'up' {
        Invoke-Compose up -d --build
        Write-Host "Web UI  http://127.0.0.1:$WebPort"
        Write-Host "API     $Api  (docs: http://127.0.0.1:$ApiPort/api/docs)"
    }
    'down' { Invoke-Compose --profile scenarios down }
    'reset' { Invoke-Compose --profile scenarios down -v }
    'status' {
        Invoke-Compose --profile scenarios ps
        try {
            $runtime = Invoke-RestMethod "$Api/runtime"
            if ($runtime.active_model) {
                Write-Host "Inference: $($runtime.provider) model $($runtime.active_model)"
            } else {
                Write-Host "Inference: unavailable ($($runtime.unavailable_reason))"
                Write-Host 'Deterministic diagnostics still work. See docs/lemonade.md.'
            }
        } catch {
            Write-Host 'API is not reachable.'
        }
    }
    'blocking-start' {
        Invoke-Compose --profile scenarios up -d --build scenario-blocking
        Write-Host 'Scenario A is running: one session holds a row lock, two sessions wait.'
    }
    'blocking-stop' {
        Invoke-Compose --profile scenarios rm -sf scenario-blocking
        Write-Host 'Scenario A stopped. Its transaction was rolled back; no data changed.'
    }
    'investigate' {
        $target = Get-DemoTarget
        $body = @{ target_id = $target.id; question = $Question } | ConvertTo-Json
        $started = Invoke-RestMethod -Method Post -Uri "$Api/investigations" -ContentType 'application/json' -Body $body
        Write-Host "Investigation $($started.id) started. Live view: http://127.0.0.1:$WebPort/investigations/$($started.id)"
        do {
            Start-Sleep -Seconds 2
            $detail = Invoke-RestMethod "$Api/investigations/$($started.id)"
            Write-Host "  $($detail.status) / $($detail.phase)"
        } while ($detail.status -in 'created', 'running')
        Invoke-RestMethod "$Api/investigations/$($started.id)/report?format=markdown"
    }
}
