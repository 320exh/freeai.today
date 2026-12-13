[CmdletBinding()]
param(
    [string]$WslDistribution = 'FreeAI-Groq-Pilot-20261212',
    [string]$Image = 'python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016',
    [string]$Output = (Join-Path $env:USERPROFILE 'Documents\groq-coding-pilot-results.json'),
    [ValidateRange(1, 72)][int]$MaxRequests = 72,
    [switch]$RetryFailed,
    [switch]$RetryInterrupted
)

$ErrorActionPreference = 'Stop'

function ConvertTo-WslPath {
    param([Parameter(Mandatory=$true)][string]$Path)
    $fullPath = [System.IO.Path]::GetFullPath($Path)
    if ($fullPath -notmatch '^([A-Za-z]):\\(.*)$') {
        throw 'Pilot and result paths must be on a mounted Windows drive.'
    }
    $drive = $Matches[1].ToLowerInvariant()
    $relative = $Matches[2].Replace('\', '/')
    return "/mnt/$drive/$relative"
}

if ($Image -notmatch '^[^\s@]+@sha256:[0-9a-f]{64}$') {
    throw 'Sandbox image must be pinned by a sha256 digest.'
}

$wslCommand = (
    Get-Command wsl.exe -CommandType Application -ErrorAction Stop |
        Select-Object -First 1
).Source
$outputPath = [System.IO.Path]::GetFullPath($Output)
$outputDirectory = Split-Path -Parent $outputPath
if (-not (Test-Path -LiteralPath $outputDirectory -PathType Container)) {
    throw 'Result directory must already exist.'
}

$imageId = & $wslCommand --distribution $WslDistribution --user root -- docker image inspect --format '{{.Id}}' $Image
if ($LASTEXITCODE -ne 0 -or $imageId -notmatch '^sha256:[0-9a-f]{64}$') {
    throw 'Pinned sandbox image is not available in the selected WSL2 distribution; no key was requested.'
}

$curlInfo = & $wslCommand --distribution $WslDistribution --user root -- python3 -c 'import json,shutil,subprocess,sys; p=shutil.which("curl.exe"); r=None; error=None;
try: r=subprocess.run([p,"--version"],capture_output=True,text=True,check=False) if p else None
except OSError as e: error=type(e).__name__
v=r.stdout.splitlines()[0] if r and r.returncode == 0 and r.stdout else ""; print(json.dumps({"path":p,"version":v,"error":error})); sys.exit(0 if v.startswith("curl ") and "(Windows)" in v else 1)'
if ($LASTEXITCODE -ne 0 -or -not $curlInfo) {
    throw 'Native Windows curl.exe could not run through this WSL distribution; enable WSL interop and rerun. No key was requested.'
}

$linuxScriptPath = ConvertTo-WslPath (Join-Path $PSScriptRoot 'groq_pilot.py')
$linuxOutputPath = ConvertTo-WslPath $outputPath

$secureKey = Read-Host 'Groq API key (masked; sent to WSL over stdin)' -AsSecureString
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
        throw 'Key input was not accepted; no request was sent.'
    }

    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $wslCommand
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
        '--distribution', $WslDistribution,
        '--user', 'root',
        '--', 'python3', $linuxScriptPath,
        '--output', $linuxOutputPath,
        '--image', $Image,
        '--max-requests', [string]$MaxRequests,
        '--api-key-stdin'
    )) {
        [void]$start.ArgumentList.Add($argument)
    }
    if ($RetryFailed) {
        [void]$start.ArgumentList.Add('--retry-failed')
    }
    if ($RetryInterrupted) {
        [void]$start.ArgumentList.Add('--retry-interrupted')
    }

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) {
        throw 'WSL pilot process did not start.'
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
        exit $process.ExitCode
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
    $secureKey.Dispose()
}
