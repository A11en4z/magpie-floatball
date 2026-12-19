param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [string]$ExcludeExes = ''
)
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FloatballFullscreen {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [StructLayout(LayoutKind.Sequential)]
  public struct MONITORINFO {
    public int cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public uint dwFlags;
  }

  [DllImport("shell32.dll")]
  static extern int SHQueryUserNotificationState(out int state);
  [DllImport("user32.dll")]
  static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
  static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll")]
  static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")]
  static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO info);
  [DllImport("user32.dll")]
  static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")]
  static extern bool SetProcessDPIAware();
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool QueryFullProcessImageName(IntPtr handle, uint flags, StringBuilder sb, ref uint size);

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
    catch { try { SetProcessDPIAware(); } catch {} }
  }

  static string ExecutablePath(uint pid) {
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero) return null;
    try {
      StringBuilder sb = new StringBuilder(1024);
      uint size = (uint)sb.Capacity;
      if (QueryFullProcessImageName(handle, 0, sb, ref size)) return sb.ToString(0, (int)size);
      return null;
    } catch { return null; }
    finally { CloseHandle(handle); }
  }

  static bool MatchesAny(string value, string[] list) {
    if (value == null || list == null) return false;
    for (int i = 0; i < list.Length; i++) {
      if (list[i].Length > 0 && string.Equals(value, list[i], StringComparison.OrdinalIgnoreCase)) return true;
    }
    return false;
  }

  public static bool Detect(int[] excludePids, string[] excludeExes) {
    int state;
    try {
      if (SHQueryUserNotificationState(out state) == 0 && (state == 2 || state == 3 || state == 4)) return true;
    } catch {}

    IntPtr hwnd = GetForegroundWindow();
    if (hwnd == IntPtr.Zero) return false;
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;

    StringBuilder cls = new StringBuilder(256);
    GetClassName(hwnd, cls, cls.Capacity);
    string name = cls.ToString();
    if (name == "Progman" || name == "WorkerW" || name == "Shell_TrayWnd") return false;

    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    if (excludePids != null) {
      for (int i = 0; i < excludePids.Length; i++) if (excludePids[i] == (int)pid) return false;
    }
    if (MatchesAny(ExecutablePath(pid), excludeExes)) return false;

    RECT rect;
    if (!GetWindowRect(hwnd, out rect)) return false;
    IntPtr monitor = MonitorFromWindow(hwnd, 2);
    MONITORINFO info = new MONITORINFO();
    info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return false;

    bool coversMonitor =
      rect.Left <= info.rcMonitor.Left + 1 && rect.Top <= info.rcMonitor.Top + 1 &&
      rect.Right >= info.rcMonitor.Right - 1 && rect.Bottom >= info.rcMonitor.Bottom - 1;
    bool coversWork =
      rect.Left <= info.rcWork.Left + 1 && rect.Top <= info.rcWork.Top + 1 &&
      rect.Right >= info.rcWork.Right - 1 && rect.Bottom >= info.rcWork.Bottom - 1;
    long style = GetWindowLongPtr(hwnd, -16).ToInt64();
    bool borderless = (style & 0x00C00000L) == 0 && (style & 0x00040000L) == 0;
    return coversMonitor || (borderless && coversWork);
  }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
[FloatballFullscreen]::Init()

$pids = @($ParentPid)
$exes = @()
if ($ExcludeExes.Length -gt 0) { $exes = $ExcludeExes.Split('|') }
$parent = [System.Diagnostics.Process]::GetProcessById($ParentPid)
$last = ''
while (-not $parent.HasExited) {
  try {
    $next = if ([FloatballFullscreen]::Detect($pids, $exes)) { '1' } else { '0' }
    if ($next -ne $last) {
      [Console]::Out.WriteLine($next)
      [Console]::Out.Flush()
      $last = $next
    }
  } catch {}
  Start-Sleep -Milliseconds 1000
}
