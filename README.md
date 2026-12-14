# PrintLink — Controlador universal de impresión

PWA ligera en HTML, CSS y JavaScript vanilla para conectar eventos de sitios web con impresoras térmicas ESC/POS. El objetivo es crear una configuración por proyecto y compartirla sin que la otra persona tenga que modificar código.

## Qué incluye este primer MVP

- Interfaz adaptable con Monitor, Proyectos e Impresora.
- Proyectos guardados localmente en el navegador (localStorage).
- Importación de proyecto desde `?import=BASE64URL` y exportación de un enlace copiable.
- Conectores de consulta REST (GET), Server-Sent Events y WebSocket; el modo manual sirve para pruebas.
- Mapeo visual de rutas JSON hacia variables del ticket, transformaciones simples y prueba con un evento de ejemplo.
- Modo avanzado para transformar eventos con JavaScript en un Web Worker aislado, sin DOM ni APIs de red comunes y con límite de ejecución.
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
2. En **Mapeo de datos**, añade filas para relacionar una variable del ticket (por ejemplo, `numero`) con una ruta del evento (por ejemplo, `order.id`). Puedes elegir una transformación y un valor alternativo; el ejemplo JSON solo se usa para probar y no se guarda.
3. Opcionalmente, cambia a **JavaScript** para devolver un objeto con los campos del ticket. El editor incluye un ejemplo y puedes probar el resultado antes de guardar.
4. En el diseñador, elige una impresora autorizada o vincula Bluetooth/USB/RawBT, selecciona 58 u 80 mm y edita directamente el papel. Inserta campos dinámicos, aplica formato o añade un QR; la plantilla avanzada sigue disponible.
5. Pulsa **Guardar proyecto** y luego **Conectar**. REST toma una lectura inicial como punto de control y procesa cambios posteriores para evitar reimprimir el estado antiguo.
6. Usa **Compartir** para copiar el enlace e importar la misma configuración en otro dispositivo. El enlace incluye las reglas y el script configurados, pero no el evento JSON de prueba.

### Mapeo y scripts

El modo visual admite hasta 40 campos y las transformaciones Texto, Quitar espacios, Mayúsculas, Minúsculas, Número, Fecha local y JSON. Las rutas aceptan propiedades anidadas (`order.customer.name`) e índices (`items[0].name`).

El modo JavaScript recibe `event` y `helpers`; debe devolver un objeto, por ejemplo `return { numero: helpers.get(event, 'order.id', '') };`. El script corre en un Web Worker, con límite de 1.5 segundos; se bloquean el DOM, las importaciones y las APIs de red habituales. No pegues credenciales ni datos sensibles: el código sí se incluye al compartir un proyecto.

## Límites conocidos del prototipo

- Para REST, el endpoint debe permitir CORS y devolver JSON; la consulta usa GET. No incluye autenticación de API, Firebase SDK, almacenamiento remoto ni escritura de órdenes.
- El mapeo de scripts es JavaScript local del navegador y no sustituye una API de integración segura; un script que exceda el tiempo límite se detiene y genera un error en el registro.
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
- `data-mapper.js`, `connector-mapping.css`: mapeo declarativo, ejecución aislada de scripts y UI del editor.
- `printer-driver.js`: comandos ESC/POS y transportes.
- `document-designer.js` y `document-designer.css`: editor visual, selección de destino y vista previa de papel.
- `manifest.json`, `sw.js`, `icon.svg`: instalación y modo offline.

## Siguientes pasos sugeridos

1. Probar el transporte con modelos concretos de impresora y añadir perfiles BLE/USB configurables.
2. Añadir autenticación segura por dispositivo, sin exportar secretos.
3. Añadir adaptador Firebase opcional y estrategia de deduplicación/cursor para cada fuente.
4. Incorporar generación QR local, cola de impresión, reintentos y gestión de errores.
5. Ampliar las pruebas automáticas para importación, plantillas, ESC/POS y conectores. Las pruebas de mapeo se ejecutan con `npm test`.

## Licencia

Pendiente de elegir licencia antes de abrir el código públicamente.
