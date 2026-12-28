import { bridge } from './bridge';

export async function svc<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  const r = await bridge.invoke<{ result?: T; error?: string }>('svc', method, ...args);
  if (r.error) throw new Error(r.error);
  return r.result as T;
}
