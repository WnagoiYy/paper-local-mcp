using System.Globalization;
using System.Text.RegularExpressions;

internal record Row(string Role, string Name, string? Value, bool Writable, string Key, bool Selected,
    string? TreeParent = null, string? TreeRoot = null, bool? Toggled = null);

// Resolve semantic fields a second time inside the native process.
// Neither arbitrary UIA selectors nor caller-provided indexes are accepted.
internal static class Inspector
{
    static void Require(bool ok) { if (!ok) throw new InvalidOperationException(); }
    static bool Numeric(Row row) => Regex.IsMatch(row.Value ?? "", @"\A[0-9]+(?:\.[0-9]+)?\z");
    public static Row Resolve(List<Row> rows, string field, string value)
    {
        int end = rows.FindIndex(r => r.Role == "Button" && r.Name is "What’s new" or "What's new");
        Require(end > 0);
        var controls = rows.Skip(end + 1).ToArray();
        Row[] Section(string role, string name)
        {
            var header = controls.Single(r => r.Role == role && r.Name == name);
            var body = controls.Skip(Array.IndexOf(controls, header) + 1)
                .TakeWhile(r => r.Role is not ("Text" or "CheckBox" or "Menu" or "Window")
                    && !(r.Role == "Button" && r.Name == "Font style")).ToArray();
            Require(body.Length <= 60);
            if (name == "Flex") Require(body.Any(r => r.Role == "Button" && r.Name == "Remove flex"));
            return body.Where(r => r.Role == "ComboBox").ToArray();
        }
        Row target;
        switch (field)
        {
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
