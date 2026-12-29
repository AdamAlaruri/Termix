// Claude documents the open project by itself. The map is rescanned on a timer; when the code has
// changed meaningfully (the Rust side decides, at most every ten minutes) Claude reads it again.
import { record } from './data';
import * as store from './store';
import { svc } from './svc';

export interface DocStatus { busy: boolean; aiDue?: boolean; aiAt?: number; aiError?: string }

/** When each project was last documented, to report only new passes. */
const seen = new Map<string, number>();

let running = false;

async function check() {
  if (document.hidden || running) return;
  const project = store.activeProject();
  if (!project?.autoDocs || !project.dir) return;
  running = true;
  try {
    const status = await svc<DocStatus>('mapGet', project.id, false);
    const before = seen.get(project.id);
    seen.set(project.id, status.aiAt ?? 0);
    if (before !== undefined && status.aiAt && status.aiAt > before) record({ type: 'project.documented', title: `Claude updated the documentation of ${project.name}`, project: project.dir });
    if (status.aiDue && !status.busy) await svc('mapAi', project.id);
  } catch {
    // The reason is stored with the map and shown where the documentation is.
  }
  running = false;
}

export function watchDocs() {
  setTimeout(check, 5_000);
  setInterval(check, 30_000);
}
