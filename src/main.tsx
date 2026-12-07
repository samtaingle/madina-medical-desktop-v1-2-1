import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './index.css';

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Madina Medical renderer error]', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <main className="runtime-message">
        <section>
          <span>SCREEN RECOVERY</span>
          <h1>This page could not be displayed</h1>
          <p>The application is still open and your saved database has not been deleted.</p>
          <pre>{this.state.error.message}</pre>
          <button onClick={() => window.location.reload()}>Reload application</button>
        </section>
      </main>
    );
  }
}

function DesktopRuntimeRequired(): ReactNode {
  return (
    <main className="runtime-message">
      <section>
        <span>DESKTOP RUNTIME REQUIRED</span>
        <h1>Open Madina Medical from the desktop application</h1>
        <p>This browser preview has no access to the encrypted local owner session, SQLite database, backups or printer.</p>
        <ol>
          <li>For normal use, open <strong>Madina Medical</strong> from Windows Start or the desktop shortcut.</li>
          <li>For development, run <code>npm run dev</code> from the folder containing <code>package.json</code>.</li>
        </ol>
      </section>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      {window.madina ? <App /> : <DesktopRuntimeRequired />}
    </AppErrorBoundary>
  </React.StrictMode>,
);
