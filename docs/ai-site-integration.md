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
