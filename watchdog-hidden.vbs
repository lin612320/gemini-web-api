Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "C:\Users\86180\WorkBuddy\2026-12-13-20-29-51\gemini-api"
sh.Run """C:\Users\86180\.workbuddy\binaries\node\versions\22.23.4-6\node.exe"" watchdog.js", 0, False
