; Inno Setup script (Inno Setup 6.3 or newer) -> KhidmatArchive-Setup-0.1.0.exe
; Build the app first:  flutter build windows --release
#define AppName "Khidmat Archive"
#define AppVersion "0.1.0"
#define AppExe "khidmat_archive.exe"

[Setup]
AppId={{8C1E2A6B-4F7D-4E3A-9B57-2D6C1A0F3E91}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Shabbir Maanak
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
OutputDir=..\dist
OutputBaseFilename=KhidmatArchive-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
UninstallDisplayIcon={app}\{#AppExe}

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"

[Files]
Source: "..\build\windows\x64\runner\Release\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "Open {#AppName}"; Flags: nowait postinstall skipifsilent
