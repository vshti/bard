# What Windows' own media controls show of Bard, as JSON, and presses on them. For check.mjs.
# Needs Windows PowerShell 5: later ones can't ask WinRT.
param([string]$Press = '', [double]$To = 0)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($Asked, [Type]$Of) {
  $task = $asTask.MakeGenericMethod($Of).Invoke($null, @($Asked))
  if (-not $task.Wait(10000)) { throw 'Windows gave no answer' }
  $task.Result
}
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$all = @($manager.GetSessions())
$bard = $all | Where-Object { $_.SourceAppUserModelId -eq 'io.github.vshti.bard.demo' } | Select-Object -First 1
if (-not $bard) { @{ found = $false; others = @($all | ForEach-Object { $_.SourceAppUserModelId }) } | ConvertTo-Json -Compress; exit }
switch ($Press) {
  'play' { [void](Await ($bard.TryPlayAsync()) ([bool])) }
  'pause' { [void](Await ($bard.TryPauseAsync()) ([bool])) }
  'forward' { [void](Await ($bard.TryFastForwardAsync()) ([bool])) }
  'next' { [void](Await ($bard.TrySkipNextAsync()) ([bool])) }
  'seek' { [void](Await ($bard.TryChangePlaybackPositionAsync([int64]($To * 10000000))) ([bool])) }
}
$names = Await ($bard.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
$time = $bard.GetTimelineProperties()
@{
  found = $true
  title = $names.Title; artist = $names.Artist; album = $names.AlbumTitle
  cover = $null -ne $names.Thumbnail
  status = $bard.GetPlaybackInfo().PlaybackStatus.ToString()
  position = $time.Position.TotalSeconds; end = $time.EndTime.TotalSeconds
} | ConvertTo-Json -Compress
