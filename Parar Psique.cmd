@echo off
setlocal
pushd "%~dp0" || exit /b 1
docker compose stop
if errorlevel 1 (
    popd
    pause
    exit /b 1
)
popd
