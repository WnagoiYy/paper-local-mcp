using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Media;
using System.Windows.Media.Imaging;

// Render only the verified Paper HWND into a private DIB. No screen DC,
// clipboard, focus changes, or fallback to other windows.
internal static class NodeCapture
{
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] struct Header
    {
        public uint Size;
        public int Width, Height;
        public ushort Planes, Bits;
        public uint Compression, Bytes, X, Y, Used, Important;
    }
    [DllImport("user32.dll")] static extern bool GetClientRect(nint window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(nint window, ref Point origin);
    [DllImport("user32.dll")] static extern bool PrintWindow(nint window, nint dc, uint flags);
    [DllImport("user32.dll")] static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll")] internal static extern bool IsIconic(nint window);
    [DllImport("gdi32.dll")] static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(nint dc);
    [DllImport("gdi32.dll")] static extern nint CreateDIBSection(nint dc, ref Header header,
        uint usage, out nint data, nint section, uint offset);
    [DllImport("gdi32.dll")] static extern nint SelectObject(nint dc, nint bitmap);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint obj);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();
    static void Require(bool condition) { if (!condition) throw new InvalidOperationException(); }
    static (int X,int Y,int Width,int Height) Client(nint window)
    {
        Point point = default;
        Require(!IsIconic(window) && ClientToScreen(window, ref point));
        Require(GetClientRect(window, out var r));
        Require(r.Right > 0 && r.Bottom > 0 && (long)r.Right * r.Bottom <= 24000000);
        return (point.X,point.Y,r.Right,r.Bottom);
    }
    public static byte[] Read(nint window, ScreenBox box)
    {
        // UI Automation reports physical screen pixels even for a DPI-virtualized caller.
        var previous = SetThreadDpiAwarenessContext(-4); // PER_MONITOR_AWARE_V2
        Require(previous != 0);
        try { return ReadPhysical(window, box); }
        finally { Require(SetThreadDpiAwarenessContext(previous) != 0); }
    }
    static byte[] ReadPhysical(nint window, ScreenBox box)
    {
        var client = Client(window);
        var x = checked((int)box.X - client.X);
        var y = checked((int)box.Y - client.Y);
        var w = checked((int)box.Width);
        var h = checked((int)box.Height);
        Require(x >= 0 && y >= 0 && w > 0 && h > 0 && w <= client.Width - x && h <= client.Height - y
            && (long)w*h <= 4000000);
        var dc = CreateCompatibleDC(0);
        Require(dc != 0);
        nint dib = 0, old = 0;
        try
        {
            var header = new Header { Size=40, Width=client.Width, Height=-client.Height, Planes=1, Bits=32 };
            dib = CreateDIBSection(dc, ref header, 0, out var pixels, 0, 0);
            Require(dib != 0 && pixels != 0);
            old = SelectObject(dc, dib);
            Require(old != 0 && old != -1);
            var cropped = new byte[w*h*4];
            bool Render(uint flags)
            {
                Require(Client(window) == client);
                if (flags == 1)
                    for (int row=0; row<h; row++)
                        Marshal.Copy(cropped, row*w*4, pixels + ((y+row)*client.Width+x)*4, w*4);
                var rendered = PrintWindow(window, dc, flags);
                Require(GdiFlush() && Client(window) == client);
                if (!rendered) return false;
                for (int row=0; row<h; row++)
                    Marshal.Copy(pixels + ((y+row)*client.Width+x)*4, cropped, row*w*4, w*4);
                for (int i=0; i<cropped.Length; i+=4)
                    if ((cropped[i] | cropped[i+1] | cropped[i+2]) != 0) return true;
                return false;
            }
            // Some renderers return success but all-black pixels with PW_RENDERFULLCONTENT.
            // Both attempts use PW_CLIENTONLY on exactly the same window.
            Require(Render(3) || Render(1));
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(BitmapSource.Create(w,h,96,96,PixelFormats.Bgr32,null,cropped,w*4)));
            using var buffer = new MemoryStream();
            encoder.Save(buffer);
            Require(buffer.Length <= 5000000);
            return buffer.ToArray();
        }
        finally
        {
            if (old != 0 && old != -1) SelectObject(dc, old);
            if (dib != 0) DeleteObject(dib);
            DeleteDC(dc);
        }
    }
}
