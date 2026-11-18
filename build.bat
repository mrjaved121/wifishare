@echo off
rem Builds WiFiShare.exe with the C# compiler that ships with Windows (no SDK install needed).
cd /d "%~dp0"
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /optimize+ ^
  /out:WiFiShare.exe /resource:src\index.html,index.html ^
  /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Security.dll ^
  /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll src\*.cs
if errorlevel 1 exit /b 1
echo Built WiFiShare.exe
