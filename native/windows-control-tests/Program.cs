using System.Diagnostics;

using System.Windows.Automation;
using System.Windows.Threading;

internal static class Program
{
    static void Check(bool ok) { if (!ok) throw new Exception("Unexpected inspector result"); }
    static void Fixture()
    {
        var panel = new System.Windows.Controls.StackPanel();
        foreach (var initial in new[] { "373", "-87", "-87" })
            panel.Children.Add(new System.Windows.Controls.TextBox
            {
                Text = initial,
                IsReadOnly = panel.Children.Count == 2
            });
        var row = new System.Windows.Controls.Primitives.ToggleButton { Content = "Flex row", IsChecked = true };
        var column = new System.Windows.Controls.Primitives.ToggleButton { Content = "Flex column" };
        row.Checked += (_, _) => column.IsChecked = false;
        column.Checked += (_, _) => row.IsChecked = false;
        panel.Children.Add(row);
        panel.Children.Add(column);
        var clip = new System.Windows.Controls.CheckBox { Content = "Clip content" };
        panel.Children.Add(clip);
        var host = new System.Windows.Window
        {
            Left = -20000,
            Top = -20000,
            Width = 240,
            Height = 200,
            ShowActivated = false,
            ShowInTaskbar = false,
            Content = panel,
            WindowStyle = System.Windows.WindowStyle.None
        };
        host.Show();
        var dispatcher = Dispatcher.CurrentDispatcher;
        dispatcher.InvokeAsync(() => Console.WriteLine(new System.Windows.Interop.WindowInteropHelper(host).Handle),
            DispatcherPriority.ApplicationIdle);
        _ = Task.Run(() =>
        {
            while (Console.ReadLine() is string op)
            {
                var result = dispatcher.Invoke(() => op == "toggles" ?
                    $"{row.IsChecked} {column.IsChecked} {clip.IsChecked}" :
                    string.Join(" ", panel.Children.OfType<System.Windows.Controls.TextBox>().Select(c => c.Text)));
                Console.WriteLine(result);
            }
            dispatcher.BeginInvokeShutdown(DispatcherPriority.Normal);
        });
        Dispatcher.Run();
    }
    static void Reject(Action attempt)
    {
        try { attempt(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("Unexpected write");
    }
    static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    [STAThread]
    public static void Main(string[] args)
    {
        if (args.Length != 0) { Fixture(); return; }
        using var child = Process.Start(new ProcessStartInfo(Environment.ProcessPath!)
        {
            ArgumentList = { typeof(Program).Assembly.Location, "fixture" },
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
        })!;
        try
        {
            string Read() => child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(30)).GetAwaiter().GetResult()!;
            var host = AutomationElement.FromHandle((nint)long.Parse(Read()));
            var controls = host.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit)).Cast<AutomationElement>().ToArray();
            Check(controls.Length == 3 && controls.All(c => c.Current.ProcessId == child.Id));
            void Verify(string expected)
            {
                child.StandardInput.WriteLine("read");
                child.StandardInput.Flush();
                Check(Read() == expected);
            }
            Row Edit(int index)
            {
                var e = controls[index];
                var pattern = (ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern);
                return new Row("Edit", e.Current.Name, pattern.Current.Value, !pattern.Current.IsReadOnly,
                    string.Join(".", e.GetRuntimeId()), false);
            }
            Row Label(string role, string name = "") => new(role, name, null, false, Guid.NewGuid().ToString(), false);
            Row Resolve(string desired) => Inspector.Resolve(new List<Row>{
                Label("Text","Pages"),Label("Button","What’s new"),Label("Group"),Label("Text","X"),Edit(0),
                Label("Group"),Label("Text","Y"),Edit(1)
            }, "Y", desired);
            void Fresh() => Check(!child.HasExited && controls[1].Current.ProcessId == child.Id);
            Verify("373 -87 -87");
            var initial = Resolve("-88.5");
            Reject(() => InspectorWriter.Set(controls[0], initial, "-88.5", Now() + 30000, Fresh));
            Reject(() => InspectorWriter.Set(controls[1], initial, "-88.5", Now() - 1, Fresh));
            Reject(() => InspectorWriter.Set(controls[2], Edit(2) with { Writable = true }, "-88.5", Now() + 30000, Fresh));
            int checks = 0;
            Reject(() => InspectorWriter.Set(controls[1], initial, "-88.5", Now() + 30000, () =>
            {
                if (++checks == 2) throw new InvalidOperationException();
            }));
            Verify("373 -87 -87");
            InspectorWriter.Set(controls[1], initial, "-88.5", Now() + 30000, Fresh);
            Verify("373 -88.5 -87");
            Check(Edit(1).Value == "-88.5");
            Reject(() => InspectorWriter.Set(controls[1], initial, "-90", Now() + 30000, Fresh));
            Verify("373 -88.5 -87");
            InspectorWriter.Set(controls[1], Resolve("-87"), "-87", Now() + 30000, Fresh);
            Verify("373 -87 -87");
            Console.WriteLine("Cross-process UIA edit, independent readback, restore and five rejection cases passed.");
            var buttons = host.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsTogglePatternAvailableProperty, true))
                .Cast<AutomationElement>().ToDictionary(e => e.Current.Name);
            Row Button(string name)
            {
                var e = buttons[name];
                Check(e.Current.ProcessId == child.Id);
                var state = ((TogglePattern)e.GetCurrentPattern(TogglePattern.Pattern)).Current.ToggleState;
                return new Row(e.Current.ControlType.ProgrammaticName.Split('.').Last(), name, null, true,
                    string.Join(".", e.GetRuntimeId()), false, Toggled: state == ToggleState.On);
            }
            void Set(string field, string desired)
            {
                var target = Inspector.Resolve(new List<Row>{Label("Text","Pages"),Label("Button","What’s new"),
                    Label("Text","Flex"),Label("Button","Remove flex"),Button("Flex row"),Button("Flex column"),
                    Button("Clip content")}, field, desired);
                InspectorWriter.Set(buttons[target.Name], target, desired, Now() + 30000, Fresh);
            }
            void State(string expected)
            {
                child.StandardInput.WriteLine("toggles");
                child.StandardInput.Flush();
                Check(Read() == expected);
            }
            State("True False False");
            Set("FlexDirection", "column");
            Set("Overflow", "hidden");
            State("False True True");
            Reject(() => Set("Overflow", "hidden"));
            Reject(() => Set("FlexDirection", "column"));
            State("False True True");
            Set("Overflow", "visible");
            Set("FlexDirection", "row");
            State("True False False");
            Console.WriteLine("Cross-process Flex and clip toggles, duplicate rejection and restore passed.");
        }
        finally
        {
            child.StandardInput.Close();
            if (!child.WaitForExit(30000)) throw new TimeoutException("Inspector test process did not exit");
        }
    }
}
