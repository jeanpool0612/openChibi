<p align="center">
  <img src="apps/desktop/assets/app-icon.png" alt="Logo de Chibi Desk" width="128" />
</p>

<h1 align="center">Chibi Desk</h1>

<p align="center">
  <strong>Compañero de escritorio con IA local y Guardián del PC para Windows 11.</strong><br />
  <sub>Desarrollado por <strong>Chibi Games</strong> (Jeanpool Figueroa) · Basado en <a href="https://github.com/OpenPetsHQ/openpets">OpenPets</a> (licencia MIT)</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 11" />
  <img src="https://img.shields.io/badge/Versi%C3%B3n-v0.1.0-4f46e5?style=flat-square" alt="Versión v0.1.0" />
  <img src="https://img.shields.io/badge/Licencia-MIT-10b981?style=flat-square" alt="Licencia MIT" />
  <img src="https://img.shields.io/badge/IA-100%25%20Local-111827?style=flat-square" alt="IA local" />
</p>

---

## ¿Qué es Chibi Desk?

**Chibi Desk** es una aplicación de escritorio para Windows 11 que coloca a **Chibi**, un gato negro minimalista animado, sobre tu escritorio. Combina una mascota interactiva, un **asistente de IA local** con respuestas en tiempo real, un **Guardián del PC** para mantener el equipo limpio de forma segura y el ecosistema de **plugins de bienestar** de OpenPets v5.

### Características principales

- **Mascota propia (Chibi):** gato negro vectorial con borde blanco fino para fondos oscuros, animaciones fluidas (caminar, pensar, escuchar, hablar, saludar, celebrar, descansar) y opción de cambiar también a **Hoodie Cat**.
- **Comunicación por nubecitas sin ruido:** sobre el escritorio Chibi comunica estados con pequeñas nubecitas de iconos (`···`, `!`, `⚠`, `✓`, `♥`, `✕`) sin llenar la pantalla de texto; al hacer clic en la nube o en el botón fijo de chat se abre la conversación.
- **Panel de inicio:** vista general con estadísticas de actividad, reacciones recientes, últimas conversaciones con Chibi y estado en vivo de la IA, el Guardián del PC y los plugins activos.
- **Asistente de IA local (streaming):** chat compacto junto a la mascota y chat completo en el Centro de Control, compatible con **Strata**, **Ollama**, **LM Studio** y cualquier endpoint compatible con OpenAI, con streaming progresivo, timeouts largos y soporte de `reasoning_effort`.
- **Asistente de primer arranque para IA local:** detecta servicios ya activos y analiza tu hardware (GPU, VRAM, RAM y espacio libre) para recomendar e instalar la mejor configuración local sin complicaciones.
- **Guardián del PC:** escaneo local determinista de duplicados (SHA-256), archivos grandes, archivos sin usar, programas de inicio y procesos sospechosos, con cuarentena local o en carpeta compartida SMB verificada por hash.
- **Plugins de OpenPets v5:** conserva los plugins oficiales de bienestar y productividad (Focus Buddy, Reminders, Virtual Pet, System Resources, Launch Buddy, Fortune Cookie, Spotify Buddy, etc.).
- **Privacidad por defecto:** interfaz en español, credenciales cifradas con `safeStorage` de Windows, sin telemetría, sin anuncios ni comprobaciones automáticas hacia servidores externos de OpenPets.

---

## Aspecto visual y nubecitas

Chibi utiliza nubecitas de iconos simples en blanco y negro encima de la cabeza para avisarte sin interrumpirte:

<p align="center">
  <img src="assets/chibi-clouds.png" alt="Chibi y catálogo de nubecitas de iconos" width="820" />
</p>

| Nubecita | Significado |
| :---: | :--- |
| `···` | Pensando o generando respuesta de la IA |
| `!` | Quiere tu atención o tiene una respuesta lista para leer |
| `⚠` | Aviso o alerta del Guardián del PC o del sistema |
| `✓` | Tarea o acción completada correctamente |
| `♥` | Estado feliz / interacción positiva |
| `✕` | Error de conexión con la IA o incidencia en una tarea |

> **Nota sobre capturas:** el repositorio incluye los activos visuales de Chibi y sus nubecitas. Las capturas del Centro de Control (Panel, Guardián del PC y Asistente de IA local) pueden añadirse en `assets/` sin exponer archivos personales.

---

## Cómo instalar en Windows 11

### Opción 1 — Instalador `.exe` (recomendado)

1. Descarga **`Chibi-Desk-0.1.0-win-x64-setup.exe`** desde la sección [Releases](https://github.com/jeanpool0612/openChibi/releases).
2. Ejecuta el instalador y sigue el asistente en español (puedes elegir la carpeta de instalación y crear acceso directo en el escritorio y Menú Inicio).
3. Al abrir **Chibi Desk** por primera vez aparecerá Chibi en el escritorio y el **Asistente de IA local** para dejarlo listo en pocos minutos.

> **Aviso de Windows SmartScreen y actualizaciones:** al ser una aplicación de código abierto sin certificado de firma comercial, Windows puede mostrar *"Windows protegió su PC"*. Haz clic en **Más información → Ejecutar de todas formas** si has descargado el instalador desde el repositorio oficial. Las actualizaciones desde la app se descargan exclusivamente por **HTTPS** desde `github.com/jeanpool0612/openChibi/releases` y verifican automáticamente la integridad **SHA-512** declarada en `latest.yml` antes de instalar. En la versión **portable**, la app avisa de nuevas versiones y abre GitHub Releases para descarga manual.

### Opción 2 — Compilar desde el código fuente

Requisitos: **Windows 11**, **Node.js 20+** y **pnpm 11+**.

```powershell
git clone https://github.com/jeanpool0612/openChibi.git
cd openChibi
pnpm install

# Arrancar en modo desarrollo
pnpm dev:desktop

# Generar el instalador Windows (.exe) en apps/desktop/dist-electron/
pnpm --filter @open-pets/desktop package
```

---

## Cómo configurar la IA local (Asistente de primer arranque)

Chibi Desk incluye un **Asistente de configuración de IA local** pensado tanto para quien tiene un portátil normal como para quien usa un PC con GPU dedicada o un servidor en casa. **No instala ni descarga nada sin tu confirmación explícita** y puede abrirse de nuevo en cualquier momento desde **Centro de Control → Configuración → General** (o desde el **Panel**).

### 1. Detección automática
Al abrirse, el asistente comprueba si ya tienes una IA local en marcha en tu equipo:
- **Strata** (`http://127.0.0.1:8080/health`)
- **Ollama** (`http://127.0.0.1:11434`)
- **LM Studio** (`http://127.0.0.1:1234`)

Si detecta un servicio activo, te ofrece conectarlo en un solo clic.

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

### 3. Conectar a un servidor en tu red (ej. servidor Strata)
Si prefieres ejecutar la IA en otro equipo de tu red local (por ejemplo, un servidor Ubuntu con Strata):

1. Elige **Conectar a un servidor** en el asistente (o ve a **Centro de Control → Asistente → Proveedores**).
2. Introduce la URL base compatible con OpenAI (por ejemplo, `http://192.168.1.50:8080/v1`), el nombre del modelo (por ejemplo, `inkling-2-mini-sq-15`) y tu API key.
3. La clave se guarda cifrada localmente mediante `safeStorage` de Electron (nunca en texto plano en el código).
4. Opcionalmente ajusta `reasoning_effort` (`low` o `none`) para respuestas más rápidas y streaming fluido en el chat de Chibi.

### 4. Usar Chibi Desk sin IA ("Ahora no")
Puedes omitir la configuración de IA. La mascota, el Panel, el Guardián del PC y todos los plugins de bienestar funcionan con normalidad; si algún día falla la conexión con la IA, Chibi muestra una nubecita `✕` explicándolo sin bloquear la app.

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
