import { Component, type ReactNode } from 'react';

/** Keep navigation available if a tool or its lazy-loaded bundle cannot open. */
export default class ToolBoundary extends Component<{ path: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidUpdate(previous: Readonly<{ path: string; children: ReactNode }>) {
    if (previous.path !== this.props.path && this.state.failed) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) return <div className="cloud-page cloud-unavailable" role="alert">
      <h1>页面暂时无法打开</h1>
      <p>可以从左侧打开其他页面，或重新加载后再试。</p>
      <button className="btn btn-black" onClick={() => window.location.reload()}>重新加载页面</button>
    </div>;
    return this.props.children;
  }
}
