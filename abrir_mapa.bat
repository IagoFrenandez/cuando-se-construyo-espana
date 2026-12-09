@echo off
rem Arranca un servidor web local en esta carpeta y abre el mapa en el navegador.
rem Deja esta ventana abierta mientras uses el mapa; cerrarla apaga el servidor.
cd /d "%~dp0"
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8000/"
python scripts\serve.py 8000
pause
