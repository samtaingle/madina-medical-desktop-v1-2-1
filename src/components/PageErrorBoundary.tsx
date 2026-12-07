import { Component, type ErrorInfo, type ReactNode } from 'react';
import { CircleAlert, LayoutDashboard, RotateCcw } from 'lucide-react';

type Props = {
  children: ReactNode;
  pageName: string;
  onGoHome: () => void;
};

type State = { error: Error | null };

export class PageErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[Madina Medical ${this.props.pageName} page error]`, error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <section className="panel page-recovery" role="alert">
        <div className="empty-icon"><CircleAlert size={28} /></div>
        <span className="eyebrow">Screen recovery</span>
        <h2>{this.props.pageName} could not be displayed</h2>
        <p>Your saved database was not deleted. You can retry this page or return to Overview while the rest of the application stays open.</p>
        <details>
          <summary>Technical detail</summary>
          <pre>{this.state.error.message}</pre>
        </details>
        <div className="page-recovery-actions">
          <button className="secondary-button" onClick={this.props.onGoHome}>
            <LayoutDashboard size={16} /> Go to Overview
          </button>
          <button className="primary-button" onClick={() => this.setState({ error: null })}>
            <RotateCcw size={16} /> Retry page
          </button>
        </div>
      </section>
    );
  }
}
