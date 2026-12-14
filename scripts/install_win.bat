@echo off
chcp 65001 >nul
setlocal

echo ========================================================
echo  Sprite Sheet Exporter for After Effects 2026 (Windows)
echo  インストールスクリプト
echo ========================================================
echo.

set "EXT_ID=com.spriteae.exporter"
set "SRC_DIR=%~dp0.."
set "DEST_BASE=%APPDATA%\Adobe\CEP\extensions"
set "DEST_DIR=%DEST_BASE%\%EXT_ID%"

echo [1/3] CEP デバッグモード (PlayerDebugMode) を有効化しています...
reg add "HKCU\Software\Adobe\CSXS.11" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
reg add "HKCU\Software\Adobe\CSXS.12" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
reg add "HKCU\Software\Adobe\CSXS.13" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
if errorlevel 1 (
    echo [エラー] レジストリの設定に失敗しました。
    pause
    exit /b 1
)
echo       完了: CSXS.11 / CSXS.12 / CSXS.13 の PlayerDebugMode=1 を設定しました。

echo.
echo [2/3] 拡張機能フォルダを配置しています...
echo       配置先: %DEST_DIR%

if not exist "%DEST_BASE%" mkdir "%DEST_BASE%"
if exist "%DEST_DIR%" rmdir /s /q "%DEST_DIR%"
mkdir "%DEST_DIR%"

xcopy /E /I /Y /Q "%SRC_DIR%\CSXS" "%DEST_DIR%\CSXS" >nul
xcopy /E /I /Y /Q "%SRC_DIR%\client" "%DEST_DIR%\client" >nul
xcopy /E /I /Y /Q "%SRC_DIR%\host" "%DEST_DIR%\host" >nul
if exist "%SRC_DIR%\.debug" copy /Y "%SRC_DIR%\.debug" "%DEST_DIR%\.debug" >nul

if not exist "%DEST_DIR%\CSXS\manifest.xml" (
    echo [エラー] ファイルのコピーに失敗しました。
    pause
    exit /b 1
)

echo.
echo [3/3] インストール完了!
echo.
echo 使い方:
echo   1. After Effects 2026 を再起動してください。
echo   2. 上部メニューの「ウィンドウ」-「拡張機能」-「Sprite Sheet Exporter」を開きます。
echo.
pause
endlocal
