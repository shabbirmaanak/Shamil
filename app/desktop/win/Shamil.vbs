
' Shamil launcher: starts the bundled Node.js without a console window.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Environment("Process")("SHAMIL_OCR_DIR") = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.shamil\models\ocr"
sh.CurrentDirectory = dir & "\app"
sh.Run """" & dir & "\node\node.exe"" --max-old-space-size=4096 """ & dir & "\app\server\index.js"" --app", 0, False
