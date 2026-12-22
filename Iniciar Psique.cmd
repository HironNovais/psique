@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo Iniciando o Psique local...
docker info >nul 2>&1
if errorlevel 1 (
    echo Aguardando o Docker Desktop...
    docker desktop start --timeout 120 || goto erro
)

if not exist ".env" (
    docker volume inspect psique_pgdata >nul 2>&1
    if not errorlevel 1 (
        echo O banco ja existe. Restaure o .env original do Psique antes de iniciar.
        goto erro
    )
    node -e "const p=require('node:crypto').randomBytes(24).toString('hex'); require('node:fs').writeFileSync('.env','POSTGRES_PASSWORD='+p+'\nDATABASE_URL=postgresql://psique:'+p+'@127.0.0.1:55432/psique\n',{flag:'wx'})" || goto erro
)

docker compose up --build -d --wait || goto erro
for /f "tokens=2 delims=:" %%P in ('docker compose port app 3000') do set "PSIQUE_PORT=%%P"
if not defined PSIQUE_PORT goto erro
echo Psique disponivel em http://127.0.0.1:%PSIQUE_PORT%/
if /i not "%~1"=="--sem-navegador" start "" "http://127.0.0.1:%PSIQUE_PORT%/"
popd
exit /b 0

:erro
echo Nao foi possivel iniciar o Psique. Confira a mensagem acima.
popd
pause
exit /b 1
