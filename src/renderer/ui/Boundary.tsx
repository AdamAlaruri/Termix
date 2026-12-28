import { Component, ReactNode } from 'react';
import { svc } from '../svc';

/** Contains a rendering error to one part of the window instead of blanking all of it. */
export class Boundary extends Component<{ name: string; children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { svc('log', `render:${this.props.name}`, String(error.stack ?? error)).catch(() => {}); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="boundary" role="alert">
        <b>This panel hit an error</b>
        <span>{this.state.error.message}</span>
        <button type="button" className="btn" onClick={() => this.setState({ error: undefined })}>Reload panel</button>
      </div>
    );
  }
}
