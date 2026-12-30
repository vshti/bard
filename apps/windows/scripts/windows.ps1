# The windows of one program, as JSON. With -Close, the one called -Title is asked to close, as its X does. With -Right and
# -Down the mouse takes it by the middle of its left edge, and moves it so far right and down. For check.mjs.
param([int]$Id, [string]$Title = 'Bard', [switch]$Close, [int]$Right, [int]$Down)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class Win {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static void Close(long h) { PostMessage(new IntPtr(h), 0x10, IntPtr.Zero, IntPtr.Zero); }
  struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  struct Box { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box b);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint what, int x, int y, uint data, UIntPtr extra);
  static void Go(int x, int y) { SetCursorPos(x, y); mouse_event(1, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60); }
  public static void Drag(long h, int right, int down) {
    Box b; GetWindowRect(new IntPtr(h), out b);
    int x = b.Left + 7, y = (b.Top + b.Bottom) / 2;
    Go(x, y);
    POINT c; GetCursorPos(out c); Console.Error.WriteLine("at " + x + "," + y + " cursor " + c.X + "," + c.Y + " over " + WindowFromPoint(c) + " of " + h);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(400);
    for (int i = 1; i <= 10; i++) Go(x + right * i / 10, y + down * i / 10);
    mouse_event(4, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(400);
  }
  public static List<object[]> Of(uint id) {
    var all = new List<object[]>();
    EnumWindows((h, l) => {
      uint of; GetWindowThreadProcessId(h, out of);
      if (of == id) {
        var t = new StringBuilder(200); var c = new StringBuilder(200);
        Box b; GetWindowRect(h, out b);
        GetWindowText(h, t, 200); GetClassName(h, c, 200);
        all.Add(new object[] { h.ToInt64(), t.ToString(), c.ToString(), IsWindowVisible(h), b.Left, b.Top });
      }
      return true;
    }, IntPtr.Zero);
    return all;
  }
}
'@
function Look { @([Win]::Of($Id) | ForEach-Object { [pscustomobject]@{ handle = $_[0]; title = $_[1]; class = $_[2]; visible = $_[3]; x = $_[4]; y = $_[5] } }) }
$all = @(Look)
if ($Close) { $all | Where-Object { $_.title -eq $Title -and $_.visible } | ForEach-Object { [Win]::Close($_.handle) } }
if ($Right -or $Down) {
  $all | Where-Object { $_.title -eq $Title -and $_.visible } | ForEach-Object { [Win]::Drag($_.handle, $Right, $Down) }
  $all = @(Look)
}
ConvertTo-Json -Compress -InputObject $all
