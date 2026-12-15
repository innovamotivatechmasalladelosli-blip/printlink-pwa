# Conectar un botón de un sitio con PrintLink

PrintLink incluye un SDK de navegador para conectar un botón o evento web con un proyecto de tickets. Funciona con código implementado por Antigravity, Claude Code o ChatGPT/Codex (OpenAI), entre otros asistentes: la IA agrega el SDK al sitio y PrintLink recibe el JSON de cada clic o evento en una ventana emergente. No hace falta un backend ni una API de IA.

## Preparar PrintLink

1. Crea y guarda un proyecto. Configura el mapeo y el ticket con las rutas reales del evento; por ejemplo, `order.id`, `order.customer.name` y `order.total`.
2. En el proyecto abre **Más → Integrar sitio web**. Agrega el origen HTTPS exacto del sitio, como `https://tienda.ejemplo.com`, y guarda. Escribe solo protocolo, dominio y puerto: no una ruta, parámetros ni comodines. Se permiten hasta 10 orígenes por proyecto.
3. Copia el código base o las instrucciones generadas para IA. La autorización se guarda en el dispositivo de PrintLink y no forma parte de los enlaces para compartir.
4. Cuando la integración abra la ventana de PrintLink, conecta allí la impresora. La autorización y el estado de conexión de una ventana no se comparten con otras pestañas.

## Ejemplo para el sitio

La URL del SDK y el `projectId` se generan en el diálogo del proyecto. Sustituye `getCurrentOrder()` por la fuente de datos real del sitio; no uses un pedido fijo de ejemplo.

```html
<script src="https://TU-DOMINIO-PRINTLINK/printlink-sdk.js"></script>
<button id="print-ticket" type="button">Generar ticket</button>
<script>
(() => {
  const button = document.querySelector('#print-ticket');
  let pending = false;
  button.addEventListener('click', async () => {
    if (pending) return;
    pending = true;
    const wasDisabled = button.disabled;
    button.disabled = true;
    try {
      const currentOrder = getCurrentOrder(); // El objeto actual, distinto en cada clic.
      const result = await window.PrintLink.send({
        appUrl: 'https://TU-DOMINIO-PRINTLINK/',
        projectId: 'ID-DEL-PROYECTO',
        event: { order: currentOrder }
      });

      if (!result.processed) throw new Error(result.message || 'PrintLink no procesó el evento.');
      if (!result.sent) console.info(result.message); // Por ejemplo, impresora aún desconectada.
    } catch (error) {
      console.error('No se pudo enviar el ticket:', error);
      // Mostrar un mensaje útil en el sitio.
    } finally {
      pending = false;
      button.disabled = wasDisabled;
    }
  });
})();
</script>
```

En un botón de venta real, toma el objeto asociado a ese pedido desde la aplicación web y envíalo dentro de `event`. PrintLink aplica el mapeo y plantilla del proyecto a cada envío. Para evitar dobles tickets por doble clic, desactiva el botón mientras `PrintLink.send()` esté pendiente.

Si el sitio ya recibe pedidos por su propio flujo de eventos, ábrele primero una ventana de PrintLink desde un clic explícito del usuario; después llama a `send()` desde el listener del evento existente. Sustituye `order:created` y `event.detail` por el nombre y el payload reales del sitio:

```js
const appUrl = 'https://TU-DOMINIO-PRINTLINK/';
const projectId = 'ID-DEL-PROYECTO';

document.querySelector('#connect-printlink').addEventListener('click', () => {
  window.PrintLink.open({ appUrl }); // Clic de usuario: abre PrintLink y permite conectar la impresora.
});

window.addEventListener('order:created', async event => {
  try {
    const result = await window.PrintLink.send({
      appUrl,
      projectId,
      event: { order: event.detail.order },
      focus: false
    });
    if (!result.processed) console.error(result.message);
  } catch (error) {
    console.error('No se pudo enviar el pedido a PrintLink:', error);
  }
});
```

Los eventos automáticos no pueden abrir ventanas emergentes si el navegador las bloquea; por eso `PrintLink.open()` debe ejecutarse desde un clic y la ventana debe permanecer abierta.

## Instrucciones para asistentes de IA

En Antigravity, Claude Code o ChatGPT/Codex (OpenAI), abre el proyecto del sitio y pega las instrucciones copiadas desde **Integrar sitio web**. El prompt identifica la URL del SDK y el ID del proyecto; el asistente debe localizar el botón existente, conectarlo con los datos actuales de cada pedido y evitar dobles envíos mientras la solicitud esté pendiente, sin cambiar el resto del flujo.

El SDK es código web normal. No requiere una integración de cuenta, clave API ni permiso para enviar datos al proveedor de IA. Los datos del pedido pasan del sitio a la instancia abierta de PrintLink, no al asistente.

## Requisitos y seguridad

- La llamada a `PrintLink.send()` debe ocurrir dentro del clic real del usuario; eso permite abrir la ventana. Si el navegador bloquea ventanas emergentes, habilítalas para el sitio.
- Conserva `window.opener`: no abras PrintLink con `noopener` o `noreferrer`, y evita políticas `Cross-Origin-Opener-Policy` que separen la ventana. El puente usa `postMessage` con origen exacto, `projectId`, sesión efímera y acuse por solicitud.
- Autoriza solo sitios que controlas. Cualquier script que se ejecute en un origen autorizado puede pedir que el proyecto procese un evento; limita el mapeo y los datos a lo necesario.
- Los eventos deben ser objetos JSON de hasta 100 KB. PrintLink rechaza orígenes no autorizados, sesiones vencidas, solicitudes repetidas y payloads inválidos.
- La ventana de PrintLink debe permanecer abierta. Conecta la impresora en esa misma ventana; permisos y conexiones físicas no pasan de otra pestaña. El puente envía a dispositivos conectados por los transportes de navegador; RawBT no forma parte del flujo web.
- `processed: true` significa que el mapeo y la vista del evento se procesaron. `sent: true` significa que el transporte aceptó los datos; no confirma que la impresora haya sacado papel.
- La configuración, la allowlist y los permisos de impresora son locales a ese navegador/dispositivo. La PWA estática no recibe webhooks en segundo plano y no procesa si se cierra o suspende la ventana.

## Desarrollo local

Para desarrollo, autoriza un origen exacto de localhost, por ejemplo `http://localhost:8000`, y sirve PrintLink desde `localhost` o HTTPS. Los sitios HTTP normales no se autorizan. Prueba primero el evento en una impresora disponible; las pruebas de software no verifican el resultado físico de un modelo concreto.


## Configurar un proyecto desde Antigravity, Claude Code o Codex (OpenAI)

Además del SDK para el sitio, PrintLink incorpora un servidor MCP local para que el asistente pueda completar la configuración de un proyecto. No es un servicio alojado: GitHub Pages publica la app estática, y Node.js ejecuta `mcp-server.js` en el mismo equipo donde corre el cliente MCP. Consulta las guías oficiales de [Antigravity](https://antigravity.google/docs/mcp/), [Claude Code](https://code.claude.com/docs/en/mcp) y [Codex](https://developers.openai.com/codex/mcp) para las rutas y controles de cada cliente.

1. En **Integraciones**, selecciona el proyecto y pulsa **Generar código temporal**. El código aleatorio dura 1, 4, 12 o 24 horas y se muestra al generarlo; en el archivo se guarda su hash. Crear otro reemplaza el único grant activo del proyecto.
2. Conserva el JSON descargado localmente. En el cliente elegido, copia su bloque de configuración, reemplaza `/ABSOLUTE/PATH/TO/...` con rutas absolutas reales y deja `PRINTLINK_ACCESS_CODE` igual al código generado. Antigravity usa su configuración MCP `mcp_config.json`; Claude Code acepta un `.mcp.json` con `mcpServers`; Codex usa TOML en `~/.codex/config.toml` (o la configuración de proyecto confiable). Se requiere Node.js y un cliente que soporte un servidor local `stdio`.
3. Pide al asistente que configure el origen real, las rutas JSON, el contenido del ticket y los perfiles de impresión necesarios. MCP fija el ID al proyecto seleccionado y no ofrece una herramienta para cambiar a otro proyecto. El asistente no puede autorizar dispositivos ni emparejar una impresora: eso se hace manualmente en el navegador, dentro de **Proyectos → Editar → Vincula varias impresoras**.
4. Al terminar, vuelve a seleccionar en **Integraciones** el mismo JSON local que exportaste; el servidor MCP ya escribió los cambios en ese archivo. La importación reemplaza configuración del proyecto seleccionado y conserva las credenciales URL que PrintLink ya tenía guardadas si el origen sigue en el mismo dominio. Revisa el origen, los mapeos y perfiles antes de conectar.

### Lo que el asistente puede editar

El servidor ofrece lectura del proyecto y herramientas para cambiar el conector REST, SSE, WebSocket o manual; el mapeo visual o script transformador; la plantilla y ancho de papel; y agregar, actualizar o quitar perfiles para un máximo de 20 impresoras por proyecto. No cambia el código del sitio por sí solo: para eso el asistente debe tener acceso al repositorio del sitio en su espacio de trabajo; el SDK de PrintLink es la ruta de eventos.

Cada evento del proyecto se mapea una vez y PrintLink intenta enviarlo a todas las impresoras activadas y conectadas de ese proyecto. Los permisos de Bluetooth/USB/Serie son propios del navegador y equipo. El transporte puede aceptar los datos sin que PrintLink confirme que salió papel; el hardware real aún requiere prueba con el usuario.

### Código y privacidad

El código dura como máximo 24 horas y se valida contra un hash guardado en el JSON del proyecto. Para revocarlo antes, genera un código nuevo o quita el grant, vuelve a exportar y reemplaza el archivo MCP que consume el servidor. El archivo anterior seguirá autorizado hasta que sea reemplazado o venza. Mantén la descarga y la configuración local fuera de Git: la configuración del cliente contiene `PRINTLINK_ACCESS_CODE`.

El servidor devuelve al modelo del asistente los resultados de las herramientas MCP. Si el cliente usa un modelo en la nube, su proveedor puede recibir esos resultados. Se redactan credenciales y parámetros URL sensibles, IDs de dispositivos y hashes; los nombres, mapeos, plantilla y otras partes no sensibles de la URL sí pueden estar en la conversación. No pongas claves, datos personales u otra información que no deba ver el proveedor en el ticket, el script o campos no sensibles.

PrintLink no aloja el MCP en GitHub Pages, no recibe ni ejecuta webhooks remotos, no almacena una impresora emparejada dentro del asistente y no imprime desde el MCP. La configuración MCP es una vía local para editar los datos del proyecto; la app del navegador sigue operando los conectores y la impresión.
