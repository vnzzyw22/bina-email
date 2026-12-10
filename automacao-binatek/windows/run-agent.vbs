Set Shell = CreateObject("WScript.Shell")
Quote = Chr(34)
Result = Shell.Run(Quote & WScript.Arguments(0) & Quote & " " & Quote & WScript.Arguments(1) & Quote & " run", 0, True)
WScript.Quit Result
