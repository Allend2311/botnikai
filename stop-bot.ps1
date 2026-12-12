$ErrorActionPreference = "Stop"

$folder = Split-Path -Parent $MyInvocation.MyCommand.Path
$batchPath = Join-Path $folder "run-bot.bat"
$pidPath = Join-Path $folder "bot-run.pid"
$targetIds = @()

if (Test-Path -LiteralPath $pidPath) {
    $storedPid = 0
    $pidText = (Get-Content -LiteralPath $pidPath -Raw).Trim()
    if ([int]::TryParse($pidText, [ref]$storedPid)) {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $storedPid"
        if ($process -and $process.CommandLine -and
            $process.CommandLine.IndexOf($batchPath, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $targetIds += $storedPid
        }
    }
}

if ($targetIds.Count -eq 0) {
    $targetIds = @(
        Get-CimInstance Win32_Process |
            Where-Object {
                $_.CommandLine -and
                $_.CommandLine.IndexOf($batchPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
                $_.CommandLine.IndexOf("--background", [StringComparison]::OrdinalIgnoreCase) -ge 0
            } |
            ForEach-Object { $_.ProcessId }
    )
}

if ($targetIds.Count -eq 0) {
    exit 1
}

foreach ($targetId in $targetIds) {
    & "$env:SystemRoot\System32\taskkill.exe" /PID $targetId /T /F
    if ($LASTEXITCODE -ne 0) {
        exit 1
    }
}
