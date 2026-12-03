import { Router } from "express";
import { env } from "../env.js";
import { enqueueMetaInboxEvents } from "../services/inbox-automation.js";
import { parseMetaInboxWebhook, verifyMetaWebhookSignature } from "../services/meta-webhooks.js";

const router = Router();

router.get("/", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (!env.META_WEBHOOK_VERIFY_TOKEN) {
    res.status(503).send("Webhook verification is not configured.");
    return;
  }
  if (mode !== "subscribe" || token !== env.META_WEBHOOK_VERIFY_TOKEN || typeof challenge !== "string") {
    res.sendStatus(403);
    return;
  }
  res.type("text/plain").send(challenge);
});

router.post("/", async (req, res) => {
  if (!env.FACEBOOK_APP_SECRET && !env.INSTAGRAM_APP_SECRET) {
    res.status(503).json({ error: "Meta webhook signature verification is not configured." });
    return;
  }
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "Meta webhook requires a JSON request body." });
    return;
  }
  const signature = req.header("x-hub-signature-256");
  if (!verifyMetaWebhookSignature(req.body, signature)) {
    res.status(401).json({ error: "Meta webhook signature is invalid." });
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Meta webhook body is not valid JSON." });
    return;
  }

  try {
    const events = parseMetaInboxWebhook(payload);
    await enqueueMetaInboxEvents(events);
    res.sendStatus(200);
  } catch (error) {
    console.error("Could not enqueue verified Meta webhook events.", error);
    res.status(503).json({ error: "Meta webhook events could not be queued. Meta may retry this notification." });
  }
});

export { router as metaWebhookRouter };
