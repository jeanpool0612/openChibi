# Política de seguridad

## Versiones compatibles

Solo la última versión publicada de openChibi recibe correcciones de seguridad.

| Versión        | Soportada |
| -------------- | --------- |
| Última release | ✅        |
| Anteriores     | ❌        |

## Cómo informar de una vulnerabilidad

**No abras un issue público** para problemas de seguridad.

Usa la opción **"Report a vulnerability"** de la pestaña *Security* de este repositorio (aviso privado de GitHub).

Incluye, si puedes:
- Descripción del problema y su posible impacto
- Pasos para reproducirlo
- Versión de openChibi y sistema operativo

## Qué esperar

- Confirmaré que he recibido el aviso en un plazo de **7 días**.
- Te mantendré informado del progreso y te avisaré cuando esté corregido.
- Si quieres, aparecerás en los agradecimientos de la corrección.

## Alcance

openChibi es una app de escritorio (Electron) que se conecta a un modelo de IA local. Son de especial interés:
- Ejecución de código remoto a través de la app o de la conexión con la IA
- Exposición de claves, tokens o datos del usuario
- Problemas de configuración de Electron (nodeIntegration, contextIsolation, etc.)
