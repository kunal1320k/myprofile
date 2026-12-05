Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
psScript = scriptDir & "\spotify-sync.ps1"

' Launch Spotify Desktop (supports both standard install and Microsoft Store URI)
spotifyExe = shell.ExpandEnvironmentStrings("%APPDATA%\Spotify\Spotify.exe")
If fso.FileExists(spotifyExe) Then
  shell.Run """" & spotifyExe & """", 1, False
Else
  shell.Run "explorer.exe spotify:", 1, False
End If

' Launch the SMTC sync script silently; it waits up to 10s for Spotify and exits when Spotify closes
shell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & psScript & """ -Quiet", 0, False
