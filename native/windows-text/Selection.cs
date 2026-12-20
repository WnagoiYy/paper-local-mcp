using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace PaperLocal.Text;

// A window handle alone can be reused, and the URL alone may lag behind
// the visible selection. Require both native identities and the full editor.
internal record Selection(long Window, int Process, string Document, string Editor,
    string FileId, string PageId, string Anchor, string Text, bool FullSelection);
internal record Request(string Op, Selection? Expected = null, string? Text = null, long? ExpiresAt = null);
internal record Result(string Status, Selection? Selection = null, bool InputSent = false,
    bool EditorMatches = false, bool Persisted = false);

internal interface ICanvas
{
    Selection Inspect();
    int Send(Selection before, string text, long expiresAt);
}

internal enum Role { Text, Group, Button, Other }

internal static class EditorShape
{
    internal static (T editor, T leaf) Locate<T>(IEnumerable<T> root, Func<T, Role> role,
        Func<T, IEnumerable<T>> children)
    {
        // Static text, including duplicate strings, is not the editor. Match the
        // structural prefix only, then confirm focus and exact range separately.
        var head = root.SkipWhile(item => role(item) == Role.Text).Take(2).ToArray();
        if (head.Length != 2 || role(head[0]) != Role.Group || role(head[1]) != Role.Button)
            throw new InvalidOperationException();
        var leaf = children(head[0]).Single();
        if (role(leaf) != Role.Text) throw new InvalidOperationException();
        return (head[0], leaf);
    }
}

internal static class Commands
{
    internal static bool Valid(string? s)
    {
        if (string.IsNullOrWhiteSpace(s) || s.Length > 512 ||
            s.Any(c => char.IsControl(c) || c is '\u2028' or '\u2029')) return false;
        try { new UTF8Encoding(false, true).GetByteCount(s); }
        catch (EncoderFallbackException) { return false; }
        return true;
    }

    internal static (string file, string page, string anchor)? Address(string value)
    {
        var m = Regex.Match(value, @"\Ahttps://app\.paper\.design/file/([0-9A-HJKMNP-TV-Z]{26})/([A-Za-z0-9_-]{1,128})/([A-Za-z0-9_-]{1,128})/?(?:[?#][^\s]*)?\z");
        return m.Success ? (m.Groups[1].Value, m.Groups[2].Value, m.Groups[3].Value) : null;
    }

    internal static bool Fresh(long? deadline, long now) =>
        deadline is long end && end > now && end <= now + 45000;

    internal static Result Execute(Request request, ICanvas canvas, Action wait, Func<long>? now = null)
    {
        now ??= () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (request.Op is not ("inspect" or "replace")) return new("invalid");
        if (request.Op == "replace" && !Fresh(request.ExpiresAt, now())) return new("expired");
        var before = canvas.Inspect();
        if (!Valid(before.Text) || !before.FullSelection) return new("select-entire-text");
        if (request.Op == "inspect") return new("selected", before);
        if (!Valid(request.Text)) return new("invalid-text");
        if (before != request.Expected) return new("selection-changed");
        var text = request.Text!;
        if (before.Text == text) return new("unchanged", before, EditorMatches: true);
        if (canvas.Inspect() != before) return new("selection-changed");
        if (!Fresh(request.ExpiresAt, now())) return new("expired");
        // One transaction, no retries. An interrupted input can have already
        // changed the layer. Never send a second batch on readback failure.
        int sent = canvas.Send(before, text, request.ExpiresAt!.Value);
        if (sent == 0) return new("input-refused");
        if (sent != text.Length * 2) return new("partial-input", InputSent: true);
        for (int attempt = 0; attempt < 6; attempt++)
        {
            wait();
            Selection after;
            try { after = canvas.Inspect(); }
            catch { return new("unverified", InputSent: true); }
            if ((after with { Text = before.Text, FullSelection = true }) != before)
                return new("editor-changed", InputSent: true);
            if (after.Text == text) return new("matched", after, true, true);
        }
        return new("unverified", InputSent: true);
    }
}

internal static class Wire
{
    internal static void ConfigureConsole()
    {
        Console.InputEncoding = new UTF8Encoding(false, true);
        Console.OutputEncoding = new UTF8Encoding(false);
    }

    static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    public static string Process(string? line, ICanvas canvas, Action wait)
    {
        if (line is null || line.Length > 16384) throw new InvalidOperationException();
        var request = JsonSerializer.Deserialize<Request>(line, Json) ?? throw new InvalidOperationException();
        return JsonSerializer.Serialize(Commands.Execute(request, canvas, wait), Json);
    }
}
