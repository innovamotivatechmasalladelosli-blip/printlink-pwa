# PrintLink — Controlador universal de impresión

PWA ligera en HTML, CSS y JavaScript vanilla para conectar eventos de sitios web con impresoras térmicas ESC/POS. El objetivo es crear una configuración por proyecto y compartirla sin que la otra persona tenga que modificar código.

## Qué incluye este primer MVP

- Interfaz adaptable con Monitor, Proyectos e Impresora.
- Proyectos guardados localmente en el navegador (localStorage).
- Importación de proyecto desde `?import=BASE64URL` y exportación de un enlace copiable.
- Conectores de consulta REST (GET), Server-Sent Events y WebSocket; el modo manual sirve para pruebas.
- Plantillas con `{{variables}}`, etiquetas `[B]`, `[BIG]`, `[CENTER]` y códigos `[QR:contenido]`.
- Diseñador visual editable con selección de impresoras autorizadas, conexión Bluetooth/USB/RawBT y vista previa adaptable a papel de 58 u 80 mm.
- Salida ESC/POS por Web Bluetooth, WebUSB o esquema `rawbt:base64,` en Android con RawBT instalado.
- Caché de la app para abrir la interfaz sin conexión.

## Ejecutar

Sirve la carpeta desde HTTPS o `localhost`; las APIs de Bluetooth y USB requieren un contexto seguro y una acción explícita del usuario. Por ejemplo:

```bash
python3 -m http.server 8000
```

Abre `http://localhost:8000`. En un servidor público, despliega estos archivos en Pages u otro hosting estático HTTPS. No necesita backend para guardar proyectos en el dispositivo.

## Flujo rápido

1. Abre **Proyectos → Nuevo proyecto** y define nombre, tipo de disparador, URL e intervalo REST.
2. En el diseñador, elige una impresora autorizada o vincula Bluetooth/USB/RawBT, selecciona 58 u 80 mm y edita directamente el papel. Inserta campos dinámicos, aplica formato o añade un QR; la plantilla avanzada sigue disponible.
3. Pulsa **Guardar proyecto**. La vista muestra datos de ejemplo; al imprimir se sustituyen por los campos recibidos del evento.
4. Pulsa **Conectar** en el proyecto. REST toma una lectura inicial como punto de control y procesa cambios posteriores para evitar reimprimir el estado antiguo.
5. Usa **Compartir** para copiar el enlace e importar la misma configuración en otro dispositivo.

## Límites conocidos del prototipo

- Para REST, el endpoint debe permitir CORS y devolver JSON; la consulta usa GET. No incluye autenticación de API, Firebase SDK, almacenamiento remoto ni escritura de órdenes.
- La lectura inicial REST se omite deliberadamente. Para eventos fiables, conviene que la API exponga IDs estables o un cursor/`since`.
- Cada fabricante BLE puede usar UUID, tamaño de paquete y protocolo distintos. El controlador parte de UUID BLE frecuentes y puede necesitar ajustes por modelo.
- RawBT requiere Android y la app instalada. Los caracteres fuera de ASCII dependen de la página de códigos configurada en la impresora.
- Los enlaces de importación contienen nombre, fuente y plantilla codificados en Base64URL; no son un mecanismo de cifrado. La app bloquea parámetros URL típicos de secretos, pero no se deben incluir credenciales.
- Los permisos de Bluetooth/USB no se pueden guardar como una conexión universal reutilizable entre navegadores; pueden requerir que la persona los vuelva a conceder.
- El ancho de 58/80 mm ajusta la vista previa. El ancho imprimible real, los saltos de línea y las fuentes varían según el modelo y su configuración.
- La generación de QR para compartir el proyecto no está incluida en esta primera iteración. El enlace copiable sí importa el proyecto.

## Estructura

- `index.html`: interfaz y estilos.
- `app.js`: coordinación de la interfaz y acciones.
- `project-manager.js`: persistencia e importación/exportación.
- `connector-engine.js`: REST, SSE y WebSocket.
- `printer-driver.js`: comandos ESC/POS y transportes.
- `document-designer.js` y `document-designer.css`: editor visual, selección de destino y vista previa de papel.
- `manifest.json`, `sw.js`, `icon.svg`: instalación y modo offline.

## Siguientes pasos sugeridos

1. Probar el transporte con modelos concretos de impresora y añadir perfiles BLE/USB configurables.
2. Añadir autenticación segura por dispositivo, sin exportar secretos.
3. Añadir adaptador Firebase opcional y estrategia de deduplicación/cursor para cada fuente.
4. Incorporar generación QR local, cola de impresión, reintentos y gestión de errores.
5. Añadir pruebas automáticas para importación, plantillas, ESC/POS y conectores.

## Licencia

Pendiente de elegir licencia antes de abrir el código públicamente.
