!macro customInstallMode
  ; 跳过“选择安装类型”页面，直接进入下一步
  Abort
!macroend

; ---------------------------------------------------------------------------
; Install progress
;
; electron-builder's installer shows a bare progress bar with no text
; (SetDetailsPrint none), and the bar stops for minutes at a time: while the
; old version's uninstaller runs, and while about 40,000 files are copied from
; the unpacked package into the install folder. An update goes through the
; same steps. These hooks say which step is running and keep the bar moving
; through them. They only change the installer's window; what is installed,
; and how, stays as electron-builder does it.
;
; Hooks used, in the order they run:
;   customPageAfterChangeDir  gives the progress page a show function, which
;                             starts the moving bar and names the first step
;   customUnInstallCheck      runs after the old version is removed: checks the
;                             uninstaller's result as electron-builder does,
;                             then names the unpack step
;   customFiles_x64           runs after the files are in place: stops the
;                             moving bar
; ---------------------------------------------------------------------------

; Status text above the progress bar on the progress page. TEXT may be a
; register, but not $R9, which this macro uses for the window.
!macro eigentSetStatusText TEXT
  ${IfNot} ${Silent}
    Push $R9
    FindWindow $R9 "#32770" "" $HWNDPARENT
    GetDlgItem $R9 $R9 1006
    SendMessage $R9 ${WM_SETTEXT} 0 "STR:${TEXT}"
    Pop $R9
  ${EndIf}
!macroend

; Turns the progress bar's marquee (an endless moving band) on (1) or off (0).
; A marquee bar ignores the positions NSIS and the unpacker set, so it keeps
; moving while nothing reports progress.
!macro eigentSetMarquee ON
  ${IfNot} ${Silent}
    Push $0
    Push $1
    FindWindow $0 "#32770" "" $HWNDPARENT
    GetDlgItem $0 $0 1004
    System::Call "user32::GetWindowLongW(p r0, i -16) i .r1"
    !if "${ON}" == "1"
      IntOp $1 $1 | 0x8
    !else
      IntOp $1 $1 & 0xFFFFFFF7
    !endif
    System::Call "user32::SetWindowLongW(p r0, i -16, i r1)"
    ; PBM_SETMARQUEE
    SendMessage $0 0x40A ${ON} 30
    !if "${ON}" == "0"
      ; PBM_SETPOS, to the end of NSIS's 0-30000 range
      SendMessage $0 0x402 30000 0
    !endif
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; Picks the text for the installer's language. The installer has no
; LangStrings of its own for these: in a multi-language installer each one
; would have to be set for every bundled language.
!macro eigentPickText OUT EN AR DE ES FR IT JA KO RU ZHCN ZHTW
  ${Select} $LANGUAGE
    ${Case} 1025
      StrCpy ${OUT} "${AR}"
    ${Case} 1031
      StrCpy ${OUT} "${DE}"
    ${Case} 3082
      StrCpy ${OUT} "${ES}"
    ${Case} 1036
      StrCpy ${OUT} "${FR}"
    ${Case} 1040
      StrCpy ${OUT} "${IT}"
    ${Case} 1041
      StrCpy ${OUT} "${JA}"
    ${Case} 1042
      StrCpy ${OUT} "${KO}"
    ${Case} 1049
      StrCpy ${OUT} "${RU}"
    ${Case} 2052
      StrCpy ${OUT} "${ZHCN}"
    ${Case} 1028
      StrCpy ${OUT} "${ZHTW}"
    ${CaseElse}
      StrCpy ${OUT} "${EN}"
  ${EndSelect}
!macroend

; $1 = the installed version, or empty.
!macro eigentRemovingText OUT
  !insertmacro eigentPickText ${OUT} \
    "Step 1 of 2: Removing Eigent $1. This can take a few minutes." \
    "الخطوة 1 من 2: جارٍ إزالة Eigent $1. قد يستغرق ذلك بضع دقائق." \
    "Schritt 1 von 2: Eigent $1 wird entfernt. Das kann einige Minuten dauern." \
    "Paso 1 de 2: eliminando Eigent $1. Puede tardar unos minutos." \
    "Étape 1 sur 2 : suppression d'Eigent $1. Cela peut prendre quelques minutes." \
    "Passaggio 1 di 2: rimozione di Eigent $1. Può richiedere alcuni minuti." \
    "ステップ 1/2: Eigent $1 を削除しています。数分かかることがあります。" \
    "1/2단계: Eigent $1을(를) 제거하는 중입니다. 몇 분 걸릴 수 있습니다." \
    "Шаг 1 из 2: удаление Eigent $1. Это может занять несколько минут." \
    "第 1 步，共 2 步：正在移除 Eigent $1。这可能需要几分钟。" \
    "第 1 步，共 2 步：正在移除 Eigent $1。這可能需要幾分鐘。"
!macroend

!macro eigentUnpackingAfterRemovalText OUT
  !insertmacro eigentPickText ${OUT} \
    "Step 2 of 2: Unpacking Eigent ${VERSION} and copying its files. This can take a few minutes." \
    "الخطوة 2 من 2: جارٍ فك حزمة Eigent ${VERSION} ونسخ ملفاته. قد يستغرق ذلك بضع دقائق." \
    "Schritt 2 von 2: Eigent ${VERSION} wird entpackt und seine Dateien werden kopiert. Das kann einige Minuten dauern." \
    "Paso 2 de 2: descomprimiendo Eigent ${VERSION} y copiando sus archivos. Puede tardar unos minutos." \
    "Étape 2 sur 2 : décompression d'Eigent ${VERSION} et copie de ses fichiers. Cela peut prendre quelques minutes." \
    "Passaggio 2 di 2: estrazione di Eigent ${VERSION} e copia dei suoi file. Può richiedere alcuni minuti." \
    "ステップ 2/2: Eigent ${VERSION} を展開し、ファイルをコピーしています。数分かかることがあります。" \
    "2/2단계: Eigent ${VERSION}의 압축을 풀고 파일을 복사하는 중입니다. 몇 분 걸릴 수 있습니다." \
    "Шаг 2 из 2: распаковка Eigent ${VERSION} и копирование файлов. Это может занять несколько минут." \
    "第 2 步，共 2 步：正在解压 Eigent ${VERSION} 并复制文件。这可能需要几分钟。" \
    "第 2 步，共 2 步：正在解壓縮 Eigent ${VERSION} 並複製檔案。這可能需要幾分鐘。"
!macroend

!macro eigentUnpackingText OUT
  !insertmacro eigentPickText ${OUT} \
    "Unpacking Eigent ${VERSION} and copying its files. This can take a few minutes." \
    "جارٍ فك حزمة Eigent ${VERSION} ونسخ ملفاته. قد يستغرق ذلك بضع دقائق." \
    "Eigent ${VERSION} wird entpackt und seine Dateien werden kopiert. Das kann einige Minuten dauern." \
    "Descomprimiendo Eigent ${VERSION} y copiando sus archivos. Puede tardar unos minutos." \
    "Décompression d'Eigent ${VERSION} et copie de ses fichiers. Cela peut prendre quelques minutes." \
    "Estrazione di Eigent ${VERSION} e copia dei suoi file. Può richiedere alcuni minuti." \
    "Eigent ${VERSION} を展開し、ファイルをコピーしています。数分かかることがあります。" \
    "Eigent ${VERSION}의 압축을 풀고 파일을 복사하는 중입니다. 몇 분 걸릴 수 있습니다." \
    "Распаковка Eigent ${VERSION} и копирование файлов. Это может занять несколько минут." \
    "正在解压 Eigent ${VERSION} 并复制文件。这可能需要几分钟。" \
    "正在解壓縮 Eigent ${VERSION} 並複製檔案。這可能需要幾分鐘。"
!macroend

!macro eigentFinishingText OUT
  !insertmacro eigentPickText ${OUT} \
    "Adding shortcuts and finishing." \
    "جارٍ إضافة الاختصارات والإنهاء." \
    "Verknüpfungen werden angelegt und die Installation wird abgeschlossen." \
    "Añadiendo accesos directos y terminando." \
    "Ajout des raccourcis et finalisation." \
    "Aggiunta dei collegamenti e completamento." \
    "ショートカットを追加して完了しています。" \
    "바로 가기를 추가하고 마무리하는 중입니다." \
    "Создание ярлыков и завершение установки." \
    "正在添加快捷方式并完成安装。" \
    "正在新增捷徑並完成安裝。"
!macroend

!macro customPageAfterChangeDir
  ; The progress page is the next page; MUI_PAGE_INSTFILES takes this define.
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW eigentInstFilesShow

  Function eigentInstFilesShow
    ; 1 when an installed version will be removed first (an update, or an
    ; install over an older version).
    Var /GLOBAL eigentRemovesOldVersion
    Push $0
    Push $1
    ; The same keys electron-builder's uninstallOldVersion reads.
    ReadRegStr $0 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ReadRegStr $1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${If} $0 == ""
        ReadRegStr $0 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
        ReadRegStr $1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" DisplayVersion
      ${EndIf}
    !endif
    ${If} $0 == ""
      StrCpy $eigentRemovesOldVersion "0"
      !insertmacro eigentUnpackingText $0
    ${Else}
      StrCpy $eigentRemovesOldVersion "1"
      !insertmacro eigentRemovingText $0
    ${EndIf}
    !insertmacro eigentSetStatusText $0
    !insertmacro eigentSetMarquee 1
    Pop $1
    Pop $0
  FunctionEnd
!macroend

; Replaces electron-builder's check of the old uninstaller's result
; (handleUninstallResult for SHELL_CONTEXT), so it must do the same.
!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${ElseIf} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${EndIf}

  ${If} $eigentRemovesOldVersion == "1"
    Push $0
    !insertmacro eigentUnpackingAfterRemovalText $0
    !insertmacro eigentSetStatusText $0
    Pop $0
  ${EndIf}
!macroend

!macro customFiles_x64
  Push $0
  !insertmacro eigentFinishingText $0
  !insertmacro eigentSetStatusText $0
  Pop $0
  !insertmacro eigentSetMarquee 0
!macroend
