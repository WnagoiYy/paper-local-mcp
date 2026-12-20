using System.Windows.Automation;

internal record ScreenBox(double X, double Y, double Width, double Height);
internal record CanvasEntry(string Key, int? Parent, string Role, string? Text, bool Offscreen,
    ScreenBox? ScreenBounds, Dictionary<string,string>? Styles);

internal static class CanvasReader
{
    static Dictionary<string,string>? Typography(AutomationElement node, string text)
    {
        if (!node.TryGetCurrentPattern(TextPattern.Pattern, out var pattern)) return null;
        var range = ((TextPattern)pattern).DocumentRange;
        if (range.GetText(16385) != text) return null;
        var style = new Dictionary<string,string>();
        if (range.GetAttributeValue(TextPattern.FontNameAttribute) is string font && font.Length is > 0 and <= 256)
            style["fontFamily"] = font;
        if (range.GetAttributeValue(TextPattern.FontSizeAttribute) is double points && points is > 0 and <= 4096)
            style["fontSize"] = (points * 96 / 72).ToString("0.####", System.Globalization.CultureInfo.InvariantCulture) + "px";
        if (range.GetAttributeValue(TextPattern.FontWeightAttribute) is int weight && weight is >= 1 and <= 1000)
            style["fontWeight"] = weight.ToString();
        if (range.GetAttributeValue(TextPattern.IsItalicAttribute) is bool italic)
            style["fontStyle"] = italic ? "italic" : "normal";
        if (range.GetAttributeValue(TextPattern.ForegroundColorAttribute) is int rgb && rgb is >= 0 and <= 0xffffff)
            style["color"] = $"#{rgb & 255:x2}{(rgb >> 8) & 255:x2}{(rgb >> 16) & 255:x2}";
        return style.Count > 0 && range.GetText(16385) == text ? style : null;
    }
    // Chromium's control view flattens anonymous groups. Read the raw subtree
    // of the mounted drawing surface only, never the sidebar or web document.
    public static List<CanvasEntry>? Read(AutomationElement root, out ScreenBox? cameraBounds, bool geometryOnly = false)
    {
        cameraBounds = null;
        var cache = new CacheRequest { TreeScope = TreeScope.Subtree, TreeFilter = Automation.RawViewCondition };
        cache.Add(AutomationElement.ClassNameProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        if (!geometryOnly) cache.Add(AutomationElement.NameProperty);
        foreach (var property in new[] { AutomationElement.ControlTypeProperty,
            AutomationElement.IsPasswordProperty, AutomationElement.IsOffscreenProperty, AutomationElement.RuntimeIdProperty })
            cache.Add(property);
        var cameras = new List<AutomationElement>();
        var walk = new Stack<AutomationElement>();
        walk.Push(root.GetUpdatedCache(cache));
        int scanned = 0;
        while (walk.TryPop(out var element))
        {
            if (++scanned > 16384) return null;
            var info = element.Cached;
            if (info.IsPassword || info.ControlType == ControlType.Document) continue;
            if (info.ClassName == "paper-camera") cameras.Add(element);
            if (element.CachedChildren is { } descendants)
                foreach (AutomationElement child in descendants) walk.Push(child);
        }
        if (cameras.Count != 1) return null;
        var camera = cameras[0];
        if (camera.Cached.ControlType != ControlType.Group || camera.Cached.IsPassword) return null;
        var frame = camera.Cached.BoundingRectangle;
        if (!frame.IsEmpty && frame.Width > 0 && frame.Height > 0)
            cameraBounds = new ScreenBox(frame.X, frame.Y, frame.Width, frame.Height);
        var entries = new List<CanvasEntry>();
        var budget = 512000;
        bool Visit(AutomationElement node, int? parent, int depth)
        {
            var c = node.Cached;
            if (c.IsPassword || depth > 96 || entries.Count >= 8192) return false;
            var role = c.ControlType.ProgrammaticName.Split('.').Last();
            if (role is not ("Group" or "Text" or "Image")) return false;
            var text = role == "Text" && !geometryOnly ? c.Name : null;
            if (text?.Length > 16384 || (budget -= text?.Length ?? 0) < 0) return false;
            var key = string.Join(".", (int[])node.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty));
            var index = entries.Count;
            var rect = c.BoundingRectangle;
            var bounds = rect.IsEmpty || rect.Width <= 0 || rect.Height <= 0 ? null :
                new ScreenBox(rect.X, rect.Y, rect.Width, rect.Height);
            entries.Add(new(key, parent, role, text, c.IsOffscreen, bounds,
                text == null ? null : Typography(node, text)));
            if (node.CachedChildren is { } children)
                foreach (AutomationElement child in children)
                    if (!Visit(child, index, depth + 1)) return false;
            return true;
        }
        if (camera.CachedChildren is { } roots)
            foreach (AutomationElement child in roots)
                if (!Visit(child, null, 1)) return null;
        return entries;
    }
}
