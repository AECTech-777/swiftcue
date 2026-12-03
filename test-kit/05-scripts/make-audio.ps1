<#
  Re-creates the interviewer questions in test-kit\03-audio with Windows' built-in voices
  (16 kHz, 16-bit, mono WAV). You only need this if you want to change the questions.
#>
Add-Type -AssemblyName System.Speech
$out = (Resolve-Path (Join-Path $PSScriptRoot "..\03-audio")).Path
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)

$questions = [ordered]@{
  "q01-tell-me-about-yourself"   = "Tell me about yourself."
  "q02-outage-do-not-claim"      = "Tell me about a time you managed the team through a production outage."
  "q03-disagreement-designer"    = "Describe a disagreement you had with a designer, and how you resolved it."
  "q04-system-design-search"     = "How would you design a search service that stays fast as traffic grows?"
  "q05-coding-brackets"          = "Write a function that checks whether a string of brackets is balanced."
  "q06-not-in-profile-budget"    = "Tell me about a time you managed a budget of over a million dollars."
  "q07-salary"                   = "What are your salary expectations?"
  "q08-questions-for-us"         = "Do you have any questions for us?"
  "q09-follow-up-change-that"    = "What would you change about that?"
}

function Save-Speech([string]$file, [scriptblock]$build) {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $synth.SelectVoice("Microsoft David Desktop")
  $synth.Rate = -1
  $synth.SetOutputToWaveFile($file, $format)
  $prompt = New-Object System.Speech.Synthesis.PromptBuilder
  & $build $prompt
  $synth.Speak($prompt)
  $synth.Dispose()
}

foreach ($name in $questions.Keys) {
  $text = $questions[$name]
  Save-Speech (Join-Path $out "$name.wav") { param($p) $p.AppendBreak([TimeSpan]::FromMilliseconds(600)); $p.AppendText($text); $p.AppendBreak([TimeSpan]::FromMilliseconds(1500)) }
  Write-Host "$name.wav"
}

# A question that pauses in the middle: the cue should show "Still being asked" during the pause.
Save-Speech (Join-Path $out "q10-slow-question-with-pause.wav") {
  param($p)
  $p.AppendBreak([TimeSpan]::FromMilliseconds(600))
  $p.AppendText("Tell me about a time you had a disagreement")
  $p.AppendBreak([TimeSpan]::FromMilliseconds(2500))
  $p.AppendText("with a designer, and what you did about it.")
  $p.AppendBreak([TimeSpan]::FromMilliseconds(1500))
}
Write-Host "q10-slow-question-with-pause.wav"

# A short mock interview: four questions with 25 seconds after each for you to answer out loud.
Save-Speech (Join-Path $out "mock-interview-4-questions.wav") {
  param($p)
  $p.AppendText("Hi, thanks for joining. Let's get started.")
  foreach ($q in @($questions["q01-tell-me-about-yourself"], $questions["q02-outage-do-not-claim"], $questions["q04-system-design-search"], $questions["q07-salary"])) {
    $p.AppendBreak([TimeSpan]::FromSeconds(2))
    $p.AppendText($q)
    $p.AppendBreak([TimeSpan]::FromSeconds(25))
  }
  $p.AppendText("Thanks, that's all from me.")
}
Write-Host "mock-interview-4-questions.wav"
