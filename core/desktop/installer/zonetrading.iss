; ZoneTrading Server installer (Inno Setup 6).
; Built by desktop\build.ps1 -Installer, which passes:
;   /DAppVersion=<zonetrading_server.__version__>
;   /DSourceDir=<dist>\ZoneTradingServer   (PyInstaller one-folder output)
;   /DOutputDir=<dist>\installer
; Per-user install (no admin rights). User data in %APPDATA%\ZoneTrading is kept on
; uninstall unless the user explicitly ticks the removal box.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\dist\ZoneTradingServer"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist\installer"
#endif

#define AppName "ZoneTrading Server"
#define AppExe "ZoneTradingServer.exe"
#define RunValue "ZoneTradingServer"

[Setup]
AppId={{7B0E5D2A-7C1F-4E36-9E0B-5A1D2C9F4E21}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=ZoneTrading
DefaultDirName={localappdata}\Programs\ZoneTrading Server
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=ZoneTradingServer-Setup-{#AppVersion}
SetupIconFile=..\assets\zonetrading.ico
UninstallDisplayIcon={app}\{#AppExe}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ShowLanguageDialog=yes
; The app is closed by prepare-update.ps1 (keeps the Share tunnel), not Restart Manager.
CloseApplications=no
RestartApplications=no

[Languages]
; Setup asks for its language first; the app starts in the same language
; (InstallerLanguage below). Vietnamese.isl is layered over the English defaults.
Name: "vi"; MessagesFile: "compiler:Default.isl,Vietnamese.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
en.DesktopIcon=Create a &desktop shortcut
vi.DesktopIcon=Tạo lối tắt trên &màn hình
en.AutoStart=Start when I sign in to Windows
vi.AutoStart=Khởi động khi đăng nhập Windows
en.UpdatePrompt=ZoneTrading Server %1 is already installed. Update it to %2?%n%nData, accounts, settings and the Share link are kept; the running app closes and reopens by itself.
vi.UpdatePrompt=ZoneTrading Server %1 đã được cài. Cập nhật lên %2?%n%nDữ liệu, tài khoản, cài đặt và link Chia sẻ được giữ nguyên; app đang chạy sẽ tự đóng rồi mở lại.
en.InstallingWebView2=Installing Microsoft Edge WebView2 Runtime (needed for the app window)...
vi.InstallingWebView2=Đang cài Microsoft Edge WebView2 Runtime (cần cho cửa sổ ứng dụng)...
en.RemoveData=Also delete all ZoneTrading data in %APPDATA%\ZoneTrading (database, users, backups, settings)? This cannot be undone.
vi.RemoveData=Xóa luôn toàn bộ dữ liệu ZoneTrading trong %APPDATA%\ZoneTrading (cơ sở dữ liệu, người dùng, bản sao lưu, cài đặt)? Không thể hoàn tác.

[Tasks]
Name: "desktopicon"; Description: "{cm:DesktopIcon}"; Flags: unchecked
Name: "autostart"; Description: "{cm:AutoStart}"; Flags: unchecked

[Files]
Source: "prepare-update.ps1"; Flags: dontcopy
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; IconFilename: "{app}\{#AppExe}"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Registry]
; The language chosen in an interactive Setup run, with the run's stamp: the app (launcher
; panel and chart UI) switches to it once per run. Silent in-app updates leave both alone.
Root: HKCU; Subkey: "Software\ZoneTrading Server"; ValueType: string; ValueName: "InstallerLanguage"; ValueData: "{language}"; Flags: uninsdeletekeyifempty uninsdeletevalue; Check: not WizardSilent
Root: HKCU; Subkey: "Software\ZoneTrading Server"; ValueType: string; ValueName: "InstallerRun"; ValueData: "{code:RunStamp}"; Flags: uninsdeletekeyifempty uninsdeletevalue; Check: not WizardSilent
; Same HKCU Run value the in-app Settings toggle manages (app_settings.RUN_VALUE).
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "{#RunValue}"; ValueData: """{app}\{#AppExe}"""; Tasks: autostart; Flags: uninsdeletevalue

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent; Check: not IsUpdate

[Code]
var
  RemoveDataCheck: Boolean;
  UpdateMode: Boolean;
  ChartWasOpen: Boolean;

function InstalledVersion(): String;
var
  Key: String;
begin
  Key := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{7B0E5D2A-7C1F-4E36-9E0B-5A1D2C9F4E21}_is1';
  Result := '';
  if not RegQueryStringValue(HKCU, Key, 'DisplayVersion', Result) then
    RegQueryStringValue(HKLM, Key, 'DisplayVersion', Result);
end;

// Registered and present on disk: Windows Sandbox inherits the host's registration
// without the runtime files.
function WebView2Present(Root: Integer; Key, Fallback: String): Boolean;
var
  Version, Location: String;
begin
  Result := False;
  if not RegQueryStringValue(Root, Key, 'pv', Version) then
    Exit;
  if (Version = '') or (Version = '0.0.0.0') then
    Exit;
  if not RegQueryStringValue(Root, Key, 'location', Location) or (Location = '') then
    Location := Fallback;
  Result := FileExists(AddBackslash(Location) + Version + '\msedgewebview2.exe');
end;

function WebView2Installed(): Boolean;
var
  Client: String;
begin
  Client := '\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Result :=
    WebView2Present(HKCU, 'Software' + Client,
      ExpandConstant('{localappdata}\Microsoft\EdgeWebView\Application')) or
    WebView2Present(HKLM, 'Software\WOW6432Node' + Client,
      ExpandConstant('{commonpf32}\Microsoft\EdgeWebView\Application')) or
    WebView2Present(HKLM, 'Software' + Client,
      ExpandConstant('{commonpf64}\Microsoft\EdgeWebView\Application'));
end;

procedure EnsureWebView2();
var
  Bootstrapper: String;
  Code: Integer;
begin
  Bootstrapper := ExpandConstant('{app}\MicrosoftEdgeWebview2Setup.exe');
  if WebView2Installed() or not FileExists(Bootstrapper) then
    Exit;
  WizardForm.StatusLabel.Caption := CustomMessage('InstallingWebView2');
  // Per user when Setup is not elevated; needs internet. Without it the app uses the browser.
  Exec(Bootstrapper, '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Log(Format('WebView2 bootstrapper exit code %d; installed=%d', [Code, Ord(WebView2Installed())]));
end;

function RunStamp(Param: String): String;
begin
  Result := GetDateTimeString('yyyymmddhhnnss', #0, #0);
end;

function IsUpdate(): Boolean;
begin
  Result := UpdateMode;
end;

function InitializeSetup(): Boolean;
var
  Previous: String;
begin
  Result := True;
  Previous := InstalledVersion();
  UpdateMode := Previous <> '';
  // Silent runs come from the in-app Update button, which already asked.
  if UpdateMode and not WizardSilent() then
    Result := MsgBox(FmtMessage(CustomMessage('UpdatePrompt'), [Previous, '{#AppVersion}']),
      mbConfirmation, MB_YESNO) = IDYES;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  // An update goes straight to installing and finishes by reopening the app.
  Result := UpdateMode and (PageID <> wpPreparing) and (PageID <> wpInstalling);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  ExtractTemporaryFile('prepare-update.ps1');
  if Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -File "' +
      ExpandConstant('{tmp}\prepare-update.ps1') + '" -AppDir "' + ExpandConstant('{app}') + '"',
      '', SW_HIDE, ewWaitUntilTerminated, Code) then
    ChartWasOpen := Code = 10;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Args: String;
  Code: Integer;
begin
  if CurStep = ssPostInstall then
    EnsureWebView2();
  if (CurStep = ssPostInstall) and UpdateMode and not WizardSilent() then
  begin
    Args := '--restarted';
    if ChartWasOpen then
      Args := Args + ' --open-chart';
    ExecAsOriginalUser(ExpandConstant('{app}\{#AppExe}'), Args, '', SW_SHOWNORMAL, ewNoWait, Code);
  end;
end;

function InitializeUninstall(): Boolean;
begin
  RemoveDataCheck := False;
  if not UninstallSilent() then
    RemoveDataCheck :=
      MsgBox(CustomMessage('RemoveData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    // The Settings toggle may have written the Run value even without the task.
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', '{#RunValue}');
    if RemoveDataCheck then
    begin
      DataDir := ExpandConstant('{userappdata}\ZoneTrading');
      if DirExists(DataDir) then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
