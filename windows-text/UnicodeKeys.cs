using System.Runtime.InteropServices;

namespace PaperLocal.Text;

internal static class UnicodeKeys
{
    // Win64 INPUT contains a union the size of MOUSEINPUT. The keyboard
    // case starts at offset 8, including wVk = 0 and zero dwExtraInfo.
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    internal struct Packet
    {
        [FieldOffset(0)] public uint Type;
        [FieldOffset(8)] public ushort VirtualKey;
        [FieldOffset(10)] public ushort Scan;
        [FieldOffset(12)] public uint Flags;
    }

    internal static Packet[] Encode(string text)
    {
        if (!Commands.Valid(text)) throw new ArgumentException("Invalid text");
        var packets = new Packet[text.Length * 2];
        int n = 0;
        foreach (char unit in text)
        {
            packets[n++] = new Packet { Type = 1, Scan = unit, Flags = 4 };
            packets[n++] = new Packet { Type = 1, Scan = unit, Flags = 6 };
        }
        return packets;
    }
}
