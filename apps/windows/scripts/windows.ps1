# The windows of one program, as JSON. With -Close, the one called -Title is asked to close, as its X does. For check.mjs.
param([int]$Id, [string]$Title = 'Bard', [switch]$Close)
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
  public static List<object[]> Of(uint id) {
    var all = new List<object[]>();
    EnumWindows((h, l) => {
      uint of; GetWindowThreadProcessId(h, out of);
      if (of == id) {
        var t = new StringBuilder(200); var c = new StringBuilder(200);
        GetWindowText(h, t, 200); GetClassName(h, c, 200);
        all.Add(new object[] { h.ToInt64(), t.ToString(), c.ToString(), IsWindowVisible(h) });
      }
      return true;
    }, IntPtr.Zero);
    return all;
  }
}
'@
$all = @([Win]::Of($Id) | ForEach-Object { [pscustomobject]@{ handle = $_[0]; title = $_[1]; class = $_[2]; visible = $_[3] } })
if ($Close) { $all | Where-Object { $_.title -eq $Title -and $_.visible } | ForEach-Object { [Win]::Close($_.handle) } }
ConvertTo-Json -Compress -InputObject $all
