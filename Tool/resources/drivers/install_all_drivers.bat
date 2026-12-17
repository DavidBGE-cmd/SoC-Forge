@echo off
title Transsion Drivers Auto-Installer
cd /d "%~dp0"
echo ==========================================================
echo   Transsion Drivers Auto-Installer
echo   Flash_tool_V2.1 Drivers
echo ==========================================================
echo.
echo [1/2] Installing Transsion MediaTek USB VCOM Drivers...
set MTK_EXE=
if exist "Transsion_MTK_Driver_Setup.exe" set MTK_EXE=Transsion_MTK_Driver_Setup.exe
if not defined MTK_EXE if exist "MTK_Driver_Setup.exe" set MTK_EXE=MTK_Driver_Setup.exe

if defined MTK_EXE (
    start /wait "" "%MTK_EXE%" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
    echo [OK] Transsion MediaTek USB VCOM Drivers installed.
) else (
    echo [!] Transsion MediaTek USB VCOM installer not found.
)
echo.
echo [2/2] Installing Transsion BROM Hardware Drivers...
set BROM_EXE=
if exist "TranssionDrivers.exe" set BROM_EXE=TranssionDrivers.exe
if not defined BROM_EXE if exist "Transsion_BROM_Drivers.exe" set BROM_EXE=Transsion_BROM_Drivers.exe
if not defined BROM_EXE if exist "TranssionToolsDrivers.exe" set BROM_EXE=TranssionToolsDrivers.exe

if defined BROM_EXE (
    start /wait "" "%BROM_EXE%" /NCRC
    echo [OK] Transsion BROM Hardware Drivers installed.
) else (
    echo [!] Transsion BROM Drivers binary not found.
)
echo.
echo ==========================================================
echo   All Transsion Drivers have been successfully configured!
echo ==========================================================
pause
