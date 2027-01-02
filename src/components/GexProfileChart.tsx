import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { computeStrikeGexAndDexAccuracyPct, type GexStrikeRow, type GexSurfacePoint, type OptionRow, type OrderflowCandle, type OrderflowTimeframe } from '../lib/quantMath';
import {
  getButterflyCloudMeta,
  getActiveCloudIds,
  readSavedButterflyPair,
  writeLocalButterflyPair,
  isButterflyCloudId,
  DEFAULT_MARKET_FEED_BUTTERFLY_CLOUDS,
  readLocalMarketFeedButterflyClouds,
  writeLocalMarketFeedButterflyClouds,
  DEFAULT_GREEKS_BUTTERFLY_CLOUDS,
  readLocalGreeksButterflyClouds,
  writeLocalGreeksButterflyClouds,
  sanitizeButterflyCloudList,
  readLocalVpButterflyTfs,
  sanitizeVpButterflyTfTuple,
  writeLocalVpButterflyTfs,
  vpTimeframeToMs,
  formatVpButterflyTf,
  VP_UNIT_OPTIONS,
  VP_DURATION_OPTIONS,
  type VpButterflyTimeframe,
  type ButterflyCloudId,
  type ButterflyCloudPair,
} from '../lib/butterflyCloudPrefs';
import { ButterflyCloudInlineSetup, ButterflyCloudListManagerInline, ButterflyCloudSelectorInline } from './ButterflyCloudPicker';

type ProfileHorizon = 'all' | '2' | '7' | '30' | '90';

function timeframeKey(tf: VpButterflyTimeframe): string {
  return `${tf.unit}:${tf.value}`;
}

function candleRequestFor(tf: VpButterflyTimeframe): { timeframe: OrderflowTimeframe; limit: number } {
  const duration = vpTimeframeToMs(tf);
  const choices: Array<{ timeframe: OrderflowTimeframe; ms: number }> = [
    { timeframe: '1m', ms: 60_000 }, { timeframe: '5m', ms: 300_000 },
    { timeframe: '15m', ms: 900_000 }, { timeframe: '1h', ms: 3_600_000 },
    { timeframe: '4h', ms: 14_400_000 }, { timeframe: '1d', ms: 86_400_000 },
  ];
  const choice = choices.find((item) => duration / item.ms <= 240) ?? choices[choices.length - 1];
  return { timeframe: choice.timeframe, limit: Math.max(1, Math.min(10_000, Math.ceil(duration / choice.ms))) };
}

function normalizeSavedButterflyTimeframe(value: unknown): VpButterflyTimeframe {
  if (typeof value === 'string') {
    const legacy: Record<string, VpButterflyTimeframe> = {
      '1H': { unit: 'hourly', value: 1 }, '4H': { unit: 'hourly', value: 4 },
      '1D': { unit: 'daily', value: 1 }, '1W': { unit: 'weekly', value: 1 },
    };
    return legacy[value] ?? DEFAULT_BUTTERFLY_SETTINGS.vpTimeframe;
  }
  return sanitizeVpButterflyTfTuple([value, null, null])[0] ?? DEFAULT_BUTTERFLY_SETTINGS.vpTimeframe;
}

interface FeedProfileData {
  rows: GexStrikeRow[];
  surface?: GexSurfacePoint[];
  callWallNq: number | null;
  putWallNq: number | null;
  gammaFlipNq: number | null;
}

const EMPTY_STATIC_FEED: FeedProfileData = {
  rows: [],
  surface: [],
  callWallNq: null,
  putWallNq: null,
  gammaFlipNq: null,
};

interface GexProfileChartProps {
  rows: GexStrikeRow[];
  surface?: GexSurfacePoint[];
  nqSpot: number;
  callWallNq: number | null;
  putWallNq: number | null;
  gammaFlipNq: number | null;
  chain?: OptionRow[];
  underlyingSpot?: number;
  symbolLabel?: string;
  feedModeBadge?: string;
  title?: string;
  delayedData?: FeedProfileData;
  staticData?: FeedProfileData;
  cloudPrefs?: Record<string, unknown>;
  onCloudPrefsChange?: (prefs: Record<string, unknown>) => void;
  maxClouds?: number;
  marketSymbol?: string;
}

const PUT_COLOR = '#8B5CF6';
const CALL_COLOR = '#EDE9FE';
const NET_COLOR = '#C4B5FD';

function formatStrikePrice(px: number): string {
  if (Math.abs(px) >= 1000) return px.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 1 });
  return px.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatSignedCompact(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : val > 0 ? '+' : '';
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 1 : 2)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(abs >= 100_000_000 ? 0 : abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  if (abs === 0) return '0';
  return `${sign}${abs.toFixed(0)}`;
}

function accuracyColorClass(pct: number): string {
  if (pct >= 85) return 'text-violet-200';
  if (pct >= 70) return 'text-violet-300';
  return 'text-slate-400';
}

interface ButterflyRowItem {
  key: string;
  strike: number;
  nqStrike: number;
  putVal: number | null;
  callVal: number | null;
  netVal: number;
  callOi: number;
  putOi: number;
  accPct: number;
  accReason: string;
  isSpot: boolean;
  isCw: boolean;
  isPw: boolean;
  isFlip: boolean;
  putIvPct?: number | null;
  callIvPct?: number | null;
  ivBaselinePct?: number;
}

interface ButterflyIndicatorSettings {
  showPuts: boolean;
  showCalls: boolean;
  showNet: boolean;
  putColor: string;
  callColor: string;
  netColor: string;
  opacity: number;
  rowHeight: number;
  barScale: number;
  rowCount: 30 | 45 | 60;
  vpTimeframe: VpButterflyTimeframe;
}

const BUTTERFLY_SETTINGS_KEY = 'quantlab_butterfly_indicator_settings_v1';
const DEFAULT_BUTTERFLY_SETTINGS: ButterflyIndicatorSettings = {
  showPuts: true,
  showCalls: true,
  showNet: true,
  putColor: PUT_COLOR,
  callColor: CALL_COLOR,
  netColor: NET_COLOR,
  opacity: 90,
  rowHeight: 11,
  barScale: 48,
  rowCount: 45,
  vpTimeframe: { unit: 'daily', value: 1 },
};

function readButterflyIndicatorSettings(): Record<string, ButterflyIndicatorSettings> {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(BUTTERFLY_SETTINGS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, Partial<ButterflyIndicatorSettings>>).map(([key, value]) => [
      key, { ...DEFAULT_BUTTERFLY_SETTINGS, ...value, netColor: value?.netColor === '#49365E' ? NET_COLOR : (value?.netColor ?? NET_COLOR), vpTimeframe: normalizeSavedButterflyTimeframe(value?.vpTimeframe) },
    ]));
  } catch { return {}; }
}

interface ButterflyPanelProps {
  cloudId: ButterflyCloudId;
  symbolLabel: string;
  putLabel: string;
  callLabel: string;
  netLabel: string;
  items: ButterflyRowItem[];
  settings: ButterflyIndicatorSettings;
  onSettingsChange: (patch: Partial<ButterflyIndicatorSettings>) => void;
  onRemove?: () => void;
  vpHasCandleData?: boolean;
}

function ExposureButterflyPanel({
  cloudId,
  symbolLabel,
  putLabel,
  callLabel,
  netLabel,
  items,
  settings,
  onSettingsChange,
  onRemove,
  vpHasCandleData = false,
}: ButterflyPanelProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hovered, setHovered] = useState<{ item: ButterflyRowItem; x: number; y: number } | null>(null);
  const meta = getButterflyCloudMeta(cloudId);

  const hasSplitLegs = useMemo(
    () => (settings.showPuts && items.some((it) => it.putVal !== null)) || (settings.showCalls && items.some((it) => it.callVal !== null)),
    [items, settings.showPuts, settings.showCalls],
  );

  const vpTimeframe = normalizeSavedButterflyTimeframe(settings.vpTimeframe);
  const maxAbs = useMemo(() => {
    let m = cloudId === 'iv_walls' ? 0.1 : 0;
    for (const it of items) {
      if (it.putVal !== null) m = Math.max(m, Math.abs(it.putVal));
      if (it.callVal !== null) m = Math.max(m, Math.abs(it.callVal));
      m = Math.max(m, Math.abs(it.netVal));
    }
    return cloudId === 'iv_walls' ? Math.max(m * 1.02, 0.5) : Math.max(m * 1.02, Number.EPSILON);
  }, [items, cloudId]);

  const toPct = (v: number) => Math.max(1.5, Math.min(settings.barScale, (Math.abs(v) / maxAbs) * settings.barScale));
  const rowHeight = cloudId === 'iv_walls' ? Math.max(settings.rowHeight, 18) : settings.rowHeight;
  const barHeight = cloudId === 'iv_walls' ? 9 : Math.min(4, Math.max(2, rowHeight * 0.32));
  const ivBaselinePct = cloudId === 'iv_walls' ? items.find((item) => item.ivBaselinePct !== undefined)?.ivBaselinePct : undefined;

  const onRowMove = (item: ButterflyRowItem, e: MouseEvent<HTMLDivElement>) => {
    setHovered({ item, x: e.clientX, y: e.clientY });
  };

  return (
    <div className="relative rounded-lg border border-line bg-surface-2 text-slate-100 overflow-hidden">
      {/* Minimal clean header (no numbers or clutter on bars) */}
      <div className="px-2.5 pt-2 pb-1 flex flex-wrap items-center justify-between gap-1.5 border-b border-line">
        <span className="text-[11px] font-semibold tracking-tight text-slate-100 truncate">
          {meta.label} — {symbolLabel}
        </span>
        {cloudId === 'volume_delta' && (
          <span className="text-[9px] font-mono text-slate-400">
            {vpHasCandleData ? 'Trade volume / delta' : 'Options volume / OI fallback'} · {formatVpButterflyTf(vpTimeframe)}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setSettingsOpen((open) => !open)}
            aria-expanded={settingsOpen}
            className="rounded border border-[var(--dc-border)] bg-surface-1 px-1.5 py-1 text-[9px] font-semibold text-slate-300 hover:border-violet-400 hover:text-violet-100"
          >
            {settingsOpen ? 'Done' : 'Edit chart'}
          </button>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove ${meta.label} cloud`}
              title="Remove cloud"
              className="rounded border border-[var(--dc-border)] bg-surface-1 px-1.5 py-1 text-[9px] font-semibold text-slate-400 hover:border-rose-400/60 hover:text-rose-300"
            >
              Remove
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-[9px] text-slate-300 whitespace-nowrap">
          {settings.showPuts && hasSplitLegs && (
            <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ backgroundColor: settings.putColor }} />
                {putLabel}
            </span>
          )}
          {settings.showCalls && hasSplitLegs && (
            <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ backgroundColor: settings.callColor }} />
                {callLabel}
            </span>
          )}
          {settings.showNet && <span className="inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full inline-block" style={{ backgroundColor: settings.netColor }} />
            {netLabel}
          </span>}
        </div>
      </div>

      {settingsOpen && (
        <div className="grid grid-cols-2 gap-2 border-b border-line bg-surface-1 p-2 text-[9px] font-mono sm:grid-cols-3">
          {([
            ['showPuts', 'Puts', 'putColor'],
            ['showCalls', 'Calls', 'callColor'],
            ['showNet', 'Net', 'netColor'],
          ] as const).map(([visibleKey, label, colorKey]) => (
            <label key={visibleKey} className="flex min-w-0 items-center gap-1.5 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
              <input
                type="checkbox"
                checked={settings[visibleKey]}
                onChange={(event) => onSettingsChange({ [visibleKey]: event.target.checked })}
                className="accent-violet-500"
              />
              <span className="flex-1">{label}</span>
              <input
                type="color"
                aria-label={`${label} cloud color`}
                value={settings[colorKey]}
                onChange={(event) => onSettingsChange({ [colorKey]: event.target.value })}
                className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
              />
            </label>
          ))}
          <label className="flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
            <span className="whitespace-nowrap">Opacity {settings.opacity}%</span>
            <input
              type="range"
              min={25}
              max={100}
              step={5}
              value={settings.opacity}
              onChange={(event) => onSettingsChange({ opacity: Number(event.target.value) })}
              className="min-w-0 flex-1 accent-violet-500"
            />
          </label>
          <label className="flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
            <span className="whitespace-nowrap">Width {settings.barScale}%</span>
            <input type="range" min={20} max={90} step={5} value={settings.barScale} onChange={(event) => onSettingsChange({ barScale: Number(event.target.value) })} className="min-w-0 flex-1 accent-violet-500" aria-label="Butterfly bar width" />
          </label>
          <label className="flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
            <span className="whitespace-nowrap">Height {rowHeight}px</span>
            <input type="range" min={cloudId === 'iv_walls' ? 18 : 8} max={28} step={2} value={rowHeight} onChange={(event) => onSettingsChange({ rowHeight: Number(event.target.value) })} className="min-w-0 flex-1 accent-violet-500" aria-label="Butterfly row height" />
          </label>
          <label className="flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
            <span>Rows</span>
            <select
              value={settings.rowCount}
              onChange={(event) => onSettingsChange({ rowCount: Number(event.target.value) as 30 | 45 | 60 })}
              className="min-w-0 flex-1 rounded border border-line bg-surface-0 px-1.5 py-1 text-slate-100"
            >
              <option value={30}>30 strikes</option>
              <option value={45}>45 strikes</option>
              <option value={60}>60 strikes</option>
            </select>
          </label>
          {cloudId === 'volume_delta' && (
            <label className="flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
              <span>Lookback</span>
              <select
                value={vpTimeframe.unit}
                onChange={(event) => {
                  const unit = event.target.value as VpButterflyTimeframe['unit'];
                  const value = VP_DURATION_OPTIONS[unit][0]?.value ?? 1;
                  onSettingsChange({ vpTimeframe: { unit, value } });
                }}
                className="min-w-0 rounded border border-line bg-surface-0 px-1.5 py-1 text-slate-100"
                aria-label="Volume profile timeframe unit"
              >
                {VP_UNIT_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
              {!['current_day', 'previous_day'].includes(vpTimeframe.unit) && (
                <select
                  value={vpTimeframe.value}
                  onChange={(event) => onSettingsChange({ vpTimeframe: { ...vpTimeframe, value: Number(event.target.value) } })}
                  className="min-w-0 flex-1 rounded border border-line bg-surface-0 px-1.5 py-1 text-slate-100"
                  aria-label="Volume profile timeframe amount"
                >
                  {VP_DURATION_OPTIONS[vpTimeframe.unit].map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              )}
              <span className="shrink-0 font-mono text-[9px] text-violet-300">{formatVpButterflyTf(vpTimeframe)}</span>
            </label>
          )}
          <label className="flex items-center gap-2 rounded border border-line bg-surface-2 px-2 py-1.5 text-slate-300">
            <span>Row size {settings.rowHeight}px</span>
            <input
              type="range"
              min={7}
              max={16}
              step={1}
              value={settings.rowHeight}
              onChange={(event) => onSettingsChange({ rowHeight: Number(event.target.value) })}
              className="min-w-0 flex-1 accent-violet-500"
            />
          </label>
        </div>
      )}

      {/* Scaled butterfly cloud plot */}
      <div
        className="px-2 pb-2 pt-1"
        onMouseLeave={() => setHovered(null)}
      >
        {cloudId === 'iv_walls' && items.length > 0 && (
          <div className="mb-1 flex items-center justify-between gap-2 px-1 text-[9px] font-mono text-slate-400">
            <span>LOWER THAN ATM</span>
            <span className="text-slate-200">ATM {ivBaselinePct?.toFixed(1) ?? '—'}%</span>
            <span>HIGHER THAN ATM</span>
          </div>
        )}
        <div className="relative max-h-[660px] overflow-y-auto">
          {/* Thin center zero spine */}
          <div
            className="absolute top-0 bottom-0 w-px bg-slate-500/45 pointer-events-none z-10"
            style={{ left: '50%' }}
          />
          {items.length === 0 ? (
            <div className="flex min-h-28 items-center justify-center px-4 text-center text-[11px] text-slate-400">
              {cloudId === 'iv_walls'
                ? 'No option-chain IV rows are available for this market and snapshot. IV Walls needs option-chain data with implied volatility.'
                : 'No data is available for this butterfly cloud in the selected snapshot.'}
            </div>
          ) : items.map((it) => {
            const isHov = hovered?.item.key === it.key;
            const minDrawVal = Math.max(maxAbs * 0.000001, Number.EPSILON);
            const isIvWalls = cloudId === 'iv_walls';
            const putW = settings.showPuts && it.putVal !== null && Math.abs(it.putVal) > minDrawVal ? toPct(it.putVal) : 0;
            const callW = settings.showCalls && it.callVal !== null && Math.abs(it.callVal) > minDrawVal ? toPct(it.callVal) : 0;
            const putNegative = isIvWalls || (it.putVal ?? 0) < 0;
            const callNegative = !isIvWalls && (it.callVal ?? 0) < 0;
            const netW = settings.showNet && Math.abs(it.netVal) > minDrawVal ? toPct(it.netVal) : 0;
            const netNeg = it.netVal < 0;

            return (
              <div
                key={it.key}
                onMouseEnter={(e) => onRowMove(it, e)}
                onMouseMove={(e) => onRowMove(it, e)}
                className={`relative w-full flex items-center cursor-crosshair transition-colors border-b border-white/[0.035] ${isHov ? 'bg-white/[0.10]' : it.isSpot ? 'bg-white/[0.08]' : ''}`}
                style={{ height: rowHeight }}
              >
                {/* Net occupies a separate lower lane, so it never hides either exposure wing. */}
                {netW > 0 && (
                  <div
                    className={`absolute z-0 ${netNeg ? 'rounded-l-[1px]' : 'rounded-r-[1px]'}`}
                    style={{
                      height: 1.5,
                      bottom: 0,
                      ...(netNeg ? { right: '50%' } : { left: '50%' }),
                      width: `${netW}%`,
                      backgroundColor: settings.netColor,
                      boxShadow: `0 0 3px ${settings.netColor}`,
                      opacity: isHov ? 1 : settings.opacity / 100,
                    }}
                  />
                )}

                {/* Put wing (left of zero) */}
                {putW > 0 && (
                  <div
                    className={`absolute z-10 shadow-sm ${putNegative ? 'rounded-l-[2px]' : 'rounded-r-[2px]'}`}
                    style={{
                      height: barHeight,
                      top: '12%',
                      ...(putNegative ? { right: '50%' } : { left: '50%' }),
                      width: `${putW}%`,
                      backgroundColor: settings.putColor,
                      opacity: isHov ? 1 : settings.opacity / 100,
                    }}
                  />
                )}

                {/* Call wing (RIGHT of zero — thin and long) */}
                {callW > 0 && (
                  <div
                    className={`absolute z-10 shadow-sm ${callNegative ? 'rounded-l-[2px]' : 'rounded-r-[2px]'}`}
                    style={{
                      height: barHeight,
                      top: '46%',
                      ...(callNegative ? { right: '50%' } : { left: '50%' }),
                      width: `${callW}%`,
                      backgroundColor: settings.callColor,
                      opacity: isHov ? 1 : settings.opacity / 100,
                    }}
                  />
                )}

              </div>
            );
          })}
        </div>
      </div>

      {/* Hover-only floating tooltip (all numbers/letters appear strictly on hover!) */}
      {hovered && (
        <div
          className="fixed z-[130] pointer-events-none rounded-lg border border-slate-600/80 bg-surface-0/95 backdrop-blur-sm px-3 py-2 text-[10.5px] font-mono tabular-nums shadow-2xl min-w-[205px]"
          style={{
            left: Math.min(typeof window !== 'undefined' ? window.innerWidth - 230 : hovered.x + 14, hovered.x + 14),
            top: Math.max(12, Math.min(typeof window !== 'undefined' ? window.innerHeight - 140 : hovered.y - 24, hovered.y - 24)),
          }}
        >
          <div className="flex items-center justify-between gap-2 pb-1 mb-1 border-b border-slate-700/70">
            <span className="font-semibold text-slate-100">{meta.label}</span>
            <span className="text-slate-300">
              {formatStrikePrice(hovered.item.nqStrike)}
              <span className="text-slate-500 ml-1">({hovered.item.strike})</span>
            </span>
          </div>
          <div className="space-y-0.5">
            {hovered.item.isCw && <div className="text-[9.5px] text-emerald-400 font-semibold">Call Wall</div>}
            {hovered.item.isPw && <div className="text-[9.5px] text-rose-400 font-semibold">Put Wall</div>}
            {hovered.item.isFlip && <div className="text-[9.5px] text-amber-400 font-semibold">Gamma Flip</div>}
            {hovered.item.isSpot && <div className="text-[9.5px] text-sky-400 font-semibold">Nearest to Spot</div>}
            {settings.showPuts && hovered.item.putVal !== null && (
              <div className="flex justify-between gap-3">
                <span style={{ color: settings.putColor }}>{putLabel}</span>
                <span className="text-slate-100">{cloudId === 'iv_walls' ? `${hovered.item.putIvPct?.toFixed(1) ?? '—'}% (${hovered.item.putVal !== null && hovered.item.putVal >= 0 ? '+' : ''}${hovered.item.putVal?.toFixed(2) ?? '—'} pp vs ATM)` : formatSignedCompact(hovered.item.putVal)}</span>
              </div>
            )}
            {settings.showCalls && hovered.item.callVal !== null && (
              <div className="flex justify-between gap-3">
                <span style={{ color: settings.callColor }}>{callLabel}</span>
                <span className="text-slate-100">{cloudId === 'iv_walls' ? `${hovered.item.callIvPct?.toFixed(1) ?? '—'}% (${hovered.item.callVal !== null && hovered.item.callVal >= 0 ? '+' : ''}${hovered.item.callVal?.toFixed(2) ?? '—'} pp vs ATM)` : formatSignedCompact(hovered.item.callVal)}</span>
              </div>
            )}
            {settings.showNet && <div className="flex justify-between gap-3">
              <span style={{ color: settings.netColor }}>{netLabel}</span>
              <span className="text-slate-100 font-semibold">{cloudId === 'iv_walls' ? `${hovered.item.netVal > 0 ? '+' : ''}${hovered.item.netVal.toFixed(2)} pp` : formatSignedCompact(hovered.item.netVal)}</span>
            </div>}
            <div className="flex justify-between gap-3 pt-1 mt-1 border-t border-slate-800 text-slate-400">
              <span>OI C:{hovered.item.callOi.toLocaleString()} P:{hovered.item.putOi.toLocaleString()}</span>
              {cloudId !== 'iv_walls' && (
                <span className={accuracyColorClass(hovered.item.accPct)}>{hovered.item.accPct.toFixed(0)}%</span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function applyHorizon(
  base: FeedProfileData,
  dteHorizon: ProfileHorizon,
  nqSpot: number,
): FeedProfileData {
  const surface = base.surface || [];
  if (dteHorizon === 'all' || !surface.length) return base;
  const maxDte = Number(dteHorizon);
  const filteredPts = surface.filter((p) => Number.isFinite(p.dte_days) && p.dte_days <= maxDte);
  if (filteredPts.length < 4) return base;

  const baseByStrike = new Map<number, GexStrikeRow>();
  for (const r of base.rows) baseByStrike.set(Math.round(r.strike * 100), r);
  const byStrike = new Map<number, GexStrikeRow>();
  for (const p of filteredPts) {
    const k = Math.round(p.strike * 100);
    const b = baseByStrike.get(k);
    const cur = byStrike.get(k);
    const dexVal =
      typeof p.net_dex === 'number' && Number.isFinite(p.net_dex)
        ? p.net_dex
        : b && Math.abs(b.gex) > 1
          ? p.net_gex * Math.max(-8, Math.min(8, b.dex / b.gex))
          : 0;
    if (!cur) {
      byStrike.set(k, {
        strike: p.strike,
        nq_strike: p.nq_strike,
        call_oi: p.call_oi,
        put_oi: p.put_oi,
        gex: p.net_gex,
        dex: dexVal,
        status: b?.status,
      });
    } else {
      cur.call_oi += p.call_oi;
      cur.put_oi += p.put_oi;
      cur.gex += p.net_gex;
      cur.dex += dexVal;
    }
  }
  const agg = [...byStrike.values()].sort((a, b) => a.nq_strike - b.nq_strike);
  let cw: number | null = null;
  let maxPos = 0;
  let pw: number | null = null;
  let maxNeg = 0;
  let flip: number | null = null;
  for (let i = 0; i < agg.length; i++) {
    const r = agg[i];
    if (r.gex > maxPos) {
      maxPos = r.gex;
      cw = r.nq_strike;
    }
    if (r.gex < maxNeg) {
      maxNeg = r.gex;
      pw = r.nq_strike;
    }
    if (i > 0) {
      const prev = agg[i - 1];
      if ((prev.gex < 0 && r.gex >= 0) || (prev.gex > 0 && r.gex <= 0)) {
        const denom = r.gex - prev.gex;
        const t = Math.abs(denom) > 1e-6 ? -prev.gex / denom : 0.5;
        const cand = prev.nq_strike + (r.nq_strike - prev.nq_strike) * t;
        if (flip === null || (nqSpot > 0 && Math.abs(cand - nqSpot) < Math.abs(flip - nqSpot))) {
          flip = Number(cand.toFixed(2));
        }
      }
    }
  }
  return { rows: agg, surface, callWallNq: cw, putWallNq: pw, gammaFlipNq: flip };
}

type ButterflyExposureMetric = 'gex' | 'dex' | 'vex' | 'cex';

function buildButterflyItems(
  feed: FeedProfileData,
  metric: ButterflyExposureMetric,
  maxRows: number,
  nqSpot: number,
  chain: OptionRow[],
  underlyingSpot: number,
): ButterflyRowItem[] {
  const wallTol = Math.max(nqSpot * 0.0005, 0.05);
  const rows = feed.rows || [];
  if (!rows.length) return [];

  const byDistance =
    nqSpot > 0
      ? [...rows].sort((a, b) => {
          const isKeyA =
            (feed.callWallNq !== null && Math.abs(a.nq_strike - feed.callWallNq) <= wallTol) ||
            (feed.putWallNq !== null && Math.abs(a.nq_strike - feed.putWallNq) <= wallTol);
          const isKeyB =
            (feed.callWallNq !== null && Math.abs(b.nq_strike - feed.callWallNq) <= wallTol) ||
            (feed.putWallNq !== null && Math.abs(b.nq_strike - feed.putWallNq) <= wallTol);
          if (isKeyA !== isKeyB) return isKeyA ? -1 : 1;
          return Math.abs(a.nq_strike - nqSpot) - Math.abs(b.nq_strike - nqSpot);
        })
      : [...rows];
  const ordered = byDistance.slice(0, maxRows).sort((a, b) => b.nq_strike - a.nq_strike);

  const contractsByStrike = new Map<number, OptionRow[]>();
  for (const c of chain) {
    const key = Math.round(c.strike * 100);
    const arr = contractsByStrike.get(key);
    if (arr) arr.push(c);
    else contractsByStrike.set(key, [c]);
  }

  let spotRowKey = '';
  if (nqSpot > 0 && ordered.length) {
    let best = ordered[0];
    let bestDist = Math.abs(best.nq_strike - nqSpot);
    for (const r of ordered) {
      const d = Math.abs(r.nq_strike - nqSpot);
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    spotRowKey = `${best.strike}-${best.nq_strike}`;
  }

  let flipRowKey = '';
  if (metric === 'gex' && feed.gammaFlipNq !== null && ordered.length) {
    let best = ordered[0];
    let bestDist = Math.abs(best.nq_strike - feed.gammaFlipNq);
    for (const r of ordered) {
      const d = Math.abs(r.nq_strike - feed.gammaFlipNq);
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    const maxTol = nqSpot > 0 ? nqSpot * 0.03 : 25;
    if (bestDist <= maxTol) flipRowKey = `${best.strike}-${best.nq_strike}`;
  }

  return ordered.map((row) => {
    const key = `${row.strike}-${row.nq_strike}`;
    const matching = contractsByStrike.get(Math.round(row.strike * 100)) || [];
    const local = computeStrikeGexAndDexAccuracyPct(row, nqSpot, matching, underlyingSpot);
    const putVal =
      metric === 'gex' ? row.put_gex
        : metric === 'dex' ? row.put_dex
          : metric === 'vex' ? row.put_vanna
            : row.put_charm;
    const callVal =
      metric === 'gex' ? row.call_gex
        : metric === 'dex' ? row.call_dex
          : metric === 'vex' ? row.call_vanna
            : row.call_charm;
    const netVal =
      metric === 'gex' ? row.gex
        : metric === 'dex' ? row.dex
          : metric === 'vex' ? (row.vanna ?? 0)
            : (row.charm ?? 0);
    const hasLegSplit = typeof putVal === 'number' || typeof callVal === 'number';
    const isGex = metric === 'gex';
    const accPct =
      metric === 'gex' ? (row.gex_confidence_pct ?? local.gexPct)
        : metric === 'dex' ? (row.dex_confidence_pct ?? local.dexPct)
          : (row.overall_confidence_pct ?? 90);

    return {
      key,
      strike: row.strike,
      nqStrike: row.nq_strike,
      putVal: hasLegSplit ? (putVal ?? 0) : null,
      callVal: hasLegSplit ? (callVal ?? 0) : null,
      netVal,
      callOi: row.call_oi,
      putOi: row.put_oi,
      accPct,
      accReason:
        metric === 'gex' ? (row.confidence_reason || local.gexReason)
          : metric === 'dex' ? local.dexReason
            : 'Derived from the available option Greek inputs',
      isSpot: key === spotRowKey,
      isCw: isGex && feed.callWallNq !== null && Math.abs(row.nq_strike - feed.callWallNq) <= wallTol,
      isPw: isGex && feed.putWallNq !== null && Math.abs(row.nq_strike - feed.putWallNq) <= wallTol,
      isFlip: isGex && key === flipRowKey,
    };
  });
}

function buildIvWallButterflyItems(
  feed: FeedProfileData,
  maxRows: number,
  nqSpot: number,
  chain: OptionRow[],
): ButterflyRowItem[] {
  const rows = feed.rows || [];
  if (!rows.length || !chain.length) return [];

  const ivByStrike = new Map<number, {
    callSum: number; callWeight: number; callOi: number;
    putSum: number; putWeight: number; putOi: number;
  }>();
  for (const contract of chain) {
    if (!Number.isFinite(contract.iv) || contract.iv <= 0) continue;
    const key = Math.round(contract.strike * 100);
    const values = ivByStrike.get(key) || {
      callSum: 0, callWeight: 0, callOi: 0,
      putSum: 0, putWeight: 0, putOi: 0,
    };
    const ivPct = contract.iv <= 5 ? contract.iv * 100 : contract.iv;
    const oi = Number.isFinite(contract.open_interest) ? Math.max(0, contract.open_interest) : 0;
    const weight = oi > 0 ? oi : 1;
    if (contract.right === 'C') {
      values.callSum += ivPct * weight;
      values.callWeight += weight;
      values.callOi += oi;
    } else {
      values.putSum += ivPct * weight;
      values.putWeight += weight;
      values.putOi += oi;
    }
    ivByStrike.set(key, values);
  }

  const available = rows.filter((row) => {
    const iv = ivByStrike.get(Math.round(row.strike * 100));
    return Boolean(iv && (iv.callWeight > 0 || iv.putWeight > 0));
  });
  const byDistance = nqSpot > 0
    ? [...available].sort((a, b) => Math.abs(a.nq_strike - nqSpot) - Math.abs(b.nq_strike - nqSpot))
    : [...available];
  const ordered = byDistance.slice(0, maxRows).sort((a, b) => b.nq_strike - a.nq_strike);
  if (!ordered.length) return [];

  let spotRowKey = '';
  if (nqSpot > 0) {
    const nearest = ordered.reduce((best, row) =>
      Math.abs(row.nq_strike - nqSpot) < Math.abs(best.nq_strike - nqSpot) ? row : best
    );
    spotRowKey = `${nearest.strike}-${nearest.nq_strike}`;
  }
  const atmRow = ordered.find((row) => `${row.strike}-${row.nq_strike}` === spotRowKey) || ordered[0];
  const atmQuotes = ivByStrike.get(Math.round(atmRow.strike * 100))!;
  const atmValues = [
    atmQuotes.callWeight > 0 ? atmQuotes.callSum / atmQuotes.callWeight : null,
    atmQuotes.putWeight > 0 ? atmQuotes.putSum / atmQuotes.putWeight : null,
  ].filter((value): value is number => value !== null);
  const ivBaselinePct = atmValues.length
    ? atmValues.reduce((sum, value) => sum + value, 0) / atmValues.length
    : 0;

  const items = ordered.map((row) => {
    const key = `${row.strike}-${row.nq_strike}`;
    const iv = ivByStrike.get(Math.round(row.strike * 100))!;
    const putIv = iv.putWeight > 0 ? iv.putSum / iv.putWeight : null;
    const callIv = iv.callWeight > 0 ? iv.callSum / iv.callWeight : null;
    return {
      key,
      strike: row.strike,
      nqStrike: row.nq_strike,
      putVal: putIv === null ? null : putIv - ivBaselinePct,
      callVal: callIv === null ? null : callIv - ivBaselinePct,
      netVal: (callIv ?? ivBaselinePct) - (putIv ?? ivBaselinePct),
      putIvPct: putIv,
      callIvPct: callIv,
      ivBaselinePct,
      callOi: iv.callOi || row.call_oi,
      putOi: iv.putOi || row.put_oi,
      accPct: 0,
      accReason: 'Option-chain implied volatility',
      isSpot: key === spotRowKey,
      isCw: false,
      isPw: false,
      isFlip: false,
    };
  });

  let callWallIndex = -1;
  let putWallIndex = -1;
  let maxCallIv = Number.NEGATIVE_INFINITY;
  let maxPutIv = Number.NEGATIVE_INFINITY;
  items.forEach((item, index) => {
    if (item.callIvPct !== null && item.callIvPct !== undefined && item.callIvPct > maxCallIv) {
      maxCallIv = item.callIvPct;
      callWallIndex = index;
    }
    if (item.putIvPct !== null && item.putIvPct !== undefined && item.putIvPct > maxPutIv) {
      maxPutIv = item.putIvPct;
      putWallIndex = index;
    }
  });
  if (callWallIndex >= 0) items[callWallIndex].isCw = true;
  if (putWallIndex >= 0) items[putWallIndex].isPw = true;
  return items;
}

function buildVolumeDeltaButterflyItems(
  feed: FeedProfileData,
  maxRows: number,
  nqSpot: number,
  chain: OptionRow[],
  orderflowCandles: OrderflowCandle[] = [],
): ButterflyRowItem[] {
  const rows = feed.rows || [];
  if (!rows.length) return [];

  const byDistance =
    nqSpot > 0
      ? [...rows].sort((a, b) => Math.abs(a.nq_strike - nqSpot) - Math.abs(b.nq_strike - nqSpot))
      : [...rows];
  const ordered = byDistance.slice(0, maxRows).sort((a, b) => b.nq_strike - a.nq_strike);

  const volByStrike = new Map<number, { callVol: number; putVol: number }>();
  let hasOrderflowVolume = false;
  if (orderflowCandles.length > 0) {
    const addAtPrice = (price: number, callVol: number, putVol: number) => {
      if (!Number.isFinite(price)) return;
      let nearest = ordered[0];
      let nearestDistance = Math.abs(nearest.nq_strike - price);
      for (const row of ordered) {
        const distance = Math.abs(row.nq_strike - price);
        if (distance < nearestDistance) {
          nearest = row;
          nearestDistance = distance;
        }
      }
      const key = Math.round(nearest.strike * 100);
      const current = volByStrike.get(key) || { callVol: 0, putVol: 0 };
      current.callVol += Math.max(0, callVol);
      current.putVol += Math.max(0, putVol);
      volByStrike.set(key, current);
      hasOrderflowVolume = hasOrderflowVolume || callVol > 0 || putVol > 0;
    };
    for (const candle of orderflowCandles) {
      if (Array.isArray(candle.levels) && candle.levels.length > 0) {
        for (const level of candle.levels) addAtPrice(level.price, level.askVol, level.bidVol);
      } else {
        const delta = Number(candle.delta) || 0;
        const total = Math.max(0, Number(candle.v) || 0);
        addAtPrice(candle.c, Math.max(0, (total + delta) / 2), Math.max(0, (total - delta) / 2));
      }
    }
  }
  let anyOptVol = false;
  if (!hasOrderflowVolume) {
    for (const c of chain) {
      const key = Math.round(c.strike * 100);
      const cur = volByStrike.get(key) || { callVol: 0, putVol: 0 };
      const v = Number.isFinite(c.volume) ? Math.max(0, c.volume) : 0;
      if (v > 0) anyOptVol = true;
      if (c.right === 'C') cur.callVol += v;
      else cur.putVol += v;
      volByStrike.set(key, cur);
    }
  }

  let spotRowKey = '';
  if (nqSpot > 0 && ordered.length) {
    let best = ordered[0];
    let bestDist = Math.abs(best.nq_strike - nqSpot);
    for (const r of ordered) {
      const d = Math.abs(r.nq_strike - nqSpot);
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    spotRowKey = `${best.strike}-${best.nq_strike}`;
  }

  return ordered.map((row) => {
    const key = `${row.strike}-${row.nq_strike}`;
    const vEntry = volByStrike.get(Math.round(row.strike * 100));
    const callMag = hasOrderflowVolume ? (vEntry?.callVol ?? 0) : anyOptVol ? (vEntry?.callVol ?? 0) : Math.max(0, row.call_oi || 0);
    const putMag = hasOrderflowVolume ? (vEntry?.putVol ?? 0) : anyOptVol ? (vEntry?.putVol ?? 0) : Math.max(0, row.put_oi || 0);
    return {
      key,
      strike: row.strike,
      nqStrike: row.nq_strike,
      putVal: -putMag,
      callVal: callMag,
      netVal: callMag - putMag,
      callOi: row.call_oi,
      putOi: row.put_oi,
      accPct: row.overall_confidence_pct ?? 90,
      accReason: hasOrderflowVolume ? 'Underlying trade profile (ask volume vs bid volume)' : anyOptVol ? 'Options volume skew (Call vs Put)' : 'Open Interest skew (Call vs Put)',
      isSpot: key === spotRowKey,
      isCw: false,
      isPw: false,
      isFlip: false,
    };
  });
}

export function GexProfileChart({
  rows,
  surface = [],
  nqSpot,
  callWallNq,
  putWallNq,
  gammaFlipNq,
  chain = [],
  underlyingSpot = 0,
  symbolLabel = 'NQ',
  title = 'Butterfly Clouds',
  delayedData,
  staticData,
  cloudPrefs,
  onCloudPrefsChange,
  maxClouds = 3,
  marketSymbol = 'NQ',
}: GexProfileChartProps) {
  const [dteHorizon, setDteHorizon] = useState<ProfileHorizon>('all');
  const [localPair, setLocalPair] = useState<ButterflyCloudPair | null>(() => readSavedButterflyPair(cloudPrefs));
  const activePair = useMemo<ButterflyCloudPair | null>(
    () => (cloudPrefs?.butterflyClouds ? readSavedButterflyPair(cloudPrefs) : localPair),
    [cloudPrefs, localPair],
  );
  const [cloudSettings, setCloudSettings] = useState<Record<string, ButterflyIndicatorSettings>>(() => readButterflyIndicatorSettings());
  const [vpCandlesByTimeframe, setVpCandlesByTimeframe] = useState<Record<string, OrderflowCandle[]>>({});
  const [localVpTfTuple, setLocalVpTfTuple] = useState(() => readLocalVpButterflyTfs());
  const liveVpTfTuple = useMemo(
    () => cloudPrefs?.vpButterflyTfs ? sanitizeVpButterflyTfTuple(cloudPrefs.vpButterflyTfs) : localVpTfTuple,
    [cloudPrefs, localVpTfTuple],
  );
  const sharedVpTimeframe = liveVpTfTuple.find((tf) => tf !== null) ?? DEFAULT_BUTTERFLY_SETTINGS.vpTimeframe;
  useEffect(() => {
    try { localStorage.setItem(BUTTERFLY_SETTINGS_KEY, JSON.stringify(cloudSettings)); } catch { /* storage can be unavailable */ }
  }, [cloudSettings]);
  const updateCloudSettings = (index: number, patch: Partial<ButterflyIndicatorSettings>) => {
    setCloudSettings((current) => ({
      ...current,
      [String(index)]: { ...DEFAULT_BUTTERFLY_SETTINGS, ...current[String(index)], ...patch },
    }));
    if (patch.vpTimeframe) {
      const next = [patch.vpTimeframe, patch.vpTimeframe, patch.vpTimeframe] as [VpButterflyTimeframe, VpButterflyTimeframe, VpButterflyTimeframe];
      writeLocalVpButterflyTfs(next);
      setLocalVpTfTuple(next);
      onCloudPrefsChange?.({ vpButterflyTfs: next });
    }
  };

  const cloudListPrefKey = maxClouds > 3 ? 'greeksButterflyClouds' : 'marketFeedButterflyClouds';
  const [localCloudList, setLocalCloudList] = useState<ButterflyCloudId[]>(() => {
    const saved = sanitizeButterflyCloudList(cloudPrefs?.[cloudListPrefKey], 10);
    if (saved) return saved;
    return maxClouds > 3
      ? readLocalGreeksButterflyClouds() ?? DEFAULT_GREEKS_BUTTERFLY_CLOUDS
      : readLocalMarketFeedButterflyClouds() ?? DEFAULT_MARKET_FEED_BUTTERFLY_CLOUDS;
  });
  const [localCloudListEdited, setLocalCloudListEdited] = useState(false);
  useEffect(() => {
    const saved = sanitizeButterflyCloudList(cloudPrefs?.[cloudListPrefKey], 10);
    if (saved) {
      setLocalCloudList(saved);
      setLocalCloudListEdited(false);
    }
  }, [cloudPrefs?.[cloudListPrefKey], cloudListPrefKey]);
  const activeCloudIds: ButterflyCloudId[] = maxClouds > 3
    ? (localCloudListEdited ? localCloudList : sanitizeButterflyCloudList(cloudPrefs?.[cloudListPrefKey], maxClouds) ?? localCloudList).slice(0, maxClouds)
    : getActiveCloudIds(activePair);
  const requestedVpTimeframes = activeCloudIds.some((slot) => slot === 'volume_delta') ? [sharedVpTimeframe] : [];
  const requestedVpTimeframesKey = requestedVpTimeframes.map(timeframeKey).join(',');

  useEffect(() => {
    const timeframes = requestedVpTimeframesKey
      ? requestedVpTimeframesKey.split(',').map((key) => {
          const [unit, value] = key.split(':');
          return normalizeSavedButterflyTimeframe({ unit, value: Number(value) });
        })
      : [];
    if (!timeframes.length) {
      setVpCandlesByTimeframe({});
      return;
    }
    const controller = new AbortController();
    const load = async () => {
      const entries = await Promise.all(timeframes.map(async (lookback) => {
        const key = timeframeKey(lookback);
        const request = candleRequestFor(lookback);
        try {
          const response = await fetch(
            `/api/orderflow/candles?symbol=${encodeURIComponent(marketSymbol)}&timeframe=${request.timeframe}&limit=${request.limit}`,
            { signal: controller.signal },
          );
          if (!response.ok) return [key, []] as const;
          const payload = await response.json() as { candles?: OrderflowCandle[] };
          return [key, Array.isArray(payload.candles) ? payload.candles : []] as const;
        } catch {
          return [key, []] as const;
        }
      }));
      if (!controller.signal.aborted) setVpCandlesByTimeframe(Object.fromEntries(entries));
    };
    void load();
    return () => controller.abort();
  }, [marketSymbol, requestedVpTimeframesKey]);

  const handlePairChange = (next: ButterflyCloudPair) => {
    setLocalPair(next);
    writeLocalButterflyPair(next);
    onCloudPrefsChange?.({ butterflyClouds: next });
  };

  const handleCloudListChange = (next: ButterflyCloudId[]) => {
    const limited = next.filter(isButterflyCloudId).slice(0, Math.min(10, maxClouds));
    setLocalCloudList(limited);
    setLocalCloudListEdited(true);
    if (maxClouds > 3) {
      writeLocalGreeksButterflyClouds(limited);
      onCloudPrefsChange?.({ greeksButterflyClouds: limited });
    } else {
      writeLocalMarketFeedButterflyClouds(limited);
      onCloudPrefsChange?.({ marketFeedButterflyClouds: limited });
    }
  };

  const fallbackFeed = useMemo<FeedProfileData>(
    () => ({ rows, surface, callWallNq, putWallNq, gammaFlipNq }),
    [rows, surface, callWallNq, putWallNq, gammaFlipNq],
  );

  const resolvedDelayed = useMemo(
    () => applyHorizon(delayedData || fallbackFeed, dteHorizon, nqSpot),
    [delayedData, fallbackFeed, dteHorizon, nqSpot],
  );
  const resolvedStatic = useMemo(
    // A missing daily snapshot stays empty; never reuse the currently displayed 15m/replay rows.
    () => applyHorizon(staticData ?? EMPTY_STATIC_FEED, dteHorizon, nqSpot),
    [staticData, dteHorizon, nqSpot],
  );

  const buildSlotItems = (slotId: ButterflyCloudId, rowCount: number, settings: ButterflyIndicatorSettings): ButterflyRowItem[] => {
    const meta = getButterflyCloudMeta(slotId);
    const feed = meta.feed === 'daily' ? resolvedStatic : resolvedDelayed;
    if (slotId === 'volume_delta' || meta.metric === 'vp_delta') {
      const timeframe = sharedVpTimeframe;
      return buildVolumeDeltaButterflyItems(feed, rowCount, nqSpot, chain, vpCandlesByTimeframe[timeframeKey(timeframe)] || []);
    }
    if (slotId === 'iv_walls') {
      return buildIvWallButterflyItems(feed, rowCount, nqSpot, chain);
    }
    return buildButterflyItems(feed, meta.metric as ButterflyExposureMetric, rowCount, nqSpot, chain, underlyingSpot);
  };

  const activePanels = activeCloudIds.map((slot, index) => {
    const settings = { ...DEFAULT_BUTTERFLY_SETTINGS, ...cloudSettings[String(index)] };
    return {
      slot,
      meta: getButterflyCloudMeta(slot),
      settings,
      items: buildSlotItems(slot, settings.rowCount, settings),
      index,
    };
  });
  const hasSurface = (delayedData?.surface?.length || staticData?.surface?.length || surface.length) > 0;

  return (
    <div className="dc-panel overflow-hidden">
      {/* Top Toolbar: always displays all 3 user-selected butterfly clouds */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--dc-border)] bg-slate-50/70 dark:bg-surface-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 uppercase tracking-wider">
            {title} — {symbolLabel}
          </h3>
          {maxClouds > 3 ? null : (
            <ButterflyCloudSelectorInline compact value={activePair} onChange={handlePairChange} />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
          {hasSurface && (
            <div className="flex items-center gap-0.5 rounded-md bg-slate-200/70 p-0.5 dark:bg-slate-800">
              {([
                { id: 'all', label: 'All' },
                { id: '2', label: '≤2D' },
                { id: '7', label: '≤7D' },
                { id: '30', label: '≤30D' },
                { id: '90', label: '≤90D' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDteHorizon(opt.id)}
                  className={`rounded px-1.5 py-0.5 font-mono transition-colors ${dteHorizon === opt.id ? 'control-lit font-semibold' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Greek butterfly clouds: controls remain visible so cloud slots can always be edited. */}
      {maxClouds > 3 && (
        <div className="border-b border-[var(--dc-border)] bg-surface-2 px-3 py-3">
          <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">Greek butterfly clouds</span><span className="text-[9px] text-slate-500">Add with Empty · remove with ×</span></div>
          <ButterflyCloudListManagerInline value={activeCloudIds} onChange={handleCloudListChange} max={maxClouds} />
        </div>
      )}

      <div className="p-2 bg-surface-1">
        {maxClouds <= 3 && !activePair ? (
          <div className="py-6">
            <ButterflyCloudInlineSetup onConfirm={handlePairChange} />
          </div>
        ) : activePanels.length === 0 ? (
          <div className="py-10 text-center text-xs font-mono text-slate-400">
            No butterfly cloud selected. Use Add butterfly above to choose cloud types.
          </div>
        ) : (
          <div
            className={maxClouds > 3
              ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-2'
              : `grid grid-cols-1 gap-1.5 ${
                  activePanels.length >= 3
                    ? 'lg:grid-cols-3'
                    : activePanels.length === 2
                      ? 'lg:grid-cols-2'
                      : ''
                }`}
          >
            {activePanels.map(({ slot, meta, items, settings, index }, idx) => {
              const isVp = slot === 'volume_delta' || meta.metric === 'vp_delta';
              return (
                <ExposureButterflyPanel
                  key={`${slot}-${idx}`}
                  cloudId={slot}
                  symbolLabel={symbolLabel}
                  putLabel={isVp ? 'Sell volume' : slot === 'iv_walls' ? 'Put IV' : meta.metric === 'gex' ? 'Put Γ' : meta.metric === 'dex' ? 'Put Δ' : meta.metric === 'vex' ? 'Put Vanna' : 'Put Charm'}
                  callLabel={isVp ? 'Buy volume' : slot === 'iv_walls' ? 'Call IV' : meta.metric === 'gex' ? 'Call Γ' : meta.metric === 'dex' ? 'Call Δ' : meta.metric === 'vex' ? 'Call Vanna' : 'Call Charm'}
                  netLabel={isVp ? 'Net Δ' : slot === 'iv_walls' ? 'IV Skew' : meta.metric === 'gex' ? 'Net Γ' : meta.metric === 'dex' ? 'Net Δ' : meta.metric === 'vex' ? 'Net Vanna' : 'Net Charm'}
                  items={items}
                  settings={slot === 'volume_delta' ? { ...settings, vpTimeframe: sharedVpTimeframe } : settings}
                  vpHasCandleData={slot === 'volume_delta' && (vpCandlesByTimeframe[timeframeKey(sharedVpTimeframe)] || []).length > 0}
                  onSettingsChange={(patch) => updateCloudSettings(index, patch)}
                  onRemove={
                    maxClouds > 3
                      ? () => handleCloudListChange(activeCloudIds.filter((_, cloudIndex) => cloudIndex !== index))
                      : undefined
                  }
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
