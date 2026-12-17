// soc-forge-run.exe — runs a console tool with a real (hidden) console attached.
//
// Why this exists: the flash engine only runs its command-line mode when the
// process owns a real console window. Without one it falls back to its
// full-screen interactive menu, which sits there forever waiting for a keypress.
// Electron apps have no console, so every backend call used to land in that
// menu and look like a frozen "connecting…" step.
//
// This shim drops any inherited console (including the pseudo-console a
// terminal hands down), allocates a real one, hides its window, and starts the
// tool attached to it. The parent's stdout/stderr pipes are kept so output
// still streams live, and the tool's exit code is passed straight through.
//
// usage: soc-forge-run.exe <exe> [args...]

using System;
using System.Runtime.InteropServices;
using System.Text;

internal static class ShelbyRun
{
    private const int STD_INPUT_HANDLE = -10;
    private const int STD_OUTPUT_HANDLE = -11;
    private const int STD_ERROR_HANDLE = -12;

    private const uint GENERIC_READ = 0x80000000;
    private const uint GENERIC_WRITE = 0x40000000;
    private const uint FILE_SHARE_READ = 0x00000001;
    private const uint FILE_SHARE_WRITE = 0x00000002;
    private const uint OPEN_EXISTING = 3;
    private const uint FILE_ATTRIBUTE_NORMAL = 0x80;

    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint HANDLE_FLAG_INHERIT = 0x00000001;
    private const int SW_HIDE = 0;
    private const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public bool bInheritHandle;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeConsole();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AllocConsole();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetConsoleWindow();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetFileType(IntPtr hFile);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode,
        ref SECURITY_ATTRIBUTES lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes,
        IntPtr hTemplateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags,
        IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    private static bool Debug { get { return Environment.GetEnvironmentVariable("SHELBY_RUN_DEBUG") == "1"; } }

    private static void Trace(string text)
    {
        if (Debug) Console.Error.WriteLine("[shim] " + text);
    }

    private static string Quote(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
        var sb = new StringBuilder("\"");
        for (var i = 0; i < value.Length; i++)
        {
            var backslashes = 0;
            while (i < value.Length && value[i] == '\\') { backslashes++; i++; }
            if (i == value.Length)
            {
                sb.Append('\\', backslashes * 2);
                break;
            }
            if (value[i] == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
            }
            else
            {
                sb.Append('\\', backslashes);
                sb.Append(value[i]);
            }
        }
        sb.Append('"');
        return sb.ToString();
    }

    private static int Main(string[] argv)
    {
        if (argv.Length == 0)
        {
            Console.Error.WriteLine("soc-forge-run: no executable given");
            return 2;
        }

        // Capture the parent's pipes before touching consoles: GetStdHandle
        // starts reporting console handles once a console is attached.
        var stdout = GetStdHandle(STD_OUTPUT_HANDLE);
        var stderr = GetStdHandle(STD_ERROR_HANDLE);
        Trace("stdoutType=" + GetFileType(stdout) + " stderrType=" + GetFileType(stderr));

        // Drop whatever console we inherited. A pseudo-console handed down by a
        // terminal is not good enough — the engine only takes its command-line
        // path when the console has a real window.
        FreeConsole();
        var allocated = AllocConsole();
        Trace("allocConsole=" + allocated + (allocated ? "" : " err=" + Marshal.GetLastWin32Error()));

        var window = GetConsoleWindow();
        if (window != IntPtr.Zero) ShowWindow(window, SW_HIDE);
        Trace("consoleWindow=" + (window != IntPtr.Zero));

        // The child reads from the console. This handle has to be inheritable,
        // otherwise CreateProcess cannot pass it on and the engine gets an
        // invalid stdin, which drops it into the menu again.
        var inherit = new SECURITY_ATTRIBUTES();
        inherit.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
        inherit.bInheritHandle = true;
        var stdin = CreateFileW("CONIN$", GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE, ref inherit, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, IntPtr.Zero);
        if (stdin == new IntPtr(-1))
        {
            Trace("conin failed err=" + Marshal.GetLastWin32Error());
            stdin = GetStdHandle(STD_INPUT_HANDLE);
        }
        SetHandleInformation(stdin, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        Trace("stdinType=" + GetFileType(stdin));

        var exe = argv[0];
        var command = new StringBuilder(Quote(exe));
        for (var i = 1; i < argv.Length; i++) command.Append(' ').Append(Quote(argv[i]));

        var startup = new STARTUPINFO();
        startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        startup.dwFlags = (int)STARTF_USESTDHANDLES;
        startup.hStdInput = stdin;
        startup.hStdOutput = stdout;
        startup.hStdError = stderr;

        // A bare name such as "cmd.exe" has to go through the Windows search
        // path, which only happens when lpApplicationName is null.
        var appName = exe.IndexOf('\\') >= 0 || exe.IndexOf('/') >= 0 ? exe : null;

        PROCESS_INFORMATION info;
        var ok = CreateProcessW(appName, command, IntPtr.Zero, IntPtr.Zero, true, 0,
            IntPtr.Zero, null, ref startup, out info);
        if (!ok)
        {
            var code = Marshal.GetLastWin32Error();
            Console.Error.WriteLine("soc-forge-run: could not start " + exe + " (Win32 error " + code + ")");
            return 3;
        }

        WaitForSingleObject(info.hProcess, INFINITE);

        uint exitCode;
        if (!GetExitCodeProcess(info.hProcess, out exitCode)) exitCode = 1;

        CloseHandle(info.hThread);
        CloseHandle(info.hProcess);
        return unchecked((int)exitCode);
    }
}
