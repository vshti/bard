param([int]$X, [int]$Y, [long]$Handle)
Add-Type -Namespace N -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, int[] p);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
'@
[void][N.U]::SetProcessDPIAware()
$p = [int[]]($X, $Y)
[void][N.U]::ClientToScreen([IntPtr]$Handle, $p)
[void][N.U]::SetForegroundWindow([IntPtr]$Handle)
[void][N.U]::SetCursorPos($p[0], $p[1]); Start-Sleep -Milliseconds 60
[N.U]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40; [N.U]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
"$($p[0]),$($p[1])"
