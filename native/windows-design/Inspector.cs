using System.Globalization;
using System.Text.RegularExpressions;

internal record Row(string Role, string Name, string? Value, bool Writable, string Key, bool Selected,
    string? TreeParent = null, string? TreeRoot = null, bool? Toggled = null);

// Resolve semantic fields a second time inside the native process.
// Neither arbitrary UIA selectors nor caller-provided indexes are accepted.
internal static class Inspector
{
    static void Require(bool ok) { if (!ok) throw new InvalidOperationException(); }
    public static Dictionary<string,string> PreviewTargets(List<Row> rows)
    {
        var targets = new Dictionary<string,string>();
        foreach (var name in new[] { "X", "Y", "Width", "Height", "Opacity", "Fill", "FillOpacity",
            "BorderRadius", "Gap", "PaddingX", "PaddingY", "FontSize", "LineHeight" })
        {
            try { targets[name] = Resolve(rows, name, name == "Fill" ? "000000" : "1").Key; }
            catch (InvalidOperationException) { /* Missing or ambiguous control. */ }
        }
        foreach (var (key, field, value) in new[] { ("FlexRow","FlexDirection","row"),
            ("FlexColumn","FlexDirection","column"), ("Overflow","Overflow","hidden") })
        {
            try { targets[key] = Resolve(rows, field, value).Key; }
            catch (InvalidOperationException) { }
        }
        return targets;
    }
    static bool Numeric(Row row) => Regex.IsMatch(row.Value ?? "", @"\A[0-9]+(?:\.[0-9]+)?\z");
    public static Row Resolve(List<Row> rows, string field, string value)
    {
        int end = rows.FindIndex(r => r.Role == "Button" && r.Name is "What’s new" or "What's new");
        Require(end > 0);
        var controls = rows.Skip(end + 1).ToArray();
        Row[] Section(string role, string name, bool all = false)
        {
            var header = controls.Single(r => r.Role == role && r.Name == name);
            var body = controls.Skip(Array.IndexOf(controls, header) + 1)
                .TakeWhile(r => r.Role is not ("Text" or "CheckBox" or "Menu" or "Window")
                    && !(r.Role == "Button" && r.Name == "Font style")).ToArray();
            Require(body.Length <= 60);
            if (name == "Flex") Require(body.Any(r => r.Role == "Button" && r.Name == "Remove flex"));
            return all ? body : body.Where(r => r.Role == "ComboBox").ToArray();
        }
        Row target;
        switch (field)
        {
            case "FlexDirection":
                Require(value is "row" or "column");
                var layout = Section("Text", "Flex", true);
                var row = layout.Single(r => r.Role == "Button" && r.Name == "Flex row");
                var column = layout.Single(r => r.Role == "Button" && r.Name == "Flex column");
                Require(row.Toggled.HasValue && column.Toggled.HasValue && row.Toggled != column.Toggled);
                target = value == "row" ? row : column;
                break;
            case "Overflow":
                Require(value is "hidden" or "visible");
                target = controls.Single(r => r.Role == "CheckBox" && Regex.IsMatch(r.Name, @"\AClip content(?:\s|\z)"));
                Require(target.Toggled.HasValue);
                break;
            case "X":
            case "Y":
                Row Axis(string label)
                {
                    var header = controls.Single(r => r.Role == "Text" && r.Name == label);
                    var i = Array.IndexOf(controls, header);
                    Require(i > 0 && controls[i - 1].Role == "Group" && i + 1 < controls.Length);
                    var edit = controls[i + 1];
                    Require(edit.Role == "Edit" && edit.Name == "" && Regex.IsMatch(edit.Value ?? "", @"\A-?[0-9]{1,8}(?:\.[0-9]{1,8})?\z"));
                    return edit;
                }
                var x = Axis("X");
                var y = Axis("Y");
                Require(Array.IndexOf(controls, y) == Array.IndexOf(controls, x) + 3);
                target = field == "X" ? x : y;
                break;
            case "Width":
            case "Height":
            case "Opacity":
                target = controls.Single(r => r.Role == "ComboBox" && r.Name == field);
                break;
            case "Fill":
            case "FillOpacity":
                var paint = Section("Text", "Fill");
                var hex = paint.Single(r => r.Name == "" && Regex.IsMatch(r.Value ?? "", @"\A[0-9a-fA-F]{6}\z"));
                var alpha = paint.SingleOrDefault(r => r.Name == "Color opacity");
                Require(paint.Length == (alpha == null ? 1 : 2));
                target = field == "Fill" ? hex : alpha ?? throw new InvalidOperationException();
                break;
            case "BorderRadius":
                target = Section("Text", "Radius").Single();
                break;
            case "Gap":
            case "PaddingX":
            case "PaddingY":
                var flex = Section("Text", "Flex");
                Require(flex.Length == 3 && flex.All(Numeric));
                target = flex[field == "Gap" ? 0 : field == "PaddingX" ? 1 : 2];
                break;
            case "FontSize":
            case "LineHeight":
                var font = Section("Button", "Font style");
                Require(font.Length == 3 && Numeric(font[0]));
                target = font[field == "FontSize" ? 0 : 1];
                break;
            default: throw new InvalidOperationException();
        }
        Require(target.Writable && rows.Count(r => r.Key == target.Key) == 1);
        if (field is "FlexDirection" or "Overflow") return target;
        if (field is "X" or "Y")
        {
            Require(Regex.IsMatch(value, @"\A-?[0-9]{1,6}(?:\.[0-9]{1,6})?\z"));
            Require(decimal.Parse(value, CultureInfo.InvariantCulture) is >= -100000 and <= 100000);
            return target;
        }
        if (field == "Fill")
        {
            Require(Regex.IsMatch(value, @"\A[0-9a-fA-F]{6}\z"));
            return target;
        }
        var percent = field is "Opacity" or "FillOpacity";
        Require(Numeric(target) || (percent && Regex.IsMatch(target.Value ?? "", @"\A[0-9]+(?:\.[0-9]+)?%\z")));
        Require(Regex.IsMatch(value, @"\A[0-9]{1,4}(?:\.[0-9]{1,6})?\z"));
        var n = decimal.Parse(value, CultureInfo.InvariantCulture);
        Require(field switch
        {
            "Width" or "Height" => n is >= 1 and <= 8192,
            "FontSize" => n is >= 1 and <= 512,
            "LineHeight" => n is >= 1 and <= 1024,
            "Opacity" or "FillOpacity" => n is >= 0 and <= 100,
            _ => n is >= 0 and <= 4096
        });
        return target;
    }
}
