; Older clients passed their current executable directory as /D, even when
; launched from an extracted or copied package. Keep an update at the original
; registered location so existing shortcuts and the automatic launch stay valid.
!macro customInit
  ${if} ${isUpdated}
    ; Already-installed clients pass /S --updated --force-run on a user update.
    ; Show this package's progress page even on their first upgrade.
    ${if} ${isForceRun}
      SetSilent normal
    ${endif}
    ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ${if} $R0 != ""
      StrCpy $INSTDIR $R0
    ${endif}
  ${endif}
!macroend

!macro customInstallmode
  !ifndef BUILD_UNINSTALLER
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
    ; initMultiUser has already selected the registered scope. Let the
    ; installer's normal machine-wide path handle elevation when required.
    ${if} $installMode == "all"
      StrCpy $isForceMachineInstall "1"
    ${else}
      StrCpy $isForceCurrentInstall "1"
    ${endif}
  ${endif}
  !endif
!macroend

!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW showUpdateProgress
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function showUpdateProgress
      ${if} ${isUpdated}
      ${andIf} ${isForceRun}
        SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:AutoVinted 更新"
        CreateFont $0 "Microsoft YaHei UI" 10 700
        SendMessage $mui.Header.Text ${WM_SETFONT} $0 1
        CreateFont $0 "Microsoft YaHei UI" 10 400
        SendMessage $mui.Header.SubText ${WM_SETFONT} $0 1
        SendMessage $mui.InstFilesPage.Text ${WM_SETFONT} $0 1
        !insertmacro MUI_HEADER_TEXT "正在安装 AutoVinted v${VERSION}" "正在替换应用文件，安装完成后会自动打开新版。"
        ; Extraction and replacement have no reliable combined percentage.
        ${NSD_AddStyle} $mui.InstFilesPage.ProgressBar 0x08 ; PBS_MARQUEE
        SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETMARQUEE} 1 45
      ${endif}
    FunctionEnd
  !endif
!macroend

!macro customInstall
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
    !insertmacro MUI_HEADER_TEXT "正在完成安装" "应用文件已就绪，正在整理 AutoVinted 快捷方式。"
  ${endif}
  ; Repair existing links as well as links retained by --keep-shortcuts.
  ; A shortcut the user deliberately removed remains removed.
  ${if} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endif}
  ${if} ${FileExists} "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${endif}

  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
    !insertmacro MUI_HEADER_TEXT "正在打开 AutoVinted v${VERSION}" "安装已完成，应用窗口打开后此窗口将自动关闭。"
    ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "--updated"
    ; Keep the progress page on screen while Electron starts. A slow or
    ; unsuccessful launch must leave the user with an actionable result.
    StrCpy $1 0
    ${Do}
      FindWindow $2 "Chrome_WidgetWin_1" "AutoVinted"
      System::Call 'user32::IsWindowVisible(p r2) i.r3'
      ${If} $3 != 0
        ${ExitDo}
      ${EndIf}
      IntOp $1 $1 + 1
      ${If} $1 >= 120
        MessageBox MB_OK|MB_ICONINFORMATION "AutoVinted v${VERSION} 已安装。若应用尚未打开，可手动运行：$\r$\n$appExe"
        ${ExitDo}
      ${EndIf}
      Sleep 250
    ${Loop}
    !insertmacro quitSuccess
  ${endif}
!macroend
