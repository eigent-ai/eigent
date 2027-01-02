; Throwaway check for PR #2336: compiles build/installer.nsh the way
; electron-builder does (-INPUTCHARSET UTF8) and writes every status text the
; installer can show, per installer language, to a UTF-16 file.
Unicode true
!include LogicLib.nsh
!include WinMessages.nsh
!define VERSION "1.0.16"
Name "nsis-strings"
OutFile "strings.exe"
RequestExecutionLevel user
SilentInstall silent
!include "..\..\build\installer.nsh"

!macro dumpOne ID
  StrCpy $LANGUAGE ${ID}
  StrCpy $1 "1.0.15"
  !insertmacro eigentRemovingText $0
  FileWriteUTF16LE $9 "${ID}|removing|$0$\r$\n"
  !insertmacro eigentUnpackingAfterRemovalText $0
  FileWriteUTF16LE $9 "${ID}|unpacking-after-removal|$0$\r$\n"
  !insertmacro eigentUnpackingText $0
  FileWriteUTF16LE $9 "${ID}|unpacking|$0$\r$\n"
  !insertmacro eigentFinishingText $0
  FileWriteUTF16LE $9 "${ID}|finishing|$0$\r$\n"
!macroend

Section
  FileOpen $9 "$EXEDIR\strings-out.txt" w
  FileWriteWord $9 0xFEFF
  !insertmacro dumpOne 1033
  !insertmacro dumpOne 1025
  !insertmacro dumpOne 1031
  !insertmacro dumpOne 3082
  !insertmacro dumpOne 1036
  !insertmacro dumpOne 1040
  !insertmacro dumpOne 1041
  !insertmacro dumpOne 1042
  !insertmacro dumpOne 1049
  !insertmacro dumpOne 2052
  !insertmacro dumpOne 1028
  FileClose $9
SectionEnd
