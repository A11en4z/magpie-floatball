'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const run = promisify(execFile);

// Register only the desktop process with Windows Restart Manager. The creation
// time protects against PID reuse. Flags = 0 requests a non-forced shutdown.
const shutdown = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DesktopShutdown {
    [StructLayout(LayoutKind.Sequential, Pack=4)]
    struct Instance { public int pid; public long start; }
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmStartSession(out uint session, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, int files, IntPtr names,
        int count, Instance[] apps, int services, IntPtr serviceNames);
    [DllImport("rstrtmgr.dll")]
    static extern int RmShutdown(uint session, int flags, IntPtr callback);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint session);
    public static int Request(int pid, long start) {
        uint session;
        int result = RmStartSession(out session, 0, new StringBuilder(33));
        if (result != 0) return result;
        try {
            var apps = new[] { new Instance {pid=pid, start=start} };
            result = RmRegisterResources(session, 0, IntPtr.Zero, 1, apps, 0, IntPtr.Zero);
            return result == 0 ? RmShutdown(session, 0, IntPtr.Zero) : result;
        } finally { RmEndSession(session); }
    }
}
'@
if ($old -and !$old.HasExited) {
    $code = [DesktopShutdown]::Request($old.Id, $old.StartTime.ToFileTimeUtc())
    if (!$old.WaitForExit(6000)) { throw "Desktop still running ($code)" }
}
`;

const locate = String.raw`
$ErrorActionPreference = 'Stop'
$pkg = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
if (!$pkg) { throw 'Missing desktop package' }
$entry = (Get-AppxPackageManifest $pkg).Package.Applications.Application |
    Where-Object { $_.Id -eq 'App' } | Select-Object -First 1
if (!$entry) { throw 'Missing desktop entry' }
$exe = Join-Path $pkg.InstallLocation $entry.Executable
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Missing executable' }
$appId = $pkg.PackageFamilyName + '!' + $entry.Id
$session = (Get-Process -Id $PID).SessionId
function Find-Desktop {
    $name = [IO.Path]::GetFileName($exe)
    $rows = @(Get-CimInstance Win32_Process -Filter "Name='$name' AND SessionId=$session" |
        Where-Object { $_.ExecutablePath -eq $exe -and $_.CommandLine -notmatch '--type=' })
    if ($rows.Count -gt 1) { throw 'Ambiguous desktop process' }
    if ($rows.Count -eq 1) {
        $proc = Get-Process -Id $rows[0].ProcessId -ErrorAction SilentlyContinue
        if ($proc -and $proc.Path -eq $exe) { return $proc }
    }
}
$old = Find-Desktop
`;

const launch = String.raw`
Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('shell:AppsFolder\' + $appId) -WindowStyle Hidden
`;
const verify = String.raw`
$deadline = [DateTime]::UtcNow.AddSeconds(25)
do {
    Start-Sleep -Milliseconds 350
    $current = Find-Desktop
    if ($current -and $current.MainWindowHandle -ne 0 -and
        (!$old -or $current.Id -ne $old.Id -or $current.StartTime -ne $old.StartTime)) {
        'desktop-ready'
        return
    }
} while ([DateTime]::UtcNow -lt $deadline)
throw 'Desktop window did not appear'
`;

async function restartDesktop() {
  if (process.platform !== 'win32') throw new Error('Windows required');
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const {stdout} = await run(shell, ['-NoProfile', '-NonInteractive', '-Command',
    locate + shutdown + launch + verify], {windowsHide:true, timeout:90000});
  if (stdout.trim() !== 'desktop-ready') throw new Error('Desktop restart unconfirmed');
}
module.exports = {restartDesktop};
