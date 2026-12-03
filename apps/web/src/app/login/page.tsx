import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { Logo } from "@/components/logo";
import { brand } from "@/config/brand";

export const metadata: Metadata = {
  title: `Sign in | ${brand.productName}`,
  description: `Sign in to your ${brand.productName} workspace.`,
};

export default function LoginPage() {
  return (
    <main className="auth-page auth-page-login">
      <Link href="/" className="auth-brand"><Logo /></Link>
      <section className="auth-panel">
        <p className="eyebrow">Account access</p>
        <h1>Your content workspace</h1>
        <p className="auth-intro">Sign in to continue.</p>
        <AuthForm mode="login" />
      </section>
    </main>
  );
}
