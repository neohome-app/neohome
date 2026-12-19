; NeoHome — installateur Windows (Inno Setup 6). Fabriqué par build.ps1 :
;   ISCC /DAppVersion=1.2.3 /DStage=...\stage neohome.iss
; Toujours installé : le serveur NeoHome et son appli web (toutes les fonctions), lancés comme services
; Windows (redémarrent tout seuls). Au choix : l'appli pour box Android TV, l'appli iPhone.
; Les données (C:\ProgramData\NeoHome) sont gardées à la mise à jour comme à la désinstallation.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef Stage
  #define Stage "stage"
#endif

[Setup]
AppId={{8CE76925-9295-4DC3-9CEF-690FF872BDDE}
AppName=NeoHome
AppVersion={#AppVersion}
AppVerName=NeoHome {#AppVersion}
AppPublisher=Neovation
AppPublisherURL=https://neohome.fr
DefaultDirName={autopf}\NeoHome
DefaultGroupName=NeoHome
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputBaseFilename=NeoHome-Setup
; Langue de Windows (français, anglais ou allemand), sans question
ShowLanguageDialog=auto
LanguageDetectionMethod=uilanguage
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
UninstallDisplayName=NeoHome
SetupLogging=yes

[Languages]
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "de"; MessagesFile: "compiler:Languages\German.isl"

[Messages]
fr.WelcomeLabel2=NeoHome va être installé sur cet ordinateur : la domotique de la maison (chauffage, lumières, prises, alertes ; Z-Wave, Zigbee, Matter et Wi-Fi) et son appli web, à ouvrir depuis n'importe quel ordinateur, tablette ou téléphone de la maison.%n%nL'ordinateur doit rester allumé : NeoHome tourne en arrière-plan, même sans session ouverte.
en.WelcomeLabel2=NeoHome will be installed on this computer: the home automation of the house (heating, lights, plugs, alerts; Z-Wave, Zigbee, Matter and Wi-Fi) and its web app, to open from any computer, tablet or phone at home.%n%nThe computer must stay on: NeoHome runs in the background, even with no one signed in.
de.WelcomeLabel2=NeoHome wird auf diesem Computer installiert: die Haussteuerung (Heizung, Licht, Steckdosen, Meldungen; Z-Wave, Zigbee, Matter und WLAN) und ihre Web-App, zu öffnen von jedem Computer, Tablet oder Handy im Haus.%n%nDer Computer muss eingeschaltet bleiben: NeoHome läuft im Hintergrund, auch ohne angemeldete Sitzung.

[CustomMessages]
fr.TypeFull=Appli web, box Android TV et iPhone
en.TypeFull=Web app, Android TV box and iPhone
de.TypeFull=Web-App, Android-TV-Box und iPhone
fr.TypeWeb=Appli web seulement
en.TypeWeb=Web app only
de.TypeWeb=Nur Web-App
fr.TypeCustom=Au choix
en.TypeCustom=Custom
de.TypeCustom=Benutzerdefiniert
fr.CompCore=NeoHome : serveur et appli web (toutes les fonctions)
en.CompCore=NeoHome: server and web app (all features)
de.CompCore=NeoHome: Server und Web-App (alle Funktionen)
fr.CompTv=Appli pour box Android TV (installée sur la box par le réseau)
en.CompTv=Android TV box app (installed on the box over the network)
de.CompTv=App für Android-TV-Box (über das Netzwerk auf der Box installiert)
fr.CompIphone=Appli iPhone (alertes et pilotage sur le téléphone)
en.CompIphone=iPhone app (alerts and control on the phone)
de.CompIphone=iPhone-App (Meldungen und Steuerung auf dem Handy)
fr.IconTv=Installer l'appli sur une box Android TV
en.IconTv=Install the app on an Android TV box
de.IconTv=App auf einer Android-TV-Box installieren
fr.IconLogs=Journaux de NeoHome
en.IconLogs=NeoHome logs
de.IconLogs=NeoHome-Protokolle
fr.TaskDesktop=Raccourci NeoHome sur le bureau
en.TaskDesktop=NeoHome shortcut on the desktop
de.TaskDesktop=NeoHome-Verknüpfung auf dem Desktop
fr.TaskMatter=Contrôleur Matter (appareils Matter en Wi-Fi, ou en Thread avec un routeur Thread)
en.TaskMatter=Matter controller (Matter devices on Wi-Fi, or on Thread with a Thread border router)
de.TaskMatter=Matter-Controller (Matter-Geräte im WLAN, oder über Thread mit einem Thread-Border-Router)
fr.RunSetup=Démarrage de NeoHome (une à deux minutes)…
en.RunSetup=Starting NeoHome (one to two minutes)…
de.RunSetup=NeoHome wird gestartet (ein bis zwei Minuten)…
fr.RunTv=Installation de l'appli sur la box Android TV…
en.RunTv=Installing the app on the Android TV box…
de.RunTv=App wird auf der Android-TV-Box installiert…
fr.RunOpen=Ouvrir NeoHome
en.RunOpen=Open NeoHome
de.RunOpen=NeoHome öffnen
fr.ZwTitle=Clé Z-Wave
en.ZwTitle=Z-Wave stick
de.ZwTitle=Z-Wave-Stick
fr.ZwQuestion=Où est branchée la clé USB Z-Wave ?
en.ZwQuestion=Where is the Z-Wave USB stick plugged in?
de.ZwQuestion=Wo steckt der Z-Wave-USB-Stick?
fr.ZwText=NeoHome pilote les radiateurs, les prises et les capteurs par une clé USB Z-Wave. Choisis-la dans la liste (elle est déjà cochée si NeoHome l'a reconnue). Pas encore de clé ? Branche-la plus tard et relance cet installateur : tout le reste est gardé.
en.ZwText=NeoHome drives radiators, plugs and sensors through a Z-Wave USB stick. Pick it in the list (it is already ticked if NeoHome recognised it). No stick yet? Plug it in later and run this installer again: everything else is kept.
de.ZwText=NeoHome steuert Heizkörper, Steckdosen und Sensoren über einen Z-Wave-USB-Stick. Wähle ihn in der Liste (er ist schon angekreuzt, wenn NeoHome ihn erkannt hat). Noch kein Stick? Stecke ihn später an und starte dieses Installationsprogramm erneut: alles andere bleibt erhalten.
fr.ZwNone=Pas de clé Z-Wave pour l'instant
en.ZwNone=No Z-Wave stick for now
de.ZwNone=Vorerst kein Z-Wave-Stick
fr.ZbTitle=Clé Zigbee
en.ZbTitle=Zigbee stick
de.ZbTitle=Zigbee-Stick
fr.ZbQuestion=Où est branchée la clé USB Zigbee ?
en.ZbQuestion=Where is the Zigbee USB stick plugged in?
de.ZbQuestion=Wo steckt der Zigbee-USB-Stick?
fr.ZbText=NeoHome pilote aussi les ampoules, prises, sondes et interrupteurs Zigbee (IKEA, Aqara, Philips Hue, Sonoff…) par une clé USB Zigbee. Choisis-la dans la liste (elle est déjà cochée si NeoHome l'a reconnue). Pas de clé Zigbee ? Laisse « Pas de clé Zigbee » : tu pourras relancer cet installateur plus tard.
en.ZbText=NeoHome also drives Zigbee bulbs, plugs, sensors and switches (IKEA, Aqara, Philips Hue, Sonoff…) through a Zigbee USB stick. Pick it in the list (it is already ticked if NeoHome recognised it). No Zigbee stick? Leave "No Zigbee stick": you can run this installer again later.
de.ZbText=NeoHome steuert auch Zigbee-Lampen, -Steckdosen, -Fühler und -Schalter (IKEA, Aqara, Philips Hue, Sonoff…) über einen Zigbee-USB-Stick. Wähle ihn in der Liste (er ist schon angekreuzt, wenn NeoHome ihn erkannt hat). Kein Zigbee-Stick? Lass „Kein Zigbee-Stick“ stehen: Du kannst dieses Installationsprogramm später erneut starten.
fr.ZbNone=Pas de clé Zigbee pour l'instant
en.ZbNone=No Zigbee stick for now
de.ZbNone=Vorerst kein Zigbee-Stick
fr.ZbSamePort=Cette prise est déjà choisie pour la clé Z-Wave. Choisis une autre prise pour la clé Zigbee, ou « Pas de clé Zigbee ».
en.ZbSamePort=This port is already chosen for the Z-Wave stick. Pick another port for the Zigbee stick, or "No Zigbee stick".
de.ZbSamePort=Dieser Anschluss ist schon für den Z-Wave-Stick gewählt. Wähle einen anderen für den Zigbee-Stick, oder „Kein Zigbee-Stick“.
fr.IphoneMsg=Appli iPhone :%n%n1. Installe l'appli NeoHome sur l'iPhone (neohome.fr/iphone).%n2. Ouvre-la et donne l'adresse de NeoHome : http://%1:8080%n   (ou l'adresse IP de cet ordinateur, par exemple http://192.168.1.10:8080).%n%nLes alertes arrivent ensuite sur l'iPhone sans rien régler : il suffit d'accepter les notifications.
en.IphoneMsg=iPhone app:%n%n1. Install the NeoHome app on the iPhone (neohome.fr/iphone).%n2. Open it and enter NeoHome's address: http://%1:8080%n   (or this computer's IP address, for example http://192.168.1.10:8080).%n%nAlerts then reach the iPhone with no setup: just accept the notifications.
de.IphoneMsg=iPhone-App:%n%n1. Installiere die NeoHome-App auf dem iPhone (neohome.fr/iphone).%n2. Öffne sie und gib die Adresse von NeoHome ein: http://%1:8080%n   (oder die IP-Adresse dieses Computers, zum Beispiel http://192.168.1.10:8080).%n%nMeldungen kommen dann ohne Einstellung aufs iPhone: einfach die Mitteilungen erlauben.
fr.DeleteData=Supprimer aussi les données de NeoHome (comptes, appareils, réglages, historique) ?%n%nOui : tout est effacé, une prochaine installation repartira de zéro.%nNon : les données restent dans %1 et seront reprises à la réinstallation.
en.DeleteData=Also delete NeoHome's data (accounts, devices, settings, history)?%n%nYes: everything is erased, a next installation will start from scratch.%nNo: the data stays in %1 and will be picked up on reinstallation.
de.DeleteData=Auch die Daten von NeoHome löschen (Konten, Geräte, Einstellungen, Verlauf)?%n%nJa: alles wird gelöscht, eine nächste Installation beginnt von vorn.%nNein: die Daten bleiben in %1 und werden bei der Neuinstallation übernommen.

[Types]
Name: "full"; Description: "{cm:TypeFull}"
Name: "web"; Description: "{cm:TypeWeb}"
Name: "custom"; Description: "{cm:TypeCustom}"; Flags: iscustom

[Components]
Name: "core"; Description: "{cm:CompCore}"; Types: full web custom; Flags: fixed
Name: "tv"; Description: "{cm:CompTv}"; Types: full
Name: "iphone"; Description: "{cm:CompIphone}"; Types: full

[InstallDelete]
; Registre d'une maison précise, livré par erreur dans les installateurs d'avant décembre 2026.
Type: filesandordirs; Name: "{app}\app\config"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[INI]
Filename: "{app}\NeoHome.url"; Section: "InternetShortcut"; Key: "URL"; String: "http://localhost:8080"

[Icons]
Name: "{group}\NeoHome"; Filename: "{app}\NeoHome.url"
Name: "{autodesktop}\NeoHome"; Filename: "{app}\NeoHome.url"; Tasks: desktopicon
Name: "{group}\{cm:IconTv}"; Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\tv.ps1"""; WorkingDir: "{app}"
Name: "{group}\{cm:IconLogs}"; Filename: "{commonappdata}\NeoHome\logs"

[Tasks]
Name: "desktopicon"; Description: "{cm:TaskDesktop}"
Name: "matter"; Description: "{cm:TaskMatter}"; Flags: unchecked

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"" {code:ZwaveArg} {code:ZigbeeArg} {code:MatterArg}"; StatusMsg: "{cm:RunSetup}"; Flags: runhidden waituntilterminated
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\tv.ps1"""; WorkingDir: "{app}"; StatusMsg: "{cm:RunTv}"; Components: tv; Flags: waituntilterminated skipifsilent
Filename: "http://localhost:8080"; Description: "{cm:RunOpen}"; Flags: postinstall shellexec nowait skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\uninstall.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "NeoHomeServices"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\services"
Type: files; Name: "{app}\NeoHome.url"

[Code]
var
  ZPage, ZbPage: TInputOptionWizardPage;
  Ports: TArrayOfString;

function PortOf(const Name: String): String;
var p, q: Integer; rest: String;
begin
  Result := '';
  p := Pos('(COM', Name);
  if p = 0 then exit;
  rest := Copy(Name, p + 1, 20);
  q := Pos(')', rest);
  if q > 0 then Result := Copy(rest, 1, q - 1);
end;

function LooksZwave(const Name, Pnp: String): Boolean;
var n: String;
begin
  n := Uppercase(Name + ' ' + Pnp);
  Result := (Pos('Z-WAVE', n) > 0) or (Pos('ZWAVE', n) > 0) or (Pos('ZOOZ', n) > 0) or (Pos('AEOTEC', n) > 0)
    or (Pos('UZB', n) > 0) or (Pos('ZST', n) > 0) or (Pos('VID_0658', n) > 0);
end;

function LooksZigbee(const Name, Pnp: String): Boolean;
var n: String;
begin
  n := Uppercase(Name + ' ' + Pnp);
  Result := (Pos('ZIGBEE', n) > 0) or (Pos('CONBEE', n) > 0) or (Pos('DRESDEN', n) > 0) or (Pos('SKYCONNECT', n) > 0)
    or (Pos('SONOFF', n) > 0) or (Pos('VID_1CF1', n) > 0);
  { Pas d'après la puce USB-série seule (CP210x, CH340) : des clés Z-Wave l'ont aussi. }
end;

procedure InitializeWizard;
var
  Locator, Svc, Items, Item: Variant;
  i, n, best, bestZb: Integer;
  name, pnp, port: String;
begin
  ZPage := CreateInputOptionPage(wpSelectComponents,
    CustomMessage('ZwTitle'), CustomMessage('ZwQuestion'), CustomMessage('ZwText'), True, False);
  ZbPage := CreateInputOptionPage(ZPage.ID,
    CustomMessage('ZbTitle'), CustomMessage('ZbQuestion'), CustomMessage('ZbText'), True, False);
  n := 0;
  best := -1;
  bestZb := -1;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Svc := Locator.ConnectServer('.', 'root\CIMV2');
    Items := Svc.ExecQuery('SELECT Name, PNPDeviceID FROM Win32_PnPEntity WHERE Name LIKE ''%(COM%''');
    for i := 0 to Items.Count - 1 do
    begin
      Item := Items.ItemIndex(i);
      name := Item.Name;
      pnp := Item.PNPDeviceID;
      port := PortOf(name);
      if port <> '' then
      begin
        SetArrayLength(Ports, n + 1);
        Ports[n] := port;
        ZPage.Add(name);
        ZbPage.Add(name);
        if (best < 0) and LooksZwave(name, pnp) then best := n
        else if (bestZb < 0) and LooksZigbee(name, pnp) then bestZb := n;
        n := n + 1;
      end;
    end;
  except
    Log('Ports série illisibles : ' + GetExceptionMessage);
  end;
  SetArrayLength(Ports, n + 1);
  Ports[n] := '';
  ZPage.Add(CustomMessage('ZwNone'));
  ZbPage.Add(CustomMessage('ZbNone'));
  if best >= 0 then ZPage.SelectedValueIndex := best else ZPage.SelectedValueIndex := n;
  if bestZb >= 0 then ZbPage.SelectedValueIndex := bestZb else ZbPage.SelectedValueIndex := n;
end;

{ Une même prise ne peut pas servir aux deux clés. }
function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = ZbPage.ID) and (ZbPage.SelectedValueIndex >= 0) and (Ports[ZbPage.SelectedValueIndex] <> '')
    and (ZbPage.SelectedValueIndex = ZPage.SelectedValueIndex) then
  begin
    MsgBox(CustomMessage('ZbSamePort'), mbError, MB_OK);
    Result := False;
  end;
end;

function ZigbeeArg(Param: String): String;
begin
  Result := '';
  if (ZbPage.SelectedValueIndex >= 0) and (Ports[ZbPage.SelectedValueIndex] <> '')
    and (ZbPage.SelectedValueIndex <> ZPage.SelectedValueIndex) then
    Result := '-ZigbeePort ' + Ports[ZbPage.SelectedValueIndex];
end;

function MatterArg(Param: String): String;
begin
  if WizardIsTaskSelected('matter') then Result := '-Matter' else Result := '-NoMatter';
end;

function ZwaveArg(Param: String): String;
begin
  Result := '';
  if (ZPage.SelectedValueIndex >= 0) and (Ports[ZPage.SelectedValueIndex] <> '') then
    Result := '-ZwavePort ' + Ports[ZPage.SelectedValueIndex];
end;

{ Mise à jour : on arrête les services avant de remplacer leurs fichiers. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var ids: array[0..5] of String; i, code: Integer; exe: String;
begin
  Result := '';
  ids[0] := 'NeoHome'; ids[1] := 'NeoHome-Assistant'; ids[2] := 'NeoHome-ZWave';
  ids[3] := 'NeoHome-Zigbee'; ids[4] := 'NeoHome-MQTT'; ids[5] := 'NeoHome-Matter';
  for i := 0 to 5 do
  begin
    exe := ExpandConstant('{app}\services\') + ids[i] + '\' + ids[i] + '.exe';
    if FileExists(exe) then Exec(exe, 'stop', '', SW_HIDE, ewWaitUntilTerminated, code);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssDone) and WizardIsComponentSelected('iphone') and not WizardSilent then
    MsgBox(FmtMessage(CustomMessage('IphoneMsg'), [GetComputerNameString]), mbInformation, MB_OK);
end;

{ Désinstallation : les données (comptes, appareils, historique) sont gardées, sauf si on demande de tout effacer. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var dir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    dir := ExpandConstant('{commonappdata}\NeoHome');
    if DirExists(dir) and not UninstallSilent then
      if MsgBox(FmtMessage(CustomMessage('DeleteData'), [dir]), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(dir, True, True, True);
  end;
end;
