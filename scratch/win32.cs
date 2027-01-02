using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class W32 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr dlg, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, StringBuilder l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hgt, bool repaint);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

  public static List<IntPtr> TopWindows(uint pid) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static string Text(IntPtr h) {
    if (h == IntPtr.Zero) return null;
    var sb = new StringBuilder(1024);
    SendMessage(h, 0x000D, (IntPtr)1024, sb); // WM_GETTEXT
    return sb.ToString();
  }

  /// The installer's page dialog, its status text, progress bar style and position.
  public static string InstallerState(IntPtr top) {
    var page = FindWindowEx(top, IntPtr.Zero, "#32770", null);
    if (page == IntPtr.Zero) return "no page";
    var status = GetDlgItem(page, 1006);
    var bar = GetDlgItem(page, 1004);
    if (bar == IntPtr.Zero) {
      var next = GetDlgItem(top, 1);
      return "page without progress bar; title=" + Text(top) + "; next button=" + Text(next);
    }
    int style = GetWindowLong(bar, -16);
    int pos = (int)SendMessage(bar, 0x0408, IntPtr.Zero, IntPtr.Zero); // PBM_GETPOS
    return "status=" + Text(status) + " | marquee=" + ((style & 0x8) != 0) + " | pos=" + pos;
  }

  public static void Click(IntPtr top, int id) {
    var b = GetDlgItem(top, id);
    SendMessage(b, 0x00F5, IntPtr.Zero, IntPtr.Zero); // BM_CLICK
  }

  public static string Corner(IntPtr h) {
    int v; int hr = DwmGetWindowAttribute(h, 33, out v, 4);
    RECT r; GetWindowRect(h, out r);
    return "DWMWA_WINDOW_CORNER_PREFERENCE hr=0x" + hr.ToString("X") + " value=" + v + " rect=" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom;
  }
}
