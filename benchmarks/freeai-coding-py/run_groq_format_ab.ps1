[CmdletBinding()]
param(
    [string]$Output = (Join-Path $env:USERPROFILE 'Documents\groq-format-ab-validate-config.json'),
    [switch]$PreflightOnly
)

$ErrorActionPreference = 'Stop'
$benchmarkDir = $PSScriptRoot
$repoRoot = (Resolve-Path (Join-Path $benchmarkDir '..\..')).Path
$pythonScript = Join-Path $benchmarkDir 'groq_format_ab.py'
$pythonCommand = Get-Command python.exe -CommandType Application -ErrorAction Stop |
    Where-Object { $_.Source -notmatch '\\WindowsApps\\' } |
    Select-Object -First 1
if ($null -eq $pythonCommand) {
    throw 'A native Windows Python interpreter is required.'
}
$python = $pythonCommand.Source

$sourceCommit = (& git -C $repoRoot rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceCommit -notmatch '^[0-9a-f]{40}$') {
    throw 'Could not determine the exact source commit.'
}
$dirtyPaths = & git -C $repoRoot status --porcelain -- `
    benchmarks/freeai-coding-py/groq_pilot.py `
    benchmarks/freeai-coding-py/groq_format_ab.py `
    benchmarks/freeai-coding-py/run_groq_format_ab.ps1
if ($LASTEXITCODE -ne 0 -or $dirtyPaths) {
    throw 'Commit the A/B implementation before running the diagnostic.'
}

$preflightArgs = @(
    $pythonScript,
    '--preflight',
    '--repo-root', $repoRoot,
    '--output', $Output,
    '--source-commit', $sourceCommit
)
$preflightText = & $python @preflightArgs
if ($LASTEXITCODE -ne 0) {
    throw 'Offline A/B preflight failed; the protected prompt will not open.'
}
$preflight = ($preflightText | Out-String) | ConvertFrom-Json
if ($preflight.offline_preflight -ne 'PASS' -or
    $preflight.source_commit -ne $sourceCommit -or
    $preflight.task_id -ne 'validate_config' -or
    $preflight.model_id -ne 'openai/gpt-oss-120b' -or
    $preflight.python_version -notlike '3.12.*' -or
    $preflight.request_cap -ne 2 -or
    $preflight.variants.Count -ne 2 -or
    $preflight.variants[0] -ne 'strict_json_schema' -or
    $preflight.variants[1] -ne 'json_object' -or
    $preflight.response_format_only_variable -ne $true -or
    $preflight.existing_prompt_requests_json -ne $true -or
    $preflight.minimum_seconds_between_starts -ne 65 -or
    $preflight.automatic_retries -ne 0 -or
    $preflight.stop_statuses.Count -ne 3 -or
    $preflight.stop_statuses -notcontains 401 -or
    $preflight.stop_statuses -notcontains 403 -or
    $preflight.stop_statuses -notcontains 429 -or
    $preflight.also_stop_on -notcontains 'transport_failure' -or
    $preflight.also_stop_on -notcontains 'http_5xx' -or
    $preflight.reservation_before_each_call -ne $true -or
    $preflight.unresolved_reservations_replayed -ne $false -or
    $preflight.grader_invoked -ne $false) {
    throw 'Offline A/B preflight returned unexpected constraints.'
}

if ($PreflightOnly) {
    Write-Host "Offline A/B preflight passed for commit $sourceCommit. No credential prompt opened."
    return
}

Write-Host "Offline A/B preflight passed for commit $sourceCommit."
Write-Host 'The output path is new and outside the repository; no pilot state is reused.'
Write-Host 'Enter the key only in this masked prompt. The A/B cap is two requests.'
$secureKey = Read-Host 'Groq API key (masked; sent to the local Windows diagnostic over stdin)' -AsSecureString
$pointer = [IntPtr]::Zero
$plainKey = $null
$process = $null
try {
    if ($secureKey.Length -eq 0) {
        throw 'No key entered; no request was sent.'
    }
    $pointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
    $plainKey = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ($plainKey.Length -gt 4096 -or $plainKey -match '[\x00-\x1f\x7f]') {
        throw 'Protected key input was not accepted; no request was sent.'
    }

    $commitBeforeRun = (& git -C $repoRoot rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $commitBeforeRun -ne $sourceCommit) {
        throw 'Source commit changed after offline preflight; no request was sent.'
    }
    $dirtyPaths = & git -C $repoRoot status --porcelain -- `
        benchmarks/freeai-coding-py/groq_pilot.py `
        benchmarks/freeai-coding-py/groq_format_ab.py `
        benchmarks/freeai-coding-py/run_groq_format_ab.ps1
    if ($LASTEXITCODE -ne 0 -or $dirtyPaths) {
        throw 'A/B implementation changed after preflight; no request was sent.'
    }

    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $python
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardInputEncoding = [System.Text.UTF8Encoding]::new($false)
    $start.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $start.StandardErrorEncoding = [System.Text.UTF8Encoding]::new($false)
    [void]$start.Environment.Remove('GROQ_API_KEY')
    foreach ($argument in @(
        $pythonScript,
        '--run',
        '--repo-root', $repoRoot,
        '--output', $Output,
        '--source-commit', $sourceCommit
    )) {
        [void]$start.ArgumentList.Add($argument)
    }

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) {
        throw 'A/B diagnostic process did not start.'
    }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.StandardInput.WriteLine($plainKey)
    $process.StandardInput.Flush()
    $process.StandardInput.Close()
    $plainKey = $null
    $process.WaitForExit()
    $stdoutTask.GetAwaiter().GetResult() | Out-Null
    $stderrTask.GetAwaiter().GetResult() | Out-Null
    if ($process.ExitCode -ne 0) {
        throw 'A/B validation stopped safely; inspect only its sanitized reservation file.'
    }
    Write-Host "A/B validation finished. Sanitized results: $Output"
}
finally {
    if ($null -ne $process) {
        if (-not $process.HasExited) {
            try { $process.Kill() } catch {}
        }
        $process.Dispose()
    }
    $plainKey = $null
    if ($pointer -ne [IntPtr]::Zero) {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
    if ($null -ne $secureKey) {
        $secureKey.Dispose()
    }
}
