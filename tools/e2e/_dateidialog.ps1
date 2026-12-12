# Bedient einen Windows-Dateidialog der getesteten App ohne Tastatur: Fenster nach exaktem Titel UND Prozess-ID suchen,
# Dateinamen per WM_SETTEXT eintragen, Inhalt zurücklesen, OK-Schaltfläche (IDOK) per BM_CLICK auslösen und prüfen,
# dass der Dialog sich schließt. Unabhängig vom Tastaturfokus und von Fenstern anderer Programme.
# Jede Stufe wird als Zeile „DIALOG …“ protokolliert. Exitcode 0 nur, wenn der Dialog den Pfad übernommen hat.
param([Parameter(Mandatory)][string]$Titel, [Parameter(Mandatory)][string]$Pfad, [Parameter(Mandatory)][int]$ProzessId, [int]$SuchSekunden = 15)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Dlg {
  public delegate bool Enum(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Enum cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, Enum cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  /// Sichtbare Fenster mit genau diesem Titel: (Handle, Prozess, Klasse).
  public static List<IntPtr> Titled(string t) { var r = new List<IntPtr>(); EnumWindows((h, l) => { if (IsWindowVisible(h) && Text(h) == t) r.Add(h); return true; }, IntPtr.Zero); return r; }
  /// Dateinamenfeld: Edit in einer ComboBox, deren Eltern ComboBoxEx32 (Öffnen) oder FloatNotifySink (Speichern) ist.
  public static IntPtr NameField(IntPtr dlg) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(dlg, (h, l) => {
      if (Class(h) != "Edit") return true;
      IntPtr p = GetParent(h); if (p == IntPtr.Zero || Class(p) != "ComboBox") return true;
      string g = Class(GetParent(p)); if (g == "ComboBoxEx32" || g == "FloatNotifySink") { found = h; return false; }
      return true; }, IntPtr.Zero);
    return found;
  }
  public static string Read(IntPtr h) { var s = new StringBuilder(1024); SendMessage(h, 0x000D, (IntPtr)1024, s); return s.ToString(); }
}
'@
function Melde($text) { Write-Output "DIALOG $text" }
$vorne = [Dlg]::GetForegroundWindow()
Melde ("Vordergrund beim Start: '{0}' (Prozess {1})" -f [Dlg]::Text($vorne), [Dlg]::Pid($vorne))
$ende = (Get-Date).AddSeconds($SuchSekunden); $dlg = [IntPtr]::Zero; $feld = [IntPtr]::Zero; $fremd = @{}
while ((Get-Date) -lt $ende) {
  foreach ($h in [Dlg]::Titled($Titel)) {
    $pid2 = [Dlg]::Pid($h)
    if ($pid2 -eq $ProzessId) { $dlg = $h } elseif (-not $fremd[[string]$h]) { $fremd[[string]$h] = 1; Melde ("Fenster gleichen Titels eines anderen Prozesses ignoriert: Prozess {0}, Klasse {1}" -f $pid2, [Dlg]::Class($h)) }
  }
  # Bereit ist der Dialog erst, wenn sein Dateinamenfeld existiert (statt fester Wartezeit).
  if ($dlg -ne [IntPtr]::Zero) { $feld = [Dlg]::NameField($dlg); if ($feld -ne [IntPtr]::Zero) { break } }
  Start-Sleep -Milliseconds 100
}
if ($dlg -eq [IntPtr]::Zero) { Melde "nicht gefunden: kein sichtbares Fenster '$Titel' des Prozesses $ProzessId"; exit 1 }
if ($feld -eq [IntPtr]::Zero) { Melde "Dateinamenfeld nicht gefunden (Klasse $([Dlg]::Class($dlg)))"; exit 2 }
Melde ("gefunden: Handle {0}, Prozess {1}, Klasse {2}" -f $dlg, $ProzessId, [Dlg]::Class($dlg))
[void][Dlg]::SendMessage($feld, 0x000C, [IntPtr]::Zero, $Pfad)   # WM_SETTEXT
$gelesen = [Dlg]::Read($feld)
if ($gelesen -ne $Pfad) { Melde "Dateiname nicht übernommen: '$gelesen'"; exit 3 }
Melde "Dateiname eingetragen und zurückgelesen"
$ok = [Dlg]::GetDlgItem($dlg, 1)                                  # IDOK
if ($ok -eq [IntPtr]::Zero) { Melde "OK-Schaltfläche nicht gefunden"; exit 4 }
# BM_CLICK gepostet: Eine Rückfrage des Dialogs (z. B. „Datei nicht gefunden“) würde SendMessage sonst blockieren.
[void][Dlg]::PostMessage($ok, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
$ende = (Get-Date).AddSeconds($SuchSekunden)
while ((Get-Date) -lt $ende -and [Dlg]::IsWindow($dlg) -and [Dlg]::IsWindowVisible($dlg)) { Start-Sleep -Milliseconds 100 }
if ([Dlg]::IsWindow($dlg) -and [Dlg]::IsWindowVisible($dlg)) {
  Melde "Dialog nach OK nicht geschlossen (Inhalt '$([Dlg]::Read($feld))')"; exit 5
}
Melde "geschlossen, Pfad übernommen"
exit 0
