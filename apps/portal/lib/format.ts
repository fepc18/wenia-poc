const money = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('es-CO');
const time = new Intl.DateTimeFormat('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

export const fmtMoney = (n: number | null | undefined) => (n === null || n === undefined ? '—' : money.format(n));
export const fmtNum = (n: number | null | undefined) => (n === null || n === undefined ? '—' : num.format(n));
export const fmtTime = (iso: string | null | undefined) => (iso ? time.format(new Date(iso)) : '—');
