export type AppErrorCode = 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT' | 'FORBIDDEN' | 'TOO_LARGE' | 'DEPENDENCY';

const HTTP: Record<AppErrorCode, number> = {
  VALIDATION: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_LARGE: 413,
  DEPENDENCY: 503,
};

/** Error de aplicación con código estable y mensaje apto para mostrar al usuario. */
export class AppError extends Error {
  constructor(public readonly code: AppErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
  }
  get httpStatus(): number {
    return HTTP[this.code];
  }
}
