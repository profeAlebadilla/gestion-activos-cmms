# Plataforma de gestión de activos desde CSV de CMMS

Aplicación web estática en español para revisar el caso docente ACT010-B. Lee los CSV directamente en el navegador; no necesita servidor de cálculo ni envía los datos a un servicio externo.

## Requisitos

- Node.js 20 o superior
- npm

## Ejecutar en localhost

Desde PowerShell:

```powershell
cd .\gestion-activos-web
npm install
npm run dev
```

Abre la dirección que Vite indique, normalmente `http://localhost:5173/`.

La aplicación inicia con los ocho CSV de `public/data`. En **Cargar mis CSV** se pueden importar o reemplazar archivos que conserven sus nombres originales. El lote 07 permanece como fuente separada y se agrega a una copia lógica de la historia al activar **Aplicar lote 07**.

## Pruebas y publicación local

```powershell
npm test
npx tsc --noEmit
npm run build
npm run preview
```

`npm run build` genera el sitio estático en `docs/`, listo para publicarse como carpeta de una rama. La base relativa (`./`) y la navegación interna evitan depender de rutas de servidor; `public/.nojekyll` se copia al resultado.

## GitHub Pages

1. Crea o utiliza el repositorio público del equipo y sube el contenido de `gestion-activos-web`, incluyendo `docs/`, los CSV de ejemplo y los archivos de pruebas.
2. No subas `node_modules`, secretos, archivos `.env` ni datos personales.
3. En **Settings → Pages**, selecciona **Deploy from a branch**, la rama `main` y la carpeta `/docs`.
4. Guarda, espera la publicación y comprueba la URL de Pages, la carga de los CSV y la vista de validación.

La salida compilada se debe regenerar con `npm run build` después de cada cambio. Este proyecto no contiene credenciales ni configura una publicación automática.

## Reglas y poblaciones

- El lector acepta CSV UTF-8/BOM, separador coma y campos entrecomillados; conserva la fila original, nombre del archivo y número de línea.
- Normaliza espacios y un apóstrofo inicial usado para preservar texto. OT, Aviso y Equipo se mantienen como texto.
- El historial interpreta fechas `DD-MM-AAAA HH:mm`; los adjuntos aceptan fechas ISO y meses `AAAA-MM`. Los vacíos no son fechas ni ceros.
- Excluye del historial tratado las fechas de fin anteriores al inicio. Conserva una sola copia de duplicados exactos y marca, sin borrar, datos incompletos y detenciones mayores que la duración de la OT.
- La cohorte CMMS cuenta avisos únicos de correctivos no planificados creados en 2025, con aviso válido y cierre acreditado antes de 2026. Los pendientes se informan aparte.
- La confiabilidad de los seis activos piloto usa fallas confirmadas por ocurrencia y exposición de los CSV 02/03, incluida una falla cuyo cierre siga pendiente.
- Pareto y Jack Knife recalculan sus cortes desde el mismo subconjunto; los puntos cero no se inventan en los ejes logarítmicos.
- La criticidad usa frecuencia confirmada por equipo y modo, severidad máxima y escalamiento por seguridad/ambiente. Las dos rutas RCM iniciales reproducen las filas M-01/M-02 del libro de referencia; se identifican como propuestas sujetas a validación técnica.
- La programación seleccionada es simulada. La interfaz revisa preparación, ventanas, turno, capacidad diaria y concurrencia; no registra una ejecución real.
- La economía distingue costo directo de pérdida de margen y permite editar/restaurar `rᶠ`, `rᵈ`, `s`, `m` y el costo anual del tratamiento del CSV 06.
- Un proyecto JSON versión 1 guarda fuentes importadas, decisiones FMECA/RCM, supuestos, filtros, activo seleccionado, selección del programa y estado del lote. La edición también queda guardada en el almacenamiento local del navegador.

## Estructura

- `src/engine.ts`: parser y funciones de cálculo sin dependencia de la interfaz.
- `src/App.tsx`: navegación, carga, tablas, gráficos, edición y exportación.
- `src/engine.test.ts`: pruebas del caso base/lote, indicadores, criticidad, backlog, Jack Knife, economía y competencia de ventanas.
- `public/data/`: los ocho CSV simulados originales.
- `docs/`: sitio estático generado para GitHub Pages.

Las decisiones FMECA/RCM y los supuestos del libro de referencia requieren revisión del equipo. No se recibió un archivo `Diagrama_RCM_II.pdf` en la carpeta de antecedentes; la plataforma conserva la ruta consignada en el Excel y expone la validación técnica pendiente.
