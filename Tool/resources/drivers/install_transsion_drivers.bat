@echo off
title Transsion Drivers Installer
echo ==========================================================
echo   Transsion Drivers Installer (BROM / Preloader)
echo   Flash_tool_V2.1 Drivers
echo ==========================================================
echo.
cd /d "%~dp0"
echo Installing Transsion Drivers with /NCRC integrity bypass...
if exist "TranssionDrivers.exe" (
    start "" "TranssionDrivers.exe" /NCRC
) else if exist "Transsion_BROM_Drivers.exe" (
    start "" "Transsion_BROM_Drivers.exe" /NCRC
) else if exist "TranssionToolsDrivers.exe" (
    start "" "TranssionToolsDrivers.exe" /NCRC
) else (
    echo Error: Transsion driver binary not found in current directory.
    pause
    exit /b 1
)
echo.
echo [OK] Transsion Drivers installer launched.
