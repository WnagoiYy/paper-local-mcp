using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

internal record ScreenBox(double X, double Y, double Width, double Height);
internal static class Program
{
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern nint CreateWindowEx(uint ex, string cls, string caption, uint style, int x, int y,
        int w, int h, nint parent, nint menu, nint instance, nint param);
    [DllImport("user32.dll")] static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll")] static extern nint SendMessageW(nint hwnd, uint msg, nint w, nint l);
    [DllImport("gdi32.dll")] static extern nint CreateBitmap(int w,int h,uint planes,uint bits,int[] pixels);
    [DllImport("user32.dll")] static extern bool DestroyWindow(nint window);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint bitmap);
    const int Origin = -20000;
    static void Check(bool ok) { if (!ok) throw new InvalidOperationException("Unexpected capture"); }

    // A separate process owns an off-screen STATIC bitmap. It never activates
    // or receives handles, coordinates or pixels from any external application.
    static void Fixture()
    {
        Check(SetThreadDpiAwarenessContext(-4) != 0);
        var window = CreateWindowEx(0x08000080, "STATIC", "", 0x9000000E,
            Origin, Origin, 100, 60, 0, 0, 0, 0);
        Check(window != 0);
        int[] pattern = Enumerable.Range(0,6000).Select(i => ((i%100)<<16) | 0x00A050).ToArray();
        var bitmap = CreateBitmap(100,60,1,32,pattern);
        Check(bitmap != 0);
        try
        {
            SendMessageW(window,0x0172,0,bitmap); // STM_SETIMAGE on this test control only
            var dispatcher = Dispatcher.CurrentDispatcher;
            Console.WriteLine(window);
            _ = Task.Run(() => {
                Console.ReadLine();
                dispatcher.BeginInvokeShutdown(DispatcherPriority.Normal);
            });
            Dispatcher.Run();
        }
        finally { DestroyWindow(window); DeleteObject(bitmap); }
    }

    [STAThread]
    public static void Main(string[] args)
    {
        if (args.Length != 0) { Fixture(); return; }
        using var child = Process.Start(new ProcessStartInfo(Environment.ProcessPath!) {
            ArgumentList = { typeof(Program).Assembly.Location, "fixture" },
            UseShellExecute=false, RedirectStandardOutput=true, RedirectStandardInput=true,
        })!;
        try
        {
            var window = (nint)long.Parse(child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(15)).GetAwaiter().GetResult()!);
            var box = new ScreenBox(Origin+5,Origin+8,20,12);
            var data = NodeCapture.Read(window,box);
            using var stream = new MemoryStream(data);
            var png = new PngBitmapDecoder(stream,BitmapCreateOptions.None,BitmapCacheOption.OnLoad);
            var image = new FormatConvertedBitmap(png.Frames[0], PixelFormats.Bgr24, null,0);
            Check(image.PixelWidth == 20 && image.PixelHeight == 12);
            var bytes = new byte[20*12*3];
            image.CopyPixels(bytes,60,0);
            for (int i=0;i<240;i++)
                Check(bytes[i*3] == 80 && bytes[i*3+1] == 160 && bytes[i*3+2] == 5+i%20);
            try { NodeCapture.Read(window,box with { X = Origin-1 }); }
            catch (InvalidOperationException)
            {
                Console.WriteLine("Cross-process crop matched all 240 pixels and rejected out-of-bounds capture.");
                return;
            }
            throw new Exception("Accepted invalid bounds");
        }
        finally
        {
            child.StandardInput.Close();
            Check(child.WaitForExit(5000));
        }
    }
}
