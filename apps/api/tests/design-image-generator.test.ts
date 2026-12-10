import assert from "node:assert/strict";
import test from "node:test";
import { renderDesignPageSvg } from "@united-technologies/shared/design-document";
import { buildImageDesignPrompt, createAiDesignDocument, generateCloudflareArtworkImage, generateCloudflareImageDesign, imageAspectRatio, isPhotorealisticArtworkRequested, sanitizeGroqArtworkSvg, selectArtworkProvider, selectArtworkProviders, type DesignCopy } from "../src/services/design-image-generator.js";

const copy: DesignCopy = {
  headline: "Ideas that take off",
  supportingLine: "Creative campaigns for growing brands.",
  callToAction: "LET’S BUILD SOMETHING",
  sections: Array.from({ length: 6 }, (_, index) => ({ title: `Section ${index + 1}`, body: "A clear, thoughtful way to help your customers move forward." })),
};

test("image-art prompts preserve user direction and include explicit platform icon requests", () => {
  const prompt = buildImageDesignPrompt({
    prompt: "A sculpted rocket with a glowing Instagram icon and violet sparks.",
    format: "flyer",
    photoFirst: true,
    brandName: "North Studio",
    brandContext: ["creative services"],
    colors: ["#243B72", "#20A4F3"],
  });
  assert.match(prompt, /sculpted rocket with a glowing Instagram icon/);
  assert.match(prompt, /Include recognizable logos, social platform marks, or specific symbols only when the user explicitly asks/);
  assert.match(prompt, /creative services/);
  assert.match(prompt, /photorealistic commercial photography, not an illustration/);
});

test("prompt-led artwork generation sends the brief directly to the image model without a layout preset", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const expectedImage = Buffer.from("image-fixture");
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ success: true, result: { image: expectedImage.toString("base64") } }), { status: 200 });
  };
  try {
    const image = await generateCloudflareArtworkImage({
      accountId: "test-account",
      apiToken: "test-token",
      model: "@cf/test/image",
      prompt: "A ceramic bowl of steaming ramen with crisp seaweed and soft window light.",
      format: "post",
      brandName: "North Studio",
      colors: ["#243B72", "#20A4F3"],
    });
    assert.deepEqual(image, expectedImage);
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.url ?? "", /\/ai\/run\/@cf\/test\/image$/);
    assert.match(String(calls[0]?.body.prompt), /ceramic bowl of steaming ramen/);
    assert.equal(calls[0]?.body.steps, 4);
    assert.equal("width" in (calls[0]?.body ?? {}), false);
    assert.equal("height" in (calls[0]?.body ?? {}), false);
    assert.doesNotMatch(String(calls[0]?.body.prompt), /Visual composition:/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cloudflare image requests avoid unsupported dimensions and use the supported step parameter", async () => {
  const originalFetch = globalThis.fetch;
  let body: Record<string, unknown> | undefined;
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ success: true, result: { image: Buffer.from("image-fixture").toString("base64") } }), { status: 200 });
  };
  try {
    await generateCloudflareArtworkImage({
      accountId: "test-account",
      apiToken: "test-token",
      model: "@cf/test/image",
      prompt: "A calm team at work",
      format: "linkedin-banner",
      brandName: "North Studio",
      colors: ["#243B35"],
    });
    assert.equal(body?.steps, 4);
    assert.equal("width" in (body ?? {}), false);
    assert.equal("height" in (body ?? {}), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AI flyer artwork is saved as an editable image-backed design document", () => {
  const document = createAiDesignDocument({
    id: "ai-flyer-1", title: copy.headline, format: "flyer", brandName: "North Studio",
    colors: ["#243B72", "#20A4F3", "#F7F6F0"], fonts: ["Display Face", "Body Face"],
    imageData: Buffer.from("compressed-art-fixture"), copy, prompt: "A 3D rocket for a launch campaign", model: "test-image-model",
  });
  assert.equal(document.pages.length, 1);
  assert.equal(document.pages[0]?.width, 2550);
  assert.equal(document.pages[0]?.layers.find((layer) => layer.id === "ai-artwork")?.type, "image");
  assert.equal(document.pages[0]?.layers.find((layer) => layer.id === "headline")?.type, "text");
  assert.match(renderDesignPageSvg(document), /^data:image\/svg\+xml/);
});

test("AI brochure generation creates two landscape print sides", () => {
  const document = createAiDesignDocument({
    id: "ai-brochure-1", title: copy.headline, format: "brochure", brandName: "North Studio",
    colors: ["#243B72", "#20A4F3", "#F7F6F0"], fonts: [],
    imageData: Buffer.from("compressed-art-fixture"), copy, prompt: "A brochure for a creative agency", model: "test-image-model",
  });
  assert.equal(document.pages.length, 2);
  assert.equal(document.pages[0]?.width, 3300);
  assert.equal(document.pages[0]?.height, 2550);
  assert.equal(document.pages[1]?.layers.filter((layer) => layer.id.startsWith("inside-heading-")).length, 6);
});

test("image generation chooses a matching composition ratio for each output format", () => {
  assert.equal(imageAspectRatio("flyer"), "3:4");
  assert.equal(imageAspectRatio("story"), "9:16");
  assert.equal(imageAspectRatio("brochure"), "4:3");
  assert.equal(imageAspectRatio("pinterest-pin"), "2:3");
  assert.equal(imageAspectRatio("linkedin-banner"), "4:1");
  assert.equal(imageAspectRatio("facebook-cover"), "21:8");
  assert.equal(imageAspectRatio("business-card"), "7:4");
});

test("artwork provider selection follows photo mode and reports the provider actually used", () => {
  assert.equal(selectArtworkProvider({ photorealistic: true, groqConfigured: true, cloudflareConfigured: true }), "cloudflare");
  assert.equal(selectArtworkProvider({ photorealistic: true, groqConfigured: true, cloudflareConfigured: false }), null);
  assert.equal(selectArtworkProvider({ photorealistic: false, groqConfigured: true, cloudflareConfigured: true }), "groq");
  assert.equal(selectArtworkProvider({ photorealistic: false, groqConfigured: false, cloudflareConfigured: true }), "cloudflare");
  assert.equal(selectArtworkProvider({ photorealistic: false, groqConfigured: false, cloudflareConfigured: false }), null);
});

test("artwork provider order falls back from Groq to Cloudflare without using vectors for photorealistic requests", () => {
  assert.deepEqual(selectArtworkProviders({ photorealistic: false, groqConfigured: true, cloudflareConfigured: true }), ["groq", "cloudflare"]);
  assert.deepEqual(selectArtworkProviders({ photorealistic: true, groqConfigured: true, cloudflareConfigured: true }), ["cloudflare"]);
  assert.deepEqual(selectArtworkProviders({ photorealistic: false, groqConfigured: false, cloudflareConfigured: true }), ["cloudflare"]);
  assert.deepEqual(selectArtworkProviders({ photorealistic: false, groqConfigured: false, cloudflareConfigured: false }), []);
});

test("photorealistic artwork uses explicit visual direction, not generic scene language", () => {
  assert.equal(isPhotorealisticArtworkRequested("Create a realistic poster"), true);
  assert.equal(isPhotorealisticArtworkRequested("Promote tonight's tasting menu", "Restaurant"), true);
  assert.equal(isPhotorealisticArtworkRequested("Show the new electric model", "Automotive"), true);
  assert.equal(isPhotorealisticArtworkRequested("Share a useful brand principle", "Marketing agency"), false);
  assert.equal(isPhotorealisticArtworkRequested("Use a real-world scene and credible demonstration"), false);
  assert.equal(isPhotorealisticArtworkRequested("Use an abstract composition"), false);
});

test("image-backed documents preserve brand colors, logo, and selected layout", () => {
  const document = createAiDesignDocument({
    id: "brand-post",
    title: "A fresh table",
    format: "post",
    layout: "split",
    templateId: "brand-template",
    brandName: "Juniper House",
    colors: ["#3E563C", "#C39A56", "#F5F1E8"],
    fonts: ["Cormorant Garamond", "Inter"],
    imageData: Buffer.from("compressed-art-fixture"),
    copy,
    prompt: "A seasonal restaurant campaign",
    model: "test-image-model",
    logoSrc: "data:image/png;base64,logo",
  });

  test("wide social banners keep their platform ratio and reserve a readable copy panel", () => {
    const document = createAiDesignDocument({
      id: "linkedin-banner",
      title: "Meet the studio",
      format: "linkedin-banner",
      brandName: "North Studio",
      colors: ["#243B35", "#C39A56", "#F5F1E8"],
      fonts: [],
      imageData: Buffer.from("compressed-art-fixture"),
      copy,
      prompt: "A creative studio campaign",
      model: "test-image-model",
    });
    const page = document.pages[0]!;
    const hero = page.layers.find((layer) => layer.id === "ai-artwork");
    const copyPanel = page.layers.find((layer) => layer.id === "banner-rule");
    assert.equal(page.width / page.height, 4);
    assert.equal(hero?.type, "image");
    assert.equal(hero?.width, page.width * 0.44);
    assert.equal(hero?.height, page.height);
    assert.equal(hero?.x, page.width * 0.56);
    assert.ok(hero && hero.width / hero.height > 1.7);
    assert.equal(copyPanel?.type, "shape");
  });
  assert.deepEqual(document.palette, ["#3E563C", "#C39A56", "#F5F1E8"]);
  assert.equal(document.templateId, "brand-template");
  assert.equal(document.metadata?.layout, "split");
  assert.equal(document.pages[0]?.layers.find((layer) => layer.id.startsWith("brand-logo-"))?.type, "image");
  assert.equal(document.pages[0]?.layers.find((layer) => layer.id === "ai-artwork")?.type, "image");
});

test("Cloudflare reference artwork uses image-to-image and returns validated editable copy", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: Record<string, unknown>; authorization: string | null }> = [];
  const expectedCopy = {
    headline: "A thoughtful campaign",
    supportingLine: "A clear message made for your audience.",
    callToAction: "DISCOVER MORE",
    sections: copy.sections,
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url, body, authorization: new Headers(init?.headers).get("authorization") });
    if (url.includes("/ai/run/")) {
      return new Response(JSON.stringify({ success: true, result: { image: Buffer.from("image-fixture").toString("base64") } }), { status: 200 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(expectedCopy) } }] }), { status: 200 });
  };

  try {
    const generated = await generateCloudflareImageDesign({
      accountId: "a".repeat(32),
      apiToken: "cf-test-token",
      model: "@cf/black-forest-labs/flux-1-schnell",
      referenceImageModel: "@cf/runwayml/stable-diffusion-v1-5-img2img",
      textModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      prompt: "A warm restaurant launch poster",
      format: "flyer",
      brandName: "Juniper House",
      colors: ["#253746"],
      referenceImage: { mimeType: "image/png", data: Buffer.from("reference-fixture").toString("base64") },
    });
    assert.deepEqual(generated.image, Buffer.from("image-fixture"));
    assert.equal(generated.model, "@cf/runwayml/stable-diffusion-v1-5-img2img");
    assert.equal(generated.copy.headline, expectedCopy.headline);
    assert.equal(calls[0]?.url.includes("/ai/run/@cf/runwayml/stable-diffusion-v1-5-img2img"), true);
    assert.equal(calls[0]?.authorization, "Bearer cf-test-token");
    assert.equal(calls[0]?.body.image_b64, Buffer.from("reference-fixture").toString("base64"));
    assert.equal(calls[0]?.body.width, 1152);
    assert.equal(calls[0]?.body.height, 1536);
    assert.equal(calls[0]?.body.num_steps, 20);
    assert.equal(calls[1]?.url.endsWith("/ai/v1/chat/completions"), true);
    assert.equal(calls[1]?.authorization, "Bearer cf-test-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cloudflare artwork copy is normalized when model text exceeds schema limits", async () => {
  const originalFetch = globalThis.fetch;
  const oversizedCopy = {
    ...copy,
    headline: "H".repeat(71),
    supportingLine: "S".repeat(111),
    callToAction: "C".repeat(33),
    sections: copy.sections.map((section, index) => index === 0
      ? { title: "T".repeat(71), body: "B".repeat(221) }
      : section),
  };
  globalThis.fetch = async (input) => String(input).includes("/ai/run/")
    ? new Response(JSON.stringify({ success: true, result: { image: Buffer.from("image-fixture").toString("base64") } }), { status: 200 })
    : new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(oversizedCopy) } }] }), { status: 200 });

  try {
    const generated = await generateCloudflareImageDesign({
      accountId: "a".repeat(32),
      apiToken: "cf-test-token",
      model: "@cf/black-forest-labs/flux-1-schnell",
      textModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      prompt: "A warm restaurant launch poster",
      format: "flyer",
      brandName: "Juniper House",
      colors: ["#253746"],
    });
    assert.equal(generated.copy.headline.length, 70);
    assert.equal(generated.copy.supportingLine.length, 110);
    assert.equal(generated.copy.callToAction.length, 32);
    assert.equal(generated.copy.sections.length, 6);
    assert.equal(generated.copy.sections[0]?.title.length, 70);
    assert.equal(generated.copy.sections[0]?.body.length, 220);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Groq SVG artwork is restricted to local vector markup and gets the selected canvas size", () => {
  const svg = sanitizeGroqArtworkSvg('<svg><defs><linearGradient id="sky"><stop offset="0" stop-color="#3024b8"/></linearGradient></defs><rect width="1152" height="1536" fill="url(#sky)"/><path d="M 100 900 L 500 200 L 900 900 Z" fill="#fff"/></svg>', "flyer").toString();
  assert.match(svg, /width="1152" height="1536" viewBox="0 0 1152 1536"/);
  assert.match(svg, /linearGradient/);
  assert.throws(() => sanitizeGroqArtworkSvg('<svg><script>alert(1)</script></svg>', "flyer"), /unsupported SVG/);
  assert.throws(() => sanitizeGroqArtworkSvg('<svg><image href="https:\/\/example.com\/image.png"/></svg>', "flyer"), /unsupported SVG/);
});
