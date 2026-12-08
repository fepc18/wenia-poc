# Local Deployment Specification: wenia-poc (docker compose)

**Versión:** 2.0 · **Fecha:** 2026-12-08 · **Estado:** En revisión
**Adaptación del toolkit:** `deployment-specs` apunta a Azure, AWS o DigitalOcean con Terraform. La PoC corre en un portátil, así que esta spec cubre docker compose y deja documentada la equivalencia con el despliegue AWS del documento de arquitectura (versión final del 2026-12-07: ADR-004, ADR-005, S7, S10, S13).
**Cambios frente a v1.0:** MySQL 8.0 en lugar de PostgreSQL; nuevos servicios `provider-gateway` y `malware-scanner`; dos buckets y dos colas; equivalencia AWS sin KEDA ni Karpenter y en `us-east-2`.

---

## 1. Arquitectura local

```
                         ┌──────────────────── red de compose: wenia-poc_default ─────────────────────┐
 navegador ─▶ :3000 ───▶ │ portal (Next.js) ──PutObject──▶ s3: disbursements-quarantine                │
                         │     │ └─SendMessage──▶ sqs: quarantine-uploaded ──▶ malware-scanner          │
                         │     │                                   (etiqueta el objeto; si está limpio) │
                         │     │                  sqs: batch-clean ◀────────────────┘                  │
                         │     │                        └──▶ ingestor ──▶ s3: disbursements-results     │
                         │     ▼                                 │                                     │
                         │   mysql ◀──────────── dispatcher ◀────┘                                     │
                         │                          │  ├──▶ accounts (sim)                             │
                         │                          ▼  ▼                                               │
                         │ transfers-traffic ──▶ provider-gateway ──▶ redis (limitador)                │
                         │                          ├──▶ provider-a (sim)                              │
                         │                          └──▶ provider-b (sim)                              │
                         └────────────────────────────────────────────────────────────────────────────┘
 Puertos publicados: 3000 (portal), 3306 (MySQL, para consultar resultados), 9001 (consola RustFS)
```

Solo `provider-gateway` llama a los proveedores. El dispatcher y el tráfico individual piden cupos de envío al Gateway.

| Servicio | Imagen | CPU/RAM aprox. | Healthcheck |
|---|---|---|---|
| mysql | mysql:8.0 | 0,5 CPU / 512 MB | `SELECT 1 FROM runs` (espera a que corra `init.sql`) |
| redis | redis:8-alpine | 0,2 CPU / 64 MB | `redis-cli ping` |
| s3 | rustfs/rustfs:latest | 0,2 CPU / 128 MB | — (los clientes reintentan) |
| sqs | softwaremill/elasticmq-native | 0,1 CPU / 64 MB | — |
| accounts, provider-a, provider-b | wenia-poc-node:local | 0,2 CPU / 96 MB c/u | — (exponen `/health`) |
| provider-gateway | wenia-poc-node:local | 0,3 CPU / 128 MB | — (expone `/health`) |
| malware-scanner, ingestor, dispatcher, transfers-traffic | wenia-poc-node:local | dispatcher ~1 CPU durante el envío | logs |
| portal | wenia-poc-portal:local | 0,3 CPU / 200 MB | — (expone `/api/health`) |

Requisito del equipo: Docker Desktop (o Engine + Compose v2) con 4 CPU y 6 GB asignados.

## 2. Equivalencia con AWS (documento de arquitectura, §7 y ADR-004/005)

| Local | AWS (región `us-east-2`, S13) |
|---|---|
| `portal` | Disbursements API (Phoenix) en EKS detrás de Kong (JWT de Cognito) |
| `malware-scanner` | GuardDuty Malware Protection for S3 sobre el bucket de cuarentena; resultado por EventBridge a SQS (S10) |
| `ingestor` | Batch Ingestor (Broadway) en workers de EKS |
| `dispatcher` | Execution Dispatcher y Payment Orchestrator (Oban) en workers de EKS (ADR-005) |
| `provider-gateway` | Provider Gateway en EKS, con réplicas acotadas (`GATEWAY_MAX_REPLICAS`) |
| `transfers-traffic` | Tráfico real de Transfers, que también pasa por el Gateway |
| `mysql` | Aurora MySQL 3 (compatible con MySQL 8.0) Multi-AZ, Oban con el motor Dolphin (S7) |
| `redis` | ElastiCache Redis Multi-AZ |
| `s3` (dos buckets) | S3: bucket de cuarentena (carga por URL prefirmada) y bucket de resultados |
| `sqs` (dos colas con DLQ) | SQS con DLQ |
| `accounts`, `provider-*` | Servicios reales; los dobles quedan como sandbox de pruebas de contrato |

**Escalado (ADR-004):** HPA solo por CPU y memoria en un managed node group dedicado. No se usan KEDA ni Karpenter: el throughput hacia los proveedores lo fijan los cupos del Gateway, no el número de pods, y los aumentos de capacidad son administrados. La PoC lo refleja con un número fijo de workers por proveedor.

## 3. Variables de entorno

Valores por defecto en `docker-compose.yml`; `.env.example` lista lo que se puede cambiar (puertos, credenciales locales de MySQL y RustFS, concurrencia del dispatcher, vida del cupo de envío y réplicas del Gateway). Lista completa en `wenia-poc-technical-specs.md`, sección 10. No hay secretos reales; en AWS irían en Secrets Manager con IRSA.

## 4. Arranque y orden

`depends_on` con `service_healthy` para MySQL y Redis. Los procesos Node tienen `restart: unless-stopped`: si S3, SQS o el Gateway aún no responden, el proceso sale y Docker lo reinicia. Los buckets y colas se crean al arrancar (`ensureBuckets`, `elasticmq.conf`). MySQL crea el esquema desde `docker/mysql/init.sql` solo la primera vez que se crea el volumen `mysqldata`.

**Si venías de la v1.0:** el volumen `pgdata` y la carpeta `docker/postgres/` ya no se usan. Ejecuta `docker compose down -v` una vez antes de levantar la v2.0.

## 5. Operación

| Tarea | Comando |
|---|---|
| Levantar | `docker compose up -d --build` |
| Ver estado | `docker compose ps` y `curl localhost:3000/api/health` |
| Logs del motor | `docker compose logs -f dispatcher provider-gateway` |
| Logs del escaneo | `docker compose logs -f malware-scanner` |
| Consultar la base | `docker compose exec mysql mysql -upoc -ppoc poc` |
| Probar Redis caído | `docker compose stop redis` (el Gateway pasa a cuota local; el panel lo muestra) |
| Detener sin borrar datos | `docker compose down` |
| Reiniciar desde cero | `docker compose down -v` (borra corridas, lotes y archivos) |

## 6. Rollback

No aplica en local. Para volver a un estado limpio: `docker compose down -v && docker compose up -d --build`.

## 7. Checklist de despliegue local

- [x] `docker compose config` válido
- [x] Esquema MySQL creado desde `init.sql` y verificado
- [x] Servicios nativos contra la infraestructura de compose: health en verde y corrida E4 demo 6/6
- [x] Build standalone del portal verificado
- [ ] `docker compose build` completo en el equipo de Felipe (en el entorno de desarrollo, `npm ci` dentro del build no tiene salida a internet)
- [ ] Smoke con todo el stack en contenedores (`wenia-poc-test-strategy.md`, sección 7)
