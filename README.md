<p align="center">
  <img src="apps/desktop/assets/app-icon.png" alt="Logo de Chibi Desk" width="128" />
</p>

<h1 align="center">Chibi Desk</h1>

<p align="center">
  <strong>Compañero de escritorio con IA local, voz sin nube y Guardián del PC para Windows 11.</strong><br />
  <sub>Desarrollado por <strong>Chibi Games</strong> (Jeanpool Figueroa) · Basado en <a href="https://github.com/OpenPetsHQ/openpets">OpenPets</a> (licencia MIT)</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 11" />
  <img src="https://img.shields.io/badge/Versi%C3%B3n-v0.2.0-4f46e5?style=flat-square" alt="Versión v0.2.0" />
  <img src="https://img.shields.io/badge/Licencia-MIT-10b981?style=flat-square" alt="Licencia MIT" />
  <img src="https://img.shields.io/badge/IA%20y%20Voz-100%25%20Local-111827?style=flat-square" alt="IA y voz 100 % local" />
</p>

---

## ¿Qué es Chibi Desk?

**Chibi Desk** es una aplicación de escritorio para Windows 11 que coloca a **Chibi**, un gato negro minimalista animado, sobre tu escritorio. Combina una mascota interactiva en español, un **asistente de IA local** (por texto o por voz con Whisper), un **Guardián del PC** para mantener el equipo limpio de forma segura y el ecosistema de **plugins de bienestar** de OpenPets v5.

### Novedades destacadas de la v0.2.0

- **Personalidad y textos 100 % en español:** Chibi se presenta con su propio nombre y responde por defecto en español de España desde el primer arranque.
- **Chibi se va a dormir cuando no usas el PC:** tras el tiempo de inactividad real del sistema (30 min por defecto, configurable entre 10 / 15 / 30 / 60 min o nunca), aparece su camita junto a Chibi, se acurruca con su nubecita **`Zzz`** y se despierta estirándose al mover el ratón, escribir o recibir un aviso.
- **Hablarle a Chibi por voz (100 % local):** reconocimiento de voz sin nube con **`whisper.cpp`** (modelos `small` o `base`, aceleración GPU NVIDIA o CPU, sin instalar Python), botón de micrófono sobre la mascota y en el chat, borrador editable antes de enviar y respuesta hablada opcional con la voz de Windows.
- **Versión portable para USB:** nuevo ejecutable `Chibi-Desk-0.2.0-win-x64-portable.exe` que guarda su configuración en la carpeta `data\` junto al `.exe`, sin registro de inicio automático y con aviso sobre el cifrado por equipo de las claves API.
- **Acceso a tu IA fuera de casa con Tailscale:** el asistente de configuración detecta Tailscale instalado y te ofrece conectar con la IP `100.x.x.x` de tu servidor en un clic.
- **Monitor «Estado del servidor» (`/health`) y errores claros:** comprueba periódicamente si tu servidor de IA responde de verdad; si cae muestra una nubecita `⚠` y al recuperarse `✓`. Los errores de plugins aparecen como nubecita `✕` con explicación clara en español.
- **Actualizaciones desde la app:** comprobación automática contra GitHub Releases de `jeanpool0612/openChibi`, descarga en segundo plano con verificación **SHA-512** (`latest.yml` + `.blockmap`) e instalación silenciosa con reinicio automático.
- **Estabilidad en Windows:** corregidas las desapariciones espontáneas de la mascota (mantenimiento de `alwaysOnTop`, recuperación ante caídas de renderizado/GPU y registro de diagnóstico activable en Configuración).

### Características principales

- **Mascota propia (Chibi):** gato negro vectorial con borde blanco fino para fondos oscuros, animaciones fluidas (caminar, pensar, escuchar, hablar, saludar, celebrar, dormir en su camita y despertar arqueado) y opción de cambiar también a **Hoodie Cat**.
- **Comunicación por nubecitas sin ruido:** sobre el escritorio Chibi comunica estados con pequeñas nubecitas de iconos (`···`, `!`, `⚠`, `✓`, `♥`, `✕`, `Zzz`) sin llenar la pantalla de texto; al hacer clic en la nube o en los botones fijos de chat y micrófono se abre la interacción.
- **Panel de inicio:** vista general con tarjetas de estadísticas, resumen de actividad, conversaciones recientes con Chibi y estado en vivo de la IA, el monitor `/health`, el Guardián del PC y los plugins activos.
- **Asistente de IA local (streaming):** chat compacto junto a la mascota y chat completo en el Centro de Control, compatible con **Strata**, **Ollama**, **LM Studio** y cualquier endpoint compatible con OpenAI, con streaming progresivo, timeouts largos y soporte de `reasoning_effort`.
- **Asistente de primer arranque para IA y voz local:** detecta servicios activos y Tailscale, analiza tu hardware (GPU, VRAM, RAM y espacio libre) y te guía paso a paso sin instalar nada sin tu confirmación.
- **Guardián del PC:** escaneo local determinista de duplicados (SHA-256), archivos grandes, archivos sin usar, programas de inicio y procesos sospechosos, con cuarentena local o en carpeta compartida SMB verificada por hash.
- **Plugins de OpenPets v5:** mantiene compatibilidad interna (`5.0.0`) con los plugins oficiales de bienestar y productividad (Focus Buddy, Reminders, Virtual Pet, System Resources, Launch Buddy, Fortune Cookie, Spotify Buddy, etc.).
- **Privacidad por defecto:** interfaz en español, credenciales cifradas con `safeStorage` de Windows, audio procesado en memoria sin nube y sin telemetría hacia servidores externos de OpenPets.

---

## Capturas y nubecitas

<p align="center">
  <img src="assets/panel-v020.png" alt="Panel de inicio de Chibi Desk v0.2.0 con estado del servidor y monitor /health" width="840" />
</p>

<p align="center">
  <img src="assets/chibi-clouds.png" alt="Chibi y catálogo de nubecitas de iconos" width="820" />
</p>

<p align="center">
  <img src="assets/chibi-sleeping.png" alt="Chibi durmiendo en su camita con la nubecita Zzz" width="220" />
</p>

| Nubecita | Significado |
| :---: | :--- |
| `···` | Pensando o generando respuesta de la IA |
| `!` | Quiere tu atención, tiene una respuesta lista o hay una actualización disponible |
| `⚠` | Aviso del Guardián del PC o pérdida de conexión con el servidor de IA (`/health`) |
| `✓` | Tarea completada correctamente o servidor de IA recuperado |
| `♥` | Estado feliz / interacción positiva |
| `✕` | Error de conexión con la IA o incidencia en un plugin (detalle en el Centro de Control) |
| `Zzz` | Chibi está durmiendo en su camita por inactividad del PC |

<p align="center">
  <img src="assets/voice-whisper-settings.png" alt="Configuración de voz local con whisper.cpp y prueba de micrófono" width="840" />
</p>

---

## Cómo instalar en Windows 11

### Opción 1 — Instalador `.exe` (recomendado, con actualizaciones automáticas)

1. Descarga **`Chibi-Desk-0.2.0-win-x64-setup.exe`** desde la sección [Releases](https://github.com/jeanpool0612/openChibi/releases).
2. Si ya tenías **`v0.1.0`** instalada, puedes ejecutar el nuevo instalador directamente encima **sin desinstalar**: conserva tu configuración, proveedores de IA, mascota, historial y plugins.
3. Sigue el asistente en español (puedes elegir carpeta de instalación y accesos directos). Al abrir **Chibi Desk** por primera vez aparecerá Chibi en el escritorio y el **Asistente de IA y voz local**.

### Opción 2 — Versión portable para USB

1. Descarga **`Chibi-Desk-0.2.0-win-x64-portable.exe`** desde [Releases](https://github.com/jeanpool0612/openChibi/releases) y cópialo en tu pendrive o carpeta portátil.
2. Toda la configuración y los datos se guardan automáticamente en la carpeta **`data\`** junto al ejecutable (sin crear entradas de desinstalación ni inicio con Windows).
3. Ten en cuenta que Windows cifra las claves de API por equipo (`DPAPI` / `safeStorage`), por lo que si cambias de ordenador tendrás que volver a introducir tu clave de API (la app te avisa en el primer arranque).
4. La versión portable no se autoactualiza sola: te avisa cuando sale una versión nueva y te abre directamente la página del Release en GitHub.

> **Aviso de Windows SmartScreen y seguridad de actualizaciones:** al ser una aplicación de código abierto sin certificado de firma comercial Authenticode, Windows puede mostrar *"Windows protegió su PC"*. Haz clic en **Más información → Ejecutar de todas formas** si has descargado el ejecutable desde el repositorio oficial y puedes comprobar su hash **SHA-256** publicado en el Release. Las actualizaciones desde la app instalada se descargan exclusivamente por **HTTPS** desde `github.com/jeanpool0612/openChibi/releases` y verifican automáticamente la integridad **SHA-512** declarada en `latest.yml` antes de instalar.

---

## Cómo instalar en Linux (Ubuntu)

- **Instalador `.deb` (Ubuntu / Debian):**
  ```bash
  sudo apt install ./Chibi-Desk-0.3.0-linux-amd64.deb
  ```
- **Versión portable `.AppImage`:**
  ```bash
  chmod +x Chibi-Desk-0.3.0-linux-x86_64.AppImage
  ./Chibi-Desk-0.3.0-linux-x86_64.AppImage
  ```
- **Nota sobre portapapeles en Wayland:** en X11 el historial del portapapeles detecta `Ctrl+C` automáticamente en segundo plano. Si usas Wayland y tu escritorio restringe la lectura en segundo plano, instala `wl-clipboard` (`sudo apt install wl-clipboard`).

---

## Cómo instalar en macOS (Apple Silicon e Intel)

1. Descarga el `.dmg` correspondiente desde [Releases](https://github.com/jeanpool0612/openChibi/releases):
   - **`Chibi-Desk-0.3.0-mac-arm64.dmg`** para Mac con Apple Silicon (M1 / M2 / M3 / M4).
   - **`Chibi-Desk-0.3.0-mac-x64.dmg`** para Mac con procesador Intel.
2. Abre el `.dmg` y arrastra **Chibi Desk** a la carpeta **Aplicaciones**.
3. **Primer arranque (app sin firma comercial de Apple):** al no llevar certificado de Apple Developer ni notarización, macOS bloqueará el doble clic la primera vez. Para abrirla:
   - Haz **clic derecho sobre Chibi Desk → Abrir** y pulsa **Abrir** en el diálogo de confirmación.
   - Si macOS Sequoia/Sonoma no muestra el botón *Abrir* a la primera, ve a **Ajustes del Sistema → Privacidad y seguridad** y pulsa **Abrir igualmente** junto al aviso de Chibi Desk.
4. En macOS, el icono de Chibi Desk aparece en la **barra de menú superior**. Si usas el historial del portapapeles o la entrada por voz, concede permiso en **Privacidad y seguridad → Accesibilidad / Micrófono** si el sistema lo solicita.

---

### Opción 3 — Compilar desde el código fuente

Requisitos: **Windows 11**, **Node.js 20+** y **pnpm 11+**.

```powershell
git clone https://github.com/jeanpool0612/openChibi.git
cd openChibi
pnpm install

# Arrancar en modo desarrollo
pnpm dev:desktop

# Generar instalador NSIS + portable (.exe), latest.yml y .blockmap en apps/desktop/dist-electron/
pnpm --filter @open-pets/desktop package

# O generar solo la versión portable
pnpm --filter @open-pets/desktop package:portable
```

---

## Cómo configurar la IA local (Asistente de primer arranque)

Chibi Desk incluye un **Asistente de configuración de IA local** pensado tanto para quien tiene un portátil normal como para quien usa un PC con GPU dedicada o un servidor en casa. **No instala ni descarga nada sin tu confirmación explícita** y puede abrirse de nuevo en cualquier momento desde **Centro de Control → Configuración → General** (o desde el **Panel**).

### 1. Detección automática
Al abrirse, el asistente comprueba si ya tienes una IA local en marcha en tu equipo:
- **Strata** (`http://127.0.0.1:8080/health`)
- **Ollama** (`http://127.0.0.1:11434`)
- **LM Studio** (`http://127.0.0.1:1234`)

Si detecta un servicio activo (o un servidor tuyo accesible en **Tailscale**), te ofrece conectarlo en un solo clic.

### 2. Instalación guiada según tu hardware
Si no hay ninguna IA local corriendo, el asistente inspecciona tu GPU, VRAM, RAM y espacio disponible en disco y te sugiere la opción adecuada con tamaño estimado de descarga, comprobación de espacio, pausa y reintento:

| Perfil de equipo | Motor sugerido | Modelos recomendados | Notas |
| :--- | :--- | :--- | :--- |
| **Portátil normal (≥ 12 GB RAM)** | **Ollama** (`winget`) | `ministral-3:3b` *(recomendado)* · `qwen3.5:4b` *(opcional con razonamiento)* | Buen nivel de español y respuesta ágil en portátil |
| **Portátil ligero (< 12 GB RAM)** | **Ollama** (`winget`) | `qwen3.5:2b` | Consumo reducido de memoria |
| **Equipo potente (NVIDIA ≥ 6 GB VRAM y ≥ 24 GB RAM)** | **Strata** (`winget install --id Niko1221.Strata`) | `inkling-2-mini` `sq-10` *(por defecto)* · `sq-15` *(con ≥ 28 GB RAM)* | Contexto 32k, 1 petición paralela (~8 tokens/s en RTX 3050 6 GB) |

En equipos con **Strata**, el asistente planifica la descarga, comprueba la versión instalada (`strata --version`, avisando si `winget` instala una versión anterior a `0.2.31`), descarga/arranca el preset **`Chibi`** y recupera automáticamente la clave local:

```powershell
# Ver plan sin descargar
strata launch --plan --family inkling-2-mini --model sq-10 --context 32k --parallel 1 --output json

# Instalar y arrancar guardando el preset "Chibi"
strata launch --family inkling-2-mini --model sq-10 --context 32k --parallel 1 --vision cpu --access local --port 8080 --save-preset "Chibi" --yes --no-tui

# Siguientes arranques, estado y clave
strata launch --preset Chibi --no-tui
strata launch --status
strata launch --show-key --preset Chibi
```

### 3. Conectar a un servidor en tu red local (ej. servidor Strata)
Si prefieres ejecutar la IA en otro equipo de tu red local (por ejemplo, un servidor Ubuntu con Strata):

1. Elige **Conectar a un servidor** en el asistente (o ve a **Centro de Control → Asistente → Proveedores**).
2. Introduce la URL base compatible con OpenAI (por ejemplo, `http://192.168.1.50:8080/v1`), el nombre del modelo (por ejemplo, `inkling-2-mini-sq-15`) y tu API key. En URLs remotas (distintas de `127.0.0.1` / `localhost`), Chibi Desk te recuerda incluir la clave API y verifica `/health` de verdad antes de marcar el proveedor como **Listo**.
3. La clave se guarda cifrada localmente mediante `safeStorage` de Electron (nunca en texto plano en el código).
4. Opcionalmente ajusta `reasoning_effort` (`low` o `none`) para respuestas más rápidas y streaming fluido en el chat de Chibi.

### 4. Usar Chibi Desk sin IA ("Ahora no")
Puedes omitir la configuración de IA. La mascota, el Panel, el Guardián del PC y todos los plugins de bienestar funcionan con normalidad; si algún día falla la conexión con la IA, Chibi muestra una nubecita `⚠` o `✕` explicándolo sin bloquear la app.

---

## Usar tu IA fuera de casa con Tailscale

Si ejecutas tu IA (Strata, Ollama o LM Studio) en un PC o servidor de casa y quieres que **Chibi siga respondiendo en tu portátil cuando estés fuera** (universidad, trabajo, viajes) sin abrir puertos en tu router:

<p align="center">
  <img src="assets/tailscale-wizard.png" alt="Detección automática de Tailscale en el asistente de IA local de Chibi Desk" width="760" />
</p>

1. **Instala [Tailscale](https://tailscale.com/)** tanto en el servidor donde corre tu IA como en tu portátil Windows e inicia sesión con la misma cuenta.
2. En el servidor, asegúrate de que el motor de IA escuche en la interfaz de red/Tailscale (por ejemplo, en Strata `--access lan` o en Ollama `OLLAMA_HOST=0.0.0.0:11434`) y protegido con **clave API**.
3. En tu portátil, abre **Chibi Desk → Configuración → General → Asistente de IA local** (o el botón **Asistente IA** del Panel).
4. Si Tailscale está conectado, el asistente **detecta automáticamente los equipos de tu tailnet (`100.x.x.x`)** y te muestra un botón **«Usar `100.x.x.x`»** (por ejemplo, `http://100.88.12.30:8080/v1`).
5. Introduce tu clave API y guarda: el **Monitor «Estado del servidor» (`/health`)** comprobará periódicamente la conexión y te avisará con una nubecita `⚠` si el túnel cae y `✓` cuando vuelva.

---

## Hablarle a Chibi por voz (100 % local)

Chibi Desk incluye un paso opcional en el asistente de primer arranque y accesos directos desde **Configuración → General → Voz local (whisper.cpp)**, **Configuración → Dispositivos de voz**, **Asistente → Proveedores → Audición** y el propio aviso del botón de micrófono para dictarle mensajes o comandos a Chibi sin enviar audio a la nube:

- **Motor local sin Python:** descarga confirmada de **`whisper.cpp`** (aceleración GPU NVIDIA CUDA o CPU automática) junto al modelo **`Whisper Small`** (~190 MB, recomendado para español) o **`Whisper Base`** (~60 MB, más ligero).
- **Uso cómodo:** pulsa el botón de **micrófono** junto a Chibi o en la caja de chat (o tu atajo global configurable). Mientras hablas, Chibi pasa a estado **escuchando**; al terminar, el texto transcrito aparece en el chat listo para editar antes de enviar (o con envío directo si lo activas).
- **Privacidad total:** el micrófono se captura en WAV 16 kHz directamente en RAM, se transcribe en local y el audio no se guarda en disco.
- **Respuesta hablada opcional (desactivada por defecto):** puedes activar *«Chibi responde también en voz alta»* para que lea las respuestas frase a frase usando la voz del sistema de Windows.

---

## Guardián del PC y seguridad

El **Guardián del PC** analiza tu equipo con código 100 % determinista y, si tienes IA configurada, la utiliza únicamente para explicar hallazgos y sugerir recomendaciones a partir de un **resumen compacto** (nombre, ruta, tamaño y firma; nunca envía el contenido de tus archivos).

- **Qué analiza:** duplicados exactos (tamaño + SHA-256), archivos grandes, archivos sin usar (usando la fecha más reciente entre modificación y acceso), programas de inicio de Windows y procesos sospechosos.
- **Confirmación y control:** por defecto empieza en modo de comprobación y **Preguntar siempre** para cada acción; el modo de actuación se configura por separado y el historial registra cada movimiento para restaurar archivos en un clic.
- **Cuarentena segura (local o SMB):** antes de mover comprueba espacio libre y verifica el hash SHA-256 en destino; tras los días configurados (por defecto 30 días) los elementos vencidos se pueden revisar o enviar a la papelera.
- **Carpetas protegidas:** excluye automáticamente carpetas del sistema (`C:\Windows`, `Program Files`, `ProgramData`), repositorios/proyectos (`.git`, `node_modules`) y cualquier carpeta o palabra clave que protejas.

---

## Atribución y licencia

> Basado en **[OpenPets](https://github.com/OpenPetsHQ/openpets)** (creado por **alvinunreal**, licencia MIT).

Este proyecto se distribuye bajo la **Licencia MIT** y conserva íntegramente el aviso de copyright y licencia original en el archivo [`LICENSE`](LICENSE).
