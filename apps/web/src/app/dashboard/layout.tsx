import { Suspense, type ReactNode } from "react";
import { Logo } from "@/components/logo";
import { WorkspaceShell } from "@/components/workspace-shell";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<section className="dashboard-content"><p className="loading-label">Opening your workspace…</p></section>}>
      <WorkspaceShell logo={<Logo markOnly />}>{children}</WorkspaceShell>
    </Suspense>
  );
}
