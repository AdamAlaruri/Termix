// Resources: the machine as a whole, then what Termix's terminals are using of it.
import { memo, useEffect, useState } from 'react';
import type { SystemStats } from '../../shared/types';
import * as agentsApi from '../agents';
import * as metrics from '../metrics';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { bytes, Btn, confirm, report, View } from './common';

// Kept outside the component so the charts still have their past after switching away and back.
const history: SystemStats[] = [];
type AppProc = { type: string; pid: number; cpu: number; mem: number };

/** Polls while the view is open and visible, one request at a time. */
function useStats() {
  const [, setCount] = useState(0);
  const [app, setApp] = useState<AppProc[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let open = true;
    const load = async () => {
      if (!document.hidden) {
        const [sys, own] = await Promise.all([svc<SystemStats | null>('systemStats').catch(() => null), svc<AppProc[]>('appStats').catch(() => [])]);
        if (!open) return;
        if (sys) { history.push(sys); if (history.length > 100) history.shift(); }
        setFailed(!sys);
        setApp(own);
        setCount((n) => n + 1);
      }
      timer = setTimeout(load, 2500);
    };
    load();
    return () => { open = false; clearTimeout(timer); svc('systemStatsStop').catch(() => {}); };
  }, []);
  return { now: history.at(-1), app, failed };
}

export const Spark = memo(function Spark({ values, max }: { values: number[]; max?: number }) {
  const top = max ?? Math.max(1, ...values);
  const points = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * 200},${38 - Math.min(1, v / top) * 36}`).join(' ');
  return (
    <svg className="spark" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true">
      {values.length > 1 && <polygon points={`0,40 ${points} 200,40`} />}
      <polyline points={points} />
    </svg>
  );
}, (a, b) => a.max === b.max && a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]));

/** `plain` is for shares of a total, where a full bar is not a warning. */
function Meter({ ratio, plain }: { ratio: number; plain?: boolean }) {
  const level = plain ? '' : ratio > 0.9 ? 'high' : ratio > 0.75 ? 'warm' : '';
  return <div className={`meter ${level}`}><i style={{ transform: `scaleX(${Math.max(0, Math.min(1, ratio))})` }} /></div>;
}

function Metric({ icon, label, value, detail, ratio, values, max }: { icon: string; label: string; value: string; detail: string; ratio?: number; values?: number[]; max?: number }) {
  return (
    <section className="card metric">
      <header><span className="card-icon"><Icon name={icon} size={15} /></span><b>{label}</b></header>
      <div className="big">{value}</div>
      <span className="metric-detail ellipsis" title={detail}>{detail}</span>
      {ratio !== undefined && <Meter ratio={ratio} />}
      {values && <Spark values={values} max={max} />}
    </section>
  );
}

const percent = (v?: number | null) => (v == null ? '—' : `${v.toFixed(0)}%`);
const rate = (v?: number | null) => (v == null ? '—' : v < 1e6 ? `${(v / 1e3).toFixed(0)} KB/s` : `${(v / 1e6).toFixed(1)} MB/s`);

export function Resources() {
  useStore();
  const { now, app, failed } = useStats();
  const waiting = failed ? 'Windows did not report this' : 'Measuring…';
  const series = (pick: (s: SystemStats) => number | null | undefined) => history.map((s) => pick(s) ?? 0);
  const procs = Object.entries(state.meta).flatMap(([id, m]) => m.procs.map((p) => ({ ...p, id }))).sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
  const owned = procs.map((p) => p.pid);
  const latest = metrics.samples.at(-1);
  const terminals = state.workspaces.flatMap((w) => Object.values(w.surfaces)).filter((s) => s.kind === 'terminal').length;
  const projects = Object.entries(latest?.projects ?? {}).sort((a, b) => b[1].mem - a[1].mem);
  const biggest = Math.max(1, ...projects.map(([, v]) => v.mem));
  const drive = now?.drives.find((d) => d.name === 'C:') ?? now?.drives[0];
  const stats: [string, string, string][] = [
    ['terminal', 'Terminals', String(terminals)],
    ['bot', 'Agents', String(agentsApi.agents.size)],
    ['cpu', 'Processes', String(procs.length)],
    ['pulse', 'Terminal CPU', `${(latest?.total.cpu ?? 0).toFixed(1)}%`],
    ['group-by-ref-type', 'Terminal memory', bytes(latest?.total.mem ?? 0)],
  ];
  return (
    <View title="Resources">
      <div className="metrics">
        <Metric icon="cpu" label="CPU" value={percent(now?.cpu)} detail={now ? 'All cores' : waiting} ratio={(now?.cpu ?? 0) / 100} values={series((s) => s.cpu)} max={100} />
        <Metric icon="server" label="Memory" value={now ? percent((now.memUsed / now.memTotal) * 100) : '—'} detail={now ? `${bytes(now.memUsed)} of ${bytes(now.memTotal)}` : waiting} ratio={now ? now.memUsed / now.memTotal : 0} values={series((s) => s.memUsed)} max={now?.memTotal} />
        <Metric icon="gpu" label="GPU" value={percent(now?.gpu)} detail={now?.gpu == null ? (now ? 'No GPU counters' : waiting) : 'Busiest engine'} ratio={(now?.gpu ?? 0) / 100} values={series((s) => s.gpu)} max={100} />
        <Metric icon="layers" label="Video memory" value={now?.vramUsed == null ? '—' : bytes(now.vramUsed)} detail={now?.vramTotal ? `of ${bytes(now.vramTotal)} dedicated` : now ? 'Dedicated memory in use' : waiting} ratio={now?.vramTotal && now.vramUsed != null ? now.vramUsed / now.vramTotal : undefined} values={series((s) => s.vramUsed)} max={now?.vramTotal ?? undefined} />
        <Metric icon="disk" label="Disk" value={drive ? percent((1 - drive.free / drive.total) * 100) : '—'} detail={drive ? `${drive.name} ${bytes(drive.free)} free · R ${rate(now?.diskRead)} · W ${rate(now?.diskWrite)}` : waiting} ratio={drive ? 1 - drive.free / drive.total : 0} values={series((s) => (s.diskRead ?? 0) + (s.diskWrite ?? 0))} />
        <Metric icon="organization" label="Network" value={rate(now?.netDown)} detail={now ? `down · ${rate(now.netUp)} up` : waiting} values={series((s) => (s.netDown ?? 0) + (s.netUp ?? 0))} />
      </div>
      <div className="stat-strip">
        {stats.map(([icon, label, value]) => <div key={label}><Icon name={icon} size={14} /><span>{label}</span><b>{value}</b></div>)}
        <div title="Window, renderer and helper processes. The session host is not included."><Icon name="sidebar" size={14} /><span>Termix itself</span><b>{bytes(app.reduce((n, p) => n + p.mem, 0))} · {app.reduce((n, p) => n + p.cpu, 0).toFixed(1)}%</b></div>
      </div>
      <h2>By project</h2>
      {projects.map(([p, v]) => (
        <div className="list-row usage" key={p}>
          <span className="ellipsis" title={p}>{store.shortPath(p)}</span><Meter ratio={v.mem / biggest} plain />
          <span className="num">{v.cpu.toFixed(1)}%</span><span className="num">{bytes(v.mem)}</span><Spark values={metrics.samples.slice(-100).map((s) => s.projects[p]?.mem ?? 0)} />
        </div>
      ))}
      {!projects.length && <div className="empty">No terminal processes measured yet.</div>}
      <h2>Processes</h2>
      <table className="table">
        <thead><tr><th>PID</th><th>Parent</th><th>Name</th><th>Command</th><th>Terminal</th><th>CPU</th><th>Memory</th><th /></tr></thead>
        <tbody>
          {procs.map((p) => (
            <tr key={p.pid}>
              <td>{p.pid}</td><td>{p.ppid}</td><td>{p.name}</td><td className="clip" title={p.cmd}>{p.cmd}</td>
              <td onClick={() => store.selectSurface(p.id)}>{store.ownerOf(p.id) ? store.surfaceTitle(store.ownerOf(p.id)!.surfaces[p.id]) : ''}</td>
              <td>{p.cpu.toFixed(1)}%</td><td>{bytes(p.mem)}</td>
              <td><Btn danger onClick={() => confirm('End process?', `${p.name} (PID ${p.pid}) and its child processes will be ended. Unsaved work in it is lost.`, () => svc('killProcess', p.pid, owned).catch(report))}>End</Btn></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Measured from Windows performance counters every few seconds. Terminal CPU is a share of all cores. Terminal memory is working set, which counts shared pages in each process.</p>
    </View>
  );
}
