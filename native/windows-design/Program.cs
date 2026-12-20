using System.Diagnostics;
using System.IO;

using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows.Automation;

// Standalone Windows host. The wire format has no key, click, coordinate,
// arbitrary selector, window or process arguments.
internal record Request(string Op, string? Stamp, string? Field, string? Value, long? Deadline, string? FileId,
    string? CanvasStamp, int? Index);

internal record View(string Session, string File, string Page, string? Anchor,
    string Title, string Focus, List<Row> Rows, long Window, uint Process, string Document);
internal static class Program
{
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint hwnd);
    delegate bool Enumerate(nint hwnd, nint context);
    [DllImport("user32.dll")] static extern bool EnumWindows(Enumerate callback, nint context);
    static nint PaperWindow(string expected)
    {
        var candidates = new List<nint>();
        var ids = new HashSet<uint>();
        foreach (var p in Process.GetProcessesByName("Paper"))
        {
            using (p)
                if (string.Equals(p.MainModule?.FileName, expected, StringComparison.OrdinalIgnoreCase))
                    ids.Add((uint)p.Id);
        }
        Check(EnumWindows((hwnd, _) => {
            GetWindowThreadProcessId(hwnd, out uint owner);
            if (ids.Contains(owner) && IsWindowVisible(hwnd))
                candidates.Add(hwnd);
            return true;
        }, 0));
        return candidates.Single();
    }
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hwnd, out uint pid);
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    static void Check(bool ok) { if (!ok) throw new InvalidOperationException(); }
    static string Key(AutomationElement e) => string.Join(".", e.GetRuntimeId());
    static string Stamp(object data) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(data, Json)));
    static bool Inside(AutomationElement current, AutomationElement root)
    {
        for (int i = 0; i < 64 && current != null; i++, current = TreeWalker.RawViewWalker.GetParent(current))
            if (Automation.Compare(current, root)) return true;
        return false;
    }
    static object Execute(Request request)
    {
        Check(request.Op is "inspect" or "inspectGeometry" or "inspectVisible" or "listVisible" or "captureVisible" or "set");
        var background = request.Op is "inspectVisible" or "listVisible" or "captureVisible";
        var expected = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Paper", "Paper.exe");
        var handle = background ? PaperWindow(expected) : GetForegroundWindow();
        Check(handle != 0);
        GetWindowThreadProcessId(handle, out uint pid);
        using var process = Process.GetProcessById(checked((int)pid));
        Check(string.Equals(process.MainModule?.FileName, expected, StringComparison.OrdinalIgnoreCase));
        var window = AutomationElement.FromHandle(handle);
        var focus = background ? window : AutomationElement.FocusedElement;
        if (!background) Check(!focus.Current.IsPassword && Inside(focus, window));
        const string filePattern = @"\Ahttps://app\.paper\.design/file/([0-9A-HJKMNP-TV-Z]{26})/([A-Za-z0-9_-]{1,128})(?:/([A-Za-z0-9_-]{1,128}))?/?(?:[?#]\S*)?\z";
        string Address(AutomationElement d) => d.TryGetCurrentPattern(ValuePattern.Pattern, out var p) ? ((ValuePattern)p).Current.Value : "";
        IEnumerable<AutomationElement> Documents()
        {
            var docs = window.FindAll(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
                new PropertyCondition(AutomationElement.AutomationIdProperty, "RootWebArea")));
            return docs.Cast<AutomationElement>().Where(d => !d.Current.IsOffscreen);
        }
        if (request.Op == "listVisible")
        {
            var files = Documents().Select(d => (doc:d, route:Regex.Match(Address(d),filePattern)))
                .Where(t => t.route.Success)
                .Select(t => new { fileId=t.route.Groups[1].Value, pageId=t.route.Groups[2].Value, title=t.doc.Current.Name })
                .ToArray();
            Check(!process.HasExited && PaperWindow(expected)==handle);
            return new { status="listed", files };
        }
        AutomationElement CurrentDocument()
        {
            if (background && request.FileId != null && request.Op != "captureVisible")
            {
                Check(Regex.IsMatch(request.FileId, @"\A[0-9A-HJKMNP-TV-Z]{26}\z"));
                return Documents().Single(d => Regex.Match(Address(d),filePattern).Groups[1].Value == request.FileId);
            }
            // Paper may report every mounted tab as visible. Never pick by order.
            var title = window.Current.Name;
            if (background) Check(!string.IsNullOrWhiteSpace(title));
            return Documents().Single(d =>
                (background ? d.Current.Name == title + " · Paper" : Inside(focus, d)));
        }
        var doc = CurrentDocument();
        string Url() => Address(doc);
        var url = Url();
        var route = Regex.Match(url, filePattern);
        Check(route.Success);
        var root = doc.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.AutomationIdProperty, "root"),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Group)))
            .Cast<AutomationElement>().Single(e => !e.Current.IsOffscreen);
        var rows = new List<Row>();
        var targets = new Dictionary<string, AutomationElement>();
        var cache = new CacheRequest { TreeScope = TreeScope.Subtree, TreeFilter = Automation.ControlViewCondition };
        foreach (var property in new[]{AutomationElement.NameProperty,AutomationElement.ControlTypeProperty,
            AutomationElement.IsOffscreenProperty,AutomationElement.IsEnabledProperty,
            AutomationElement.IsPasswordProperty,AutomationElement.RuntimeIdProperty,
            SelectionItemPattern.IsSelectedProperty,TogglePattern.ToggleStateProperty,
            ValuePattern.ValueProperty,ValuePattern.IsReadOnlyProperty})
            cache.Add(property);
        // Walk one cached snapshot. Never infer hierarchy from label order or indentation.
        int count = 0;
        void Visit(AutomationElement e, string? tree, string? parent, int depth)
        {
            Check(++count <= 8192 && depth <= 128);
            var c = e.Cached;
            Check(!c.IsPassword && c.ControlType != ControlType.Document);
            var role = c.ControlType.ProgrammaticName.Split('.').Last();
            var runtime = (int[])e.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty);
            var key = string.Join(".", runtime);
            if (role == "Tree") { tree = key; parent = null; }
            if (!c.IsOffscreen)
            {
                var name = c.Name;
                string? value = null;
                bool writable = false;
                if (role == "Edit" && rows.LastOrDefault() is { Role: "Text", Name: "X" or "Y" }
                    && e.GetCachedPropertyValue(ValuePattern.ValueProperty, true) is string coordinate
                    && Regex.IsMatch(coordinate, @"\A-?[0-9]{1,8}(?:\.[0-9]{1,8})?\z"))
                    value = coordinate;
                if (role == "ComboBox" && e.GetCachedPropertyValue(ValuePattern.ValueProperty, true) is string raw &&
                    Regex.IsMatch(raw, @"\A(?:[0-9a-fA-F]{6}|-?[0-9]{1,8}(?:\.[0-9]{1,8})?%?|Fit|Fill|Mixed|－)\z"))
                {
                    value = raw;
                }
                var toggle = (role == "Button" && name is "Flex row" or "Flex column" ||
                    role == "CheckBox" && Regex.IsMatch(name, @"\AClip content(?:\s|\z)")) &&
                    e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true) is ToggleState.On or ToggleState.Off;
                if (c.IsEnabled && (toggle || value != null && e.GetCachedPropertyValue(ValuePattern.IsReadOnlyProperty, true) is false))
                {
                    targets.Add(key, e);
                    writable = !background;
                }
                rows.Add(new(role, name, value, writable, key,
                    e.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty, true) is true,
                    role == "TreeItem" ? parent : null, role == "TreeItem" ? tree : null,
                    role is "CheckBox" or "Button" ? e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true) switch
                    {
                        ToggleState.On => true,
                        ToggleState.Off => false,
                        _ => null
                    } : null));
            }
            // Keep hidden ancestors in the path so their children cannot be promoted.
            if (role == "TreeItem") parent = key;
            if (e.CachedChildren is { } children)
                foreach (AutomationElement child in children) Visit(child, tree, parent, depth + 1);
        }
        var windowDpi = GetDpiForWindow(handle);
        var snapshot = root.GetUpdatedCache(cache);
        foreach (AutomationElement child in snapshot.CachedChildren) Visit(child, null, null, 1);
        Check(rows.Count > 0);
        var session = Stamp(new { hwnd = handle.ToInt64(), pid, start = process.StartTime.ToFileTimeUtc(), doc = Key(doc), root = Key(root) });
        var view = new View(session, route.Groups[1].Value, route.Groups[2].Value,
            route.Groups[3].Success ? route.Groups[3].Value : null, doc.Current.Name, Key(focus), rows,
            handle.ToInt64(), pid, Key(doc));
        var stamp = Stamp(view);
        if (background)
        {
            var canvas = CanvasReader.Read(root, out var cameraBounds);
            var canvasStamp = Stamp(new { stamp, windowDpi, cameraBounds, canvas });
            byte[]? png = null;
            if (request.Op == "captureVisible")
            {
                Check(request.FileId == view.File && request.CanvasStamp == canvasStamp);
                if (NodeCapture.IsIconic(handle)) return new { status = "minimized" };
                Check(canvas != null && request.Index >= 0 && request.Index < canvas.Count);
                var node = canvas![request.Index!.Value];
                Check(!node.Offscreen && node.ScreenBounds != null);
                var box = node.ScreenBounds!;
                var region = new System.Windows.Rect(box.X, box.Y, box.Width, box.Height);
                Check(doc.Current.BoundingRectangle.Contains(region));
                Check(!rows.Any(r => r.Role is "Menu" or "MenuItem" or "Window"));
                Check(Url() == url && Automation.Compare(doc, CurrentDocument()) && !process.HasExited);
                png = NodeCapture.Read(handle, box);
                Check(doc.Current.BoundingRectangle.Contains(region));
                canvas = CanvasReader.Read(root, out cameraBounds);
                Check(canvasStamp == Stamp(new { stamp, windowDpi, cameraBounds, canvas }));
            }
            Check(Url() == url && !process.HasExited && PaperWindow(expected) == handle &&
                Automation.Compare(doc,CurrentDocument()) && !root.Current.IsOffscreen && Inside(root, doc) && Inside(doc, window));
            Check(windowDpi == GetDpiForWindow(handle));
            if (png != null) return new { status = "captured", png };
            var previewTargets = Inspector.PreviewTargets(rows.Select(r => r with { Writable = targets.ContainsKey(r.Key) }).ToList());
            return new { status = "observed", stamp, view, canvas, windowDpi, cameraBounds, previewTargets, canvasStamp };
        }
        void Fresh()
        {
            Check(Url() == url && Automation.Compare(focus, AutomationElement.FocusedElement)
                && GetForegroundWindow() == handle && !process.HasExited);
        }
        Fresh();
        if (request.Op == "inspect") return new { status = "observed", stamp, view };
        if (request.Op == "inspectGeometry")
        {
            ScreenBox? cameraBounds = null;
            var canvas = view.Anchor == null ? null : CanvasReader.Read(root, out cameraBounds, geometryOnly: true);
            Fresh();
            Check(windowDpi == GetDpiForWindow(handle));
            return new { status = "observed", stamp, view, canvas, windowDpi, cameraBounds };
        }
        Check(view.Anchor != null && request.Stamp == stamp && request.Field != null && request.Value != null);
        var before = Inspector.Resolve(rows, request.Field!, request.Value!);
        var target = targets[before.Key];
        Check(Inside(target, root));
        InspectorWriter.Set(target, before, request.Value!, request.Deadline, () =>
        {
            Check(!target.Current.IsOffscreen);
            Fresh();
        });
        return new { status = "sent" };
    }
    static void Main(string[] args)
    {
        Console.InputEncoding = new UTF8Encoding(false, true);
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            Check(args.Length == 0 && Console.IsInputRedirected && Console.IsOutputRedirected);
            var line = Console.ReadLine();
            Check(line is { Length: > 0 and < 2048 });
            Console.WriteLine(JsonSerializer.Serialize(Execute(JsonSerializer.Deserialize<Request>(line!, Json)!), Json));
        }
        catch { Console.WriteLine("{\"status\":\"unverified\"}"); }
    }
}
