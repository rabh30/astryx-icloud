import { Component, type ReactNode } from "react";

/** Keeps one broken screen from taking down the whole window. */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" role="alert">
        <h3>This screen ran into a problem</h3>
        <p>Your downloads keep running. Go to another page, or reload this one.</p>
        <p className="faint small" style={{ userSelect: "text" }}>{this.state.error.message}</p>
        <button className="btn" onClick={() => this.setState({ error: null })}>Reload this screen</button>
      </div>
    );
  }
}
