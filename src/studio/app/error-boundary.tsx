import { Component, type ReactNode } from "react";

export class StudioErrorBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode; onError?(): void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback) return this.props.fallback;
    return (
      <main className="project-page">
        <h1>Studio could not display this project</h1>
        <button type="button" onClick={() => location.reload()}>
          Reload Studio
        </button>
      </main>
    );
  }
}
