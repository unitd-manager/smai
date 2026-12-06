import { Suspense } from "react";
import type { Metadata } from "next";
import { DataDeletionStatusClient } from "@/components/data-deletion-status-client";
import { MarketingPage } from "@/components/public-site";

export const metadata: Metadata = {
  title: "Data Deletion Status",
  description: "Check the status of a Meta data deletion request.",
  robots: { index: false, follow: false },
};

export default function DataDeletionStatusPage() {
  return (
    <MarketingPage
      eyebrow="Privacy"
      title="Data deletion status"
      description="View the processing status of a data deletion request."
    >
      <Suspense fallback={<p role="status" aria-live="polite">Checking the deletion request status…</p>}>
        <DataDeletionStatusClient />
      </Suspense>
    </MarketingPage>
  );
}
