# PrintLink — Workbench de impresión ESC/POS

PrintLink conecta un navegador con fuentes de eventos y una impresora térmica. Los proyectos se guardan en el dispositivo; la app no envía datos a un servidor propio.

## Qué sí hace

- Consulta fuentes REST con GET y procesa eventos nuevos en respuestas JSON; también abre conexiones SSE y WebSocket desde el navegador.
- Permite procesar un evento JSON pegado manualmente, aplicar el mismo mapeo y enviarlo a una impresora conectada.
- Guarda proyectos en `localStorage` e importa/exporta su configuración mediante un enlace.
- Permite duplicar un proyecto para preparar una variante; la copia queda desconectada hasta que el usuario la revise y la conecte.
- Mapea rutas JSON a variables de ticket con transformaciones visuales o un script en Web Worker aislado.
- Diseña tickets ESC/POS y los transmite por Web Bluetooth, WebUSB o mediante el traspaso RawBT en Android.
- Conserva la interfaz y el shell básico para uso sin conexión mediante una PWA.

## Lo que no ofrece este despliegue

PrintLink es una app estática que se ejecuta en la pestaña abierta. No incluye un backend que reciba webhooks, una cola remota, autenticación de APIs, almacenamiento compartido entre dispositivos ni escritura de órdenes. REST/SSE/WebSocket deben ser accesibles desde el navegador y respetar CORS cuando aplique. Los conectores no siguen ejecutándose si se cierra la página o el sistema suspende el navegador.

La app no puede confirmar que una impresora terminó de imprimir físicamente. Bluetooth/USB informan que el navegador aceptó los datos; RawBT solo recibe una solicitud de traspaso y su propia app muestra el resultado. Web Bluetooth no es compatible con muchas impresoras Bluetooth clásico SPP. El perfil BLE y el protocolo ESC/POS dependen del modelo.

## Ejecutar localmente

Sirve la carpeta desde HTTPS o `localhost`:

```bash
python3 -m http.server 8000
```

Abre `http://localhost:8000`. Web Bluetooth y WebUSB requieren contexto seguro y un navegador compatible.

## Flujo de trabajo

1. En **Proyectos**, crea un proyecto REST, SSE, WebSocket o manual. Para REST, define la URL y el intervalo. La primera respuesta se usa como referencia para no reimprimir datos antiguos; activa **Procesar la primera respuesta REST** cuando sea el evento que quieres procesar.
2. Configura el mapeo y la plantilla. El área de diagnóstico usa un JSON de ejemplo solo si pulsas **Probar mapeo**; no lo envía a la impresora.
3. Guarda el proyecto. En **Monitor**, selecciónalo y pulsa **Probar origen** para realizar una consulta/handshake real, o **Conectar fuente** para dejar el conector funcionando mientras la pestaña permanezca abierta.
4. En **Impresora**, vincula Bluetooth o USB, guarda los UUID del fabricante si el perfil BLE predeterminado no coincide y pulsa **Imprimir ticket de prueba**. La conexión BLE/USB por sí sola no prueba que el protocolo sea compatible.
5. Para probar un flujo con datos reales sin fuente automática, selecciona el proyecto, pega el evento JSON en **Entrada manual** y pulsa **Procesar evento**. Con un destino conectado, PrintLink intenta enviar los datos; la app no confirma que el ticket haya salido físicamente.
6. RawBT es una opción de traspaso manual para Android; la app RawBT muestra si recibió el trabajo.

El ticket usa variables como `{{numero}}` y etiquetas `[B]negritas[/B]`, `[BIG]texto grande[/BIG]`, `[CENTER]centrado[/CENTER]` y `[QR:contenido]`.

## Límites de conectores e impresión

- REST requiere una respuesta JSON y una API que permita el origen de la app. La consulta inicial se omite por defecto; en arreglos se deduplica por campos comunes (`id`, `eventId`, `orderId`, `numero`) o por contenido cuando no hay ID estable.
- SSE escucha `message` de forma predeterminada; si el servidor usa eventos nombrados, configura su nombre en el proyecto.
- Sin un ID/cursor estable, el navegador no puede garantizar entrega exactamente una vez si la fuente cambia o recicla eventos.
- Cada fabricante BLE puede usar UUID, MTU, fragmentación y protocolo distintos. PrintLink usa fragmentos conservadores y permite configurar el servicio/característica, pero no cubre impresoras clásicas SPP.
- USB requiere un endpoint de salida accesible a WebUSB; ciertos controladores de impresión mantienen el dispositivo fuera del acceso del navegador.
- RawBT requiere Android y la app instalada. El traspaso por esquema no entrega una confirmación de impresión a PrintLink.
- Los caracteres fuera de ASCII dependen de la página de códigos de la impresora. El ancho de 58/80 mm y la vista previa no sustituyen una prueba con el modelo real.
- Los enlaces de importación codifican la fuente, el mapeo, el script y la plantilla en Base64URL; no están cifrados. No incluyas credenciales ni datos sensibles.

## Pruebas

```bash
npm test
```

Las pruebas cubren mapeo, persistencia y migración, crear/editar/compartir/importar proyectos, lectura/deduplicación/cancelación REST, SSE nombrado, WebSocket, comandos ESC/POS y escrituras simuladas BLE/USB. Para recorrer los flujos de la interfaz en Chromium, ejecuta `npm run test:browser` (requiere `chromium` en PATH). Las pruebas simuladas validan estados y bytes aceptados por el transporte; no comprueban impresión física ni sustituyen una prueba con el modelo real.

## Archivos principales

- `index.html`, `app.css`: interfaz Workbench y diseño adaptable.
- `app.js`: coordinación de acciones, entrada manual, vista previa y envío serializado.
- `project-manager.js`: persistencia e importación/exportación local.
- `connector-engine.js`: REST, SSE, WebSocket y sonda de diagnóstico.
- `data-mapper.js`, `connector-mapping.css`: mapeo declarativo, scripts aislados y editor.
- `printer-driver.js`: render ESC/POS, perfiles BLE, WebUSB y RawBT.
- `document-designer.js`, `document-designer.css`: diseñador y vista previa del papel.
- `sw.js`: shell offline de la PWA.
