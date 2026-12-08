# wenia-poc · Reservar al aprobar vs. reservar justo a tiempo

Esta PoC valida una sola decisión de la arquitectura de Disbursements (riesgo R1, supuestos S1 y S2, sección 12 del documento): **cuándo reservar los fondos de un pago masivo en Accounts**.

- **Reservar al aprobar (`APPROVAL`)** es la propuesta del squad. Se reserva todo el lote cuando el aprobador lo aprueba.
- **Reservar justo a tiempo (`JIT`)** es el diseño propuesto. Se reserva cada orden justo antes de enviarla, con el cupo del proveedor ya obtenido.

Solo cambia la estrategia de fondos. Accounts, los proveedores y el limitador se comportan como en una ejecución normal, sin fallas inyectadas.

> **Resultado:** la hipótesis se confirma. En el mismo escenario y con la misma carga, JIT cumplió los 6 criterios con fondos al 100 % y al 70 % en las 12 corridas JIT: 2 con la semilla 42 de referencia y 10 con las semillas 1 a 5. Reservar al aprobar no cumplió en ninguna de sus 12 corridas. Dejó vencer entre 347 y 853 reservas por corrida (21 % con fondos al 100 %) y ejecutó pagos sin débito en 11 de las 12 corridas.

La implementación anterior, alineada con toda la arquitectura (Provider Gateway, MySQL, cuarentena, outbox, incertidumbre con proveedores, portal), está en la rama `poc-arquitectura-final` (`git checkout poc-arquitectura-final`).

---

## 1. Hipótesis

### ¿Reservar los fondos justo antes de enviar cada pago (JIT), en lugar de reservar todo el lote al aprobarlo, garantiza que la reserva siga vigente al enviar y que cada pago enviado quede debitado de la cuenta de la empresa?

Los proveedores tienen un cupo fijo: A acepta 100 rps y B 25 rps. Por eso, enviar un lote grande tarda más que la vida de una reserva en Accounts, que es de 15 min. En el caso real, la parte de B de dos lotes de 50.000 filas tarda unos 29 min al ritmo de su cupo.

> **Si cada orden se reserva justo antes de enviarla, al ritmo del cupo, ninguna reserva vence, ningún pago sale sin débito, el saldo nunca queda negativo y lo que no alcanza se rechaza de inmediato. Si se reserva todo al aprobar, las reservas vencen antes de que la orden se envíe.**

## 2. Escenario reproducible

### Con interfaz web (recomendado)

```bash
docker compose up --build ui        # con Docker: Redis, Accounts, proveedores A y B y la interfaz
# o, sin Docker (Node 22):
npm install && npm run ui
```

Abre **http://localhost:3001**. Elige el perfil, los niveles de fondos, las estrategias y las semillas, y pulsa **Ejecutar**. La página muestra:
- El avance de cada corrida en vivo.
- Dos gráficas por nivel de fondos, con ambas estrategias en cada una: el dinero retenido en reservas y las reservas vencidas acumuladas.
- La tabla de criterios con ✓ o ✗, los indicadores complementarios y el veredicto de la hipótesis.

Los resultados también se guardan en `resultados/<perfil>-<fecha>/`. El perfil **Prueba** termina en segundos y sirve para ver la interfaz funcionando. El perfil **Rápido** es el de los resultados de referencia.

### Por línea de comandos con Docker

```bash
docker compose run --rm --build poc
```

Este comando levanta Redis, el doble de Accounts y los dobles de los proveedores A y B. Después corre la matriz por defecto, que tarda unos 5 min y tiene 4 corridas:

| Estrategia | Fondos 100 % | Fondos 70 % |
|---|---|---|
| Reservar al aprobar | ✓ | ✓ |
| JIT | ✓ | ✓ |

Al terminar imprime el veredicto y guarda un JSON por corrida y un `resumen.md` en `resultados/<perfil>-<fecha>/`. Para limpiar: `docker compose down`.

### Por línea de comandos sin Docker

Requiere Node 22.

```bash
npm install
npm run poc
```

Los dobles corren en el mismo proceso y el limitador queda en memoria. Si defines `REDIS_URL=redis://localhost:6379`, usa el token bucket en Redis.

### Opciones

```bash
npm run poc -- --profile completo           # caso real: 2 × 50.000 filas, TTL 15 min (~30 min por corrida)
npm run poc -- --seeds 1-5                   # estabilidad: 5 semillas
npm run poc -- --funds 0.7 --modes JIT       # una sola configuración
# Con Docker: docker compose run --rm poc npx tsx src/run.ts --profile completo
```

### Qué pasa en cada corrida

1. Se generan 2 lotes con la semilla de la corrida, así que la misma semilla da las mismas órdenes y montos. El 65 % de las órdenes va hacia bancos de A y el 35 % hacia bancos de B, con montos entre 50.000 y 2.000.000 COP.
2. La empresa recibe un saldo igual al 100 % o al 70 % del total de los lotes.
3. Los dos lotes se aprueban a la vez, como en un pico de quincena.
4. El motor envía con 24 envíos concurrentes hacia A y 8 hacia B. Cada envío pide un token al limitador global: 85 por segundo para A y 20 para B, es decir, 90 % del contrato menos la ráfaga.
   - **APPROVAL:** reserva todo al aprobar. Antes de cada envío verifica la reserva, y si venció, Accounts la recrea y cuenta el vencimiento.
   - **JIT:** cada orden sigue el orden token → reserva → envío → confirmación del débito. Si no hay fondos, la orden queda `REJECTED_NO_FUNDS` sin llamar al proveedor y sin reintento.

| Perfil | Lotes × filas | TTL de la reserva | Envío de B al ritmo del cupo |
|---|---|---|---|
| `rapido` (por defecto) | 2 × 2.000 | 30 s | ~70 s |
| `completo` (caso real) | 2 × 50.000 | 15 min | ~29 min |

El perfil rápido escala el volumen y el TTL, pero conserva la condición que hace fallar la reserva al aprobar: enviar el lote tarda más que el TTL. Los cupos de 100 y 25 rps son los reales en ambos perfiles.

### Qué es la semilla

La PoC genera los lotes de pago al azar: para cada orden decide si va a un banco de A o de B y qué monto tiene. La **semilla** es el número con el que arranca ese azar. Con la misma semilla siempre salen exactamente las mismas órdenes, en el mismo orden y con los mismos montos. Por defecto es **42**, la misma de la simulación en Python del documento de arquitectura.

Sirve para tres cosas:
1. **Comparar de forma justa.** Reservar al aprobar y JIT reciben la misma carga, así que la diferencia en los resultados viene solo de la estrategia de fondos.
2. **Reproducir.** Con la semilla 42 se obtiene la misma carga de los resultados de referencia, y cualquiera puede repetir el experimento.
3. **Descartar la suerte.** Con varias semillas (`1-5`) se prueban cargas distintas. Si JIT gana en todas, el resultado no depende de una carga en particular.

La semilla no fija la latencia de los proveedores (20 a 80 ms al azar). Por eso el número de pagos sin débito puede variar un poco entre corridas con la misma semilla. Las reservas vencidas y el cumplimiento de los criterios se mantienen.

### Qué son los fondos de la empresa

Es el saldo que tiene la empresa en su cuenta al empezar la corrida, expresado como porcentaje del total de los lotes que va a pagar.

- **100 %:** el saldo alcanza para pagar todas las órdenes. Prueba que ninguna reserva vence y que todo lo enviado queda debitado.
- **70 %:** el saldo alcanza solo para el 70 % del dinero. Es el escenario del caso (sección 12) para probar qué pasa cuando no hay fondos para todo. Lo que no alcanza debe quedar `REJECTED_NO_FUNDS` de inmediato y sin reintento, el monto debitado no puede superar el saldo y el saldo disponible nunca puede quedar negativo.

Las dos estrategias rechazan en momentos distintos. Reservar al aprobar rechaza al aprobar, en el orden del archivo, y deja bloqueado todo el saldo durante el envío. JIT rechaza en el momento de enviar cada orden, sin llamar al proveedor, y aprovecha el saldo hasta el último peso que alcanza.

## 3. Criterios de éxito

Se evalúan en cada corrida. La hipótesis se confirma si se cumplen dos condiciones:
- **JIT cumple los 6 criterios** con fondos al 100 % y al 70 %.
- **Reservar al aprobar deja vencer reservas** en el mismo escenario. Esto demuestra que el escenario sí reproduce el problema.

| # | Criterio | Umbral |
|---|---|---|
| 1 | Reservas vencidas antes de debitar | 0 |
| 2 | Pagos ejecutados sin débito | 0 |
| 3 | Monto debitado ≤ saldo inicial y saldo disponible nunca negativo | sí |
| 4 | rps máximo hacia A / B y respuestas 429 | ≤ 100 / ≤ 25 y 0 |
| 5 | Todas las órdenes resueltas, sin pagos duplicados | todas y 0 |
| 6 | Sin fondos: `REJECTED_NO_FUNDS` inmediato y sin reintento | 0 reintentos (con fondos al 70 %, más de 0 rechazadas) |

## 4. Resultados observados

Las corridas se hicieron el 2026-12-08 con el perfil `rapido` y la semilla 42, con el limitador en Redis y cada doble como servicio HTTP. Los archivos están en [`resultados/referencia/rapido-semilla42/`](resultados/referencia/rapido-semilla42/resumen.md).

| Criterio | Aprobar · 100 % | **JIT · 100 %** | Aprobar · 70 % | **JIT · 70 %** |
|---|---|---|---|---|
| Reservas vencidas | ✗ 852 (876,6 M COP) | ✓ 0 | ✗ 363 (356,7 M COP) | ✓ 0 |
| Pagos sin débito | ✗ 5 (6,1 M COP) | ✓ 0 | ✓ 0 | ✓ 0 |
| Debitado ≤ saldo, disponible ≥ 0 | ✓ | ✓ | ✓ | ✓ |
| rps máx. A / B · 429 | ✓ 85 / 20 · 0 | ✓ 85 / 20 · 0 | ✓ 86 / 20 · 0 | ✓ 85 / 20 · 0 |
| Resueltas · duplicados | ✓ 4.000 · 0 | ✓ 4.000 · 0 | ✓ 4.000 · 0 | ✓ 4.000 · 0 |
| Sin fondos | ✓ 0 rechazadas | ✓ 0 rechazadas | ✓ 1.157 al aprobar | ✓ 1.180 al enviar, 0 reintentos |
| **Cumple** | **no** | **sí** | **no** | **sí** |

| Indicador | Aprobar · 100 % | JIT · 100 % | Aprobar · 70 % | JIT · 70 % |
|---|---:|---:|---:|---:|
| Dinero retenido máximo | 100 % del total | 0,3 % | 70 % (todo el saldo) | 0,3 % |
| Reservas recreadas al enviar | 847 | 0 | 363 | 0 |
| Primera reserva → débito, p95 / máx. | 59,3 s / 69,4 s | 0,08 s / 0,12 s | 41,1 s / 48,1 s | 0,08 s / 0,11 s |
| Uso del saldo | 99,85 % debitado | 100 % | 99,998 % | 99,9997 % |
| Duración | 69,5 s | 69,3 s | 48,2 s | 69,3 s |

**Qué son las reservas recreadas.** Son las órdenes que hubo que reservar de nuevo justo antes de enviarlas, porque la reserva hecha al aprobar ya había vencido. Solo ocurre al reservar al aprobar: las órdenes esperan su turno en la cola del cupo, muchas esperan más que el TTL, la reserva vence y el dinero vuelve a quedar libre. Cuando a la orden le toca enviarse, se pide la reserva otra vez y Accounts la crea de nuevo. El número muestra cuántas veces la garantía dada al aprobar dejó de existir antes del envío. En la PoC siempre hay saldo para recrearla porque nadie más usa la cuenta; en producción, la empresa pudo haber gastado ese dinero en ese hueco y la orden fallaría tarde aunque se aprobó con fondos. En JIT siempre es 0. Casi coincide con las reservas vencidas (852 vencidas y 847 recreadas con la semilla 42): las otras 5 vencieron después de recrearse, con el pago ya en camino al proveedor, y son los 5 pagos sin débito.

**Estabilidad (semillas 1 a 5, 20 corridas):** los resultados se repiten con cada carga ([`resultados/referencia/rapido-semillas1-5/`](resultados/referencia/rapido-semillas1-5/resumen.md)).

| Configuración | Corridas que cumplen | Reservas vencidas (mín. a máx.) | Pagos sin débito | rps máx. A / B · 429 | Retenido máx. | Primera reserva → débito p95 (peor) |
|---|---:|---:|---:|---:|---:|---:|
| Aprobar · 100 % | 0 de 5 | 850 a 853 | 5 a 7 | 86 / 20 · 0 | 100 % | 61,5 s |
| **JIT · 100 %** | **5 de 5** | **0** | **0** | 85 / 20 · 0 | 0,3 % | 0,08 s |
| Aprobar · 70 % | 0 de 5 | 347 a 413 | 1 a 2 | 85 / 20 · 0 | 70 % | 43,6 s |
| **JIT · 70 %** | **5 de 5** | **0** | **0** | 86 / 21 · 0 | 0,3 % | 0,08 s |

### Lectura

- **Reservar al aprobar no garantiza los fondos.** El 21 % de las reservas venció antes de que su orden llegara al proveedor. Ese porcentaje equivale a las órdenes que esperan más que el TTL en la cola del cupo, sobre todo las de B. Mientras una reserva está vencida, el dinero queda libre para otros movimientos de la cuenta. En la PoC nadie más lo usa, así que la reserva se recrea sin problema. En producción, la orden fallaría tarde, después de haber sido aprobada con fondos.
- **También produce pagos sin débito, incluso con fondos al 70 %.** En la corrida de referencia, 5 reservas vencieron entre la verificación y la confirmación, mientras el pago ya iba hacia el proveedor. Accounts rechazó la confirmación y esos 6,1 M COP se pagaron sin descontarse. Con las semillas 1 a 5 pasó en todas las corridas de reservar al aprobar, de 1 a 7 pagos cada una. Es el riesgo más caro del caso, y apareció sin ninguna falla inyectada.
- **JIT mantiene la reserva viva solo lo que dura un envío,** unos 80 ms en el p95. Por eso no hay vencimientos aunque el lote tarde más que el TTL. Además, bloquea el 0,3 % del dinero en vez del 100 %.
- **Con fondos al 70 %, ambos rechazan lo que no alcanza y ninguno deja el saldo negativo.** La diferencia está en el momento: reservar al aprobar rechaza al aprobar y bloquea todo el saldo durante el envío. JIT rechaza al enviar, sin reintento y sin llamar al proveedor, y aprovecha el saldo hasta el último peso que alcanza.
- **El cupo se respetó en todas las corridas,** con un pico de 85 a 86 rps hacia A y de 20 hacia B, y ninguna respuesta 429. El limitador en Redis deja el 10 % de margen previsto.

## 5. Limitaciones

- **Dependencias sanas por diseño.** No hay errores transitorios, respuestas perdidas ni retrasos de estado del proveedor B. Esos escenarios, con la incertidumbre y la retención del débito que los acompañan, están en la rama `poc-arquitectura-final`.
- **Perfil escalado.** Los resultados de referencia usan el perfil `rapido` (TTL 30 s y 4.000 órdenes). El perfil `completo` reproduce los números reales del caso (TTL 15 min y 100.000 órdenes) y tarda unos 30 min por corrida. No se ha corrido todavía.
- **Una sola empresa y un solo saldo,** sin otros movimientos de la cuenta mientras se envía el lote. Con otros débitos concurrentes, una reserva recreada al aprobar podría fallar, y eso empeoraría a `APPROVAL`, no a JIT.
- **Sin carriles de prioridad ni tráfico individual de Transfers.** El cupo completo es para el lote.
- **Estado en memoria.** El motor no persiste órdenes. Una caída a mitad de la corrida no está modelada.
- **Un solo motor.** El limitador en Redis permite varias réplicas, pero la PoC corre una.
- **Tiempos de un equipo local.** La latencia de los proveedores es simulada, de 20 a 80 ms. Con una red real, el margen del 10 % del limitador es lo que protege el cupo.
- **Dobles, no servicios reales.** Accounts implementa el contrato que supone la arquitectura (S2: reserva idempotente por referencia, con TTL y confirmación solo con reserva vigente). Si el Accounts real no lo cumple, el resultado no aplica.

## 6. Estructura y pruebas

```
src/domain/   tipos, perfiles, carga con semilla, token bucket, criterios y veredicto (puro)
src/sims/     dobles de Accounts y de los proveedores (lógica + servidor HTTP)
src/limiter.ts  token bucket en Redis (Lua) o en memoria
src/engine.ts   aprobación y envío según la estrategia
src/run.ts      CLI de la matriz y reportes
src/web/        interfaz web (servidor + una página HTML sin dependencias)
test/         22 pruebas (unitarias e integración del motor con los dobles por HTTP)
docs/spec.md  spec de la PoC: hipótesis, alcance, escenario, criterios y diseño
```

```bash
npm test            # 22 pruebas, ~12 s
npm run typecheck
```
