; Runs inside the Astryx installer and uninstaller (see bundle.windows.nsis.installerHooks).
;
; Before installing or uninstalling, Tauri's installer asks Windows' Restart Manager which programs
; have astryx.exe open, and gives up ("Insufficient permissions to close Astryx") if any of them
; can't be closed. Antivirus and Windows services (McAfee, InventorySvc) hold the file like that,
; even after Astryx has quit, and no installer may close them. Astryx also stays in the tray when
; its window is closed. Closing Astryx is the installer's job, so here it:
;   1. closes Astryx and its engine, and waits until they've exited;
;   2. renames astryx.exe to astryx.exe.old (Windows allows renaming a file others have open), so
;      nothing holds the path the check looks at. The .old file is deleted now if possible,
;      otherwise after the install or the next time Astryx starts.
; It does this as the installer opens (AstryxPrepare, before any page or older uninstaller runs)
; and again right before files are copied or removed. Downloads resume when Astryx opens again.
; Approach taken from Arbor iCloud's installer.
;
; This file is included before the installer's own defines (PRODUCTNAME, UNINSTKEY), so it
; spells out what it needs.

; Tests define their own values first, so they never touch a real Astryx.
!ifndef ASTRYX_UNINSTKEY
  !define ASTRYX_UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Astryx"
!endif
!ifndef ASTRYX_APP_IMAGE
  !define ASTRYX_APP_IMAGE "astryx.exe"
!endif
!ifndef ASTRYX_ENGINE_IMAGE
  !define ASTRYX_ENGINE_IMAGE "astryx-engine.exe"
!endif

; Closes every process with this image name and waits (up to about 10 seconds) until none is left.
!macro AstryxCloseProcess image
  !define AstryxID ${__LINE__}
  nsExec::Exec 'taskkill /F /T /IM ${image}'
  Pop $0
  StrCpy $1 0
  astryx_wait_${AstryxID}:
    ; `find` exits 0 while the image is still listed.
    nsExec::ExecToStack 'cmd /c tasklist /NH /FI "IMAGENAME eq ${image}" | find /I "${image}"'
    Pop $0
    Pop $2
    StrCmp $0 "0" 0 astryx_gone_${AstryxID}
    IntOp $1 $1 + 1
    IntCmp $1 40 astryx_gone_${AstryxID} 0 astryx_gone_${AstryxID}
    Sleep 250
    ; Try again in case the first attempt raced with the app starting up.
    nsExec::Exec 'taskkill /F /T /IM ${image}'
    Pop $0
    Goto astryx_wait_${AstryxID}
  astryx_gone_${AstryxID}:
  !undef AstryxID
!macroend

!macro AstryxCloseRunningApp
  !insertmacro AstryxCloseProcess "${ASTRYX_APP_IMAGE}"
  !insertmacro AstryxCloseProcess "${ASTRYX_ENGINE_IMAGE}"
  ; Let Windows release the files of the processes that just ended.
  Sleep 500
!macroend

; Moves <dir>\astryx.exe aside, retrying for up to 30 seconds. Uses $9.
!macro AstryxMoveAside dir
  !define AstryxMoveID ${__LINE__}
  IfFileExists "${dir}\${ASTRYX_APP_IMAGE}" 0 astryx_moved_${AstryxMoveID}
  Delete "${dir}\${ASTRYX_APP_IMAGE}.old"
  StrCpy $9 0
  astryx_rename_${AstryxMoveID}:
    ClearErrors
    Rename "${dir}\${ASTRYX_APP_IMAGE}" "${dir}\${ASTRYX_APP_IMAGE}.old"
    IfErrors 0 astryx_renamed_${AstryxMoveID}
    IntOp $9 $9 + 1
    IntCmp $9 30 astryx_renamed_${AstryxMoveID} 0 astryx_renamed_${AstryxMoveID}
    Sleep 1000
    Goto astryx_rename_${AstryxMoveID}
  astryx_renamed_${AstryxMoveID}:
  ; Best effort now; if something still holds it, it goes after the install or at next start.
  Delete "${dir}\${ASTRYX_APP_IMAGE}.old"
  astryx_moved_${AstryxMoveID}:
  !undef AstryxMoveID
!macroend

; An invisible first page: declared here, ahead of the installer's own pages, so it runs before
; the "already installed" page that may start the previous version's uninstaller.
Var AstryxOldDir
Page custom AstryxPrepare

Function AstryxPrepare
  !insertmacro AstryxCloseRunningApp

  ; Versions before 1.1.1 shipped an uninstaller that gives up when Astryx looks busy. Replace it
  ; with this version's uninstaller, so "Uninstall before installing" works too. The uninstaller
  ; removes program files only; the library index, session, logs and settings stay.
  ReadRegStr $AstryxOldDir HKCU "${ASTRYX_UNINSTKEY}" "UninstallString"
  StrCmp $AstryxOldDir "" astryx_prepared
  StrCpy $AstryxOldDir $AstryxOldDir -1 1   ; strip the surrounding quotes
  IfFileExists $AstryxOldDir 0 astryx_prepared
  ClearErrors
  WriteUninstaller $AstryxOldDir
  ${GetParent} $AstryxOldDir $AstryxOldDir
  !insertmacro AstryxMoveAside "$AstryxOldDir"
  astryx_prepared:
  Abort   ; nothing to show: go straight on to the next page
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  !insertmacro AstryxCloseRunningApp
  !insertmacro AstryxMoveAside "$INSTDIR"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\${ASTRYX_APP_IMAGE}.old"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro AstryxCloseRunningApp
  !insertmacro AstryxMoveAside "$INSTDIR"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\${ASTRYX_APP_IMAGE}.old"
!macroend
