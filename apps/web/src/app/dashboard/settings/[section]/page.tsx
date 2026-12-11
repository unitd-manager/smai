import { SettingsPageClient } from "@/components/settings-page-client";
import { notFound } from "next/navigation";

export const instant = false;

const sections = ["sites", "publishing", "appearance", "account"];

export function generateStaticParams() {
  return sections.map((section) => ({ section }));
}

export default async function SettingsSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!sections.includes(section)) notFound();
  return <SettingsPageClient section={section} />;
}
