<#
.SYNOPSIS
  Creates/updates a Desktop shortcut "Spotify" that launches Spotify together with
  spotify-sync.ps1 (which automatically closes when Spotify closes).
#>
$shell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktop "Spotify.lnk"
$launcherPath = Join-Path $PSScriptRoot "launch-spotify.vbs"

$spotifyExe = Join-Path $env:APPDATA "Spotify\Spotify.exe"
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = "wscript.exe"
$shortcut.Arguments = "`"$launcherPath`""
$shortcut.WorkingDirectory = $PSScriptRoot
if (Test-Path $spotifyExe) {
  $shortcut.IconLocation = "$spotifyExe,0"
}
$shortcut.Description = "Spotify with automatic profile Now Playing sync"
$shortcut.Save()

Write-Host "Updated Desktop shortcut: $shortcutPath"
Write-Host "When you open Spotify from this shortcut, sync starts automatically and exits as soon as Spotify closes."
