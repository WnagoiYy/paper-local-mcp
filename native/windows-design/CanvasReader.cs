using System.Windows.Automation;

internal record CanvasEntry(string Key, int? Parent, string Role, string? Text, bool Offscreen);

internal static class CanvasReader
{
    // Chromium's control view flattens anonymous groups. Read the raw subtree
    // of the mounted drawing surface only, never the sidebar or web document.
    public static List<CanvasEntry>? Read(AutomationElement root)
    {
        var cache = new CacheRequest { TreeScope = TreeScope.Subtree, TreeFilter = Automation.RawViewCondition };
        cache.Add(AutomationElement.ClassNameProperty);
        foreach (var property in new[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty,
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
        var entries = new List<CanvasEntry>();
        var budget = 512000;
        bool Visit(AutomationElement node, int? parent, int depth)
        {
            var c = node.Cached;
            if (c.IsPassword || depth > 96 || entries.Count >= 8192) return false;
            var role = c.ControlType.ProgrammaticName.Split('.').Last();
            if (role is not ("Group" or "Text" or "Image")) return false;
            var text = role == "Text" ? c.Name : null;
            if (text?.Length > 16384 || (budget -= text?.Length ?? 0) < 0) return false;
            var key = string.Join(".", (int[])node.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty));
            var index = entries.Count;
            entries.Add(new(key, parent, role, text, c.IsOffscreen));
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
