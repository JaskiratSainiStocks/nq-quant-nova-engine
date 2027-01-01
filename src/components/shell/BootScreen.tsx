export type BootTaskState = "loading" | "ready" | "empty" | "error";

export interface BootTask {
  id: string;
  label: string;
  state: BootTaskState;
  activity: string;
  detail?: string;
}

interface BootScreenProps {
  tasks?: BootTask[];
  onRetry?: () => void;
}

const stateText: Record<BootTaskState, string> = {
  loading: "Fetching…",
  ready: "Ready",
  empty: "No data",
  error: "Error",
};

export function BootScreen({ tasks = [], onRetry }: BootScreenProps) {
  const completed = tasks.filter((task) => task.state !== "loading").length;
  const progress = tasks.length ? Math.round((completed / tasks.length) * 100) : 12;
  const activeTask = tasks.find((task) => task.state === "loading");
  const hasError = tasks.some((task) => task.state === "error");
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center gap-5 overflow-hidden px-6 text-center" role="status" aria-live="polite">
      <div className="backdrop" aria-hidden="true" />
      <img src="/logo-wordmark.png" alt="DataCharts" className="relative h-16 w-auto max-w-[min(85vw,520px)] object-contain" />
      <div className="relative h-px w-56 overflow-hidden bg-surface-4" aria-label={`Loading progress ${progress}%`}>
        <div className="h-full bg-spectrum transition-[width] duration-500" style={{ width: `${progress}%` }} />
      </div>
      <p className="relative text-sm text-slate-300">{activeTask?.activity ?? (hasError ? "Some data sources need attention" : tasks.length ? "Startup data checks complete" : "Opening the market terminal")}</p>
      {tasks.length > 0 && (
        <div className="relative mt-2 w-full max-w-md rounded-xl border border-line/70 bg-surface-1/85 p-4 text-left shadow-xl backdrop-blur-sm">
          <div className="mb-3 flex items-center justify-between gap-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">
            <span>Startup data</span><span>{progress}%</span>
          </div>
          <ul className="space-y-2.5">
            {tasks.map((task) => (
              <li key={task.id} className="flex items-center justify-between gap-3 text-xs">
                <span className="flex min-w-0 items-center gap-2 text-slate-200">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${task.state === "loading" ? "animate-pulse bg-violet-300" : task.state === "ready" ? "bg-emerald-300" : task.state === "error" ? "bg-rose-300" : "bg-amber-300"}`} />
                  <span className="truncate">{task.label}</span>
                </span>
                <span className={`shrink-0 font-mono text-[10px] ${task.state === "ready" ? "text-emerald-300" : task.state === "error" ? "text-rose-300" : task.state === "empty" ? "text-amber-300" : "text-violet-300"}`}>
                  {stateText[task.state]}
                </span>
              </li>
            ))}
          </ul>
          {tasks.find((task) => task.state === "error")?.detail && <p className="mt-3 text-[10px] text-rose-300">{tasks.find((task) => task.state === "error")?.detail}</p>}
          {hasError && onRetry && <button type="button" onClick={onRetry} className="mt-4 w-full rounded border border-violet-400/40 px-3 py-2 text-xs font-semibold text-violet-200 transition hover:bg-violet-400/10">Retry market data</button>}
        </div>
      )}
    </div>
  );
}
