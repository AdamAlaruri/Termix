// A pannable, zoomable surface shared by the Codebase map and the workflow builder.
import { useState, type ReactNode, type RefObject } from 'react';
import { Icon } from '../ui/icons';

export interface Camera { x: number; y: number; zoom: number }
const cameras = new Map<string, Camera>();

export function useCamera(key: string) {
  const [, set] = useState(0);
  const camera = cameras.get(key) ?? { x: 32, y: 32, zoom: 1 };
  return [camera, (next: Camera) => { cameras.set(key, next); set((n) => n + 1); }] as const;
}

/** Centres content of a given size. */
export function fitTo(el: HTMLElement | null, width: number, height: number): Camera | undefined {
  const r = el?.getBoundingClientRect();
  if (!r || r.width < 50) return undefined;
  const zoom = Math.max(0.3, Math.min(1, (r.width - 64) / width, (r.height - 64) / height));
  return { zoom, x: Math.max(32, (r.width - width * zoom) / 2), y: Math.max(32, (r.height - height * zoom) / 2) };
}

export function Surface({ camera, setCamera, hostRef, focusing, onBlank, onKey, children }: {
  camera: Camera; setCamera: (c: Camera) => void; hostRef: RefObject<HTMLDivElement | null>;
  focusing?: boolean; onBlank: () => void; onKey?: (key: string) => void; children: ReactNode;
}) {
  const zoomAt = (to: number, x: number, y: number) => {
    const zoom = Math.min(2, Math.max(0.3, to));
    setCamera({ zoom, x: x - (x - camera.x) * (zoom / camera.zoom), y: y - (y - camera.y) * (zoom / camera.zoom) });
  };
  const zoomBy = (factor: number) => { const r = hostRef.current!.getBoundingClientRect(); zoomAt(camera.zoom * factor, r.width / 2, r.height / 2); };
  const pan = (e: React.PointerEvent) => {
    if (e.button === 2 || (e.target as Element).closest('.wf-node, .wf-pick, .canvas-zoom')) return;
    onBlank();
    const target = hostRef.current!, from = { x: e.clientX - camera.x, y: e.clientY - camera.y };
    target.focus();
    target.setPointerCapture(e.pointerId);
    target.classList.add('dragging');
    const move = (m: PointerEvent) => setCamera({ ...camera, x: m.clientX - from.x, y: m.clientY - from.y });
    const up = () => { target.classList.remove('dragging'); target.removeEventListener('pointermove', move); target.removeEventListener('lostpointercapture', up); };
    target.addEventListener('pointermove', move);
    target.addEventListener('lostpointercapture', up);
  };
  const wheel = (e: React.WheelEvent) => {
    const r = hostRef.current!.getBoundingClientRect();
    // Shift or a sideways swipe pans; the wheel alone zooms about the pointer.
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return setCamera({ ...camera, x: camera.x - (e.deltaX || e.deltaY) });
    zoomAt(camera.zoom * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  };
  return (
    <div className="wf" ref={hostRef} tabIndex={0} onPointerDown={pan} onWheel={wheel}
      onKeyDown={(e) => { if (!(e.target as Element).closest('input, textarea')) onKey?.(e.key); }}
      style={{ backgroundSize: `${22 * camera.zoom}px ${22 * camera.zoom}px`, backgroundPosition: `${camera.x}px ${camera.y}px` }}>
      <div className={`wf-world ${focusing ? 'focusing' : ''}`} style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` }}>{children}</div>
      <div className="canvas-zoom">
        <button type="button" title="Zoom out" onClick={() => zoomBy(1 / 1.2)}><Icon name="minus" size={14} /></button>
        <button type="button" className="level" title="Reset to 100%" onClick={() => zoomBy(1 / camera.zoom)}>{Math.round(camera.zoom * 100)}%</button>
        <button type="button" title="Zoom in" onClick={() => zoomBy(1.2)}><Icon name="plus" size={14} /></button>
      </div>
    </div>
  );
}
