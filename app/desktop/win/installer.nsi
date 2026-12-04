; Shamil for Windows — per-user installer (no administrator rights needed)
Unicode true
!include "MUI2.nsh"

Name "Shamil"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Shamil"
InstallDirRegKey HKCU "Software\Shamil" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "Shamil ${VERSION} — Developed by: Shabbir Maanak"

!define MUI_ICON "${SRC}\Shamil.ico"
!define MUI_UNICON "${SRC}\Shamil.ico"
!define MUI_WELCOMEPAGE_TITLE "Install Shamil"
!define MUI_WELCOMEPAGE_TEXT "Shamil sorts messy folders into clear groups, finds duplicates and reads text in images (English, Arabic, Lisan ud-Dawat).$\r$\n$\r$\nEverything runs on this computer. Nothing is uploaded.$\r$\n$\r$\nNo administrator rights are needed."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchShamil
!define MUI_FINISHPAGE_RUN_TEXT "Open Shamil now"

Function LaunchShamil
  Exec '"$SYSDIR\wscript.exe" "$INSTDIR\Shamil.vbs"'
FunctionEnd

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Shamil"
VIAddVersionKey "FileDescription" "Shamil installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Developed by: Shabbir Maanak"
VIAddVersionKey "CompanyName" "Shabbir Maanak"

!macro StopRunning
  ; stop an Shamil that is running from this folder (only its own node.exe)
  nsExec::Exec `powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '$INSTDIR\*' } | Stop-Process -Force"`
!macroend

Section "Shamil"
  !insertmacro StopRunning
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\node"
  File /r "${SRC}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Shamil.exe"
  WriteRegStr HKCU "Software\Shamil" "InstallDir" "$INSTDIR"

  CreateDirectory "$SMPROGRAMS\Shamil"
  CreateShortcut "$SMPROGRAMS\Shamil\Shamil.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\Shamil.vbs"' "$INSTDIR\Shamil.ico" 0
  CreateShortcut "$SMPROGRAMS\Shamil\Uninstall Shamil.lnk" "$INSTDIR\Uninstall Shamil.exe"
  CreateShortcut "$DESKTOP\Shamil.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\Shamil.vbs"' "$INSTDIR\Shamil.ico" 0

  !define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\Shamil"
  WriteRegStr HKCU "${UNINST}" "DisplayName" "Shamil"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "Publisher" "Shabbir Maanak"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\Shamil.ico"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall Shamil.exe"'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro StopRunning
  Delete "$DESKTOP\Shamil.lnk"
  RMDir /r "$SMPROGRAMS\Shamil"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Shamil"
  DeleteRegKey HKCU "Software\Shamil"
  ; your settings, OCR corrections and logs stay in %USERPROFILE%\.shamil
SectionEnd
