# UX/UI Design Spec: Portal simulado de Disbursements (wenia-poc)

**Versión:** 2.0 · **Fecha:** 2026-12-08 · **Autor:** Felipe Pabón
**Cambios frente a v1.0:** empresa por lote, cuarentena y rechazo por malware, descarga de `errores.csv`, revisión manual, datos del Provider Gateway, outbox y avance por empresa en el panel en vivo; "orden de pago" en lugar de "instrucción".
**Modo:** B — Producto nuevo (Next.js 16 + React 19 + TypeScript + Tailwind CSS 4, componentes al estilo shadcn/ui escritos a mano)
**Design system:** tokens en `apps/portal/app/globals.css`
**Mockups:** las propias pantallas de la PoC (no hay mockups separados; los wireframes están en `wenia-poc-functional-specs.md`, sección 5)

---

## 1. Context

- **Usuarios y frecuencia:** Felipe (evaluador) en sesiones de experimento; Ana y Luis como roles simulados para mostrar el flujo de negocio.
- **Dispositivo:** escritorio, pantalla de 1280 px o más, también proyectado en una entrevista. Densidad media: números grandes y legibles a distancia.
- **Locale:** español de Colombia; montos en COP con separador de miles `.` (`Intl.NumberFormat('es-CO')`); horas en formato 24 h.
- **Documentos previos:** PRD y specs funcionales de la PoC.

**Decisión de modo:** no existe un frontend previo de Disbursements en este repositorio y el portal es desechable. Se usa el stack del Modo B, pero sin instalar la CLI de shadcn/ui: se escriben 6 componentes base con Tailwind para mantener la PoC con pocas dependencias.

## 2. User Flows

### Flujo 1: Correr un experimento

```mermaid
flowchart TD
    A[Inicio: Corridas] --> B[Elegir E1–E4, perfil y saldo]
    B --> C[Crear corrida]
    C --> D[Detalle de corrida]
    D --> E{¿Cómo cargar?}
    E -->|Generar lotes| F[Lotes repartidos entre empresas, en cuarentena]
    E -->|Lote con malware de prueba| F
    E -->|Subir CSV con empresa| G[Validar tamaño y tipo en cliente]
    G -->|Inválido| G1[Mensaje de error junto al campo]
    G -->|Válido| F
    F --> Q[UPLOADED: En cuarentena, escaneando]
    Q -->|Amenaza| R[REJECTED: archivo rechazado por malware]
    Q -->|Limpio| H[VALIDATING: barra indeterminada]
    H --> I[PENDING_APPROVAL con resumen y errores.csv]
    I --> J{Usuario actual}
    J -->|Mismo preparador| J1[Botón Aprobar deshabilitado + motivo]
    J -->|Otro usuario| K[Aprobar]
    K --> L[EXECUTING: panel en vivo]
    L --> M[COMPLETED: criterios finales y exportar JSON]
    L --> N[Órdenes inciertas sin evidencia: Revisión manual]
```

### Flujo 2: Cancelar un lote
Detalle de corrida → lote en `PENDING_APPROVAL` o `EXECUTING` → Cancelar → confirmación en diálogo (acción irreversible) → lote `CANCELLED` y conteo de órdenes de pago canceladas. Las órdenes ya enviadas no cambian (cancelar después del envío está fuera de alcance).

## 3. Information Architecture

### Screen inventory

| ID | Pantalla | Propósito | Rol | Entrada |
|---|---|---|---|---|
| S01 | Corridas (`/`) | Crear y listar corridas | Todos | Raíz |
| S02 | Detalle de corrida (`/runs/[id]`) | Lotes, panel en vivo y criterios | Todos | Fila de S01 |
| S03 | Detalle de lote (`/runs/[id]/batches/[batchId]`) | Estado de cuarentena, resumen de validación, errores por fila con descarga, estados por proveedor | Todos | Fila de lotes en S02 |

### Navigation model
- Global: barra superior con nombre, selector de usuario (ana, luis, carla) y la etiqueta fija "Entorno simulado".
- Contextual: migas `Corridas / Corrida 3 / Lote L-1`.

## 4. Design System

### Tokens

| Categoría | Token | Valor | Uso |
|---|---|---|---|
| Color | `--background` | `#f8fafc` | Fondo |
| Color | `--foreground` | `#0f172a` | Texto |
| Color | `--primary` | `#4f46e5` | Acción principal |
| Color | `--muted` | `#64748b` | Texto secundario |
| Color | `--success` | `#15803d` | Criterio cumplido |
| Color | `--destructive` | `#b91c1c` | Criterio no cumplido, cancelar |
| Color | `--warning` | `#b45309` | Aviso de saldo |
| Color | `--provider-a` | `#2563eb` | Serie de A |
| Color | `--provider-b` | `#9333ea` | Serie de B |
| Tipografía | `font-sans` | system-ui | Todo el texto |
| Tipografía | `tabular-nums` | — | Todas las cifras |
| Radio | `--radius` | 0,5 rem | Tarjetas, botones |

Todos los colores de texto cumplen contraste ≥ 4,5:1 sobre `--background`. El estado de un criterio nunca se comunica solo por color: lleva texto "Cumple" o "No cumple" e icono.

### Component inventory

| Componente | Fuente | Variantes | Estados |
|---|---|---|---|
| `Button` | nuevo (estilo shadcn) | primary, secondary, destructive | default, hover, focus, disabled, loading |
| `Card` | nuevo | — | — |
| `Badge` | nuevo | por estado de lote (incluye `REJECTED`) u orden de pago (incluye `MANUAL_REVIEW` = "Revisión manual") | — |
| `Stat` | nuevo | normal, grande | cargando |
| `RpsChart` | nuevo (SVG) | proveedor A, B | sin datos, en vivo |
| `CriteriaTable` | nuevo | — | pendiente, cumple, no cumple |
| `UserSwitcher` | nuevo (`<select>` nativo) | — | — |

## 5. Screens

### S01 — Corridas
- **Propósito:** crear un experimento comparable y ver el historial.
- **Datos:** `GET /api/runs`.
- **Acciones:** crear corrida (`POST /api/runs`).
- **Estados:** vacío ("Aún no hay corridas. Crea la primera con E4"), cargando (filas esqueleto), error (mensaje y reintentar).

### S02 — Detalle de corrida
- **Propósito:** operar los lotes y ver la ejecución en vivo.
- **Datos:** `GET /api/runs/[id]` (lotes) y `GET /api/runs/[id]/metrics` cada 1 s mientras haya lotes en ejecución.
- **Acciones:** generar lotes (se reparten entre EMP-1, EMP-2 y EMP-3), generar un lote con malware de prueba, subir CSV eligiendo la empresa, aprobar, cancelar, exportar JSON, finalizar corrida. Cada clic que crea lotes manda una `Idempotency-Key` nueva.
- **Tabla de lotes:** columna Empresa; un lote `REJECTED` dice "Rechazado: malware".
- **Panel en vivo:** rps por proveedor, avance por estado (incluye Revisión manual), Accounts, Gateway (cupos concedidos y vencidos, modo del limitador: Redis o cuota local), eventos de outbox y tabla de avance por empresa.
- **Estados:** sin lotes, en cuarentena, ingesta en curso, esperando aprobación, ejecutando, completada, error de conexión con los simuladores o el Gateway (banner con el servicio caído).

### S03 — Detalle de lote
- **Propósito:** explicar el resultado de un lote a Ana o Luis.
- **Datos:** `GET /api/batches/[id]`.
- **Estados:** en cuarentena ("Escaneando el archivo antes de leerlo"), rechazado por malware ("El archivo no se procesó: el escaneo encontró una amenaza"), validando, con errores (enlace "Descargar errores.csv"), sin errores, aviso de saldo.
- **Texto:** la tabla se titula "Órdenes de pago por estado y proveedor".

## 6. Component Map (handoff a technical-specs)

| Elemento | Componente | Props clave |
|---|---|---|
| Formulario de corrida | `RunForm` (organismo) | `onCreated(runId)` |
| Tabla de corridas | `RunsTable` | `runs` |
| Tabla de lotes | `BatchesTable` | `runId`, `batches`, `currentUser` |
| Panel en vivo | `LivePanel` | `metrics` (incluye `gateway`, `outbox`, `companies`) |
| Gráfica rps | `RpsChart` | `series: number[]`, `limit`, `color`, `label` |
| Criterios | `CriteriaTable` | `criteria: Criterion[]` |
| Carga | `BatchesPanel` | `runId`, `currentUser`, empresa elegida |
| Detalle de lote | `BatchDetail` | `batchId`; muestra el enlace de errores si `errorsFileAvailable` |

## 7. Accessibility Requirements (WCAG 2.2 AA)

- Contraste ≥ 4,5:1 en texto y ≥ 3:1 en bordes de controles y líneas de la gráfica.
- Todo operable con teclado y foco visible (`focus-visible:ring-2`).
- `RpsChart` con `role="img"` y `aria-label` que dice el pico y el límite; los números también aparecen en texto.
- El panel en vivo usa `aria-live="polite"` solo en el resumen de criterios, no en cada contador, para no saturar el lector de pantalla.
- Objetivos táctiles de 24 × 24 px como mínimo.

## 8. Usability Test Plan

Una prueba con 3 personas técnicas (no se necesitan 5 en una PoC):
1. Crear una corrida E4 al 70 % y lanzar dos lotes de ejemplo. Éxito: sin ayuda, en menos de 2 min.
1b. Cargar el lote con malware de prueba y explicar qué pasó. Éxito: dice que el archivo se rechazó sin procesarse.
2. Explicar por qué un lote no se puede aprobar con el usuario actual. Éxito: lo deduce del mensaje.
3. Decir si E3 cumple la hipótesis y por qué. Éxito: identifica "pagos sin débito" en el panel.

## 9. Implementation Guidance

- Server Components para las páginas; componentes cliente solo donde hay polling o formularios.
- React Query con `refetchInterval` de 1 s mientras la corrida esté activa y desactivado al terminar.
- Sin `dangerouslySetInnerHTML`. Los motivos de error del CSV se muestran como texto plano.
- Impeccable no se usa: la PoC no busca pulido visual.
