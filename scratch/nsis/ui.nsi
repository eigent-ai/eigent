; Throwaway check for PR #2336: a small installer with the same progress page
; hooks as Eigent's (the real macros from build/installer.nsh), started in one
; installer language, so the status text can be read back and photographed.
; Build with -DLANGID=<id> -DUNINSTALL_APP_KEY=<key of the installed Eigent>.
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include WinMessages.nsh
!define VERSION "1.0.16"
!define UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
Name "Eigent"
OutFile "ui-${LANGID}.exe"
RequestExecutionLevel user
AutoCloseWindow true
InstallDir "$TEMP\eigent-nsis-ui-check"
!include "..\..\build\installer.nsh"

!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "TradChinese"
!insertmacro MUI_LANGUAGE "Japanese"
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "Arabic"
!insertmacro MUI_LANGUAGE "Russian"
LangString uninstallFailed ${LANG_ENGLISH} "Uninstall failed"

Function .onInit
  SetShellVarContext current
  StrCpy $LANGUAGE ${LANGID}
FunctionEnd

Section
  ; The old version's removal, as a pause.
  Sleep 6000
  ClearErrors
  StrCpy $R0 0
  !insertmacro customUnInstallCheck
  ; Unpacking and copying, as a pause.
  Sleep 6000
  !insertmacro customFiles_x64
  Sleep 4000
SectionEnd
