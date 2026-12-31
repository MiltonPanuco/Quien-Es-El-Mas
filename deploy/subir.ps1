# Sube el juego a la maquina virtual y lo instala. Sirve tambien para actualizarlo.
# Uso:  .\deploy\subir.ps1 -Ip 1.2.3.4 -Llave C:\ruta\a\tu-llave.key
param(
    [Parameter(Mandatory)][string]$Ip,
    [Parameter(Mandatory)][string]$Llave
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

$paquete = Join-Path $env:TEMP 'juego.tgz'
tar -czf $paquete server.js preguntas.json package.json package-lock.json public deploy/instalar.sh
if ($LASTEXITCODE -ne 0) { throw 'No se pudo empaquetar el juego' }

scp -i $Llave -o StrictHostKeyChecking=accept-new $paquete "ubuntu@${Ip}:juego.tgz"
if ($LASTEXITCODE -ne 0) { throw 'No se pudo copiar a la maquina virtual' }

ssh -i $Llave "ubuntu@$Ip" "rm -rf juego-src && mkdir juego-src && tar -xzf juego.tgz -C juego-src && sudo bash juego-src/deploy/instalar.sh $Ip"
if ($LASTEXITCODE -ne 0) { throw 'La instalacion fallo; revisa los mensajes de arriba' }
