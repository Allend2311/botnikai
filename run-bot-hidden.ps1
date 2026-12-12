$ErrorActionPreference = "Stop"

$folder = Split-Path -Parent $MyInvocation.MyCommand.Path
$batchPath = Join-Path $folder "run-bot.bat"
$pidPath = Join-Path $folder "bot-run.pid"
$logPath = Join-Path $folder "bot-run.txt"

try {
    $arguments = '/c ""{0}" --background"' -f $batchPath
    $process = Start-Process -FilePath $env:ComSpec -ArgumentList $arguments -WorkingDirectory $folder -WindowStyle Hidden -PassThru
    Set-Content -LiteralPath $pidPath -Value $process.Id -NoNewline
}
catch {
    $_ | Out-File -LiteralPath $logPath -Append
    exit 1
}
