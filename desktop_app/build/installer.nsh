; Older clients passed their current executable directory as /D, even when
; launched from an extracted or copied package. Keep an update at the original
; registered location so existing shortcuts and the automatic launch stay valid.
!macro customInit
  ${if} ${isUpdated}
    ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ${if} $R0 != ""
      StrCpy $INSTDIR $R0
    ${endif}
  ${endif}
!macroend

!macro customInstall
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
!macroend
