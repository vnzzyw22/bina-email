' Inicia o agente oculto. Se ele cair por falha (código diferente de 0), espera 30 s e tenta de novo, até 20 vezes.
' Código 0 é encerramento pedido (atalho Encerrar) ou autorização revogada: não reinicia.
Set Shell = CreateObject("WScript.Shell")
Set Files = CreateObject("Scripting.FileSystemObject")
Quote = Chr(34)
Command = Quote & WScript.Arguments(0) & Quote & " " & Quote & WScript.Arguments(1) & Quote & " run"
StopFile = Shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Binatek\Agente\stop"
Started = Now
Attempts = 0
Do
  Result = Shell.Run(Command, 0, True)
  If Result = 0 Then Exit Do
  Attempts = Attempts + 1
  If Attempts >= 20 Then Exit Do
  WScript.Sleep 30000
  ' O atalho Encerrar grava este arquivo: um pedido feito depois do início interrompe as novas tentativas.
  If Files.FileExists(StopFile) Then
    If Files.GetFile(StopFile).DateLastModified >= Started Then Exit Do
  End If
Loop
WScript.Quit Result
