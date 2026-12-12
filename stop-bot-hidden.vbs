Option Explicit

Dim shell, files, folder, command, exitCode
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")

folder = files.GetParentFolderName(WScript.ScriptFullName)
command = "cmd.exe /c " & Chr(34) & Chr(34) & folder & "\stop-bot.bat" & Chr(34) & Chr(34)
exitCode = shell.Run(command, 0, True)

If exitCode = 0 Then
  MsgBox "The local GuardBot process has been stopped.", vbInformation, "GuardBot"
Else
  MsgBox "Could not find or stop the local GuardBot process.", vbExclamation, "GuardBot"
End If
