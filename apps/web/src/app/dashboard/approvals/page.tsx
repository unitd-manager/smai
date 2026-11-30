import { redirect } from "next/navigation";

export const instant = false;

export default function ApprovalsPage() {
  redirect("/dashboard/posts?view=approvals");
}
