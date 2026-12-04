import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { env } from "../env.js";
import { requireAuth, requireWritableWorkspace, requireWorkspace } from "../middleware/auth.js";
import { decryptSocialToken } from "../services/social-token-crypto.js";
import { getInstagramAccessToken } from "../services/instagram.js";
import { metaWebhookSetup, subscribeMetaAccount } from "../services/meta-webhooks.js";

const router = Router();

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  aiRepliesEnabled: z.boolean().optional(),
  autoOptimizeEnabled: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

const keywordListSchema = z.array(z.string().trim().min(1).max(50)).max(10).default([]);

const ruleSchema = z.object({
  name: z.string().trim().min(2).max(120),
  keywords: keywordListSchema,
  messageKeywords: keywordListSchema,
  responseText: z.string().trim().min(1).max(1000),
  linkUrl: z.string().trim().max(2048).url().refine((value) => new URL(value).protocol === "https:", "Link must use HTTPS.").optional(),
  commentReplyText: z.string().trim().max(500).optional(),
  mediaId: z.string().trim().max(191).optional(),
}).superRefine((value, context) => {
  if (!value.keywords.length && !value.messageKeywords.length) {
    context.addIssue({ code: "custom", path: ["keywords"], message: "Add at least one comment or DM keyword." });
  }
  if (value.responseText.length + (value.linkUrl?.length ?? 0) + 17 > 2000) {
    context.addIssue({ code: "custom", path: ["responseText"], message: "The complete automated message must be 2000 characters or fewer." });
  }
});

function accountIdParam(value: unknown) {
  return z.string().trim().min(1).max(191).parse(value);
}

async function connectedAccount(workspaceId: string, accountId: string) {
  return prisma.socialAccount.findFirst({
    where: {
      id: accountId,
      workspaceId,
      status: "CONNECTED",
      provider: { in: ["instagram", "facebook"] },
    },
    select: {
      id: true,
      provider: true,
      providerAccountId: true,
      displayName: true,
      encryptedTokens: true,
      tokenExpiresAt: true,
    },
  });
}

router.use(requireAuth, requireWorkspace);

router.get("/status", (_req, res) => {
  res.json({
    instagram: metaWebhookSetup("instagram"),
    facebook: metaWebhookSetup("facebook"),
    aiConfigured: Boolean(
      (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) ||
      env.GROQ_API_KEY ||
      env.OPENAI_API_KEY,
    ),
  });
});

router.get("/:accountId", async (req, res, next) => {
  try {
    const accountId = accountIdParam(req.params.accountId);
    const account = await connectedAccount(req.workspace!.id, accountId);
    if (!account) {
      res.status(404).json({ error: "Connected messaging account not found in this workspace." });
      return;
    }

    const config = await prisma.inboxAutomationConfig.upsert({
      where: { accountId },
      create: { workspaceId: req.workspace!.id, accountId },
      update: {},
    });
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [rules, events, counts] = await Promise.all([
      prisma.inboxAutomationRule.findMany({
        where: { workspaceId: req.workspace!.id, accountId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          name: true,
          keywords: true,
          messageKeywords: true,
          responseText: true,
          linkUrl: true,
          commentReplyText: true,
          mediaId: true,
          enabled: true,
          createdAt: true,
        },
      }),
      prisma.inboxAutomationEvent.findMany({
        where: { workspaceId: req.workspace!.id, accountId, createdAt: { gte: since } },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { id: true, eventType: true, status: true, outcome: true, error: true, createdAt: true },
      }),
      prisma.inboxAutomationEvent.groupBy({
        by: ["eventType", "outcome"],
        where: { workspaceId: req.workspace!.id, accountId, createdAt: { gte: since } },
        _count: { _all: true },
      }),
    ]);

    const totals = {
      keywordDms: counts.filter((row) => row.outcome === "KEYWORD_DM_SENT" || row.outcome === "COMMENT_AND_DM_SENT").reduce((sum, row) => sum + row._count._all, 0),
      commentReplies: counts.filter((row) => row.outcome === "COMMENT_AND_DM_SENT").reduce((sum, row) => sum + row._count._all, 0),
      aiReplies: counts.filter((row) => row.outcome === "AI_REPLIED").reduce((sum, row) => sum + row._count._all, 0),
      handoffs: counts.filter((row) => row.outcome === "HUMAN_HANDOFF").reduce((sum, row) => sum + row._count._all, 0),
      noKeywordMatch: counts.filter((row) => row.outcome === "NO_MATCH").reduce((sum, row) => sum + row._count._all, 0),
      deliveryFailures: counts.filter((row) => row.outcome === "DELIVERY_FAILED" || row.outcome === "PROCESSING_FAILED")
        .reduce((sum, row) => sum + row._count._all, 0),
    };
    const suggestions = [
      ...(totals.handoffs > 0
        ? [`${totals.handoffs} conversations were handed to a person. Add missing business details to the Brand Profile.`]
        : []),
      ...(totals.noKeywordMatch > 0
        ? [`${totals.noKeywordMatch} comments did not match a keyword rule. Review the trigger phrases if those comments should receive a link.`]
        : []),
      ...(totals.deliveryFailures > 0
        ? [`${totals.deliveryFailures} replies could not be delivered. Check the Meta app permissions and connected account.`]
        : []),
    ];

    res.json({
      account: {
        id: account.id,
        provider: account.provider,
        providerAccountId: account.providerAccountId,
        displayName: account.displayName,
      },
      config: {
        enabled: config.enabled,
        aiRepliesEnabled: config.aiRepliesEnabled,
        autoOptimizeEnabled: config.autoOptimizeEnabled,
        subscriptionStatus: config.subscriptionStatus,
        subscriptionError: config.subscriptionError,
        lastWebhookAt: config.lastWebhookAt,
      },
      webhook: metaWebhookSetup(account.provider as "instagram" | "facebook"),
      aiConfigured: Boolean(
        (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) ||
        env.GROQ_API_KEY ||
        env.OPENAI_API_KEY,
      ),
      rules,
      analytics: { periodDays: 30, ...totals },
      suggestions,
      recentEvents: events,
      conversationRetentionDays: 30,
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/:accountId/settings", requireWritableWorkspace, async (req, res, next) => {
  try {
    const accountId = accountIdParam(req.params.accountId);
    const patch = settingsSchema.parse(req.body);
    const account = await connectedAccount(req.workspace!.id, accountId);
    if (!account) {
      res.status(404).json({ error: "Connected messaging account not found in this workspace." });
      return;
    }
    const current = await prisma.inboxAutomationConfig.upsert({
      where: { accountId },
      create: { workspaceId: req.workspace!.id, accountId },
      update: {},
    });
    const nextConfig = {
      ...current,
      ...patch,
      ...(patch.aiRepliesEnabled === false ? { autoOptimizeEnabled: false } : {}),
    };
    if (patch.aiRepliesEnabled === true && !(
      (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) ||
      env.GROQ_API_KEY ||
      env.OPENAI_API_KEY
    )) {
      res.status(409).json({ error: "AI replies require a configured Cloudflare, Groq, or OpenAI text provider." });
      return;
    }
    if (patch.enabled === true) {
      if (!metaWebhookSetup(account.provider as "instagram" | "facebook").ready) {
        res.status(409).json({ error: "Automation is unavailable until a public HTTPS Meta webhook, verify token, and app secret are configured." });
        return;
      }
      if (current.subscriptionStatus !== "SUBSCRIBED") {
        res.status(409).json({ error: "Subscribe this account to Meta webhooks before enabling automation." });
        return;
      }
    }
    if (nextConfig.autoOptimizeEnabled && !nextConfig.aiRepliesEnabled) {
      res.status(400).json({ error: "Enable AI replies before turning on automatic response optimization." });
      return;
    }
    const configPatch = patch.aiRepliesEnabled === false
      ? { ...patch, autoOptimizeEnabled: false }
      : patch;
    const saved = await prisma.inboxAutomationConfig.update({
      where: { accountId },
      data: configPatch,
    });
    res.json({
      config: {
        enabled: saved.enabled,
        aiRepliesEnabled: saved.aiRepliesEnabled,
        autoOptimizeEnabled: saved.autoOptimizeEnabled,
        subscriptionStatus: saved.subscriptionStatus,
        subscriptionError: saved.subscriptionError,
        lastWebhookAt: saved.lastWebhookAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.post("/:accountId/subscribe", requireWritableWorkspace, async (req, res, next) => {
  try {
    const accountId = accountIdParam(req.params.accountId);
    const account = await connectedAccount(req.workspace!.id, accountId);
    if (!account) {
      res.status(404).json({ error: "Connected messaging account not found in this workspace." });
      return;
    }
    await prisma.inboxAutomationConfig.upsert({
      where: { accountId },
      create: { workspaceId: req.workspace!.id, accountId },
      update: {},
    });
    const provider = account.provider as "instagram" | "facebook";
    try {
      const token = provider === "instagram"
        ? (await getInstagramAccessToken(account)).accessToken
        : decryptSocialToken(account.encryptedTokens);
      await subscribeMetaAccount(provider, account.providerAccountId, token);
      await prisma.inboxAutomationConfig.update({
        where: { accountId },
        data: { subscriptionStatus: "SUBSCRIBED", subscriptionError: null },
      });
      res.json({ subscriptionStatus: "SUBSCRIBED" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Meta webhook subscription failed.";
      await prisma.inboxAutomationConfig.update({
        where: { accountId },
        data: { subscriptionStatus: "FAILED", subscriptionError: message.slice(0, 1000) },
      });
      res.status(502).json({ error: message });
    }
  } catch (error) {
    next(error);
  }
});

router.post("/:accountId/rules", requireWritableWorkspace, async (req, res, next) => {
  try {
    const accountId = accountIdParam(req.params.accountId);
    const input = ruleSchema.parse(req.body);
    const account = await connectedAccount(req.workspace!.id, accountId);
    if (!account) {
      res.status(404).json({ error: "Connected messaging account not found in this workspace." });
      return;
    }
    const keywords = [...new Set(input.keywords.map((keyword) => keyword.toLocaleLowerCase()))];
    const messageKeywords = [...new Set(input.messageKeywords.map((keyword) => keyword.toLocaleLowerCase()))];
    const rule = await prisma.inboxAutomationRule.create({
      data: {
        workspaceId: req.workspace!.id,
        accountId,
        name: input.name,
        keywords,
        messageKeywords,
        responseText: input.responseText,
        linkUrl: input.linkUrl?.trim() || null,
        commentReplyText: keywords.length ? input.commentReplyText?.trim() || "Thanks! Check your DMs for the link." : null,
        mediaId: keywords.length ? input.mediaId?.trim() || null : null,
      },
      select: {
        id: true,
        name: true,
        keywords: true,
        messageKeywords: true,
        responseText: true,
        linkUrl: true,
        commentReplyText: true,
        mediaId: true,
        enabled: true,
        createdAt: true,
      },
    });
    res.status(201).json({ rule });
  } catch (error) {
    next(error);
  }
});

router.patch("/rules/:ruleId", requireWritableWorkspace, async (req, res, next) => {
  try {
    const ruleId = accountIdParam(req.params.ruleId);
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    const result = await prisma.inboxAutomationRule.updateMany({
      where: { id: ruleId, workspaceId: req.workspace!.id },
      data: { enabled },
    });
    if (!result.count) {
      res.status(404).json({ error: "Automation rule not found in this workspace." });
      return;
    }
    res.json({ enabled });
  } catch (error) {
    next(error);
  }
});

router.delete("/rules/:ruleId", requireWritableWorkspace, async (req, res, next) => {
  try {
    const ruleId = accountIdParam(req.params.ruleId);
    const result = await prisma.inboxAutomationRule.deleteMany({
      where: { id: ruleId, workspaceId: req.workspace!.id },
    });
    if (!result.count) {
      res.status(404).json({ error: "Automation rule not found in this workspace." });
      return;
    }
    res.json({ deleted: true });
  } catch (error) {
    next(error);
  }
});

export { router as inboxAutomationRouter };
