using System.Windows.Automation;

internal static class InspectorWriter
{
    static void Check(bool ok) { if (!ok) throw new InvalidOperationException(); }

    // The caller verifies the Paper process, active document, selection, focus,
    // ownership and visibility. This final check binds the value to the exact
    // control resolved from the reviewed inspector rows.
    public static void Set(AutomationElement target, Row before, string value, long? deadline, Action fresh)
    {
        fresh();
        var control = target.Current;
        Check(before.Writable && control.IsEnabled && !control.IsPassword &&
            control.Name == before.Name && string.Join(".", target.GetRuntimeId()) == before.Key &&
            control.ControlType.ProgrammaticName == "ControlType." + before.Role);
        void Ready()
        {
            fresh();
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            Check(deadline > now && deadline <= now + 45000);
        }
        if (before.Role is "Button" or "CheckBox")
        {
            bool desired = before.Role == "Button" || value == "hidden";
            Check(before.Toggled == !desired);
            var toggle = (TogglePattern)target.GetCurrentPattern(TogglePattern.Pattern);
            Ready();
            Check(toggle.Current.ToggleState == (desired ? ToggleState.Off : ToggleState.On));
            toggle.Toggle();
            return;
        }
        var writer = (ValuePattern)target.GetCurrentPattern(ValuePattern.Pattern);
        Check(!writer.Current.IsReadOnly && writer.Current.Value == before.Value);
        Ready();
        writer.SetValue(value);
    }
}
