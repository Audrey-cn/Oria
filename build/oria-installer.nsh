!macro oriaStopInstalledGateway
  ${If} ${FileExists} "$INSTDIR\resources\windows-stop-installed-gateway.py"
  ${AndIf} ${FileExists} "$INSTDIR\resources\oria-engine\python\oria-engine.exe"
    nsExec::ExecToStack /TIMEOUT=60000 '"$INSTDIR\resources\oria-engine\python\oria-engine.exe" -I -B "$INSTDIR\resources\windows-stop-installed-gateway.py"'
    Pop $R0
    Pop $R1
    ${If} $R0 != "0"
      DetailPrint "Oria Core Engine did not finish shutting down."
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${ElseIf} ${FileExists} "$INSTDIR\resources\windows-stop-installed-gateway.py"
  ${AndIf} ${FileExists} "$INSTDIR\resources\oria-engine\python\python.exe"
    nsExec::ExecToStack /TIMEOUT=60000 '"$INSTDIR\resources\oria-engine\python\python.exe" -I -B "$INSTDIR\resources\windows-stop-installed-gateway.py"'
    Pop $R0
    Pop $R1
    ${If} $R0 != "0"
      DetailPrint "Oria Core Engine did not finish shutting down."
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!ifdef BUILD_UNINSTALLER
  !include "getProcessInfo.nsh"
  Var pid
  Var IsPowerShellAvailable

  !macro customCheckAppRunning
    # Close the UI by image name before draining its detached owner in
    # customUnInstall. The PowerShell path would stop every image under INSTDIR.
    StrCpy $IsPowerShellAvailable 1
    !insertmacro _CHECK_APP_RUNNING
  !macroend
!endif

!macro customUnInstall
  !insertmacro oriaStopInstalledGateway
!macroend
