import { SocialAccountsClient } from "@/components/social-accounts-client";

export const instant = false;

export default function FacebookPagesPage() {
  return <SocialAccountsClient detailPlatform="Facebook Pages" />;
}
