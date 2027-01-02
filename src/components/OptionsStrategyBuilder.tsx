import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { OptionRow } from '../lib/quantMath';

interface OptionsStrategyBuilderProps {
  chain: OptionRow[];
  symbol: string;
  spot: number;
}

interface StrategyLeg {
  id: string;
  side: 'long' | 'short';
  right: 'C' | 'P';
  strike: number;
  premium: number;
  quantity: number;
}

function fmt(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 });
}

export function OptionsStrategyBuilder({ chain, symbol, spot }: OptionsStrategyBuilderProps) {
  const [legs, setLegs] = useState<StrategyLeg[]>([]);
  const strikes = useMemo(() => [...new Set(chain.map((row) => row.strike).filter(Number.isFinite))].sort((a, b) => a - b), [chain]);
  const expirations = useMemo(() => [...new Set(chain.map((row) => row.expiration))].sort(), [chain]);
  const [expiration, setExpiration] = useState('');
  const activeExpiration = expiration || expirations[0] || '';
  const expRows = useMemo(() => chain.filter((row) => row.expiration === activeExpiration), [chain, activeExpiration]);

  const addLeg = (right: 'C' | 'P' = 'C') => {
    const atm = strikes.reduce<number | null>((best, strike) => best === null || Math.abs(strike - spot) < Math.abs(best - spot) ? strike : best, null) ?? spot;
    const row = expRows.find((item) => item.right === right && item.strike === atm);
    setLegs((current) => [...current, {
      id: `leg-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
      side: 'long', right, strike: atm, premium: row?.mid ?? row?.last ?? 0, quantity: 1,
    }]);
  };

  const chart = useMemo(() => {
    const center = spot > 0 ? spot : (legs[0]?.strike ?? 100);
    const maxStrike = Math.max(center * 0.25, ...legs.map((leg) => leg.strike * 0.35), 1);
    const low = Math.max(0, center - maxStrike);
    const high = center + maxStrike;
    const points = Array.from({ length: 81 }, (_, index) => {
      const price = low + (high - low) * index / 80;
      const pnl = legs.reduce((total, leg) => {
        const intrinsic = leg.right === 'C' ? Math.max(price - leg.strike, 0) : Math.max(leg.strike - price, 0);
        const direction = leg.side === 'long' ? 1 : -1;
        return total + direction * (intrinsic - leg.premium) * leg.quantity * 100;
      }, 0);
      return { price, pnl };
    });
    const min = Math.min(0, ...points.map((point) => point.pnl));
    const max = Math.max(0, ...points.map((point) => point.pnl));
    const spread = Math.max(max - min, 1);
    const line = points.map((point, index) => {
      const x = 4 + index * 92 / 80;
      const y = 94 - (point.pnl - min) / spread * 88;
      return { ...point, x, y };
    });
    const crossings: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if ((a.pnl < 0 && b.pnl >= 0) || (a.pnl >= 0 && b.pnl < 0)) {
        const ratio = Math.abs(a.pnl) / Math.max(Math.abs(a.pnl) + Math.abs(b.pnl), 1e-9);
        crossings.push(a.price + (b.price - a.price) * ratio);
      }
    }
    return { points, line, min, max, crossings, low, high };
  }, [legs, spot]);

  const netDebit = legs.reduce((total, leg) => total + (leg.side === 'long' ? 1 : -1) * leg.premium * leg.quantity * 100, 0);
  const netGreeks = useMemo(() => legs.reduce((total, leg) => {
    const row = expRows.find((item) => item.right === leg.right && item.strike === leg.strike);
    if (!row) return total;
    const signedContracts = (leg.side === 'long' ? 1 : -1) * leg.quantity * 100;
    return {
      delta: total.delta + row.delta * signedContracts,
      gamma: total.gamma + row.gamma * signedContracts,
      vega: total.vega + (row.vega ?? 0) * signedContracts,
      theta: total.theta + (row.theta ?? 0) * signedContracts,
    };
  }, { delta: 0, gamma: 0, vega: 0, theta: 0 }), [legs, expRows]);

  const updateLeg = (id: string, patch: Partial<StrategyLeg>) => setLegs((current) => current.map((leg) => leg.id === id ? { ...leg, ...patch } : leg));
  const updateRight = (id: string, right: 'C' | 'P', strike: number) => {
    const row = expRows.find((item) => item.right === right && item.strike === strike);
    updateLeg(id, { right, strike, premium: row?.mid ?? row?.last ?? 0 });
  };
  const addStrategy = (name: 'Long Call' | 'Long Put' | 'Call Debit Spread' | 'Put Debit Spread') => {
    const center = strikes.reduce<number | null>((best, strike) => best === null || Math.abs(strike - spot) < Math.abs(best - spot) ? strike : best, null) ?? spot;
    const at = Math.max(0, strikes.indexOf(center));
    const next = strikes[Math.min(strikes.length - 1, at + 1)] ?? center;
    if (name === 'Long Call' || name === 'Long Put') {
      const right = name === 'Long Call' ? 'C' : 'P';
      const row = expRows.find((item) => item.right === right && item.strike === center);
      setLegs([{ id: `preset-${Date.now()}`, side: 'long', right, strike: center, premium: row?.mid ?? row?.last ?? 0, quantity: 1 }]);
    } else {
      const right = name === 'Call Debit Spread' ? 'C' : 'P';
      const buyStrike = name === 'Call Debit Spread' ? center : next;
      const sellStrike = name === 'Call Debit Spread' ? next : center;
      const buy = expRows.find((item) => item.right === right && item.strike === buyStrike);
      const sell = expRows.find((item) => item.right === right && item.strike === sellStrike);
      setLegs([
        { id: `preset-buy-${Date.now()}`, side: 'long', right, strike: buyStrike, premium: buy?.mid ?? buy?.last ?? 0, quantity: 1 },
        { id: `preset-sell-${Date.now()}`, side: 'short', right, strike: sellStrike, premium: sell?.mid ?? sell?.last ?? 0, quantity: 1 },
      ]);
    }
  };

  return (
    <section className="dc-panel space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Option payoff builder · {symbol}</h3>
          <p className="mt-1 text-[10px] text-slate-400">Expiration payoff from entered premiums and quantities. This is a model view, not an order ticket.</p>
        </div>
        <label className="flex items-center gap-2 text-[10px] text-slate-400">Expiration
          <select value={activeExpiration} onChange={(event) => setExpiration(event.target.value)} className="rounded border border-line bg-surface-1 px-2 py-1.5 text-slate-200">
            {!expirations.length && <option value="">No chain expirations</option>}
            {expirations.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([
          ['Net delta', netGreeks.delta.toFixed(2), 'share-equivalent'],
          ['Net gamma', netGreeks.gamma.toFixed(3), 'per $1 move'],
          ['Net vega', netGreeks.vega.toFixed(2), 'per 1 vol-point'],
          ['Net theta', netGreeks.theta.toFixed(2), 'per day'],
        ] as const).map(([label, value, unit]) => (
          <div key={label} className="dc-subpanel rounded p-2.5">
            <div className="text-[10px] text-slate-500">{label}</div>
            <div className="mt-1 font-mono text-xs text-slate-100">{value}</div>
            <div className="text-[9px] text-slate-500">{unit} · chain estimate</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {(['Long Call', 'Long Put', 'Call Debit Spread', 'Put Debit Spread'] as const).map((name) => <button key={name} type="button" onClick={() => addStrategy(name)} disabled={!strikes.length} className="rounded border border-violet-400/30 px-2.5 py-1.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-400/10 disabled:opacity-40">{name}</button>)}
        <button type="button" onClick={() => addLeg('C')} disabled={!strikes.length} className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-[10px] text-slate-300 hover:text-white disabled:opacity-40"><Plus className="h-3 w-3" />Call leg</button>
        <button type="button" onClick={() => addLeg('P')} disabled={!strikes.length} className="inline-flex items-center gap-1 rounded border border-line px-2.5 py-1.5 text-[10px] text-slate-300 hover:text-white disabled:opacity-40"><Plus className="h-3 w-3" />Put leg</button>
        <button type="button" onClick={() => setLegs([])} disabled={!legs.length} className="rounded border border-line px-2.5 py-1.5 text-[10px] text-slate-400 disabled:opacity-40">Clear</button>
      </div>

      <div className="overflow-x-auto rounded border border-line">
        <table className="w-full min-w-[650px] text-left text-[10px]">
          <thead className="bg-surface-1 text-[9px] uppercase tracking-wide text-slate-500"><tr><th className="p-2">Side</th><th className="p-2">Type</th><th className="p-2">Strike</th><th className="p-2">Premium</th><th className="p-2">Contracts</th><th className="p-2">Cost / credit</th><th className="p-2"></th></tr></thead>
          <tbody>{legs.map((leg) => (
            <tr key={leg.id} className="border-t border-line/70 text-slate-300">
              <td className="p-2"><select value={leg.side} onChange={(event) => updateLeg(leg.id, { side: event.target.value as StrategyLeg['side'] })} className="rounded border border-line bg-surface-1 px-2 py-1"><option value="long">Buy</option><option value="short">Sell</option></select></td>
              <td className="p-2"><select value={leg.right} onChange={(event) => updateRight(leg.id, event.target.value as StrategyLeg['right'], leg.strike)} className="rounded border border-line bg-surface-1 px-2 py-1"><option value="C">Call</option><option value="P">Put</option></select></td>
              <td className="p-2"><select value={leg.strike} onChange={(event) => updateRight(leg.id, leg.right, Number(event.target.value))} className="rounded border border-line bg-surface-1 px-2 py-1">{strikes.map((strike) => <option key={strike} value={strike}>{fmt(strike)}</option>)}</select></td>
              <td className="p-2"><input type="number" min="0" step="0.01" value={leg.premium} onChange={(event) => updateLeg(leg.id, { premium: Math.max(0, Number(event.target.value) || 0) })} className="w-24 rounded border border-line bg-surface-1 px-2 py-1" /></td>
              <td className="p-2"><input type="number" min="1" max="999" value={leg.quantity} onChange={(event) => updateLeg(leg.id, { quantity: Math.max(1, Math.min(999, Number(event.target.value) || 1)) })} className="w-16 rounded border border-line bg-surface-1 px-2 py-1" /></td>
              <td className="p-2 font-mono">{(leg.side === 'long' ? -1 : 1) * leg.premium * leg.quantity * 100 >= 0 ? '+' : '−'}${Math.abs(leg.premium * leg.quantity * 100).toFixed(2)}</td>
              <td className="p-2"><button type="button" onClick={() => setLegs((current) => current.filter((item) => item.id !== leg.id))} aria-label="Remove option leg" className="rounded p-1 text-slate-400 hover:text-rose-300"><Trash2 className="h-3.5 w-3.5" /></button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      <div className="grid gap-3 xl:grid-cols-[1.3fr_0.7fr]">
        <div className="rounded border border-line bg-surface-1 p-3">
          <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400"><span>Expiration P&amp;L</span><span>Underlying price</span></div>
          {legs.length ? (
            <svg viewBox="0 0 100 100" className="h-52 w-full" role="img" aria-label="Option strategy expiration payoff chart">
              <line x1="4" x2="96" y1={94 - (0 - chart.min) / Math.max(chart.max - chart.min, 1) * 88} y2={94 - (0 - chart.min) / Math.max(chart.max - chart.min, 1) * 88} stroke="#8b8795" strokeDasharray="2 2" strokeOpacity=".55" />
              <polyline points={chart.line.map((point) => `${point.x},${point.y}`).join(' ')} fill="none" stroke="#C4B5FD" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
              {chart.crossings.map((price) => { const point = chart.line.reduce((best, item) => Math.abs(item.price - price) < Math.abs(best.price - price) ? item : best, chart.line[0]); return <g key={price}><line x1={point?.x ?? 50} x2={point?.x ?? 50} y1="6" y2="94" stroke="#A78BFA" strokeDasharray="1 2" /><title>Breakeven near {fmt(price)}</title></g>; })}
            </svg>
          ) : <p className="py-16 text-center text-xs text-slate-500">Add an option leg to calculate payoff.</p>}
          {legs.length > 0 && <div className="flex justify-between gap-2 text-[9px] text-slate-500"><span>Price range {fmt(chart.low)}–{fmt(chart.high)}</span><span>Breakeven(s): {chart.crossings.length ? chart.crossings.map(fmt).join(', ') : 'none in range'}</span></div>}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
          <div className="rounded border border-line bg-surface-1 p-3"><div className="text-[9px] uppercase text-slate-500">Net debit / credit</div><div className={`mt-1 font-mono text-base font-semibold ${netDebit > 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{netDebit > 0 ? 'Debit ' : 'Credit '}${Math.abs(netDebit).toFixed(2)}</div></div>
          <div className="rounded border border-line bg-surface-1 p-3"><div className="text-[9px] uppercase text-slate-500">Max profit in shown range</div><div className="mt-1 font-mono text-base font-semibold text-emerald-300">${chart.max.toFixed(2)}</div></div>
          <div className="rounded border border-line bg-surface-1 p-3"><div className="text-[9px] uppercase text-slate-500">Max loss in shown range</div><div className="mt-1 font-mono text-base font-semibold text-rose-300">${chart.min.toFixed(2)}</div></div>
          <div className="rounded border border-line bg-surface-1 p-3"><div className="text-[9px] uppercase text-slate-500">Underlying spot</div><div className="mt-1 font-mono text-base font-semibold text-slate-100">${fmt(spot)}</div></div>
        </div>
      </div>
    </section>
  );
}
