# ¿Quién es el más? 🎉

Juego de fiesta: la pantalla principal muestra la pregunta y cada quien vota desde su celular por uno de los jugadores.

## Cómo jugar en la fiesta

1. Doble clic en **`iniciar.bat`** (la primera vez instala lo necesario; requiere internet).
2. Si Windows pregunta por el firewall, marca **Redes privadas** (y **Públicas** si tu WiFi está configurado como pública) y permite el acceso.
3. Se abre la pantalla principal. Ponla en la tele o en la laptop.
4. Todos escanean el QR y ponen su nombre, color y emoji (sin repetirse).
5. Elige el modo y presiona **¡Empezar!**

## Controlar desde tu celular

En la sala de la pantalla principal presiona **📱 Controlar desde mi celular** y escanea ese QR solo tú (el enlace también sale en la ventana negra). Entra al juego como cualquiera y abajo tendrás los botones de anfitrión. La computadora debe seguir encendida.

## Modos

- **🎲 Preguntas del juego:** 170 preguntas en 6 categorías.
- **✍️ Preguntas de ustedes:** cada quien escribe las suyas (anónimas) y luego todos las votan.

En **⚙️ Personalizar** puedes cambiar categorías, tiempo, número de preguntas y agregar preguntas extra.

La computadora y los celulares deben estar en **el mismo WiFi**. No cierres la ventana negra mientras juegan.

## Si el QR no abre en los celulares

- En la sala de espera, prueba otra opción en "¿No carga? Prueba otra red".
- Revisa que el celular no esté usando datos móviles en vez del WiFi.
- Algunos WiFi (invitados, hoteles) no dejan que los aparatos se vean entre sí. Usa el hotspot de un celular y conecta ahí la compu y a los demás, o publica el juego en internet.

## Publicarlo en internet (opcional)

Funciona en cualquier hosting de Node (Render, Railway, etc.):

- Comando de instalación: `npm install`
- Comando de inicio: `npm start`
- Variable `HOST_KEY`: una clave tuya. La pantalla principal se abre en `https://tu-sitio/host?k=TU_CLAVE`.
- Variable `PUBLIC_URL`: la dirección pública para el QR (Render la detecta sola).

Debe correr **una sola instancia**: la partida vive en memoria.

## Oracle Cloud

Con una máquina virtual Ubuntu ya creada y los puertos 80 y 443 abiertos:

```powershell
.\deploy\subir.ps1 -Ip LA_IP -Llave C:\ruta\llave.key
```

## Archivos

| Archivo | Qué es |
|---|---|
| `server.js` | Lógica del juego |
| `public/` | Pantalla principal y vista del celular |
| `preguntas.json` | Banco de preguntas por categoría |
| `data/config.json` | Ajustes y preguntas guardados (bórralo para empezar de cero) |

Prueba automática con 40 jugadores: `npm test`
