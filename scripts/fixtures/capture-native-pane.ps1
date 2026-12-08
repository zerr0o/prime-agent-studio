param([int]$owner,[string]$file,[switch]$show)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public class PaneCapture {
 public delegate bool Each(IntPtr h,IntPtr data);
 [StructLayout(LayoutKind.Sequential)]public struct Rect{public int l,t,r,b;}
 [DllImport("user32")]static extern bool EnumWindows(Each f,IntPtr d);
 [DllImport("user32")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,System.Text.StringBuilder text,int n);
 [DllImport("user32")]static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32")]public static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32")]public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
 [DllImport("user32")]public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
 [DllImport("user32")]public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int ht,uint flags);
 public static IntPtr Find(uint pid,bool hidden){IntPtr found=IntPtr.Zero;EnumWindows((h,p)=>{uint id;GetWindowThreadProcessId(h,out id);if(id!=pid || (!hidden && !IsWindowVisible(h)))return true;var c=new System.Text.StringBuilder(80);GetClassName(h,c,c.Capacity);if(c.ToString()!="Tauri Window")return true;found=h;return false;},IntPtr.Zero);return found;}
}
'@
if((Get-Process -Id $owner).ProcessName -ne 'fixture'){throw 'Not the isolated fixture process'}
$null=[PaneCapture]::SetThreadDpiAwarenessContext([IntPtr](-4))
$h=[PaneCapture]::Find($owner,[bool]$show);$r=New-Object PaneCapture+Rect
if($h -eq 0 -or ![PaneCapture]::GetWindowRect($h,[ref]$r)){throw 'No visible owned HWND'}
if($show){if(![PaneCapture]::SetWindowPos($h,[IntPtr]1,0,0,0,0,0x0253) -or [PaneCapture]::Find($owner,$false) -ne $h){throw 'Cannot show isolated fixture'};exit}
$bmp=New-Object System.Drawing.Bitmap ($r.r-$r.l),($r.b-$r.t);$g=[System.Drawing.Graphics]::FromImage($bmp);$dc=$g.GetHdc();
try {if(![PaneCapture]::PrintWindow($h,$dc,2)){throw 'PrintWindow failed'}}finally{$g.ReleaseHdc($dc);$g.Dispose()};try{$bmp.Save($file,[System.Drawing.Imaging.ImageFormat]::Png)}finally{$bmp.Dispose()}
