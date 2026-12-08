/**
 * Doble del escaneo antimalware de GuardDuty Malware Protection for S3 (S10).
 * Detecta la firma de prueba EICAR, estándar de la industria para probar antivirus sin malware real.
 */
// Se arma en tiempo de ejecución para que el antivirus del equipo no ponga en cuarentena este archivo fuente.
export const EICAR_SIGNATURE = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS', '-TEST-FILE!$H+H*'].join('');

/** Etiquetas que GuardDuty pone al objeto escaneado. */
export const SCAN_TAG_KEY = 'GuardDutyMalwareScanStatus';
export type ScanStatus = 'NO_THREATS_FOUND' | 'THREATS_FOUND';

export function scanContent(content: Buffer | string): ScanStatus {
  const text = typeof content === 'string' ? content : content.toString('latin1');
  return text.includes(EICAR_SIGNATURE) ? 'THREATS_FOUND' : 'NO_THREATS_FOUND';
}

/** El Ingestor solo acepta CSV de texto plano en UTF-8 (sin bytes nulos ni secuencias inválidas). */
export function isPlainUtf8Text(content: Buffer): boolean {
  if (content.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    return true;
  } catch {
    return false;
  }
}
