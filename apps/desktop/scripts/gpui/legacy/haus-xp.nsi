; Haus — A thoughtful home.
; Copyright © 2026 Andrii Vynohradov. All rights reserved.
; Licensed under the GNU General Public License v3.0 or later; see LICENSE.
; SPDX-License-Identifier: GPL-3.0-or-later.
;
; NSIS installer script for Haus Desktop Legacy Windows (Windows XP SP3+ / 2003 / Vista / Win7)

!ifndef HAUS_VERSION
  !define HAUS_VERSION "0.1.14"
!endif
!ifndef HAUS_ARCH
  !define HAUS_ARCH "x86"
!endif
!ifndef HAUS_EXE
  !define HAUS_EXE "haus-desktop-xp.exe"
!endif
!ifndef HAUS_TARGET_LABEL
  !define HAUS_TARGET_LABEL "Legacy Windows"
!endif
!ifndef STAGE_DIR
  !define STAGE_DIR "."
!endif
!ifndef OUT_FILE
  !define OUT_FILE "Haus-Setup-${HAUS_VERSION}-win-${HAUS_ARCH}-legacy.exe"
!endif

Name "Haus Desktop (${HAUS_ARCH} ${HAUS_TARGET_LABEL})"
OutFile "${OUT_FILE}"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!if "${HAUS_ARCH}" == "x64"
  InstallDir "$PROGRAMFILES64\Haus"
!else
  InstallDir "$PROGRAMFILES\Haus"
!endif

InstallDirRegKey HKLM "Software\Haus\DesktopLegacy" "InstallPath"

Section "Haus Desktop" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${STAGE_DIR}\*"

  CreateDirectory "$SMPROGRAMS\Haus"
  CreateShortCut "$SMPROGRAMS\Haus\Haus.lnk" "$INSTDIR\${HAUS_EXE}" "" "$INSTDIR\${HAUS_EXE}" 0
  CreateShortCut "$SMPROGRAMS\Haus\Haus (Preview Mode).lnk" "$INSTDIR\${HAUS_EXE}" "--demo" "$INSTDIR\${HAUS_EXE}" 0
  CreateShortCut "$SMPROGRAMS\Haus\Uninstall Haus.lnk" "$INSTDIR\uninstall.exe"

  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "Software\Haus\DesktopLegacy" "InstallPath" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy" "DisplayName" "Haus Desktop (Legacy Windows)"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy" "DisplayVersion" "${HAUS_VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy" "Publisher" "Haus contributors"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\Haus\Haus.lnk"
  Delete "$SMPROGRAMS\Haus\Haus (Preview Mode).lnk"
  Delete "$SMPROGRAMS\Haus\Uninstall Haus.lnk"
  RMDir "$SMPROGRAMS\Haus"

  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\HausDesktopLegacy"
  DeleteRegKey HKLM "Software\Haus\DesktopLegacy"
SectionEnd
