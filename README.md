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

Para integrar un botón o evento web con Antigravity, Claude Code o ChatGPT/Codex (OpenAI), consulta [la guía de integración con sitios y asistentes de IA](docs/ai-site-integration.md). La IA modifica el código del sitio; PrintLink recibe los eventos localmente y no envía pedidos al proveedor de IA.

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
