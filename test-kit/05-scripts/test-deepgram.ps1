# Streams a test question WAV straight to Deepgram with your key and prints what it heard.
param([string]$Wav = (Join-Path $PSScriptRoot "..\03-audio\q02-outage-do-not-claim.wav"))
$env:DEEPGRAM_API_KEY = [Environment]::GetEnvironmentVariable("DEEPGRAM_API_KEY", "User")
if (-not $env:DEEPGRAM_API_KEY) { throw "DEEPGRAM_API_KEY is not set." }
node (Join-Path $PSScriptRoot "test-deepgram.mjs") $Wav
