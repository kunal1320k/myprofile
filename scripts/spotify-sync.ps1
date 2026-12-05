<#
.SYNOPSIS
  Syncs Spotify Desktop (Windows SMTC) playback in real time to your Cloudflare Worker
  (and optionally ListenBrainz) ONLY while Spotify is running.
  - Exits immediately if Spotify is not running.
  - Exits automatically (after marking is_playing=false) as soon as Spotify closes.
  - Uses a single-instance mutex so duplicate copies never stack up.
#>
param(
  [string]$WorkerEndpoint = "https://kunal-profile-services.kunalrana1320k.workers.dev/song",
  [string]$ListenBrainzToken = $env:LISTENBRAINZ_TOKEN,
  [int]$PollIntervalSeconds = 2,
  [int]$HeartbeatSeconds = 15,
  [int]$StartupWaitSeconds = 10,
  [switch]$Once,
  [switch]$Quiet
)

$ErrorActionPreference = "Stop"

# Ensure only one instance runs at a time
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\KunalSpotifySmtcSync", [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

function Log-Info([string]$msg) {
  if (-not $Quiet) {
    $ts = (Get-Date).ToString("HH:mm:ss")
    Write-Host "[$ts] $msg"
  }
}

function Is-SpotifyRunning {
  return [bool](Get-Process -Name "Spotify" -ErrorAction SilentlyContinue)
}

try {
  # Wait briefly if launched alongside Spotify.exe startup, otherwise exit immediately if Spotify isn't running
  $deadline = (Get-Date).AddSeconds($StartupWaitSeconds)
  while (-not (Is-SpotifyRunning)) {
    if ($Once -or ((Get-Date) -ge $deadline)) {
      Log-Info "Spotify is not running. Exiting."
      exit 0
    }
    Start-Sleep -Milliseconds 500
  }

  # Load WinRT Windows.Media.Control (built into Windows 10/11)
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await-WinRt {
    param($WinRtTask, [Type]$ResultType)
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null

  $manager = Await-WinRt ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

  function Get-SpotifyMediaSession {
    $sessions = $manager.GetSessions()
    $pausedMatch = $null
    foreach ($s in $sessions) {
      $appId = [string]$s.SourceAppUserModelId
      if ($appId -notmatch "Spotify") { continue }
      $pb = $s.GetPlaybackInfo()
      if (-not $pb) { continue }
      $isPlaying = ($pb.PlaybackStatus.ToString() -eq "Playing")
      if ($isPlaying) { return @{ Session = $s; IsPlaying = $true } }
      if (-not $pausedMatch) { $pausedMatch = @{ Session = $s; IsPlaying = $false } }
    }
    return $pausedMatch
  }

  function Post-WorkerSong([string]$title, [string]$artist, [bool]$isPlaying, [long]$positionMs = -1, [long]$durationMs = 0) {
    try {
      $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $obj = @{
        title = $title
        artist = $artist
        is_playing = $isPlaying
        timestamp = $nowMs
      }
      if ($positionMs -ge 0) { $obj.position_ms = $positionMs }
      if ($durationMs -gt 0) { $obj.duration_ms = $durationMs }
      $payload = $obj | ConvertTo-Json -Compress

      $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
      Invoke-RestMethod -Uri $WorkerEndpoint -Method Post -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 8 | Out-Null
      return $true
    } catch {
      Log-Info "Worker POST warning: $($_.Exception.Message)"
      return $false
    }
  }

  function Submit-ListenBrainz([string]$listenType, [string]$title, [string]$artist, [string]$album, [long]$listenedAtSec = 0) {
    if ([string]::IsNullOrWhiteSpace($ListenBrainzToken)) { return }
    try {
      $meta = @{
        track_name = $title
        artist_name = $artist
      }
      if (-not [string]::IsNullOrWhiteSpace($album)) {
        $meta.release_name = $album
      }
      $entry = @{ track_metadata = $meta }
      if ($listenType -eq "single" -and $listenedAtSec -gt 0) {
        $entry.listened_at = $listenedAtSec
      }
      $body = @{
        listen_type = $listenType
        payload = @($entry)
      } | ConvertTo-Json -Depth 5 -Compress

      $headers = @{ Authorization = "Token $ListenBrainzToken" }
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
      Invoke-RestMethod -Uri "https://api.listenbrainz.org/1/submit-listens" -Method Post -Headers $headers -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec 8 | Out-Null
    } catch {
      Log-Info "ListenBrainz submit ($listenType) warning: $($_.Exception.Message)"
    }
  }

  $lastKey = ""
  $lastPlaying = $false
  $lastTitle = ""
  $lastArtist = ""
  $lastSentAt = [DateTime]::MinValue
  $lastSentPosMs = -1
  $trackStartedAt = [DateTime]::UtcNow
  $scrobbledCurrent = $false

  Log-Info "Spotify SMTC Desktop Sync attached to Spotify.exe"

  while (Is-SpotifyRunning) {
    try {
      $active = Get-SpotifyMediaSession
      $now = [DateTime]::UtcNow

      if ($active -and $active.Session) {
        $props = Await-WinRt ($active.Session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $title = ([string]$props.Title).Trim()
        $artist = ([string]$props.Artist).Trim()
        $album = ([string]$props.AlbumTitle).Trim()
        $isPlaying = [bool]$active.IsPlaying
        $posMs = -1
        $durMs = 0
        try {
          $tl = $active.Session.GetTimelineProperties()
          if ($tl) {
            $posMs = [long][Math]::Max(0, $tl.Position.TotalMilliseconds)
            $durMs = [long][Math]::Max(0, $tl.EndTime.TotalMilliseconds)
          }
        } catch {}

        if ($title -and $artist) {
          $key = "$($title.ToLowerInvariant())||$($artist.ToLowerInvariant())"
          $trackChanged = ($key -ne $lastKey)
          $stateChanged = ($isPlaying -ne $lastPlaying)
          $elapsedSinceSend = ($now - $lastSentAt).TotalMilliseconds
          $expectedPos = if ($lastSentPosMs -ge 0 -and $lastPlaying) { $lastSentPosMs + $elapsedSinceSend } else { $posMs }
          $seeked = ($posMs -ge 0 -and $lastSentPosMs -ge 0 -and $isPlaying -and [Math]::Abs($posMs - $expectedPos) -gt 3500)
          $heartbeatDue = $isPlaying -and ($elapsedSinceSend -ge ($HeartbeatSeconds * 1000))

          if ($trackChanged) {
            $lastKey = $key
            $lastTitle = $title
            $lastArtist = $artist
            $trackStartedAt = $now
            $scrobbledCurrent = $false
            $lastSentPosMs = -1
          }

          if ($trackChanged -or $stateChanged -or $seeked -or $heartbeatDue) {
            $ok = Post-WorkerSong -title $title -artist $artist -isPlaying $isPlaying -positionMs $posMs -durationMs $durMs
            if ($ok) {
              $lastSentAt = $now
              $lastSentPosMs = $posMs
              if ($trackChanged -or $stateChanged) {
                $tag = if ($isPlaying) { "PLAYING" } else { "PAUSED" }
                Log-Info "[$tag] $title — $artist"
              }
            }
            if ($isPlaying -and ($trackChanged -or $stateChanged)) {
              Submit-ListenBrainz -listenType "playing_now" -title $title -artist $artist -album $album
            }
            $lastPlaying = $isPlaying
          }

          if ($isPlaying -and -not $scrobbledCurrent -and (($now - $trackStartedAt).TotalSeconds -ge 30)) {
            $scrobbledCurrent = $true
            $tsSec = [DateTimeOffset]$trackStartedAt
            Submit-ListenBrainz -listenType "single" -title $title -artist $artist -album $album -listenedAtSec $tsSec.ToUnixTimeSeconds()
          }
        }
      } elseif ($lastPlaying -and $lastTitle -and $lastArtist) {
        Post-WorkerSong -title $lastTitle -artist $lastArtist -isPlaying $false | Out-Null
        $lastPlaying = $false
        $lastSentAt = $now
        Log-Info "[PAUSED] $lastTitle — $lastArtist"
      }
    } catch {
      Log-Info "Loop warning: $($_.Exception.Message)"
    }

    if ($Once) { break }
    Start-Sleep -Seconds $PollIntervalSeconds
  }

  # Spotify closed -> mark stopped on Worker and exit
  if ($lastPlaying -and $lastTitle -and $lastArtist) {
    Post-WorkerSong -title $lastTitle -artist $lastArtist -isPlaying $false | Out-Null
    Log-Info "[CLOSED] Spotify exited; marked stopped."
  }
} finally {
  if ($mutex) {
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
  }
}
