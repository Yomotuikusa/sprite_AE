@echo off
chcp 65001 >nul
setlocal

echo ========================================================
echo  Sprite Sheet Exporter for After Effects 2026 (Windows)
echo  アンインストールスクリプト
echo ========================================================
echo.

set "EXT_ID=com.spriteae.exporter"
set "DEST_DIR=%APPDATA%\Adobe\CEP\extensions\%EXT_ID%"

if exist "%DEST_DIR%" (
    rmdir /s /q "%DEST_DIR%"
    echo 削除完了: %DEST_DIR%
) else (
    echo 拡張機能フォルダは見つかりませんでした: %DEST_DIR%
)

echo.
echo After Effects 2026 を再起動するとパネルが一覧から削除されます。
echo.
pause
endlocal
