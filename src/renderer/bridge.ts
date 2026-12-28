export interface Bridge {
  send(channel: string, ...args: unknown[]): void;
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  on(channel: string, fn: (...args: any[]) => void): void;
}

export const bridge = (window as unknown as { bridge: Bridge }).bridge;
