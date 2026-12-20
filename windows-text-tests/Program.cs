using System.Runtime.InteropServices;
using System.Text.Json;
using PaperLocal.Text;

// This project deliberately does not reference PaperCanvas or any Windows APIs.
var file = new string('0',26);
var url = "https://app.paper.design/file/" + file + "/Pa4/abc-1";
var baseline = new Selection(17, 42, "2.4", "2.7", file, "Pa4", "abc-1", "01", true);
if (args is ["--wire-test"])
{
    Wire.ConfigureConsole();
    var input = Console.ReadLine()!;
    using var messageIn = JsonDocument.Parse(input);
    var after = messageIn.RootElement.TryGetProperty("text", out var t)
        ? baseline with {Text=t.GetString()!, FullSelection=false} : baseline;
    Console.WriteLine(Wire.Process(input, new FakeCanvas(baseline,baseline,after), ()=>{}));
    return;
}
var next = "海上日出 🌅 06:42 · e\u0301";
var command = new Request("replace",baseline,next,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+44000);
var checks = 0;
void Check(bool condition)
{
    if (!condition) throw new Exception("Failed check " + checks);
    checks++;
}
Result Run(FakeCanvas canvas,Request? request=null) =>
    Commands.Execute(request ?? command,canvas,()=>{});
// Sanitized representation of a Paper canvas with two identical visible labels.
var label = new Element(Role.Text, "01");
var editable = new Element(Role.Text, "01");
var editor = new Element(Role.Group, "", editable);
var button = new Element(Role.Button, "");
var field = new Element(Role.Other, "01");
var located = EditorShape.Locate(new[]{label, label, editor, button}, e=>e.Type, e=>e.Children);
Check(ReferenceEquals(located.editor, editor) && ReferenceEquals(located.leaf, editable));
foreach(var shape in new[]{
    new[]{label,button},new[]{label,editor},new[]{editor,editor,button},
    new[]{label,field,button},new[]{new Element(Role.Group,"",field),button},
    new[]{new Element(Role.Group,"",label,editable),button}, new[]{new Element(Role.Group,""),button}
})
{
    try { EditorShape.Locate(shape,e=>e.Type,e=>e.Children); Check(false); }
    catch(InvalidOperationException){ Check(true); }
}
Check(Commands.Address(url)==(file,"Pa4","abc-1"));
foreach(var invalid in new[]{url+"/more", url.Replace("https:", "http:"),url.Replace("design/", "design.example/"),url.Split("Pa4")[0],url.Replace("file/", "files/")})
    Check(Commands.Address(invalid)==null);
Check(Marshal.SizeOf<UnicodeKeys.Packet>()==40);
var packets=UnicodeKeys.Encode(next);
Check(packets.Length==next.Length*2);
for(int i=0;i<packets.Length;i++)
{
    var key=packets[i];
    Check(key.Type==1 && key.VirtualKey==0 && key.Scan==next[i/2] && key.Flags==(i%2==0?4:6));
}
foreach(var invalid in new[]{"", "\t", "a\rb", "a\nb", "a\u2028b", "a\0b", "\uD800", new string('a',513)})
{
    var canvas=new FakeCanvas(baseline);
    Check(!Run(canvas,command with { Text = invalid }).InputSent && canvas.Sent==0);
}
foreach(var changed in new[]{
    baseline with {Window=33},baseline with {Process=1},baseline with {Document="9.1"},
    baseline with {Editor="2.8"},baseline with {PageId="Pa2"},baseline with {Anchor="B"},
    baseline with {FileId="other"},baseline with {Text="02"},baseline with {FullSelection=false}
}){
    var c = new FakeCanvas(baseline,changed);
    Check(Run(c).Status=="selection-changed" && c.Sent==0);
}
var partial=new FakeCanvas(baseline with {FullSelection=false});
Check(Run(partial).Status=="select-entire-text" && partial.Sent==0);
var stale=new FakeCanvas(baseline);
foreach(long? deadline in new long?[]{null, 1, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+90000})
    Check(Run(stale,command with {ExpiresAt=deadline}).Status=="expired" && stale.Sent==0);
var clock = 100L;
Check(Commands.Execute(command with {ExpiresAt=101},stale,()=>{},()=>clock++).Status=="expired" && stale.Sent==0);
Check(Run(stale, command with {Expected = null}).Status=="selection-changed" && stale.Sent==0);
var same=new FakeCanvas(baseline);
Check(Run(same,command with {Text="01"}).Status=="unchanged" && same.Sent==0);
var ok=new FakeCanvas(baseline,baseline,baseline,baseline with {Text=next,FullSelection=false});
var result=Run(ok);
Check(result.EditorMatches && !result.Persisted && result.InputSent && ok.Sent==1 && ok.Value==next);
var drift=new FakeCanvas(baseline,baseline,baseline with {Text=next,Editor="other"});
Check(Run(drift).Status=="editor-changed" && drift.Sent==1);
var failed=new FakeCanvas(baseline);
Check(Run(failed).Status=="unverified" && failed.Sent==1);
var shortInput=new FakeCanvas(baseline){Writes=1};
Check(Run(shortInput).Status=="partial-input" && shortInput.Sent==1);
var refused=new FakeCanvas(baseline){Writes=0};
Check(Run(refused).Status=="input-refused" && refused.Sent==1);
var wireCanvas=new FakeCanvas(baseline,baseline,baseline,baseline with { Text=next, FullSelection=false });
using var inspect=JsonDocument.Parse(Wire.Process("""{"op":"inspect"}""",wireCanvas,()=>{}));
var selected=inspect.RootElement.GetProperty("selection");
Check(selected.GetProperty("fullSelection").GetBoolean() && selected.GetProperty("fileId").GetString()==file);
var message=JsonSerializer.Serialize(new { op="replace", expected=selected, text=next, expiresAt=command.ExpiresAt });
using var receipt=JsonDocument.Parse(Wire.Process(message,wireCanvas,()=>{}));
var ack=receipt.RootElement;
Check(ack.GetProperty("editorMatches").GetBoolean() && ack.GetProperty("inputSent").GetBoolean() &&
    !ack.GetProperty("persisted").GetBoolean() && ack.GetProperty("selection").GetProperty("text").GetString()==next);
foreach(var bad in new[]{"""{"Op":"inspect"}""", """{"op":"replace","keys":["x"]}""", """{"op":"replace","expiresAt":"123"}"""})
{
    try { Wire.Process(bad,wireCanvas,()=>{}); Check(false); }
    catch(JsonException) { Check(wireCanvas.Sent==1); }
}
Console.WriteLine($"{checks} checks passed in a simulated canvas. No desktop input.");

internal record Element(Role Type, string Name, params Element[] Children);
internal sealed class FakeCanvas(params Selection[] states): ICanvas
{
    int index;
    public int Sent;
    public string? Value;
    public int? Writes;
    public Selection Inspect()=>states[Math.Min(index++,states.Length-1)];
    public int Send(Selection before,string text,long expiresAt)
    {
        Sent++;
        Value=text;
        return Writes??(text.Length*2);
    }
}
