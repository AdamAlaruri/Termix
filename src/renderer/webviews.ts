export interface Webview extends HTMLElement {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  openDevTools(): void;
  executeJavaScript(code: string): Promise<unknown>;
}

export const webviews = new Map<string, Webview>();
