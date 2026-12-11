import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { ZodError } from "zod";
import { env } from "./env.js";
import { authRouter } from "./routes/auth.js";
import { profileRouter } from "./routes/profile.js";
import { sitesRouter } from "./routes/sites.js";
import { contentRouter } from "./routes/content.js";
import { templatesRouter } from "./routes/templates.js";
import { designsRouter } from "./routes/designs.js";
import { postsRouter } from "./routes/posts.js";
import { socialAccountsRouter } from "./routes/social-accounts.js";
import { videosRouter } from "./routes/videos.js";
import { mediaRouter } from "./routes/media.js";
import { galleryRouter } from "./routes/gallery.js";
import { systemRouter } from "./routes/system.js";
import { marketingBrainRouter } from "./routes/marketing-brain.js";
import { contentPlansRouter } from "./routes/content-plans.js";
import { campaignsRouter } from "./routes/campaigns.js";
import { contentStrategyRouter } from "./routes/content-strategy.js";
import { competitorsRouter } from "./routes/competitors.js";
import { contentSetsRouter } from "./routes/content-sets.js";
import { teamRouter } from "./routes/team.js";
import { themeSettingsRouter } from "./routes/theme-settings.js";
import { notificationsRouter } from "./routes/notifications.js";
import { notificationSettingsRouter } from "./routes/notification-settings.js";
import { approvalEmailRouter } from "./routes/approval-email.js";
import { agencyRouter } from "./routes/agency.js";
import { listeningRouter } from "./routes/listening.js";
import { inboxRouter } from "./routes/inbox.js";
import { inboxAutomationRouter } from "./routes/inbox-automation.js";
import { metaRouter } from "./routes/meta.js";
import { metaWebhookRouter } from "./routes/meta-webhook.js";
import { adminCustomersRouter } from "./routes/admin-customers.js";
import { requireAuth, requireWorkspace } from "./middleware/auth.js";
import { centralPrisma, prisma } from "./db.js";
import { Prisma } from "@prisma/client";
import { isClientDisconnectError } from "./http-errors.js";
import { runWithTenantContext, TenantDatabaseUnavailable } from "./services/tenant-db.js";
import { isCreatorWorkspaceExempt } from "./services/workspace-access.js";

export const app = express();

app.disable("x-powered-by");
// The web app proxies API requests from the same machine. Trust loopback only so
// rate limits can use the forwarded client address without trusting public proxies.
app.set("trust proxy", "loopback");
app.use(helmet());
app.use(cors({ origin: [env.WEB_ORIGIN, env.WEB_ORIGIN_LOCAL].filter(Boolean) as string[], credentials: true }));
app.use("/api/meta/webhook", express.raw({ type: "application/json", limit: "2mb" }), metaWebhookRouter);
app.use(express.json({ limit: "5mb" }));
app.use(cookieParser());

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: "Too many authentication requests. Wait for the rate-limit cooldown before trying again.",
      code: "AUTH_RATE_LIMIT",
    });
  },
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});
app.get("/health/ready", async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ status: "ok" });
});
app.use("/api/auth", authLimiter, authRouter);
app.use("/api/brand-profile", profileRouter);
app.use("/api/sites", sitesRouter);
app.use("/api/content", contentRouter);
app.use("/api/templates", templatesRouter);
app.use("/api/designs", designsRouter);
app.use("/api/posts", postsRouter);
app.use("/api/social-accounts", socialAccountsRouter);
app.use("/api/meta", express.urlencoded({ extended: false, limit: "8kb" }), metaRouter);
app.use("/api/admin", adminCustomersRouter);
app.use("/api/listening", listeningRouter);
app.use("/api/inbox/automation", inboxAutomationRouter);
app.use("/api/inbox", inboxRouter);
app.use("/api/videos", videosRouter);
app.use("/api/media", mediaRouter);
app.use("/api/gallery", galleryRouter);
app.use("/api/system", systemRouter);
app.use("/api/marketing-brain", marketingBrainRouter);
app.use("/api/content-plans", contentPlansRouter);
app.use("/api/campaigns", campaignsRouter);
app.use("/api/content-strategy", contentStrategyRouter);
app.use("/api/competitors", competitorsRouter);
app.use("/api/content-sets", contentSetsRouter);
app.use("/api/team", teamRouter);
app.use("/api/theme-settings", themeSettingsRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/notification-settings", notificationSettingsRouter);
app.use("/api/approval-email", approvalEmailRouter);
app.use("/api/agency", agencyRouter);

app.get("/api/workspaces", requireAuth, async (req, res, next) => {
  try {
    const [user, memberships] = await Promise.all([
      centralPrisma.user.findUnique({
        where: { id: req.auth!.userId },
        select: { name: true, email: true },
      }),
      centralPrisma.membership.findMany({
        where: { userId: req.auth!.userId, workspace: { status: "ACTIVE" } },
        orderBy: { createdAt: "asc" },
        select: {
          role: true,
          workspace: {
            select: {
              id: true,
              name: true,
              trialEndsAt: true,
              billingWorkspaceId: true,
              subscription: { select: { status: true, plan: true } },
              billingWorkspace: {
                select: {
                  trialEndsAt: true,
                  subscription: { select: { status: true, plan: true } },
                },
              },
              reseller: { select: { ownerUserId: true } },
              tenantDatabase: { select: { status: true } },
            },
          },
        },
      }),
    ]);
    const superAdminEmail = env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
    const isSuperAdmin = Boolean(
      user?.email && superAdminEmail && user.email.trim().toLowerCase() === superAdminEmail,
    );
    const workspaces = [];
    for (const { role, workspace } of memberships) {
      const brands = workspace.tenantDatabase?.status === "READY"
        ? await runWithTenantContext(workspace.id, () => prisma.brand.findMany({
            where: { workspaceId: workspace.id },
            select: { id: true, name: true, profile: { select: { accountType: true } } },
            orderBy: { createdAt: "asc" },
          }))
        : [];
      const subscription = workspace.billingWorkspace?.subscription ?? workspace.subscription;
      const trialEndsAt = workspace.billingWorkspace?.trialEndsAt ?? workspace.trialEndsAt;
      const reseller = workspace.reseller;
      const trialExempt = isCreatorWorkspaceExempt({
        userEmail: user?.email ?? "",
        superAdminEmail: env.SUPER_ADMIN_EMAIL,
        role,
        billingWorkspaceId: workspace.billingWorkspaceId,
        workspaceId: workspace.id,
        creatorWorkspaceId: env.CREATOR_WORKSPACE_ID,
      });
      workspaces.push({
        id: workspace.id,
        name: workspace.name,
        billingWorkspaceId: workspace.billingWorkspaceId,
        trialEndsAt,
        brands: brands.map(({ id, name }) => ({ id, name })),
        role,
        subscriptionStatus: subscription?.status ?? null,
        subscriptionPlan: subscription?.plan ?? null,
        trialExempt,
        tenantStatus: workspace.tenantDatabase?.status ?? "MISSING",
        agencyOwner: reseller?.ownerUserId === req.auth!.userId ||
          brands.some((brand) => brand.profile?.accountType === "AGENCY"),
        trialDaysRemaining:
          subscription?.status === "trialing" && !trialExempt
            ? Math.max(0, Math.ceil((trialEndsAt.getTime() - Date.now()) / 86400000))
            : 0,
      });
    }
    res.json({
      workspaces,
      user: user ? { name: user.name, email: user.email } : null,
      isSuperAdmin,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/dashboard", requireAuth, requireWorkspace, async (req, res, next) => {
  try {
    const workspaceId = req.workspace!.id;
    const brandId = req.header("x-brand-id");
    const now = new Date();
    const trialing = req.workspace!.subscriptionStatus === "trialing" && !req.workspace!.trialExempt;
    const [brandCount, profile] = await Promise.all([
      prisma.brand.count({ where: { workspaceId } }),
      prisma.brand.findFirst({
        where: { workspaceId, ...(brandId ? { id: brandId } : {}) },
        select: { id: true, name: true, profile: true, kit: true },
      }),
    ]);
    res.json({
      workspace: req.workspace,
      brandCount,
      brand: profile,
      trialExpired: trialing && req.workspace!.trialEndsAt <= now,
      trialDaysRemaining: trialing
        ? Math.max(0, Math.ceil((req.workspace!.trialEndsAt.getTime() - now.getTime()) / 86400000))
        : 0,
      subscriptionStatus: req.workspace!.subscriptionStatus,
    });
  } catch (error) {
    next(error);
  }
});

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.destroyed || isClientDisconnectError(error)) return;
  if (res.headersSent) {
    _next(error);
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({
      error: "Please check the submitted information.",
      issues: error.issues.map(({ path, message }) => ({ path: path.join("."), message })),
    });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    res.status(409).json({ error: "That value is already in use." });
    return;
  }
  if (error instanceof TenantDatabaseUnavailable) {
    res.status(503).json({ error: error.message, code: error.code });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && ["P1001", "P1002"].includes(error.code)) {
    res.status(503).json({ error: "The workspace database is unavailable. Check its configured host and retry." });
    return;
  }
  if (error instanceof Error && "type" in error && error.type === "entity.too.large") {
    res.status(413).json({ error: "The uploaded file exceeds the 100 MB per-file limit." });
    return;
  }
  const errorId = randomUUID();
  console.error("Unhandled API error", { errorId, error });
  res.status(500).json({ error: "An unexpected error occurred.", errorId });
};

app.use(errorHandler);
