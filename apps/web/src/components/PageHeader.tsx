import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Small line above the title (breadcrumb-like). */
  eyebrow?: ReactNode;
}

export function PageHeader({ title, description, actions, eyebrow }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-line bg-panel px-4 py-3">
      <div className="min-w-0 flex-1">
        {eyebrow ? <div className="mb-0.5 text-xs text-muted">{eyebrow}</div> : null}
        <h1 className="text-base font-semibold text-fg">{title}</h1>
        {description ? <p className="mt-0.5 max-w-4xl text-xs text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
