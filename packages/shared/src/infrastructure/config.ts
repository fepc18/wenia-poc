function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Falta la variable de entorno ${name}`);
  return v;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? Number.parseInt(raw, 10) : fallback;
  if (!Number.isFinite(n)) throw new Error(`${name} debe ser un entero`);
  return n;
}

/** Configuración leída de variables de entorno (sin secretos en el código). */
export const config = {
  /** Aurora MySQL 3 en el diseño (S7); MySQL 8.0 en la PoC. */
  get databaseUrl() { return env('DATABASE_URL', 'mysql://poc:poc@localhost:3306/poc'); },
  get redisUrl() { return env('REDIS_URL', 'redis://localhost:6379'); },
  get s3Endpoint() { return env('S3_ENDPOINT', 'http://localhost:9000'); },
  get s3AccessKey() { return env('S3_ACCESS_KEY', 'poc-access'); },
  get s3SecretKey() { return env('S3_SECRET_KEY', 'poc-secret-local'); },
  /** Bucket de cuarentena: la carga escribe aquí y nada se procesa sin escaneo (S10). */
  get s3QuarantineBucket() { return env('S3_QUARANTINE_BUCKET', 'disbursements-quarantine'); },
  /** Bucket de resultados: errores por fila y reporte del lote. */
  get s3ResultsBucket() { return env('S3_RESULTS_BUCKET', 'disbursements-results'); },
  get sqsEndpoint() { return env('SQS_ENDPOINT', 'http://localhost:9324'); },
  /** Cola del evento "objeto creado en cuarentena" que dispara el escaneo (en AWS lo dispara S3 a GuardDuty). */
  get sqsScanQueue() { return env('SQS_SCAN_QUEUE', 'quarantine-uploaded'); },
  /** Cola de archivos limpios que consume el Ingestor (en AWS: resultado de GuardDuty vía EventBridge → SQS). */
  get sqsQueue() { return env('SQS_QUEUE', 'batch-clean'); },
  /** Región de AWS del diseño (S13). */
  get awsRegion() { return env('AWS_REGION', 'us-east-2'); },
  /** El doble de S3 (RustFS) solo responde en us-east-1; en AWS sería la misma región que el resto. */
  get s3Region() { return env('S3_REGION', 'us-east-1'); },
  get gatewayUrl() { return env('GATEWAY_URL', 'http://localhost:4010'); },
  /** Vida del cupo de envío que concede el Gateway (~5 s en el diseño). */
  get slotTtlMs() { return envInt('SLOT_TTL_MS', 5000); },
  /** Cuánto espera el Gateway, como máximo, para conceder un cupo antes de responder "reintentar". */
  get slotMaxWaitMs() { return envInt('SLOT_MAX_WAIT_MS', 2000); },
  /** Réplicas máximas del Gateway: la cuota local sin Redis es cupo ÷ este número. */
  get gatewayMaxReplicas() { return envInt('GATEWAY_MAX_REPLICAS', 2); },
  get accountsUrl() { return env('ACCOUNTS_URL', 'http://localhost:4001'); },
  get providerAUrl() { return env('PROVIDER_A_URL', 'http://localhost:4002'); },
  get providerBUrl() { return env('PROVIDER_B_URL', 'http://localhost:4003'); },
  get providerTimeoutMs() { return envInt('PROVIDER_TIMEOUT_MS', 1500); },
  get dispatcherWorkersA() { return envInt('DISPATCHER_WORKERS_A', 48); },
  get dispatcherWorkersB() { return envInt('DISPATCHER_WORKERS_B', 16); },
  get dbPoolSize() { return envInt('DB_POOL_SIZE', 10); },
};
