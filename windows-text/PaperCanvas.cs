using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace PaperLocal.Text;

// Opt-in Windows product adapter. Only a foreground Paper design is eligible.
// Never launch, switch, focus, navigate or dismiss an application.
internal sealed class PaperCanvas : ICanvas
{
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hwnd, out uint pid);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint count, [In] UnicodeKeys.Packet[] packets, int size);

    static readonly TreeWalker Walker = TreeWalker.ControlViewWalker;
    static string Runtime(AutomationElement el) => string.Join(".", el.GetRuntimeId());
    static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException("Unverified Paper text editor");
    }

    static (nint h, int pid) Foreground()
    {
        var h = GetForegroundWindow();
        Require(h != 0);
        GetWindowThreadProcessId(h, out uint pid);
        using var process = Process.GetProcessById(checked((int)pid));
        var installed = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Paper", "Paper.exe");
        Require(string.Equals(installed, process.MainModule?.FileName, StringComparison.OrdinalIgnoreCase));
        return (h, process.Id);
    }

    static bool Inside(AutomationElement element, AutomationElement root)
    {
        for (int i = 0; i < 32 && element is not null; i++, element = Walker.GetParent(element))
            if (Automation.Compare(element, root)) return true;
        return false;
    }

    static IEnumerable<AutomationElement> Children(AutomationElement parent)
    {
        int count = 0;
        for (var item = Walker.GetFirstChild(parent); item != null; item = Walker.GetNextSibling(item))
        {
            Require(++count <= 4096);
            yield return item;
        }
    }

    static bool ExactSelection(AutomationElement doc, AutomationElement editor, AutomationElement leaf, string expected)
    {
        // Document text is never read in full. A second identical string
        // elsewhere on the canvas cannot satisfy the endpoint checks.
        foreach (var owner in new[] { editor, doc })
        {
            if (!owner.TryGetCurrentPattern(TextPattern.Pattern, out object obj)) continue;
            var pattern = (TextPattern)obj;
            try
            {
                var ranges = pattern.GetSelection();
                if (ranges.Length != 1 || ranges[0].GetText(513) != expected) continue;
                var bounds = owner == editor ? pattern.DocumentRange : pattern.RangeFromChild(leaf);
                if (ranges[0].CompareEndpoints(TextPatternRangeEndpoint.Start, bounds, TextPatternRangeEndpoint.Start) == 0 &&
                    ranges[0].CompareEndpoints(TextPatternRangeEndpoint.End, bounds, TextPatternRangeEndpoint.End) == 0)
                    return true;
            }
            catch (InvalidOperationException) { }
            catch (ArgumentException) { }
        }
        return false;
    }

    static Role RoleOf(AutomationElement el)
    {
        var type = el.Current.ControlType;
        if (type == ControlType.Text) return Role.Text;
        if (type == ControlType.Group) return Role.Group;
        if (type == ControlType.Button) return Role.Button;
        return Role.Other;
    }

    public Selection Inspect()
    {
        var (hwnd,pid) = Foreground();
        var window = AutomationElement.FromHandle(hwnd);
        var focus = AutomationElement.FocusedElement;
        Require(Inside(focus, window) && !focus.Current.IsPassword);
        var documents = window.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Document),
            new PropertyCondition(AutomationElement.AutomationIdProperty,"RootWebArea")));
        var doc = documents.Cast<AutomationElement>().Single(e => !e.Current.IsOffscreen && Inside(focus,e));
        var location = ((ValuePattern)doc.GetCurrentPattern(ValuePattern.Pattern)).Current.Value;
        var address = Commands.Address(location) ?? throw new InvalidOperationException();
        var root = doc.FindFirst(TreeScope.Descendants,new AndCondition(
            new PropertyCondition(AutomationElement.AutomationIdProperty,"root"),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Group)));
        Require(root != null && !root.Current.IsOffscreen);
        // In the canvas root the static text rows precede the single open
        // editor group, which in turn directly precedes the first toolbar button.
        var (editor, leaf) = EditorShape.Locate(Children(root!), RoleOf, Children);
        Require(!editor.Current.IsOffscreen && editor.Current.IsEnabled && Inside(focus, editor));
        Require(!leaf.Current.IsOffscreen);
        var text = leaf.Current.Name;
        Require(Commands.Valid(text));
        var full = ExactSelection(doc, editor, leaf, text);
        Require(GetForegroundWindow() == hwnd && Inside(AutomationElement.FocusedElement, editor));
        return new(hwnd.ToInt64(), pid, Runtime(doc), Runtime(editor), address.file,
            address.page, address.anchor, text, full);
    }

    public int Send(Selection before, string text, long expiresAt)
    {
        var packets = UnicodeKeys.Encode(text);
        if (Foreground() != ((nint)before.Window, before.Process)) return 0;
        // Ctrl, Shift, Alt and either system modifier must all be released.
        if (new[]{0x10,0x11,0x12,0x5B,0x5C}.Any(k => GetAsyncKeyState(k) < 0)) return 0;
        var focus = AutomationElement.FocusedElement;
        if (focus is null || !HasEditor(focus, before.Editor)) return 0;
        if (!Commands.Fresh(expiresAt, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) ||
            GetForegroundWindow() != (nint)before.Window) return 0;
        return (int)SendInput((uint)packets.Length, packets, Marshal.SizeOf<UnicodeKeys.Packet>());
    }

    static bool HasEditor(AutomationElement focus, string editor)
    {
        for (int i = 0; i < 32 && focus is not null; i++, focus = Walker.GetParent(focus))
            if (Runtime(focus) == editor) return true;
        return false;
    }
}
