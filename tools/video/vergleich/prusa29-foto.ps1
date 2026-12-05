# Fotografiert nur Fenster des selbst gestarteten PrusaSlicer 2.9 (PrintWindow), keine Maus, keine Tastatur, kein Bildschirmfoto.
param([string]$Datenordner, [string]$Ziel)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Collections.Generic; using System.Drawing; using System.Runtime.InteropServices; using System.Text;
public static class W {
  public delegate bool Cb(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rr, B; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(Cb c, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, Cb c, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static string Cls(IntPtr h){var s=new StringBuilder(256);GetClassName(h,s,256);return s.ToString();}
  public static string Txt(IntPtr h){var s=new StringBuilder(256);GetWindowText(h,s,256);return s.ToString();}
  public static List<IntPtr> Top(uint pid){var l=new List<IntPtr>();EnumWindows((h,p)=>{uint q;GetWindowThreadProcessId(h,out q);if(q==pid&&IsWindowVisible(h))l.Add(h);return true;},IntPtr.Zero);return l;}
  public static List<IntPtr> Kinder(IntPtr w){var l=new List<IntPtr>();EnumChildWindows(w,(h,p)=>{l.Add(h);return true;},IntPtr.Zero);return l;}
  public static bool Foto(IntPtr h,string f){R r;GetWindowRect(h,out r);int w=r.Rr-r.L,t=r.B-r.T;if(w<20||t<20)return false;using(var b=new Bitmap(w,t))using(var g=Graphics.FromImage(b)){var dc=g.GetHdc();PrintWindow(h,dc,2);g.ReleaseHdc(dc);b.Save(f,System.Drawing.Imaging.ImageFormat.Png);}return true;}
}
'@
[void][W]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Ziel | Out-Null
$p = Start-Process 'C:\Program Files\Prusa3D\PrusaSlicer\prusa-slicer.exe' -ArgumentList '--datadir', "`"$Datenordner`"" -PassThru
try {
  $haupt = [IntPtr]::Zero
  for ($i = 0; $i -lt 90 -and $haupt -eq [IntPtr]::Zero; $i++) {
    Start-Sleep -Seconds 1
    foreach ($h in [W]::Top($p.Id)) { if ([W]::Txt($h) -match 'PrusaSlicer-2\.9') { $haupt = $h } }
  }
  Start-Sleep -Seconds 8
  foreach ($h in [W]::Top($p.Id)) { Write-Output "Fenster: $([W]::Cls($h)) | $([W]::Txt($h))" }
  if ($haupt -eq [IntPtr]::Zero) { throw 'Hauptfenster nicht gefunden' }
  [void][W]::ShowWindow($haupt, 1)
  [void][W]::SetWindowPos($haupt, [IntPtr]::Zero, 40, 40, 1600, 900, 0x14)
  Start-Sleep -Seconds 4
  [void][W]::Foto($haupt, (Join-Path $Ziel 'prusa29-fenster.png'))
  # Die Druckerauswahl ist ein eigenes Steuerelement: Klick als Fensternachricht an genau dieses Kind (kleinstes an der Stelle).
  $x = 40 + 1360; $y = 40 + 207
  $feld = $null; $flaeche = [double]::MaxValue
  foreach ($c in [W]::Kinder($haupt)) {
    if (-not [W]::IsWindowVisible($c)) { continue }
    $r = New-Object W+R; [void][W]::GetWindowRect($c, [ref]$r)
    if ($x -ge $r.L -and $x -lt $r.Rr -and $y -ge $r.T -and $y -lt $r.B) { $f = ($r.Rr - $r.L) * ($r.B - $r.T); if ($f -lt $flaeche) { $flaeche = $f; $feld = $c; $rz = $r } }
  }
  if ($null -eq $feld) { throw "Druckerauswahl nicht gefunden" }
  $lp = [IntPtr](($x - $rz.L) -bor (($y - $rz.T) -shl 16))
  [void][W]::PostMessage($feld, 0x201, [IntPtr]1, $lp); Start-Sleep -Milliseconds 120
  [void][W]::PostMessage($feld, 0x202, [IntPtr]0, $lp)
  Start-Sleep -Seconds 2
  $k = 0
  foreach ($h in [W]::Top($p.Id)) {
    if ($h -eq $haupt) { continue }
    $r = New-Object W+R; [void][W]::GetWindowRect($h, [ref]$r)
    $k++; [void][W]::Foto($h, (Join-Path $Ziel "prusa29-liste$k.png")); Write-Output "Liste: $([W]::Cls($h)) $($r.Rr - $r.L) x $($r.B - $r.T)"
    if ($k -eq 1) {
      # Die Liste so hoch ziehen, dass alle 30 Einträge auf ein Bild passen.
      [void][W]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, ($r.Rr - $r.L), 660, 0x16)
      Start-Sleep -Seconds 2
      [void][W]::GetWindowRect($h, [ref]$r)
      [void][W]::Foto($h, (Join-Path $Ziel "prusa29-liste-voll.png")); Write-Output "Volle Liste: $($r.Rr - $r.L) x $($r.B - $r.T)"
    }
  }
} finally {
  Stop-Process -Id $p.Id -Force -Confirm:$false
}
