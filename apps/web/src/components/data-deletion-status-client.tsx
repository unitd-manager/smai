"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiRequest } from "@/lib/api";

type StatusResult = { status: string };

const missingCodeMessage = "A valid confirmation code is required to view a deletion request status.";
const checkingMessage = "Checking the deletion request status…";

export function DataDeletionStatusClient() {
  const searchParams = useSearchParams();
  const confirmationCode = searchParams.get("confirmation_code");
  const [result, setResult] = useState<{ code: string; message: string } | null>(null);

  useEffect(() => {
    if (!confirmationCode) {
      return;
    }

    let active = true;
    void apiRequest<StatusResult>(`/api/meta/data-deletion/status/${encodeURIComponent(confirmationCode)}`)
      .then(({ status }) => {
        if (active) {
          setResult({
            code: confirmationCode,
            message: status === "completed"
              ? "The data deletion request has been completed."
              : "The data deletion request is being processed.",
          });
        }
      })
      .catch(() => {
        if (active) {
          setResult({
            code: confirmationCode,
            message: "The confirmation code is invalid or expired. Contact the privacy address on the Data Deletion page for help.",
          });
        }
      });

    return () => { active = false; };
  }, [confirmationCode]);

  const message = confirmationCode
    ? result?.code === confirmationCode ? result.message : checkingMessage
    : missingCodeMessage;

  return <p role="status" aria-live="polite">{message}</p>;
}
