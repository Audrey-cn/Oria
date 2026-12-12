import { execFile } from 'child_process';
import { promisify } from 'util';
import process from 'process';
import { isMacOSSpeechAvailable, recognizeMacOS } from './macos-speech';
import { runNativeRecognition } from './native-recognition';

const execFileAsync = promisify(execFile);

const TIMEOUT_MS = 30_000;

const windowsRecognitionScript = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$rec = [System.Speech.Recognition.SpeechRecognitionEngine]::new()
$kinds = @('SpeechHypothesized', 'SpeechRecognized', 'RecognizeCompleted')
$phrases = [Collections.Generic.List[string]]::new()
$lastPreview = ''
function Write-Recognition($kind, $text) {
    [Console]::WriteLine((@{kind=$kind; text=$text} | ConvertTo-Json -Compress))
}
try {
    $rec.SetInputToDefaultAudioDevice()
    $rec.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    foreach ($kind in $kinds) {
        Register-ObjectEvent -InputObject $rec -EventName $kind -SourceIdentifier $kind | Out-Null
    }
    $rec.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    $deadline = [DateTime]::UtcNow.AddSeconds(24)
    $silenceUntil = $deadline
    $stopping = $false
    $done = $false
    while (!$done -and [DateTime]::UtcNow -lt $deadline.AddSeconds(2)) {
        $item = Wait-Event -Timeout 1
        if ($item) {
            $kind = $item.SourceIdentifier
            $details = $item.SourceEventArgs
            Remove-Event -EventIdentifier $item.EventIdentifier
            if ($kind -eq 'RecognizeCompleted') {
                if ($details.Error) { throw $details.Error }
                $done = $true
                continue
            }
            $text = $details.Result.Text
            if ($text) {
                $silenceUntil = [DateTime]::UtcNow.AddMilliseconds(1800)
                if ($kind -eq 'SpeechRecognized') {
                    $phrases.Add($text)
                    $preview = $phrases -join ' '
                } else {
                    $preview = ($phrases.ToArray() + $text) -join ' '
                }
                if ($preview -ne $lastPreview) {
                    Write-Recognition 'preview' $preview
                    $lastPreview = $preview
                }
            }
        }
        $now = [DateTime]::UtcNow
        if (!$stopping -and ($now -ge $deadline -or $now -ge $silenceUntil)) {
            $stopping = $true
            $rec.RecognizeAsyncStop()
        }
    }
    if (!$done) { throw 'Speech recognition did not finish.' }
    Write-Recognition 'final' ($phrases -join ' ')
} finally {
    foreach ($kind in $kinds) {
        Unregister-Event -SourceIdentifier $kind -ErrorAction SilentlyContinue
    }
    $rec.Dispose()
}
`;

async function recognizeWindows(
  signal?: AbortSignal,
  onPreview?: (text: string) => void
): Promise<{ ok: true; transcript: string } | { ok: false; error: string }> {
  const args = ['-NoProfile', '-NonInteractive', '-Command', windowsRecognitionScript];
  return runNativeRecognition('powershell.exe', args, signal, onPreview);
}

async function recognizeLinux(
  signal?: AbortSignal
): Promise<{ ok: true; transcript: string } | { ok: false; error: string }> {
  try {
    const { stdout } = await execFileAsync('dotnet', ['speech-recognition.dll'], {
      timeout: TIMEOUT_MS,
      signal,
    });
    const result = stdout.trim();
    if (!result) {
      return { ok: false, error: 'No speech detected' };
    }
    return { ok: true, transcript: result };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function startVoiceRecognition(
  signal?: AbortSignal,
  onPreview?: (text: string) => void,
  stopSignal?: AbortSignal
): Promise<{ ok: true; transcript: string } | { ok: false; error: string }> {
  const platform = process.platform;
  if (platform === 'darwin') return recognizeMacOS(signal, onPreview, stopSignal);
  if (platform === 'win32') return recognizeWindows(signal, onPreview);
  if (platform === 'linux') return recognizeLinux(signal);
  return { ok: false, error: `Unsupported platform: ${platform}` };
}

export function isVoiceRecognitionAvailable(): boolean {
  return (
    process.platform === 'win32' || (process.platform === 'darwin' && isMacOSSpeechAvailable())
  );
}
