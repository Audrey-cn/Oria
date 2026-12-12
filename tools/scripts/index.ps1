$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
& node (Join-Path $ScriptDir "index.mjs") @args
exit $LASTEXITCODE
