-- Esquema de la PoC, equivalente a Aurora MySQL 3 (compatible con MySQL 8.0) de Disbursements (S7, ADR-003).
-- MySQL 8.0 tiene FOR UPDATE SKIP LOCKED, que usan el Dispatcher y el reclamo de inciertos.

CREATE TABLE runs (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  preset             VARCHAR(16) NOT NULL,
  funds_mode         VARCHAR(16) NOT NULL CHECK (funds_mode IN ('JIT','APPROVAL')),
  lanes_mode         VARCHAR(16) NOT NULL CHECK (lanes_mode IN ('PRIORITY','FIFO')),
  uncertain_policy   VARCHAR(32) NOT NULL CHECK (uncertain_policy IN ('NAIVE_RETRY','QUERY_NO_HOLD','QUERY_HOLD_DEBIT')),
  time_profile       JSON NOT NULL,
  balance_ratio      DOUBLE NOT NULL,
  initial_balance    BIGINT NOT NULL,
  seed               INT NOT NULL,
  individual_traffic TINYINT(1) NOT NULL,
  status             VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FINISHED')),
  -- Solo una corrida activa: columna generada con índice único (MySQL no tiene índices parciales).
  active_flag        TINYINT GENERATED ALWAYS AS (CASE WHEN status = 'ACTIVE' THEN 1 ELSE NULL END) STORED,
  started_at         DATETIME(3) NULL,
  finished_at        DATETIME(3) NULL,
  results            JSON NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY one_active_run (active_flag)
) ENGINE=InnoDB;

CREATE TABLE batches (
  id              CHAR(36) PRIMARY KEY,
  run_id          INT NOT NULL,
  company         VARCHAR(32) NOT NULL,
  label           VARCHAR(32) NOT NULL,
  file_key        VARCHAR(255) NOT NULL,
  status          VARCHAR(24) NOT NULL,
  created_by      VARCHAR(32) NOT NULL,
  approved_by     VARCHAR(32) NULL,
  idempotency_key VARCHAR(128) NULL,
  rows_total      INT NOT NULL DEFAULT 0,
  rows_valid      INT NOT NULL DEFAULT 0,
  rows_invalid    INT NOT NULL DEFAULT 0,
  amount_total    BIGINT NOT NULL DEFAULT 0,
  results_key     VARCHAR(255) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  approved_at     DATETIME(3) NULL,
  completed_at    DATETIME(3) NULL,
  CONSTRAINT fk_batches_run FOREIGN KEY (run_id) REFERENCES runs(id),
  CONSTRAINT maker_checker CHECK (approved_by IS NULL OR approved_by <> created_by),
  -- Idempotency-Key de la API: respaldo en la base de la caché en Redis.
  UNIQUE KEY ux_batches_idem (run_id, idempotency_key),
  KEY ix_batches_run (run_id, status)
) ENGINE=InnoDB;

CREATE TABLE row_errors (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  batch_id   CHAR(36) NOT NULL,
  row_num    INT NOT NULL,
  reason     VARCHAR(500) NOT NULL,
  KEY ix_row_errors (batch_id, row_num),
  CONSTRAINT fk_row_errors_batch FOREIGN KEY (batch_id) REFERENCES batches(id)
) ENGINE=InnoDB;

-- Órdenes de pago. En producción se particiona por mes (las tablas particionadas de MySQL no admiten llaves foráneas).
CREATE TABLE instructions (
  id               CHAR(36) PRIMARY KEY,
  seq              BIGINT NOT NULL AUTO_INCREMENT,
  run_id           INT NOT NULL,
  batch_id         CHAR(36) NOT NULL,
  company          VARCHAR(32) NOT NULL,
  client_ref       VARCHAR(64) NOT NULL,
  beneficiary      VARCHAR(120) NOT NULL,
  bank_code        CHAR(4) NOT NULL,
  provider         CHAR(1) NOT NULL CHECK (provider IN ('A','B')),
  coverage_version VARCHAR(32) NOT NULL,
  amount           BIGINT NOT NULL CHECK (amount > 0),
  state            VARCHAR(24) NOT NULL,
  debit_state      VARCHAR(16) NOT NULL DEFAULT 'NONE',
  attempts         INT NOT NULL DEFAULT 0,
  next_check_at    DATETIME(3) NULL,
  uncertain_since  DATETIME(3) NULL,
  version          INT NOT NULL DEFAULT 0,
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY ux_seq (seq),
  UNIQUE KEY ux_batch_ref (batch_id, client_ref),
  KEY ix_ready (run_id, provider, state, company, attempts, seq),
  KEY ix_uncertain (run_id, provider, state, next_check_at),
  KEY ix_batch_state (batch_id, state),
  KEY ix_run_state (run_id, state, provider)
) ENGINE=InnoDB;

-- Registro append-only de transiciones (auditoría).
CREATE TABLE instruction_events (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  instruction_id CHAR(36) NOT NULL,
  from_state     VARCHAR(24) NULL,
  to_state       VARCHAR(24) NOT NULL,
  detail         VARCHAR(255) NULL,
  at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_events_instruction (instruction_id)
) ENGINE=InnoDB;

-- Outbox transaccional: se escribe en la misma transacción que el cambio de estado (ADR-003).
-- En producción un relay (job de Oban) lo publica en EventBridge; en la PoC solo se cuenta.
CREATE TABLE outbox (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id       INT NOT NULL,
  aggregate_id CHAR(36) NOT NULL,
  event_type   VARCHAR(48) NOT NULL,
  payload      JSON NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  published_at DATETIME(3) NULL,
  KEY ix_outbox_run (run_id, event_type),
  KEY ix_outbox_pending (published_at, id)
) ENGINE=InnoDB;
