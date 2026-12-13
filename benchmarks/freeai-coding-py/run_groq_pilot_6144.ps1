[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$')]
    [string]$QuotaWindowId,
    [Parameter(Mandatory = $true)]
    [ValidateRange(0, 200000)]
    [long]$ConfirmedPriorTokens,
    [switch]$ConfirmConsoleQuotaHeadroom,
    [switch]$ConfirmNoOtherOrgGroqTraffic,
    [switch]$ConfirmFreshQuotaWindow,
    [switch]$FocusedCheck,
    [switch]$PreflightOnly,
    [string]$Image = 'python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016',
    [string]$Output = (Join-Path $env:USERPROFILE 'Documents\groq-gpt-oss-6144-pilot-v2.json')
)

$ErrorActionPreference = 'Stop'
$benchmarkDir = $PSScriptRoot
$repoRoot = (Resolve-Path (Join-Path $benchmarkDir '..\..')).Path
$pythonScript = Join-Path $benchmarkDir 'groq_pilot_6144.py'
$canonicalOutput = Join-Path (Join-Path $env:USERPROFILE 'Documents') 'groq-gpt-oss-6144-pilot-v2.json'
if (-not [string]::Equals(
        [System.IO.Path]::GetFullPath($Output),
        [System.IO.Path]::GetFullPath($canonicalOutput),
        [System.StringComparison]::OrdinalIgnoreCase
    )) {
    throw "This protocol uses one canonical result path: $canonicalOutput"
}

if (-not $ConfirmConsoleQuotaHeadroom) {
    throw 'Confirm the current organization quota headroom in Groq Console.'
}
if (-not $ConfirmNoOtherOrgGroqTraffic) {
    throw 'Confirm there is no untracked organization Groq traffic.'
}
if ($Image -notmatch '^[^\s@]+@sha256:[0-9a-f]{64}$') {
    throw 'The grader image must be pinned by a sha256 digest.'
}

$pythonCommand = Get-Command python.exe -CommandType Application -ErrorAction Stop |
    Where-Object { $_.Source -notmatch '\\WindowsApps\\' } |
    Select-Object -First 1
if ($null -eq $pythonCommand) {
    throw 'A native Windows Python 3.12 interpreter is required.'
}
$python = $pythonCommand.Source
$versionText = & $python -c 'import sys; print(".".join(map(str, sys.version_info[:3])))'
if ($LASTEXITCODE -ne 0 -or $versionText -notlike '3.12.*') {
    throw 'The benchmark requires native Python 3.12.'
}

$sourceCommit = (& git -C $repoRoot rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceCommit -notmatch '^[0-9a-f]{40}$') {
    throw 'Could not determine the exact source commit.'
}
$requiredPaths = @(
    'benchmarks/freeai-coding-py/groq_pilot_6144.py',
    'benchmarks/freeai-coding-py/run_groq_pilot_6144.ps1',
    'benchmarks/freeai-coding-py/groq_pilot.py',
    'benchmarks/freeai-coding-py/runner.py',
    'benchmarks/freeai-coding-py/scoring.py',
    'benchmarks/freeai-coding-py/suite.py',
    'benchmarks/freeai-coding-py/sandbox.py'
)
$dirtyPaths = & git -C $repoRoot status --porcelain -- $requiredPaths
if ($LASTEXITCODE -ne 0 -or $dirtyPaths) {
    throw 'The versioned benchmark and its shared inputs must be committed and unchanged.'
}

$providerProcesses = Get-CimInstance Win32_Process -ErrorAction Stop |
    Where-Object {
        $_.Name -eq 'curl.exe' -or
        (($_.Name -in @('python.exe', 'pythonw.exe')) -and
            $_.CommandLine -match '(?i)api\.groq\.com|groq_pilot_6144')
    }
if (@($providerProcesses).Count -gt 0) {
    throw 'A local Groq request process is active; no prompt opened.'
}

$scriptHash = (Get-FileHash -LiteralPath $pythonScript -Algorithm SHA256).Hash
$commonArgs = @(
    '--repo-root', $repoRoot,
    '--source-commit', $sourceCommit,
    '--output', $Output,
    '--image', $Image,
    '--quota-window-id', $QuotaWindowId,
    '--confirmed-prior-tokens', "$ConfirmedPriorTokens",
    '--confirm-window-available',
    '--confirm-no-other-org-groq-traffic'
)
if ($ConfirmFreshQuotaWindow) {
    $commonArgs += '--confirm-new-window'
}
$modeArgs = @()
$requiredRequests = 1
if ($FocusedCheck) {
    $modeArgs += '--focused-check'
    $requiredRequests = 2
}

$preflightText = & $python $pythonScript @commonArgs @modeArgs --preflight-only
if ($LASTEXITCODE -ne 0) {
    throw 'Offline quota and sandbox preflight failed; the protected prompt will not open.'
}
$preflight = ($preflightText | Out-String) | ConvertFrom-Json
if ($preflight.offline_preflight -ne 'PASS' -or
    $preflight.protocol_id -ne 'freeai-coding-py-groq-gpt-oss/2.0.0' -or
    (@($preflight.model_ids) -join ',') -ne 'openai/gpt-oss-120b,openai/gpt-oss-20b' -or
    $preflight.max_completion_tokens -ne 6144 -or
    $preflight.reserved_input_tokens -ne 1536 -or
    $preflight.reserved_tokens_per_request -ne 7680 -or
    $preflight.max_requests_total_including_retries -ne 84 -or
    $preflight.quota_window_id -ne $QuotaWindowId -or
    $preflight.confirmed_prior_tokens -ne $ConfirmedPriorTokens -or
    $preflight.required_requests_for_mode -ne $requiredRequests -or
    $preflight.required_requests_remaining -gt $requiredRequests -or
    $preflight.network_calls -ne 0) {
    throw 'Offline preflight returned unexpected protocol or quota settings.'
}

if ($FocusedCheck -and $preflight.focused_check_complete) {
    Write-Host 'The focused check already has a durable outcome for both routes.'
    return
}
if (-not $preflight.ready_for_request) {
    Write-Host "Quota window paused safely ($($preflight.pause_reason)); no key prompt or request."
    Write-Host "Reserved in this window: $($preflight.requests_reserved_in_window) / $($preflight.confirmed_window_request_limit)."
    return
}
if ($PreflightOnly) {
    Write-Host "Offline preflight passed for protocol $($preflight.protocol_id), commit $sourceCommit."
    Write-Host "Confirmed-window budget: $($preflight.requests_remaining_in_window) request(s), including retries."
    Write-Host 'No key prompt, reservation, or API call was made.'
    return
}

Write-Host "Protocol $($preflight.protocol_id); source commit $sourceCommit."
Write-Host "Maximum per call: 7,680 reserved tokens; current confirmed-window budget: $($preflight.requests_remaining_in_window) request(s)."
Write-Host 'Enter the Groq key only in the masked prompt; it is passed to local Python through stdin.'
$secureKey = Read-Host 'Groq API key (masked)' -AsSecureString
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
    if ((Get-FileHash -LiteralPath $pythonScript -Algorithm SHA256).Hash -ne $scriptHash) {
        throw 'The tested benchmark code changed; no request was sent.'
    }
    $commitBeforeRun = (& git -C $repoRoot rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $commitBeforeRun -ne $sourceCommit) {
        throw 'The source commit changed; no request was sent.'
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
    foreach ($argument in @($pythonScript, '--run') + $commonArgs + $modeArgs + @('--api-key-stdin')) {
        [void]$start.ArgumentList.Add($argument)
    }

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) {
        throw 'The benchmark process did not start.'
    }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.StandardInput.WriteLine($plainKey)
    $process.StandardInput.Flush()
    $process.StandardInput.Close()
    $plainKey = $null
    $process.WaitForExit()
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    if ($stdout) {
        [Console]::Out.Write($stdout)
    }
    if ($stderr) {
        [Console]::Error.Write($stderr)
    }
    if ($process.ExitCode -ne 0) {
        throw 'The benchmark stopped safely; inspect only its sanitized result artifact.'
    }
}
finally {
    if ($null -ne $process) {
        if (-not $process.HasExited) {
            try { $process.Kill() } catch { }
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
