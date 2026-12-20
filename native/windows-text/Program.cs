using PaperLocal.Text;

Wire.ConfigureConsole();
try
{
    if (args.Length != 0 || !Console.IsInputRedirected || !Console.IsOutputRedirected)
        throw new InvalidOperationException();
    Console.WriteLine(Wire.Process(Console.ReadLine(), new PaperCanvas(), () => Thread.Sleep(100)));
}
catch
{
    // Do not log desktop contents, UIA diagnostics, window titles or request text.
    Console.WriteLine("{\"status\":\"not-verified\"}");
}
