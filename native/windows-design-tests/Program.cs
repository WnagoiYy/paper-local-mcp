// Exercise the actual native field resolver without opening a window or sending input.
static Row Label(string label, string role = "Text") => new(role, label, null, false, Guid.NewGuid().ToString(), false);
static Row Box(string key, string value, string label = "") => new("ComboBox", label, value, true, key, false);
var rows = new List<Row>{
    Label("Pages"),Label("Fill"),Label("What’s new","Button"),
    Box("w","240","Width"),Box("h","42","Height"),Box("layer","100%","Opacity"),
    Label("Fill"),Box("fill","AABBCC"),Box("alpha","60%","Color opacity"),
    Label("Outline"),Box("outline","FF0000"),Box("outlineAlpha","80%","Color opacity"),
    Label("Radius"),Box("radius","8"),Label("Flex"),Label("Remove flex","Button"),
    Box("gap","4"),Box("x","12"),Box("y","14"),
    Label("Font style","Button"),Box("size","16"),Box("line","24"),Box("track","0%")
};
var valid = new[]{("Width","w"),("Height","h"),("Opacity","layer"),("Fill","fill"),("FillOpacity","alpha"),
    ("BorderRadius","radius"),("Gap","gap"),("PaddingX","x"),("PaddingY","y"),("FontSize","size"),("LineHeight","line")};
foreach (var (field, key) in valid)
{
    string value = field == "Fill" ? "0425AA" : "24";
    if (Inspector.Resolve(rows, field, value).Key != key) throw new Exception(field);
    Reject(rows, field, "-1");
    Reject(rows, field, "99999999");
    Reject(rows.Select(r => r.Key == key ? r with { Writable = false } : r).ToList(), field, value);
}
Reject(rows, "Opacity", "101");
Reject(rows, "Fill", "ff00");
Reject(rows, "Outline", "00FF00");
Reject(rows.Append(Label("Fill")).ToList(), "Fill", "00FF00");
Reject(rows.Where(r => r.Name != "Remove flex").ToList(), "Gap", "4");
Reject(rows.Where(r => r.Key != "alpha").ToList(), "FillOpacity", "90");
var coords = rows.Concat(new[] {
    Label("", "Group"), Label("X"), new Row("Edit", "", "373", true, "left", false),
    Label("", "Group"), Label("Y"), new Row("Edit", "", "-87", true, "top", false)
}).ToList();
if (Inspector.Resolve(coords, "Y", "-88.5").Key != "top" || Inspector.Resolve(coords,"X","100000").Key != "left")
    throw new Exception("Wrong coordinate control");
if (Inspector.PreviewTargets(coords).Count != 13) throw new Exception("Missing preview target");
Reject(coords, "X", "100000.1");
Reject(coords, "Y", "-100001");
Reject(coords, "Y", "-1px");
Reject(coords.Append(Label("X")).ToList(), "Y", "0");
Reject(coords.Where(r => r.Key != "top").ToList(), "X", "0");
Reject(coords.Select(r => r.Key == "left" ? r with { Writable = false } : r).ToList(), "X", "0");
Console.WriteLine("13 native inspector targets and invalid, read-only, duplicate and missing control cases passed");
static void Reject(List<Row> rows, string field, string value)
{
    try { Inspector.Resolve(rows, field, value); }
    catch (InvalidOperationException) { return; }
    throw new Exception("Unexpected target: " + field);
}
