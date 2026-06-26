@echo off
title Civiline Auto Startup System

:: 1. Beri jeda 5 detik saat Windows baru menyala agar koneksi Wi-Fi/LAN siap
timeout /t 10 /nobreak

:: 2. Ganti IP di bawah ini sesuai dengan IP manual hari itu
set SERVER_IP=192.168.10.169
set PORT=3000

:: 3. Buka Halaman Cetak Tiket di Layar Utama (Mesin Tiket) - Mode Kiosk
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="C:\ChromeProfile1" --kiosk --kiosk-printing "http://%SERVER_IP%:%PORT%/ticket.html"

:: 4. Buka Halaman Monitor di Layar Kedua (TV Extended) - Mode Kiosk
:: Parameter --window-position=1920,0 akan memaksa jendela ini terbuka langsung di TV sebelah kanan (asumsi resolusi layar utama 1920x1080)
start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="C:\ChromeProfile2" --kiosk --window-position=1920,0 "http://%SERVER_IP%:%PORT%/monitor.html"

exit