import { decodeLzma } from './lzmaDecode.ts';

export interface JsonItemTick {
  timestamp: number;
  askPrice: number;
  bidPrice: number;
  askVolume: number;
  bidVolume: number;
}

const DATAFEED = 'https://datafeed.dukascopy.com/datafeed';
// The datafeed answers 429 to requests without a browser user agent.
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const HOUR_MS = 3_600_000;
const RECORD_BYTES = 20;
const BATCH_SIZE = 3;
const REQUEST_COOLDOWN_MS = 60_000;
let serviceBackoffUntil = 0;
let serviceBackoffReason = '';
const PRICE_SCALE: Record<string, number> = {
  usatechidxusd: 1_000,
  usa500idxusd: 1_000,
  xauusd: 1_000,
  btcusd: 10,
};

function hourUrl(instrument: string, hourMs: number): string {
  const d = new Date(hourMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  // Dukascopy months are zero-based.
  return `${DATAFEED}/${instrument.toUpperCase()}/${d.getUTCFullYear()}/${pad(d.getUTCMonth())}/${pad(d.getUTCDate())}/${pad(d.getUTCHours())}h_ticks.bi5`;
}

async function fetchHour(instrument: string, hourMs: number): Promise<JsonItemTick[]> {
  if (Date.now() < serviceBackoffUntil) {
    const seconds = Math.ceil((serviceBackoffUntil - Date.now()) / 1000);
    throw new Error(`Dukascopy temporarily unavailable (${serviceBackoffReason}); retrying in ${seconds}s`);
  }

  let res: Response | null = null;
  let lastFailure = 'network request failed';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      res = await fetch(hourUrl(instrument, hourMs), { headers: { 'User-Agent': USER_AGENT } });
    } catch (err) {
      lastFailure = err instanceof Error ? err.message : 'network request failed';
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt + 1)));
        continue;
      }
      serviceBackoffUntil = Date.now() + REQUEST_COOLDOWN_MS;
      serviceBackoffReason = 'network error';
      break;
    }

    if (res.ok || res.status === 404) break;
    lastFailure = `HTTP ${res.status}`;
    if (res.status === 429 || res.status === 503 || res.status === 504) {
      serviceBackoffUntil = Date.now() + REQUEST_COOLDOWN_MS;
      serviceBackoffReason = lastFailure;
      break;
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt + 1)));
  }

  if (!res) throw new Error(`Dukascopy ${lastFailure}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Dukascopy ${lastFailure}`);
  const packed = new Uint8Array(await res.arrayBuffer());
  if (packed.length === 0) return [];

  const bytes = decodeLzma(packed);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const scale = PRICE_SCALE[instrument] ?? 1_000;
  const ticks: JsonItemTick[] = [];
  for (let at = 0; at + RECORD_BYTES <= bytes.length; at += RECORD_BYTES) {
    ticks.push({
      timestamp: hourMs + view.getUint32(at),
      askPrice: view.getUint32(at + 4) / scale,
      bidPrice: view.getUint32(at + 8) / scale,
      askVolume: view.getFloat32(at + 12),
      bidVolume: view.getFloat32(at + 16),
    });
  }
  return ticks;
}

/** Downloads every tick between two times, three hourly files at a time. */
export async function fetchDukascopyTicks(instrument: string, from: Date, to: Date): Promise<JsonItemTick[]> {
  const hours: number[] = [];
  const end = Math.min(to.getTime(), Date.now());
  for (let t = Math.floor(from.getTime() / HOUR_MS) * HOUR_MS; t < end; t += HOUR_MS) hours.push(t);

  const out: JsonItemTick[] = [];
  for (let i = 0; i < hours.length; i += BATCH_SIZE) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, 250));
    const batch = await Promise.all(hours.slice(i, i + BATCH_SIZE).map((hour) => fetchHour(instrument, hour)));
    for (const ticks of batch) for (const tick of ticks) out.push(tick);
  }
  return out.filter((tick) => tick.timestamp >= from.getTime() && tick.timestamp < to.getTime());
}
