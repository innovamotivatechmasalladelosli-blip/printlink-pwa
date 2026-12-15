# PrintLink — Workbench de impresión ESC/POS

PrintLink conecta fuentes de eventos con impresoras térmicas ESC/POS. Los proyectos se guardan en el dispositivo; la app no envía datos a un servidor propio.

## Qué sí hace

- Consulta fuentes REST con GET y procesa eventos nuevos en respuestas JSON; también abre conexiones SSE y WebSocket desde el navegador.
- Permite procesar un evento JSON pegado manualmente, aplicar el mismo mapeo y enviarlo a una impresora conectada.
- Recibe pedidos desde botones o eventos de sitios autorizados mediante `printlink-sdk.js` y `postMessage`; cada llamada procesa los datos JSON actuales con el mapeo y ticket del proyecto.
- Guarda proyectos en `localStorage` e importa/exporta su configuración mediante un enlace.
- Permite duplicar un proyecto para preparar una variante; la copia queda desconectada hasta que el usuario la revise y la conecte.
- Mapea rutas JSON a variables de ticket con transformaciones visuales o JavaScript estándar en un Web Worker aislado; el editor ofrece ayudas para cálculos, líneas y totales.
- Diseña tickets ESC/POS y los transmite por Bluetooth LE, WebUSB, Web Serial (COM/serial, adaptador USB-serial y Bluetooth SPP expuesto por el sistema) o RawBT en Android.
- Configura perfiles BLE de servicio, característica y tamaño de paquete; configura puertos Serie de 9600 a 115200 bps.
- Incluye formato, alineación derecha, QR, alimentación de papel, corte total/parcial y pulso de cajón en plantillas avanzadas.
- Conserva la interfaz y el shell básico para uso sin conexión mediante una PWA.

## Lo que no ofrece este despliegue

PrintLink es una app estática que se ejecuta en la ventana abierta. No incluye un backend que reciba webhooks, una cola remota, autenticación de APIs, almacenamiento compartido entre dispositivos ni escritura de órdenes. El SDK conecta un sitio abierto con un popup de PrintLink; no procesa en segundo plano y requiere autorizar el origen, conservar `window.opener` y conectar la impresora en esa misma ventana. REST/SSE/WebSocket deben ser accesibles desde el navegador y respetar CORS cuando aplique. Los conectores no siguen ejecutándose si se cierra la página o el sistema suspende el navegador.

Para integrar sitios y configurar proyectos desde Antigravity, Claude Code o Codex (OpenAI), consulta [la guía de integración con sitios y asistentes de IA](docs/ai-site-integration.md). El MCP se ejecuta localmente; GitHub Pages solo publica la interfaz estática y no aloja el servidor MCP.

La app no puede confirmar que una impresora terminó de imprimir físicamente. Bluetooth/USB/Serie informan que el navegador aceptó los datos; RawBT inicia un traspaso y su propia app muestra el resultado. Los transportes requieren una impresora ESC/POS o un puente que entienda ese lenguaje. Web Bluetooth no cubre Bluetooth clásico SPP; en escritorio, Web Serial puede usar SPP solo cuando el sistema lo presenta como un puerto. El perfil BLE, los tamaños de paquete y el protocolo ESC/POS dependen del modelo.

## Ejecutar localmente

Sirve la carpeta desde HTTPS o `localhost`:

```bash
python3 -m http.server 8000
```

Abre `http://localhost:8000`. Web Bluetooth, WebUSB y Web Serial requieren contexto seguro y un navegador compatible. Web Serial se usa principalmente en escritorio.

## Flujo de trabajo

1. En **Proyectos**, crea un proyecto REST, SSE, WebSocket o manual. Para REST, define la URL y el intervalo. La primera respuesta se usa como referencia para no reimprimir datos antiguos; activa **Procesar la primera respuesta REST** cuando sea el evento que quieres procesar.
2. Configura el mapeo y la plantilla. El área de diagnóstico usa un JSON de ejemplo solo si pulsas **Probar mapeo**; no lo envía a la impresora.
3. Guarda el proyecto. En **Monitor**, selecciónalo y pulsa **Probar origen** para realizar una consulta/handshake real, o **Conectar fuente** para dejar el conector funcionando mientras la pestaña permanezca abierta.
4. En **Impresora**, elige BLE, USB, Serie o RawBT. En Serie, usa la velocidad indicada por el fabricante. En BLE, guarda los UUID y el tamaño de paquete si el perfil común no coincide; empieza con 20 bytes. Después pulsa **Imprimir ticket de prueba**. La conexión por sí sola no prueba compatibilidad con el protocolo.
5. Para probar un flujo con datos reales sin fuente automática, selecciona el proyecto, pega el evento JSON en **Entrada manual** y pulsa **Procesar evento**. Con un destino conectado, PrintLink intenta enviar los datos; la app no confirma que el ticket haya salido físicamente.
6. RawBT es una opción de traspaso manual para Android; la app RawBT muestra si recibió el trabajo.

El ticket usa variables como `{{numero}}` y etiquetas `[B]negritas[/B]`, `[BIG]texto grande[/BIG]`, `[CENTER]centrado[/CENTER]`, `[ALIGN:right]`, `[QR:contenido]`, `[FEED:3]`, `[CUT]`, `[CUT:PARTIAL]` y `[DRAWER]`. Verifica en el manual si el modelo admite corte y apertura de cajón.

## JavaScript para transformaciones

El script recibe el objeto `event` y debe devolver un objeto; cada propiedad puede insertarse en el ticket como `{{nombre}}`. Ejemplo:

```js
const order = helpers.get(event, 'order', {});
const items = helpers.get(order, 'items', []);
const subtotal = items.reduce((sum, item) =>
  sum + helpers.number(item.quantity, 0) * helpers.number(item.price, 0), 0
);
return {
  numero: order.id ?? event.id ?? '—',
  detalle: items.map(item => `${item.quantity} × ${item.name}`).join('\n'),
  total: helpers.currency(subtotal, 'MXN', 'es-MX'),
  fecha: helpers.date(order.created_at)
};
```

Utilidades disponibles: `get(obj, ruta, alternativo)`, `text(valor)`, `number(valor, alternativo)`, `currency(valor, moneda, región)`, `date(valor, región, opciones)`, `sum(arreglo, ruta)`, `round(valor, decimales)` y `join(arreglo, separador, ruta)`. El script se ejecuta sin APIs comunes de red o DOM, con límite de 1.5 s. Al compartir un proyecto, el enlace incluye el código; evita datos personales o secretos.

## Comandos ESC/POS avanzados

`[ALIGN:right]` alinea texto a la derecha; `[FEED:3]` alimenta hasta 20 líneas; `[CUT]` o `[CUT:PARTIAL]` solicita corte total o parcial; `[DRAWER]` envía el pulso ESC/POS estándar a un cajón conectado. Estas operaciones son opcionales del modelo y no producen confirmación física.

## Límites de conectores e impresión

- REST requiere una respuesta JSON y una API que permita el origen de la app. La consulta inicial se omite por defecto; en arreglos se deduplica por campos comunes (`id`, `eventId`, `orderId`, `numero`) o por contenido cuando no hay ID estable.
- SSE escucha `message` de forma predeterminada; si el servidor usa eventos nombrados, configura su nombre en el proyecto.
- Sin un ID/cursor estable, el navegador no puede garantizar entrega exactamente una vez si la fuente cambia o recicla eventos.
- Cada fabricante BLE puede usar UUID, MTU, fragmentación y protocolo distintos. PrintLink permite configurar servicio, característica y fragmentos de 20, 64, 128, 182 o 244 bytes; aumenta desde 20 solo si el fabricante lo admite.
- Web Serial requiere permiso del usuario y un navegador compatible en un contexto seguro. Bluetooth SPP funciona solo si el sistema operativo lo expone como puerto serie; el formato es 8N1 y la velocidad debe coincidir con el manual.
- USB requiere un endpoint de salida accesible a WebUSB; ciertos controladores de impresión mantienen el dispositivo fuera del acceso del navegador.
- RawBT requiere Android y la app instalada. El traspaso por esquema no entrega una confirmación de impresión a PrintLink.
- Los caracteres fuera de ASCII dependen de la página de códigos de la impresora. El ancho de 58/80 mm y la vista previa no sustituyen una prueba con el modelo real.
- Los enlaces de importación codifican la fuente, el mapeo, el script y la plantilla en Base64URL; no están cifrados. No incluyas credenciales ni datos sensibles.

## Pruebas

```bash
npm test
```

Las pruebas cubren mapeo, persistencia y migración, autorización/handshake anti-replay del puente web, crear/editar/compartir/importar proyectos, lectura/deduplicación/cancelación REST, SSE nombrado, WebSocket, comandos ESC/POS y escrituras simuladas BLE/USB/Serie. Para recorrer los flujos de la interfaz en Chromium, ejecuta `npm run test:browser` (requiere `chromium` en PATH). Las pruebas simuladas validan estados y bytes aceptados por el transporte; no comprueban impresión física ni sustituyen una prueba con el modelo real.

## Archivos principales

- `index.html`, `app.css`: interfaz Workbench y diseño adaptable.
- `app.js`: coordinación de acciones, entrada manual, vista previa y envío serializado.
- `project-manager.js`: persistencia e importación/exportación local.
- `connector-engine.js`: REST, SSE, WebSocket y sonda de diagnóstico.
- `data-mapper.js`, `connector-mapping.css`: mapeo declarativo, scripts aislados y editor.
- `web-bridge.js`, `printlink-sdk.js`: validación local de origen/sesión y SDK de navegador para eventos desde sitios externos.
- `printer-driver.js`: comandos ESC/POS, perfiles BLE, WebUSB, Web Serial y RawBT.
- `document-designer.js`, `document-designer.css`: diseñador y vista previa del papel.
- `sw.js`: shell offline de la PWA.


## MCP local para configurar proyectos con IA

La sección **Integraciones** genera un código aleatorio temporal por proyecto (1, 4, 12 o 24 horas), conserva solo su hash y descarga un archivo JSON de trabajo. El único grant activo del proyecto se reemplaza al generar otro. El servidor MCP corre con Node.js en el equipo donde está abierto el cliente, por stdio; GitHub Pages **no** ejecuta procesos Node ni recibe webhooks.

El servidor ofrece cinco herramientas para leer el proyecto seleccionado y actualizar su origen (REST/SSE/WebSocket/manual), mapeo JSON, plantilla/ancho de papel y hasta 20 perfiles de impresora. No concede permisos de hardware ni puede emparejar impresoras desde el navegador. El MCP actualiza el mismo JSON local; cuando termine, selecciona de nuevo ese archivo en **Integraciones** para importar los cambios y revisa el proyecto antes de conectarlo. Reexporta y reemplaza el archivo local para revocar el código antes de su vencimiento; el archivo anterior queda autorizado hasta que lo reemplaces o venza el grant.

En **Integraciones**, genera el código, guarda la descarga local y copia el bloque del cliente. Reemplaza las rutas de ejemplo por la ruta absoluta de `mcp-server.js` y del JSON descargado. Configura el servidor `stdio` en Antigravity, `.mcp.json` de Claude Code o `~/.codex/config.toml` de Codex. Necesitas Node.js. No subas el JSON ni la configuración con `PRINTLINK_ACCESS_CODE` al repositorio, a un prompt compartido o a un servicio público; los archivos `printlink-*.json` quedan ignorados por Git.

El servidor verifica el hash y la caducidad en cada llamada, fija el ID del único proyecto, rechaza credenciales y parámetros sensibles en URLs nuevas, redacta secretos URL, hashes y device IDs de sus respuestas y escribe cambios de forma atómica. Los secretos URL locales se quitan de la exportación y se restauran al importar cambios del mismo origen. El código de acceso se muestra al generarlo y queda en la configuración local del cliente MCP.

El cliente de IA ve los datos que devuelven las herramientas MCP; si el modelo elegido funciona en la nube, su proveedor puede recibir esos resultados. MCP redacta credenciales URL, pero nombres, plantillas, mapeos y partes no sensibles de la URL pueden aparecer en la conversación del asistente. No incluyas información sensible en el mapeo, la plantilla ni parámetros que no deban compartirse.

```bash
node --version
node mcp-server.js
```

El segundo comando por sí solo termina con un error descriptivo si faltan las tres variables `PRINTLINK_PROJECT_FILE`, `PRINTLINK_PROJECT_ID` y `PRINTLINK_ACCESS_CODE`; normalmente el cliente MCP las proporciona desde su configuración. La suite `npm test` cubre el protocolo, el alcance de proyecto, caducidad, redacción, validación y persistencia. Las pruebas no validan compatibilidad de una impresora física.
