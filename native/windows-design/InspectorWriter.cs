using System.Windows.Automation;

internal static class InspectorWriter
{
    static void Check(bool ok) { if (!ok) throw new InvalidOperationException(); }

    // The caller verifies the Paper process, active document, selection, focus,
    // ownership and visibility. This final check binds the value to the exact
    // control resolved from the reviewed inspector rows.
    public static void Set(AutomationElement target, Row before, string value, long? deadline, Action fresh)
    {
        var writer = (ValuePattern)target.GetCurrentPattern(ValuePattern.Pattern);
        fresh();
        var control = target.Current;
        Check(before.Writable && control.IsEnabled && !control.IsPassword &&
            control.Name == before.Name && string.Join(".", target.GetRuntimeId()) == before.Key &&
            control.ControlType == (before.Role == "Edit" ? ControlType.Edit : ControlType.ComboBox) &&
            !writer.Current.IsReadOnly && writer.Current.Value == before.Value);
        fresh();
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Check(deadline > now && deadline <= now + 45000);
        writer.SetValue(value);
    }
}
