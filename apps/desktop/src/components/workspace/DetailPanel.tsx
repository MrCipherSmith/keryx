import { type ReactNode } from "react";

interface Props {
  title: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
}

export function DetailPanel({ title, actions, tabs, children }: Props) {
  return <div className="workspace-panel">
    <header className="workspace-panel-header">
      <h2 tabIndex={-1} data-workspace-heading>{title}</h2>
      {actions}
      {tabs}
    </header>
    <div className="workspace-panel-body">{children}</div>
  </div>;
}
