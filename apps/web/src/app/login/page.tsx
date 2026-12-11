import type { Metadata } from "next";
import { AuthForm } from "@/components/auth-form";
import { brand } from "@/config/brand";

export const metadata: Metadata = {
  title: `Sign in | ${brand.productName}`,
  description: `Sign in to your ${brand.productName} workspace.`,
};

export default function LoginPage() {
  return (
    <main className="auth-page auth-page-login">
      <section className="auth-panel">
        <p className="eyebrow">Account access</p>
        <h1>Your content workspace</h1>
        <p className="auth-intro">Sign in to continue.</p>
        <AuthForm mode="login" />
      </section>
    </main>
  );
}
