import { useEffect, useMemo, useState } from 'react';
import { Download, Activity } from 'lucide-react';
import type { OptionRow } from '../lib/quantMath';

interface OptionsAnalyticsPanelProps {
  chain: OptionRow[];
  symbol: string;
  spot: number;
}

interface ExpirySummary {
  expiration: string;
  dte: number;
  contracts: number;
  callVolume: number;
  putVolume: number;
  callOi: number;
  putOi: number;
  callGammaOi: number;
  putGammaOi: number;
  callVegaOi: number;
  putVegaOi: number;
  callThetaOi: number;
  putThetaOi: number;
  atmIv: number | null;
  skew25: number | null;
}

interface IvSample {
  day: string;
  iv: number;
}

interface SpotSample {
  day: string;
  spot: number;
}

const IV_HISTORY_PREFIX = 'datacharts_local_atm_iv_history_v1:';
const SPOT_HISTORY_PREFIX = 'datacharts_local_spot_history_v1:';

function etDayKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function expirationDay(value: string): string {
  const match = value.match(/\d{4}-\d{2}-\d{2}/);
  return match?.[0] ?? value.slice(0, 10);
}

function readIvHistory(symbol: string): IvSample[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(IV_HISTORY_PREFIX + symbol);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((row): row is IvSample => Boolean(row) && typeof row.day === 'string' && Number.isFinite(row.iv)).slice(-365)
      : [];
  } catch {
    return [];
  }
}

function readSpotHistory(symbol: string): SpotSample[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SPOT_HISTORY_PREFIX + symbol);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((row): row is SpotSample => Boolean(row) && typeof row.day === 'string' && Number.isFinite(row.spot) && row.spot > 0).slice(-365)
      : [];
  } catch {
    return [];
  }
}

function nearestDelta(rows: OptionRow[], target: number): OptionRow | undefined {
  return rows.filter((row) => Number.isFinite(row.iv) && row.iv > 0 && Number.isFinite(row.delta))
    .sort((a, b) => Math.abs(a.delta - target) - Math.abs(b.delta - target))[0];
}

function fmtIv(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(1)}%`;
}

function fmtRatio(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '—';
}

function exportCsv(rows: ExpirySummary[], symbol: string): void {
  const header = ['symbol', 'expiration', 'dte', 'contracts', 'call_volume', 'put_volume', 'call_oi', 'put_oi', 'put_call_volume_ratio', 'atm_iv', '25d_put_call_iv_skew', 'call_gamma_oi', 'put_gamma_oi', 'call_vega_oi', 'put_vega_oi', 'call_theta_oi', 'put_theta_oi'];
  const data = rows.map((row) => [
    symbol, row.expiration, row.dte, row.contracts, row.callVolume, row.putVolume,
    row.callOi, row.putOi, row.callVolume ? row.putVolume / row.callVolume : '',
    row.atmIv ?? '', row.skew25 ?? '', row.callGammaOi, row.putGammaOi,
    row.callVegaOi, row.putVegaOi, row.callThetaOi, row.putThetaOi,
  ]);
  const csv = [header, ...data].map((line) => line.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${symbol.toLowerCase()}-options-expiry-analytics.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

export function OptionsAnalyticsPanel({ chain, symbol, spot }: OptionsAnalyticsPanelProps) {
  const [history, setHistory] = useState<IvSample[]>(() => readIvHistory(symbol));
  const [spotHistory, setSpotHistory] = useState<SpotSample[]>(() => readSpotHistory(symbol));
  const [metric, setMetric] = useState<'term' | 'skew'>('term');
  const summaries = useMemo<ExpirySummary[]>(() => {
    const byExpiry = new Map<string, OptionRow[]>();
    for (const row of chain) {
      const key = expirationDay(row.expiration);
      if (!key) continue;
      const rows = byExpiry.get(key) ?? [];
      rows.push(row);
      byExpiry.set(key, rows);
    }
    const today = etDayKey();
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    return [...byExpiry.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([expiration, rows]) => {
      const calls = rows.filter((row) => row.right === 'C');
      const puts = rows.filter((row) => row.right === 'P');
      const atmStrike = [...new Set(rows.map((row) => row.strike))]
        .sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot))[0];
      const atmRows = rows.filter((row) => row.strike === atmStrike && row.iv > 0);
      const atmIv = atmRows.length ? atmRows.reduce((sum, row) => sum + row.iv, 0) / atmRows.length : null;
      const p25 = nearestDelta(puts, -0.25);
      const c25 = nearestDelta(calls, 0.25);
      const expMs = Date.parse(`${expiration}T00:00:00Z`);
      const dte = Number.isFinite(expMs) ? Math.max(0, Math.round((expMs - todayMs) / 86_400_000)) : -1;
      const sumOi = (items: OptionRow[], field: 'gamma' | 'vega' | 'theta') =>
        items.reduce((sum, row) => sum + (row[field] ?? 0) * row.open_interest * 100, 0);
      return {
        expiration, dte, contracts: rows.length,
        callVolume: calls.reduce((sum, row) => sum + row.volume, 0),
        putVolume: puts.reduce((sum, row) => sum + row.volume, 0),
        callOi: calls.reduce((sum, row) => sum + row.open_interest, 0),
        putOi: puts.reduce((sum, row) => sum + row.open_interest, 0),
        callGammaOi: sumOi(calls, 'gamma'), putGammaOi: sumOi(puts, 'gamma'),
        callVegaOi: sumOi(calls, 'vega'), putVegaOi: sumOi(puts, 'vega'),
        callThetaOi: sumOi(calls, 'theta'), putThetaOi: sumOi(puts, 'theta'),
        atmIv,
        skew25: p25 && c25 ? p25.iv - c25.iv : null,
      };
    });
  }, [chain, spot]);

  const currentIv = summaries.find((row) => row.dte >= 0 && row.atmIv !== null)?.atmIv ?? null;
  useEffect(() => {
    setHistory(readIvHistory(symbol));
  }, [symbol]);
  useEffect(() => {
    if (currentIv === null || !Number.isFinite(currentIv)) return;
    const day = etDayKey();
    setHistory((previous) => {
      const last = previous[previous.length - 1];
      if (last?.day === day) {
        if (Math.abs(last.iv - currentIv) < 1e-8) return previous;
        const next = [...previous.slice(0, -1), { day, iv: currentIv }];
        try { localStorage.setItem(IV_HISTORY_PREFIX + symbol, JSON.stringify(next.slice(-365))); } catch { /* local history is optional */ }
        return next;
      }
      const next = [...previous, { day, iv: currentIv }].slice(-365);
      try { localStorage.setItem(IV_HISTORY_PREFIX + symbol, JSON.stringify(next)); } catch { /* local history is optional */ }
      return next;
    });
  }, [symbol, currentIv]);

  useEffect(() => {
    setSpotHistory(readSpotHistory(symbol));
  }, [symbol]);
  useEffect(() => {
    if (!Number.isFinite(spot) || spot <= 0) return;
    const day = etDayKey();
    setSpotHistory((previous) => {
      const last = previous[previous.length - 1];
      const next = last?.day === day
        ? [...previous.slice(0, -1), { day, spot }]
        : [...previous, { day, spot }].slice(-365);
      try { localStorage.setItem(SPOT_HISTORY_PREFIX + symbol, JSON.stringify(next)); } catch { /* local history is optional */ }
      return next;
    });
  }, [symbol, spot]);

  const realizedVol20 = spotHistory.length >= 21
    ? (() => {
        const observations = spotHistory.slice(-21);
        const returns = observations.slice(1).map((sample, index) => Math.log(sample.spot / observations[index].spot));
        const variance = returns.reduce((sum, value) => sum + value * value, 0) / returns.length;
        return Math.sqrt(variance * (symbol.toUpperCase().includes('BTC') ? 365 : 252));
      })()
    : null;
  const ivRvSpread = currentIv !== null && realizedVol20 !== null ? currentIv - realizedVol20 : null;

  const ivRank = history.length >= 2 && currentIv !== null
    ? (() => {
        const values = history.map((sample) => sample.iv);
        const min = Math.min(...values);
        const max = Math.max(...values);
        return max > min ? Math.max(0, Math.min(100, ((currentIv - min) / (max - min)) * 100)) : null;
      })()
    : null;
  const ivPercentile = history.length >= 5 && currentIv !== null
    ? (history.filter((sample) => sample.iv <= currentIv).length / history.length) * 100
    : null;
  const dteRows = summaries.filter((row) => row.dte === 0);
  const chartRows = summaries.filter((row) => row.atmIv !== null && row.dte >= 0).slice(0, 14);
  const chartValues = chartRows.map((row) => metric === 'term' ? (row.atmIv ?? 0) * 100 : (row.skew25 ?? 0) * 100);
  const minChart = Math.min(0, ...chartValues);
  const maxChart = Math.max(1, ...chartValues);
  const points = chartValues.map((value, index) => {
    const x = chartValues.length <= 1 ? 50 : 6 + index * (88 / (chartValues.length - 1));
    const y = 90 - ((value - minChart) / Math.max(maxChart - minChart, 0.01)) * 78;
    return `${x},${y}`;
  }).join(' ');

  return (
    <section className="dc-panel space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Options expiration analytics · {symbol}</h3>
          <p className="mt-1 text-[10px] text-slate-400">Current chain metrics by expiration. Γ / Vega / Theta figures are OI-weighted contract sums, not dealer-position estimates.</p>
        </div>
        <button type="button" onClick={() => exportCsv(summaries, symbol)} disabled={!summaries.length} className="inline-flex items-center gap-1.5 rounded border border-[var(--dc-border)] px-2.5 py-1.5 text-[10px] text-slate-300 hover:text-white disabled:opacity-40">
          <Download className="h-3.5 w-3.5" /> Export CSV
        </button>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded border border-line bg-surface-1 p-3">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">0DTE contracts</div>
          <div className="mt-1 font-mono text-lg font-semibold text-violet-200">{dteRows.reduce((sum, row) => sum + row.contracts, 0)}</div>
          <div className="mt-1 text-[9px] text-slate-500">Call vol {dteRows.reduce((sum, row) => sum + row.callVolume, 0).toLocaleString()} · Put vol {dteRows.reduce((sum, row) => sum + row.putVolume, 0).toLocaleString()}</div>
        </div>
        <div className="rounded border border-line bg-surface-1 p-3">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">ATM IV · nearest expiry</div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-100">{fmtIv(currentIv)}</div>
          <div className="mt-1 text-[9px] text-slate-500">{summaries.length} expirations in current chain</div>
        </div>
        <div className="rounded border border-line bg-surface-1 p-3">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Local IV rank</div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-100">{ivRank === null ? 'Collecting' : `${ivRank.toFixed(0)}%`}</div>
          <div className="mt-1 text-[9px] text-slate-500">{history.length}/365 daily samples · captured while app is open</div>
        </div>
        <div className="rounded border border-line bg-surface-1 p-3">
          <div className="text-[10px] uppercase tracking-wide text-slate-500">Local IV percentile</div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-100">{ivPercentile === null ? 'Collecting' : `${ivPercentile.toFixed(0)}%`}</div>
          <div className="mt-1 text-[9px] text-slate-500">Needs five or more daily observations</div>
        </div>
      </div>

      <div className="rounded border border-line bg-surface-1 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-slate-200">IV vs. realized volatility · 20 observations</h4>
            <p className="mt-1 text-[9px] text-slate-500">RV uses annualized log returns from the latest daily spot values observed while this app is open.</p>
          </div>
          <div className="flex gap-4 text-right text-[10px]">
            <div><div className="text-slate-500">ATM IV</div><div className="font-mono text-slate-100">{fmtIv(currentIv)}</div></div>
            <div><div className="text-slate-500">Observed RV</div><div className="font-mono text-slate-100">{fmtIv(realizedVol20)}</div></div>
            <div><div className="text-slate-500">IV − RV</div><div className={ivRvSpread === null ? 'font-mono text-slate-500' : ivRvSpread >= 0 ? 'font-mono text-violet-200' : 'font-mono text-amber-300'}>{fmtIv(ivRvSpread)}</div></div>
          </div>
        </div>
        <div className="mt-2 text-[9px] text-slate-500">{realizedVol20 === null ? `Collecting daily spot observations: ${spotHistory.length}/21` : ivRvSpread !== null && ivRvSpread > 0.03 ? 'Implied volatility is above locally observed realized volatility.' : ivRvSpread !== null && ivRvSpread < -0.03 ? 'Implied volatility is below locally observed realized volatility.' : 'Implied and locally observed realized volatility are near each other.'}</div>
      </div>

      <div className="grid gap-3 xl:grid-cols-[1.15fr_0.85fr]">
        <div className="rounded border border-line bg-surface-1 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-200">{metric === 'term' ? 'ATM IV term structure' : '25-delta put / call skew'}</h4>
            <div className="flex gap-1">
              <button type="button" onClick={() => setMetric('term')} className={`rounded px-2 py-1 text-[9px] ${metric === 'term' ? 'control-lit' : 'text-slate-500'}`}>Term</button>
              <button type="button" onClick={() => setMetric('skew')} className={`rounded px-2 py-1 text-[9px] ${metric === 'skew' ? 'control-lit' : 'text-slate-500'}`}>Skew</button>
            </div>
          </div>
          {chartRows.length > 0 ? (
            <svg viewBox="0 0 100 100" className="h-36 w-full overflow-visible" role="img" aria-label={metric === 'term' ? 'ATM implied volatility by expiration' : '25 delta put call implied volatility skew by expiration'}>
              <line x1="5" x2="95" y1="90" y2="90" stroke="currentColor" strokeOpacity="0.15" />
              <polyline points={points} fill="none" stroke="#C4B5FD" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
              {chartRows.map((row, index) => <circle key={row.expiration} cx={chartValues.length <= 1 ? 50 : 6 + index * (88 / (chartValues.length - 1))} cy={Number(points.split(' ')[index]?.split(',')[1] ?? 90)} r="1.5" fill="#C4B5FD"><title>{row.expiration}: {metric === 'term' ? fmtIv(row.atmIv) : fmtIv(row.skew25)}</title></circle>)}
            </svg>
          ) : <p className="py-10 text-center text-xs text-slate-500">No valid IV data in the current chain.</p>}
          <div className="mt-1 flex flex-wrap gap-2 text-[9px] text-slate-500">{chartRows.map((row) => <span key={row.expiration}>{row.expiration.slice(5)} · {metric === 'term' ? fmtIv(row.atmIv) : fmtIv(row.skew25)}</span>)}</div>
        </div>

        <div className="rounded border border-line bg-surface-1 p-3">
          <h4 className="mb-2 text-xs font-semibold text-slate-200">Put / call ratios by expiration</h4>
          <div className="max-h-48 space-y-1.5 overflow-auto">
            {summaries.map((row) => (
              <div key={row.expiration} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 rounded border border-line/60 px-2 py-1.5 text-[10px]">
                <span className="font-mono text-slate-300">{row.expiration} <span className="text-slate-500">({row.dte}D)</span></span>
                <span className="text-slate-500">Vol PCR <b className="font-mono text-slate-200">{fmtRatio(row.callVolume ? row.putVolume / row.callVolume : Number.NaN)}</b></span>
                <span className="text-slate-500">OI PCR <b className="font-mono text-slate-200">{fmtRatio(row.callOi ? row.putOi / row.callOi : Number.NaN)}</b></span>
              </div>
            ))}
            {!summaries.length && <p className="py-6 text-center text-xs text-slate-500">No option chain loaded.</p>}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded border border-line">
        <table className="w-full min-w-[940px] border-collapse text-left text-[10px]">
          <thead className="bg-surface-1 text-[9px] uppercase tracking-wide text-slate-500">
            <tr><th className="p-2">Expiration</th><th className="p-2">DTE</th><th className="p-2">Contracts</th><th className="p-2">ATM IV</th><th className="p-2">25Δ skew</th><th className="p-2">Call Γ × OI</th><th className="p-2">Put Γ × OI</th><th className="p-2">Call Vega × OI</th><th className="p-2">Put Vega × OI</th><th className="p-2">Call Θ × OI</th><th className="p-2">Put Θ × OI</th></tr>
          </thead>
          <tbody>{summaries.map((row) => <tr key={row.expiration} className="border-t border-line/70 text-slate-300"><td className="p-2 font-mono">{row.expiration}</td><td className="p-2">{row.dte}</td><td className="p-2">{row.contracts}</td><td className="p-2">{fmtIv(row.atmIv)}</td><td className="p-2">{fmtIv(row.skew25)}</td><td className="p-2">{row.callGammaOi.toFixed(0)}</td><td className="p-2">{row.putGammaOi.toFixed(0)}</td><td className="p-2">{row.callVegaOi.toFixed(0)}</td><td className="p-2">{row.putVegaOi.toFixed(0)}</td><td className="p-2">{row.callThetaOi.toFixed(0)}</td><td className="p-2">{row.putThetaOi.toFixed(0)}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="text-[9px] text-slate-500"><Activity className="mr-1 inline h-3 w-3" />IV rank and percentile are based on local daily observations and begin collecting now; this panel does not invent missing history.</p>
    </section>
  );
}
