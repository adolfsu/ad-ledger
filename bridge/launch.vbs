Option Explicit
Dim files, shell, server, nodePath
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
nodePath = WScript.Arguments(0)
server = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "server.js")
shell.Run Chr(34) & nodePath & Chr(34) & " " & Chr(34) & server & Chr(34), 0, True
