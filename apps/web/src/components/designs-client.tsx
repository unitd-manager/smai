"use client";

import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Clock3, Globe2, Heart } from "lucide-react";
import type { DesignDocument, DesignLayer } from "@united-technologies/shared/design-document";
import { apiRequest } from "@/lib/api";
import { CompactSelect } from "@/components/compact-select";
import { DesignDocumentPreview, DesignImagePreview } from "@/components/design-document-preview";
import { getDateTimeInputValue, getTimezoneLabel, getTimezones, localDateTimeToIso } from "@/lib/timezone";

type Design = {
  id: string;
  brandId: string;
  templateId: string | null;
  title: string;
  designJson: {
    format?: string;
    generatedContentId?: string;
    variant?: number;
    platforms?: string[];
    demo?: boolean;
    document?: DesignDocument;
  };
  previewUrl: string | null;
  status: string;
  createdAt: string;
  brand: { name: string; timezone: string };
};

type GeneratedContent = {
  id: string;
  request: string | null;
  contentJson: {
    title?: string;
    caption?: string;
    hashtags?: string[];
    platforms?: string[];
    platformCaptions?: Array<{ platform: string; caption: string }>;
  };
};
type DesignSet = { id: string; title: string; designs: Design[] };
type QualityReport = { passed: boolean; issues: Array<{ severity: "error" | "warning" | "tip"; message: string }> };
type ScheduledPostResponse = { post: { id: string; status: string }; demoMode: boolean };
type PublishNowResponse = {
  post: {
    status: string;
    targets: Array<{ platform: string; status: string; platformPostId: string | null }>;
  };
  demoMode: boolean;
};
type DesignVersion = {
  id: string;
  version: number;
  note: string | null;
  createdAt: string;
  snapshot: { title?: string; status?: string };
};
type UploadedImageAsset = {
  id: string;
  fileName: string;
  mimeType: string;
  brandId: string | null;
  url: string;
};
const favoritesStorageKey = "united-technologies.design-favorites";
const scheduleTimezoneOptions = getTimezones().map((timezone) => ({
  timezone,
  label: timezone.replaceAll("_", " "),
}));
const scheduleWeekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const scheduleMonthFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const scheduleDayFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const scheduleTimeSlots = Array.from({ length: 48 }, (_, index) => {
  const minutes = index * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

function dateKeyFromUtcDate(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function nextScheduleSlot(timezone: string) {
  const minimum = getDateTimeInputValue(new Date(Date.now() + 2 * 60_000), timezone);
  const [dateKey, time] = minimum.split("T");
  const [hour, minute] = time!.split(":").map(Number);
  let totalMinutes = Math.ceil((hour! * 60 + minute!) / 30) * 30;
  let scheduleDate = dateKey!;
  if (totalMinutes >= 24 * 60) {
    const [year, month, day] = scheduleDate.split("-").map(Number);
    scheduleDate = dateKeyFromUtcDate(new Date(Date.UTC(year!, month! - 1, day! + 1)));
    totalMinutes = 0;
  }
  return `${scheduleDate}T${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
}

function shiftCalendarMonth(monthKey: string, offset: number) {
  const [year, month] = monthKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(year!, month! - 1 + offset, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

function calendarDateKeys(monthKey: string) {
  const [year, month] = monthKey.split("-").map(Number);
  const firstDay = new Date(Date.UTC(year!, month! - 1, 1));
  const leadingDays = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  const totalDays = Math.ceil((leadingDays + daysInMonth) / 7) * 7;
  return Array.from({ length: totalDays }, (_, index) =>
    dateKeyFromUtcDate(new Date(Date.UTC(year!, month! - 1, index - leadingDays + 1)))
  );
}

function formatScheduleTime(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  const period = hour! < 12 ? "AM" : "PM";
  const displayHour = hour! % 12 || 12;
  return `${String(displayHour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${period}`;
}

function textLayers(document: DesignDocument): Array<{ id: string; text: string; page: number; name: string; fontFamily?: string }> {
  const layers: Array<{ id: string; text: string; page: number; name: string; fontFamily?: string }> = [];
  const visit = (items: DesignLayer[], page: number) => items.forEach((layer) => {
    if (layer.type === "text") layers.push({
      id: layer.id,
      text: layer.text,
      page,
      name: layer.name ?? layer.id.replaceAll("-", " "),
      ...(layer.fontFamily ? { fontFamily: layer.fontFamily } : {}),
    });
    else if (layer.type === "group") visit(layer.children, page);
  });
  document.pages.forEach((page, index) => visit(page.layers, index));
  return layers;
}

function replaceDesignText(document: DesignDocument, layerId: string, text: string): DesignDocument {
  const replace = (layer: DesignLayer): DesignLayer => {
    if (layer.type === "text" && layer.id === layerId) return { ...layer, text };
    if (layer.type === "group") return { ...layer, children: layer.children.map(replace) };
    return layer;
  };
  return { ...document, pages: document.pages.map((page) => ({ ...page, layers: page.layers.map(replace) })) };
}

function updateDesignText(document: DesignDocument, update: (layer: Extract<DesignLayer, { type: "text" }>) => DesignLayer) {
  const visit = (layer: DesignLayer): DesignLayer => {
    if (layer.type === "text") return update(layer);
    if (layer.type === "group") return { ...layer, children: layer.children.map(visit) };
    if (layer.type === "frame" && layer.image) {
      const image = visit(layer.image);
      return image.type === "image" ? { ...layer, image } : layer;
    }
    return layer;
  };
  return { ...document, pages: document.pages.map((page) => ({ ...page, layers: page.layers.map(visit) })) };
}

function scaleDesignText(document: DesignDocument, scale: number) {
  return updateDesignText(document, (layer) => ({
    ...layer,
    ...(layer.fontSize ? { fontSize: Math.max(12, Math.round(layer.fontSize * scale)) } : {}),
    ...(layer.spans ? { spans: layer.spans.map((span) => ({ ...span, ...(span.fontSize ? { fontSize: Math.max(12, Math.round(span.fontSize * scale)) } : {}) })) } : {}),
  }));
}

function setDesignFontFamily(document: DesignDocument, fontFamily: string) {
  return updateDesignText(document, (layer) => ({
    ...layer,
    fontFamily,
    ...(layer.spans ? { spans: layer.spans.map((span) => ({ ...span, fontFamily })) } : {}),
  }));
}

function replaceDesignPaletteColor(document: DesignDocument, index: number, nextColor: string): DesignDocument {
  const oldColor = document.palette[index];
  if (!oldColor) return document;
  const replace = (value: string | undefined) => value?.toLowerCase() === oldColor.toLowerCase() ? nextColor : value;
  const visit = (layer: DesignLayer): DesignLayer => {
    if (layer.type === "group") return { ...layer, children: layer.children.map(visit) };
    if (layer.type === "shape") return {
      ...layer,
      fill: replace(layer.fill),
      stroke: replace(layer.stroke),
      ...(layer.fillGradient ? { fillGradient: layer.fillGradient.map((stop) => ({ ...stop, color: replace(stop.color) ?? stop.color })) } : {}),
    };
    if (layer.type === "text") return {
      ...layer,
      color: replace(layer.color),
      ...(layer.gradient ? { gradient: layer.gradient.map((stop) => ({ ...stop, color: replace(stop.color) ?? stop.color })) } : {}),
      ...(layer.spans ? { spans: layer.spans.map((span) => ({ ...span, color: replace(span.color) })) } : {}),
      ...(layer.effects ? { effects: layer.effects.map((effect) => ({ ...effect, color: replace(effect.color) ?? effect.color })) } : {}),
    };
    if (layer.type === "frame") return {
      ...layer,
      fill: replace(layer.fill),
      stroke: replace(layer.stroke),
      ...(layer.image ? { image: visit(layer.image) as Extract<DesignLayer, { type: "image" }> } : {}),
    };
    if (layer.type === "icon" || layer.type === "sticker") return { ...layer, color: replace(layer.color) };
    if (layer.type === "chart") return { ...layer, colors: layer.colors.map((color) => replace(color) ?? color) };
    if (layer.type === "table") return { ...layer, ...(layer.colors ? { colors: layer.colors.map((color) => replace(color) ?? color) } : {}) };
    return layer;
  };
  const background = (page: DesignDocument["pages"][number]) => {
    if (page.background.type === "color") return { ...page.background, color: replace(page.background.color) ?? page.background.color };
    if (page.background.type === "gradient") return {
      ...page.background,
      stops: page.background.stops.map((stop) => ({ ...stop, color: replace(stop.color) ?? stop.color })),
    };
    if (page.background.type === "pattern") return {
      ...page.background,
      color: replace(page.background.color) ?? page.background.color,
      background: replace(page.background.background) ?? page.background.background,
    };
    return page.background;
  };
  const palette = [...document.palette];
  palette[index] = nextColor;
  return {
    ...document,
    palette,
    pages: document.pages.map((page) => ({ ...page, background: background(page), layers: page.layers.map(visit) })),
  };
}

function replaceDesignImage(document: DesignDocument, source: string, target: "visual" | "logo"): DesignDocument {
  return {
    ...document,
    pages: document.pages.map((page) => {
      let replacedLogo = false;
      let replacedVisual = false;
      const layers = page.layers.map((layer): DesignLayer => {
        const isLogo = layer.type === "image" && (layer.id === "brand-logo" || layer.id.startsWith("brand-logo-"));
        if (layer.type === "image" && isLogo && target === "logo") {
          replacedLogo = true;
          return { ...layer, src: source };
        }
        if (layer.type === "image" && !isLogo && target === "visual") {
          replacedVisual = true;
          return { ...layer, src: source };
        }
        return layer;
      });
      if (target === "logo" && !replacedLogo) {
        layers.push({
          id: `brand-logo-${page.id}`,
          type: "image",
          x: page.width * 0.075,
          y: page.height * 0.018,
          width: page.width * 0.18,
          height: page.height * 0.055,
          src: source,
          fit: "contain",
        });
      }
      const background = target === "visual" && page.background.type === "image"
        ? { ...page.background, src: source }
        : page.background;
      if (target === "visual" && page.background.type === "image") replacedVisual = true;
      if (target === "visual" && !replacedVisual) {
        layers.unshift({
          id: `replacement-visual-${page.id}`,
          type: "image",
          x: 0,
          y: 0,
          width: page.width,
          height: page.height,
          src: source,
          fit: "cover",
        });
      }
      return { ...page, background, layers };
    }),
  };
}

function colorInputValue(color: string) {
  if (/^#[\da-f]{6}$/i.test(color)) return color;
  if (/^#[\da-f]{3}$/i.test(color)) return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
  return "#24364B";
}

function formatDesignDate(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return "Not dated";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not dated";
  return date.toLocaleDateString();
}

function designPlatforms(design: Design, content: GeneratedContent) {
  const platforms = design.designJson.platforms?.length
    ? design.designJson.platforms
    : content.contentJson.platforms?.length
      ? content.contentJson.platforms
      : ["Instagram"];
  return [...new Set(platforms)];
}

function designCardBackground(design: Design) {
  const background = design.designJson.document?.pages[0]?.background;
  if (!background) return undefined;
  if (background.type === "color") return background.color;
  if (background.type === "pattern") return background.background;
  if (background.type === "gradient") return background.stops[0]?.color;
  return undefined;
}

function designCaption(content: GeneratedContent, platform: string) {
  return content.contentJson.platformCaptions?.find((item) => item.platform === platform)?.caption
    ?? content.contentJson.caption
    ?? "";
}

function comparableCreatedAt(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object" && "toISOString" in value && typeof value.toISOString === "function") {
    return value.toISOString();
  }
  return "";
}

function createdAtSortTime(value: unknown): number {
  const comparable = comparableCreatedAt(value);
  const timestamp = Date.parse(comparable);
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function groupDesigns(designs: Design[]): DesignSet[] {
  const grouped = new Map<string, Design[]>();
  for (const design of designs) {
    const generatedContentId = design.designJson.generatedContentId;
    const isCopy = design.title.endsWith(" · Copy");
    const groupId = generatedContentId && !isCopy ? `generated:${generatedContentId}` : `design:${design.id}`;
    grouped.set(groupId, [...(grouped.get(groupId) ?? []), design]);
  }
  return [...grouped].map(([id, items]) => ({
    id,
    title: items[0]!.title.replace(/ · .+ (?:layout|design)$/i, "").replace(/ · Copy$/, ""),
    designs: items.sort((left, right) => (left.designJson.variant ?? 0) - (right.designJson.variant ?? 0)),
  })).sort((left, right) => createdAtSortTime(right.designs[0]!.createdAt) - createdAtSortTime(left.designs[0]!.createdAt));
}

export function DesignsClient() {
  const [designs, setDesigns] = useState<Design[]>([]);
  const [contentById, setContentById] = useState<Record<string, GeneratedContent>>({});
  const [format, setFormat] = useState("all");
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState("all");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>({});
  const [previewDocumentId, setPreviewDocumentId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMoreDesigns, setLoadingMoreDesigns] = useState(false);
  const [hasMoreDesigns, setHasMoreDesigns] = useState(false);
  const [contentLoadingId, setContentLoadingId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [contentLoadError, setContentLoadError] = useState("");
  const [contentLoadErrorId, setContentLoadErrorId] = useState("");
  const [notice, setNotice] = useState("");
  const designOffsetRef = useRef(0);
  const contentLoadRequestsRef = useRef(new Map<string, Promise<GeneratedContent | null>>());
  const [historyDesignId, setHistoryDesignId] = useState("");
  const [designVersions, setDesignVersions] = useState<DesignVersion[]>([]);
  const [editingDesignId, setEditingDesignId] = useState("");
  const [editedTitle, setEditedTitle] = useState("");
  const [editingCopyId, setEditingCopyId] = useState("");
  const [editedDocument, setEditedDocument] = useState<DesignDocument | null>(null);
  const [editedFontFamily, setEditedFontFamily] = useState("");
  const [editedFontScale, setEditedFontScale] = useState(1);
  const [visualAssets, setVisualAssets] = useState<UploadedImageAsset[]>([]);
  const [selectedVisualAssetId, setSelectedVisualAssetId] = useState("");
  const [schedulingDesignId, setSchedulingDesignId] = useState("");
  const [scheduleDateTime, setScheduleDateTime] = useState("");
  const [scheduleCalendarMonth, setScheduleCalendarMonth] = useState("");
  const [scheduleTimezone, setScheduleTimezone] = useState("UTC");
  const [scheduleError, setScheduleError] = useState("");
  const [scheduleConfirmation, setScheduleConfirmation] = useState("");
  const [publishingNowId, setPublishingNowId] = useState("");
  const [postNowResult, setPostNowResult] = useState<{ designId: string; kind: "success" | "error"; message: string } | null>(null);
  const [publishPlatformsByDesign, setPublishPlatformsByDesign] = useState<Record<string, string[]>>({});
  const [availablePublishPlatforms, setAvailablePublishPlatforms] = useState<string[]>([]);
  const selectedTimeSlotRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const stored = window.localStorage.getItem(favoritesStorageKey);
        const parsed: unknown = stored ? JSON.parse(stored) : [];
        if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
          throw new Error("Saved design favorites are not in a valid format.");
        }
        setFavorites(parsed);
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : "Could not load saved design favorites.");
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const loadDesigns = useCallback(async ({ append = false }: { append?: boolean } = {}) => {
    if (append) setLoadingMoreDesigns(true);
    else {
      setLoading(true);
      designOffsetRef.current = 0;
    }
    try {
      const offset = append ? designOffsetRef.current : 0;
      const params = new URLSearchParams({ summary: "true", limit: "30", offset: String(offset) });
      const filter = `?${params}`;
      const response = await apiRequest<{ designs: Design[]; hasMore: boolean; nextOffset: number }>(`/api/designs${filter}`, {}, { timeoutMs: 10_000, maxReadRetries: 1 });
      setDesigns((current) => append
        ? [...new Map([...current, ...response.designs].map((design) => [design.id, design])).values()]
        : response.designs);
      designOffsetRef.current = response.nextOffset;
      setHasMoreDesigns(response.hasMore);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load designs.");
    } finally {
      if (append) setLoadingMoreDesigns(false);
      else setLoading(false);
    }
  }, []);

  const loadContentForDesign = useCallback((contentId: string) => {
    const cached = contentById[contentId];
    if (cached) return Promise.resolve(cached);
    const pending = contentLoadRequestsRef.current.get(contentId);
    if (pending) return pending;

    setContentLoadingId(contentId);
    const request = apiRequest<{ item: GeneratedContent }>(`/api/content/${encodeURIComponent(contentId)}`, {}, { timeoutMs: 10_000, maxReadRetries: 1 })
      .then(({ item }) => {
        setContentById((current) => ({ ...current, [item.id]: item }));
        setContentLoadError("");
        setContentLoadErrorId("");
        return item;
      })
      .catch((requestError: unknown) => {
        setContentLoadError(requestError instanceof Error ? requestError.message : "Could not load related post details.");
        setContentLoadErrorId(contentId);
        return null;
      })
      .finally(() => {
        contentLoadRequestsRef.current.delete(contentId);
        setContentLoadingId((current) => current === contentId ? "" : current);
      });
    contentLoadRequestsRef.current.set(contentId, request);
    return request;
  }, [contentById]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadDesigns(), 0);
    return () => window.clearTimeout(timer);
  }, [loadDesigns]);

  useEffect(() => {
    let active = true;
    apiRequest<{ accounts: Array<{ provider: "instagram" | "facebook"; status: string }> }>("/api/social-accounts")
      .then((response) => {
        if (!active) return;
        setAvailablePublishPlatforms([
          ...(response.accounts.some((account) => account.provider === "instagram" && account.status === "CONNECTED") ? ["Instagram"] : []),
          ...(response.accounts.some((account) => account.provider === "facebook" && account.status === "CONNECTED") ? ["Facebook"] : []),
        ]);
      })
      .catch(() => {
        if (active) setAvailablePublishPlatforms([]);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (schedulingDesignId) selectedTimeSlotRef.current?.scrollIntoView({ block: "nearest" });
  }, [scheduleDateTime, schedulingDesignId]);

  const formats = useMemo(() => [...new Set(designs.map((design) => design.designJson.format ?? "Other"))].sort(), [designs]);
  const platforms = useMemo(() => [...new Set(designs.flatMap((design) => design.designJson.platforms ?? []))].sort(), [designs]);
  const designSets = useMemo(() => groupDesigns(designs), [designs]);
  const visibleSets = useMemo(() => designSets.filter((set) => {
    const design = set.designs[0]!;
    const designFormat = design.designJson.format ?? "Other";
    const searchText = `${set.title} ${design.brand.name} ${design.designJson.platforms?.join(" ") ?? ""}`.toLowerCase();
    return (format === "all" || designFormat === format)
      && (platform === "all" || set.designs.some((item) => item.designJson.platforms?.includes(platform)))
      && (!query.trim() || searchText.includes(query.trim().toLowerCase()));
  }), [designSets, format, platform, query]);
  const currentScheduleLocal = getDateTimeInputValue(new Date(), scheduleTimezone);
  const todayScheduleKey = currentScheduleLocal.slice(0, 10);
  const calendarMonth = scheduleCalendarMonth || todayScheduleKey.slice(0, 7);
  const calendarMonthLabel = scheduleMonthFormatter.format(new Date(`${calendarMonth}-01T12:00:00Z`));
  const scheduleDateKey = scheduleDateTime.slice(0, 10);
  const scheduleTime = scheduleDateTime.slice(11, 16);
  const calendarDays = calendarDateKeys(calendarMonth);
  const timezoneOptions = useMemo(() => {
    let found = false;
    const options = scheduleTimezoneOptions.map((option) => {
      if (option.timezone !== scheduleTimezone) return option;
      found = true;
      return { ...option, label: getTimezoneLabel(scheduleTimezone) };
    });
    return found ? options : [{ timezone: scheduleTimezone, label: getTimezoneLabel(scheduleTimezone) }, ...options];
  }, [scheduleTimezone]);

  function toggleFavorite(setId: string) {
    const next = favorites.includes(setId) ? favorites.filter((id) => id !== setId) : [...favorites, setId];
    try {
      window.localStorage.setItem(favoritesStorageKey, JSON.stringify(next));
      setFavorites(next);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save this favorite.");
    }
  }

  async function duplicate(design: Design) {
    setBusyId(design.id);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/designs/${encodeURIComponent(design.id)}/duplicate`, { method: "POST" });
      setNotice("A copy of the design was added to your library.");
      await loadDesigns();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not duplicate this design.");
    } finally {
      setBusyId("");
    }
  }

  async function loadHistory(design: Design) {
    setHistoryDesignId(design.id);
    setError("");
    try {
      const response = await apiRequest<{ versions: DesignVersion[] }>(`/api/designs/${encodeURIComponent(design.id)}/versions`);
      setDesignVersions(response.versions);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load design version history.");
    }
  }

  async function loadDesignDocument(design: Design, openAfterLoad = false) {
    setBusyId(design.id);
    setError("");
    setNotice("");
    if (openAfterLoad) setPreviewDocumentId(design.id);
    try {
      const response = await apiRequest<{ design: Design }>(`/api/designs/${encodeURIComponent(design.id)}`);
      setDesigns((current) => current.map((item) => item.id === design.id
        ? response.design
        : { ...item, designJson: { ...item.designJson, document: undefined } }));
      setNotice("Design preview loaded. Open it again to edit the artwork text.");
    } catch (requestError) {
      if (openAfterLoad) setPreviewDocumentId("");
      setError(requestError instanceof Error ? requestError.message : "Could not load this design preview.");
    } finally {
      setBusyId("");
    }
  }

  async function saveDesignTitle(design: Design) {
    setBusyId(design.id);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/designs/${encodeURIComponent(design.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title: editedTitle }),
      });
      setEditingDesignId("");
      setNotice("Design title saved as a new version.");
      await loadDesigns();
      await loadHistory(design);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save this design.");
    } finally {
      setBusyId("");
    }
  }

  async function restoreDesignVersion(design: Design, version: DesignVersion) {
    if (!window.confirm(`Restore design version ${version.version}? The current version will remain in history.`)) return;
    setBusyId(design.id);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/designs/${encodeURIComponent(design.id)}/versions/${version.version}/restore`, { method: "POST" });
      setNotice(`Design version ${version.version} restored.`);
      await loadDesigns();
      await loadHistory(design);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not restore this design version.");
    } finally {
      setBusyId("");
    }
  }

  async function loadVisualAssets(design: Design) {
    try {
      const responses = await Promise.all([
        apiRequest<{ assets: UploadedImageAsset[] }>("/api/media/uploads?library=media"),
        apiRequest<{ assets: UploadedImageAsset[] }>("/api/media/uploads?library=gallery"),
      ]);
      const assets = [...new Map(responses.flatMap((response) => response.assets).map((asset) => [asset.id, asset])).values()].filter((asset) =>
        asset.mimeType.startsWith("image/") && (!asset.brandId || asset.brandId === design.brandId));
      setVisualAssets(assets);
      setSelectedVisualAssetId((current) => assets.some((asset) => asset.id === current) ? current : assets[0]?.id ?? "");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load images from the Media Library.");
    }
  }

  async function applyLibraryImage(design: Design, target: "visual" | "logo") {
    const asset = visualAssets.find((item) => item.id === selectedVisualAssetId);
    if (!asset || !editedDocument || editingCopyId !== design.id) return;
    setBusyId(design.id);
    setError("");
    try {
      const headers = new Headers();
      const workspaceId = window.localStorage.getItem("united-technologies.workspaceId");
      if (workspaceId) headers.set("x-workspace-id", workspaceId);
      const response = await fetch(asset.url, { credentials: "include", headers });
      if (!response.ok) throw new Error(`Could not load the selected library image (${response.status}).`);
      const blob = await response.blob();
      const source = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Could not read the selected library image."));
        reader.onerror = () => reject(new Error("Could not read the selected library image."));
        reader.readAsDataURL(blob);
      });
      setEditedDocument((current) => current ? replaceDesignImage(current, source, target) : current);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not replace the artwork image.");
    } finally {
      setBusyId("");
    }
  }

  async function saveArtworkText(design: Design) {
    if (!editedDocument || editingCopyId !== design.id) return;
    setBusyId(design.id);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/designs/${encodeURIComponent(design.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ document: editedDocument }),
      });
      setDesigns((current) => current.map((item) => item.id === design.id
        ? { ...item, designJson: { ...item.designJson, document: editedDocument }, previewUrl: null }
        : item));
      setEditingCopyId("");
      setEditedDocument(null);
      setNotice("Artwork edits saved as a new design version.");
      if (historyDesignId === design.id) await loadHistory(design);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the artwork copy.");
    } finally {
      setBusyId("");
    }
  }

  async function regenerateDesign(design: Design, content?: GeneratedContent) {
    const prompt = content?.request?.trim() || design.designJson.document?.metadata?.prompt;
    const format = design.designJson.format;
    if (!prompt || !format || format === "video") {
      setError("This design has no reusable image-generation brief.");
      return;
    }
    setBusyId(design.id);
    setError("");
    setNotice("");
    try {
      await apiRequest("/api/designs/generate", {
        method: "POST",
        body: JSON.stringify({
          prompt,
          format,
          layout: design.designJson.document?.metadata?.layout ?? "editorial",
          photorealistic: false,
        }),
      });
      setNotice("A new image-backed variation was generated and saved to Designs.");
      await loadDesigns();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not regenerate this design.");
    } finally {
      setBusyId("");
    }
  }

  function publishPlatformsForDesign(design: Design, content: GeneratedContent) {
    if (Object.hasOwn(publishPlatformsByDesign, design.id)) {
      return (publishPlatformsByDesign[design.id] ?? []).filter((platform) =>
        availablePublishPlatforms.includes(platform));
    }

    const sourcePlatforms = designPlatforms(design, content).filter((platform) =>
      availablePublishPlatforms.includes(platform));
    if (sourcePlatforms.length) return sourcePlatforms;
    return availablePublishPlatforms.length ? [availablePublishPlatforms[0]!] : [];
  }

  function togglePublishPlatform(designId: string, platform: string) {
    setPublishPlatformsByDesign((current) => {
      const selected = current[designId] ?? [];
      const next = selected.includes(platform)
        ? selected.filter((item) => item !== platform)
        : [...selected, platform];
      return { ...current, [designId]: next };
    });
  }

  async function scheduleSavedDesign(event: FormEvent<HTMLFormElement>, design: Design, content: GeneratedContent) {
    event.preventDefault();
    setScheduleError("");
    setNotice("");

    const scheduledAt = localDateTimeToIso(scheduleDateTime, scheduleTimezone);
    if (!scheduledAt) {
      setScheduleError("Choose a valid date and time in the selected time zone.");
      return;
    }
    if (new Date(scheduledAt) <= new Date()) {
      setScheduleError("Choose a future date and time.");
      return;
    }

    const platforms = publishPlatformsForDesign(design, content);
    if (!platforms.length) {
      setScheduleError("Connect an Instagram or Facebook account before scheduling this design.");
      return;
    }
    const captions = Object.fromEntries(platforms.map((targetPlatform) => [
      targetPlatform,
      designCaption(content, targetPlatform),
    ]));
    if (Object.values(captions).some((caption) => !caption.trim())) {
      setScheduleError("Add a caption to this content before scheduling it.");
      return;
    }

    setBusyId(design.id);
    try {
      const qualityResponse = await apiRequest<{ quality: QualityReport }>("/api/posts/quality-check", {
        method: "POST",
        body: JSON.stringify({ platforms, captions }),
      });
      if (!qualityResponse.quality.passed) {
        const issues = qualityResponse.quality.issues
          .filter((issue) => issue.severity === "error")
          .map((issue) => issue.message);
        setScheduleError(`Resolve the post quality issues before scheduling${issues.length ? `: ${issues.join(" ")}` : "."}`);
        return;
      }

      const response = await apiRequest<ScheduledPostResponse>("/api/posts", {
        method: "POST",
        body: JSON.stringify({
          contentId: content.id,
          designId: design.id,
          platforms,
          captionOverrides: captions,
          scheduledAt,
          timezone: scheduleTimezone,
        }),
      });
      const scheduleLabel = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: scheduleTimezone,
      }).format(new Date(scheduledAt));
      setNotice(response.demoMode
        ? `Demo only — this post was not sent to a social platform. Scheduled for ${scheduleLabel}.`
        : `Post scheduled for ${scheduleLabel}. Track it in Posts and Queue.`);
      setScheduleConfirmation(response.demoMode
        ? `Demo only — this post was not sent to a social platform. Scheduled for ${scheduleLabel}.`
        : `Post scheduled for ${scheduleLabel}. Track it in Posts and Queue.`);
    } catch (requestError) {
      setScheduleError(requestError instanceof Error ? requestError.message : "Could not schedule this design.");
    } finally {
      setBusyId("");
    }
  }

  async function publishSavedDesignNow(design: Design, content: GeneratedContent) {
    const platforms = publishPlatformsForDesign(design, content);
    if (!platforms.length) {
      setPostNowResult({ designId: design.id, kind: "error", message: "Connect an Instagram or Facebook account before publishing" });
      return;
    }
    const captions = Object.fromEntries(platforms.map((targetPlatform) => [
      targetPlatform,
      designCaption(content, targetPlatform),
    ]));
    if (Object.values(captions).some((caption) => !caption.trim())) {
      setPostNowResult({ designId: design.id, kind: "error", message: "Add a caption to this content before publishing" });
      return;
    }

    setBusyId(design.id);
    setPublishingNowId(design.id);
    setPostNowResult(null);
    setError("");
    setNotice("");
    try {
      const qualityResponse = await apiRequest<{ quality: QualityReport }>("/api/posts/quality-check", {
        method: "POST",
        body: JSON.stringify({ platforms, captions }),
      });
      if (!qualityResponse.quality.passed) {
        const issues = qualityResponse.quality.issues
          .filter((issue) => issue.severity === "error")
          .map((issue) => issue.message);
        setPostNowResult({
          designId: design.id,
          kind: "error",
          message: `Resolve post quality issues before publishing${issues.length ? `: ${issues.join(" ")}` : ""}`,
        });
        return;
      }

      const response = await apiRequest<PublishNowResponse>("/api/posts", {
        method: "POST",
        body: JSON.stringify({
          contentId: content.id,
          designId: design.id,
          platforms,
          captionOverrides: captions,
          timezone: design.brand.timezone,
        }),
      });
      const publishedPlatforms = response.post.targets
        .filter((target) => target.status === "PUBLISHED" && !target.platformPostId?.startsWith("demo_"))
        .map((target) => target.platform);
      const simulatedPlatforms = response.post.targets
        .filter((target) => target.status === "PUBLISHED" && target.platformPostId?.startsWith("demo_"))
        .map((target) => target.platform);
      const failedPlatforms = response.post.targets
        .filter((target) => target.status === "FAILED")
        .map((target) => target.platform);
      const message = publishedPlatforms.length > 0
        ? simulatedPlatforms.length > 0
          ? `Published to ${publishedPlatforms.join(", ")}. Demo only on ${simulatedPlatforms.join(", ")}`
          : failedPlatforms.length > 0
            ? `Published to ${publishedPlatforms.join(", ")}. ${failedPlatforms.join(", ")} failed`
            : `Published to ${publishedPlatforms.join(" and ")}`
        : response.demoMode
          ? `Demo only — not sent to a social platform. Simulated status: ${response.post.status.toLowerCase().replaceAll("_", " ")}`
          : `Post status: ${response.post.status.toLowerCase().replaceAll("_", " ")}. Track it in Posts and Queue`;
      setPostNowResult({ designId: design.id, kind: "success", message });
    } catch (requestError) {
      setPostNowResult({
        designId: design.id,
        kind: "error",
        message: requestError instanceof Error ? requestError.message : "Could not publish this design",
      });
    } finally {
      setBusyId("");
      setPublishingNowId("");
    }
  }

  async function remove(set: DesignSet) {
    if (!window.confirm(`Delete “${set.title}” and its ${set.designs.length} layout${set.designs.length === 1 ? "" : "s"}? This cannot be undone.`)) return;
    setBusyId(set.id);
    setError("");
    setNotice("");
    try {
      await Promise.all(set.designs.map((design) => apiRequest(`/api/designs/${encodeURIComponent(design.id)}`, { method: "DELETE" })));
      setDesigns((current) => current.filter((item) => !set.designs.some((design) => design.id === item.id)));
      const nextFavorites = favorites.filter((id) => id !== set.id);
      setFavorites(nextFavorites);
      setNotice("The design set was deleted.");
      try {
        window.localStorage.setItem(favoritesStorageKey, JSON.stringify(nextFavorites));
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : "The set was deleted, but favorites could not be updated.");
      }
    } catch (requestError) {
      await loadDesigns();
      setError(requestError instanceof Error ? requestError.message : "Could not delete this design.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <section className="dashboard-content designs-page">
      <header className="designs-page-heading">
        <p className="eyebrow">Studio library</p>
        <h1>Saved designs</h1>
        <p className="dashboard-lead">Review, edit, and restore your saved brand designs.</p>
        <Link className="button button-gold designs-create-action" href="/dashboard/create">Create content</Link>
      </header>
      <div className="design-library-toolbar">
        <label className="design-search"><span>Search</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, brand, or platform" /></label>
        <label>Format<CompactSelect aria-label="Format filter" value={format} onChange={(event) => setFormat(event.target.value)}><option value="all">All formats</option>{formats.map((item) => <option key={item} value={item}>{item}</option>)}</CompactSelect></label>
        <label>Platform<CompactSelect aria-label="Platform filter" value={platform} onChange={(event) => setPlatform(event.target.value)}><option value="all">All platforms</option>{platforms.map((item) => <option key={item} value={item}>{item}</option>)}</CompactSelect></label>
      </div>
      <div className="design-library-summary"><span><strong>{visibleSets.length}</strong> design sets <span className="design-summary-divider" aria-hidden="true">·</span> {designs.length} saved designs</span>{(query || format !== "all" || platform !== "all") && <button type="button" onClick={() => { setQuery(""); setFormat("all"); setPlatform("all"); }}>Clear filters</button>}</div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      {loading ? <p role="status">Loading designs…</p> : designs.length === 0 ? (
        <article className="section-empty-state"><h2>No designs saved yet</h2><p>Create a post or campaign asset to save its design variations here.</p><Link className="button button-gold" href="/dashboard/create">Create content</Link></article>
      ) : visibleSets.length === 0 ? (
        <article className="section-empty-state"><h2>No designs match these filters</h2><p>Try clearing or changing a filter.</p></article>
      ) : (
        <div className="design-grid">
          {visibleSets.map((set) => {
            const selectedDesign = set.designs.find((design) => design.id === selectedVariants[set.id]) ?? set.designs[0]!;
            const statusLabel = selectedDesign.status.toLowerCase().replaceAll("_", " ");
            const busy = busyId === set.id || busyId === selectedDesign.id;
            const generatedContentId = selectedDesign.designJson.generatedContentId;
            const content = generatedContentId ? contentById[generatedContentId] : undefined;
            const contentLoading = Boolean(generatedContentId && contentLoadingId === generatedContentId);
            const selectedDocument = selectedDesign.designJson.document;
            const editableText = selectedDocument ? textLayers(selectedDocument) : [];
            const postNowFeedback = postNowResult?.designId === selectedDesign.id
              ? <p className={`design-post-now-result is-${postNowResult.kind}`} role={postNowResult.kind === "error" ? "alert" : "status"}>{postNowResult.message}</p>
              : publishingNowId === selectedDesign.id
                ? <p className="design-post-now-result" role="status">Posting…</p>
                : null;
            const publishAvailability = !generatedContentId
              ? <p className="design-action-availability">Link a source post to enable Post now and Schedule.</p>
              : contentLoading
                ? <p className="design-action-availability" role="status">Loading source post details…</p>
                : !content
                  ? <div className="design-action-availability" role="alert">
                      <p>{contentLoadErrorId === generatedContentId ? contentLoadError : "Source post details load when you choose an action."}</p>
                      {contentLoadErrorId === generatedContentId && <button type="button" onClick={() => void loadContentForDesign(generatedContentId)}>Retry loading</button>}
                    </div>
                  : null;
            const publishingPlatformSelector = content && availablePublishPlatforms.length
              ? <fieldset className="design-publishing-platforms">
                  <legend>Publish to</legend>
                  {availablePublishPlatforms.map((platform) => (
                    <label key={platform}>
                      <input
                        type="checkbox"
                        checked={publishPlatformsForDesign(selectedDesign, content).includes(platform)}
                        onChange={() => togglePublishPlatform(selectedDesign.id, platform)}
                      />
                      <span>{platform}</span>
                    </label>
                  ))}
                </fieldset>
              : content
                ? <p className="design-action-availability">Connect Instagram or Facebook in Social Accounts to enable live publishing.</p>
                : null;
            const toggleScheduleForm = async () => {
              const opening = schedulingDesignId !== selectedDesign.id;
              if (opening && generatedContentId && !content && !await loadContentForDesign(generatedContentId)) return;
              const timezone = selectedDesign.brand.timezone || "UTC";
              const initialDateTime = opening ? nextScheduleSlot(timezone) : "";
              setSchedulingDesignId(opening ? selectedDesign.id : "");
              setScheduleTimezone(timezone);
              setScheduleDateTime(initialDateTime);
              setScheduleCalendarMonth(initialDateTime.slice(0, 7));
              setScheduleError("");
              setScheduleConfirmation("");
              setError("");
              setNotice("");
            };
            const postNow = async () => {
              if (!generatedContentId) return;
              const source = content ?? await loadContentForDesign(generatedContentId);
              if (source) await publishSavedDesignNow(selectedDesign, source);
            };
            const regenerateSelectedDesign = async () => {
              const source = content ?? (generatedContentId ? await loadContentForDesign(generatedContentId) : null);
              await regenerateDesign(selectedDesign, source ?? undefined);
            };
            const scheduleForm = schedulingDesignId === selectedDesign.id ? scheduleConfirmation ? (
              <div className="design-schedule-form">
                <h3>Post scheduled</h3>
                <p role="status">{scheduleConfirmation}</p>
                <div className="content-editor-actions">
                  <button type="button" onClick={() => {
                    setSchedulingDesignId("");
                    setScheduleConfirmation("");
                    setScheduleDateTime("");
                  }}>Done</button>
                </div>
              </div>
            ) : content ? (
              <form className="design-schedule-form" onSubmit={(event) => void scheduleSavedDesign(event, selectedDesign, content)}>
                <div className="design-schedule-picker">
                  <section className="design-schedule-calendar" aria-label="Choose a date">
                    <header className="design-schedule-month">
                      <button type="button" aria-label="Previous month" onClick={() => setScheduleCalendarMonth((month) => shiftCalendarMonth(month || calendarMonth, -1))}><ChevronLeft size={20} aria-hidden="true" /></button>
                      <h3 aria-live="polite">{calendarMonthLabel}</h3>
                      <button type="button" aria-label="Next month" onClick={() => setScheduleCalendarMonth((month) => shiftCalendarMonth(month || calendarMonth, 1))}><ChevronRight size={20} aria-hidden="true" /></button>
                    </header>
                    <div className="design-schedule-weekdays" aria-hidden="true">
                      {scheduleWeekdays.map((weekday) => <span key={weekday}>{weekday}</span>)}
                    </div>
                    <div className="design-schedule-days" role="group" aria-label={calendarMonthLabel}>
                      {calendarDays.map((dateKey) => {
                        const outsideMonth = dateKey.slice(0, 7) !== calendarMonth;
                        const disabled = outsideMonth || dateKey < todayScheduleKey;
                        const dayLabel = scheduleDayFormatter.format(new Date(`${dateKey}T12:00:00Z`));
                        return <button
                          type="button"
                          className={[
                            "design-schedule-day",
                            outsideMonth ? "is-outside-month" : "",
                            dateKey === todayScheduleKey ? "is-today" : "",
                            dateKey === scheduleDateKey ? "is-selected" : "",
                          ].filter(Boolean).join(" ")}
                          key={dateKey}
                          aria-label={dayLabel}
                          aria-pressed={dateKey === scheduleDateKey}
                          disabled={disabled}
                          onClick={() => {
                            setScheduleDateTime(`${dateKey}T${scheduleTime || "09:00"}`);
                            setScheduleError("");
                          }}
                        >
                          {Number(dateKey.slice(8))}
                        </button>;
                      })}
                    </div>
                    <div className="design-schedule-legend" aria-label="Calendar key">
                      <span><i className="is-selected" />Selected</span>
                      <span><i className="is-today" />Today</span>
                      <span><i className="is-disabled" />Unavailable</span>
                    </div>
                  </section>
                  <section className="design-schedule-times" aria-label="Choose a time">
                    <header><Clock3 size={20} aria-hidden="true" /><h3>Select Time</h3></header>
                    <div className="design-schedule-time-grid" role="group" aria-label="Available half-hour times">
                      {scheduleTimeSlots.map((time) => {
                        const timeInstant = localDateTimeToIso(`${scheduleDateKey}T${time}`, scheduleTimezone);
                        const disabled = !timeInstant || Date.parse(timeInstant) <= Date.now();
                        return <button
                          type="button"
                          className={time === scheduleTime ? "is-selected" : ""}
                          key={time}
                          aria-pressed={time === scheduleTime}
                          disabled={disabled}
                          ref={time === scheduleTime ? selectedTimeSlotRef : undefined}
                          onClick={() => {
                            setScheduleDateTime(`${scheduleDateKey}T${time}`);
                            setScheduleError("");
                          }}
                        >
                          {formatScheduleTime(time)}
                        </button>;
                      })}
                    </div>
                    <div className="design-schedule-timezone">
                      <span className="design-schedule-timezone-label"><Globe2 size={17} aria-hidden="true" />Time Zone</span>
                      <div className="design-schedule-timezone-control">
                        <select aria-label="Scheduling time zone" value={scheduleTimezone} onChange={(event) => {
                          setScheduleTimezone(event.target.value);
                          setScheduleError("");
                        }}>
                          {timezoneOptions.map(({ timezone, label }) => <option key={timezone} value={timezone}>{label}</option>)}
                        </select>
                        <ChevronDown size={16} aria-hidden="true" />
                      </div>
                    </div>
                  </section>
                </div>
                {scheduleError && <p className="form-error" role="alert">{scheduleError}</p>}
                {publishingPlatformSelector}
                <div className="content-editor-actions">
                  <button type="submit" disabled={busy}>{busy ? "Scheduling…" : "Schedule post"}</button>
                  <button type="button" disabled={busy} onClick={() => setSchedulingDesignId("")}>Cancel</button>
                </div>
              </form>
            ) : generatedContentId && contentLoading ? (
              <p className="design-schedule-feedback" role="status">Loading the source post details…</p>
            ) : generatedContentId ? (
              <div className="design-schedule-feedback" role="alert">
                <p>{contentLoadErrorId === generatedContentId ? contentLoadError : "Load the source post details to schedule this design."}</p>
                {contentLoadErrorId === generatedContentId && <button type="button" onClick={() => void loadContentForDesign(generatedContentId)}>Retry loading</button>}
              </div>
            ) : (
              <div className="design-schedule-feedback">
                <p>This saved design has no linked post or caption. Create or link post content before scheduling.</p>
                <Link href="/dashboard/create">Create content</Link>
              </div>
            ) : null;
            return <article className="design-card" key={set.id}>
              <div className="design-card-preview" style={{ backgroundColor: designCardBackground(selectedDesign) }}>
                {selectedDesign.designJson.document
                  ? <DesignDocumentPreview
                      document={selectedDesign.designJson.document}
                      title={set.title}
                      compact
                      open={previewDocumentId === selectedDesign.id}
                      onOpenChange={(open) => setPreviewDocumentId(open ? selectedDesign.id : "")}
                      subtitle={`${selectedDesign.brand.name} · ${selectedDesign.status.toLowerCase()}${selectedDesign.templateId ? " · Template applied" : ""}`}
                      modalDetails={<>
                        <p className="design-post-date">{formatDesignDate(selectedDesign.createdAt)} · {set.designs.length} style option{set.designs.length === 1 ? "" : "s"}</p>
                        {scheduleForm}
                        {selectedDocument && editableText.length > 0 && <section className="design-copy-editor">
                          {editingCopyId === selectedDesign.id && editedDocument ? <>
                            <h3>Edit artwork</h3>
                            <p>Changes are previewed here. Save them as a restorable design version.</p>
                            {textLayers(editedDocument).map((layer) => (
                              <label key={`${layer.page}-${layer.id}`}>Page {layer.page + 1} · {layer.name}
                                <textarea rows={layer.text.length > 70 ? 3 : 2} value={layer.text} onChange={(event) => setEditedDocument((current) => current ? replaceDesignText(current, layer.id, event.target.value) : current)} />
                              </label>
                            ))}
                            <div className="design-visual-editor">
                              <h4>Replace image or logo</h4>
                              <p>Choose an image already in this workspace’s Media Library.</p>
                              <button type="button" disabled={busy} onClick={() => void loadVisualAssets(selectedDesign)}>Load Media Library images</button>
                              {visualAssets.length > 0 && <>
                                <CompactSelect aria-label="Choose a Media Library image" value={selectedVisualAssetId} onChange={(event) => setSelectedVisualAssetId(event.target.value)}>
                                  {visualAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.fileName}</option>)}
                                </CompactSelect>
                                <div className="content-editor-actions">
                                  <button type="button" disabled={busy || !selectedVisualAssetId} onClick={() => void applyLibraryImage(selectedDesign, "visual")}>Replace image</button>
                                  <button type="button" disabled={busy || !selectedVisualAssetId} onClick={() => void applyLibraryImage(selectedDesign, "logo")}>Replace logo</button>
                                </div>
                              </>}
                            </div>
                            <div className="design-visual-editor">
                              <h4>Brand colors</h4>
                              <div className="design-palette-editor">{editedDocument.palette.slice(0, 6).map((color, index) => (
                                <label key={`${index}-${color}`}>Color {index + 1}
                                  <input aria-label={`Artwork brand color ${index + 1}`} type="color" value={colorInputValue(color)} onChange={(event) => setEditedDocument((current) => current ? replaceDesignPaletteColor(current, index, event.target.value) : current)} />
                                </label>
                              ))}</div>
                            </div>
                            <div className="design-visual-editor">
                              <h4>Typography</h4>
                              <label>Font family<input value={editedFontFamily} onChange={(event) => {
                                setEditedFontFamily(event.target.value);
                                setEditedDocument((current) => current ? setDesignFontFamily(current, event.target.value || "Arial, sans-serif") : current);
                              }} /></label>
                              <label>Text size<input aria-label="Artwork text size" type="range" min="0.8" max="1.2" step="0.05" value={editedFontScale} onChange={(event) => {
                                const nextScale = Number(event.target.value);
                                const scale = nextScale / editedFontScale;
                                setEditedFontScale(nextScale);
                                setEditedDocument((current) => current ? scaleDesignText(current, scale) : current);
                              }} /></label>
                            </div>
                            <div className="content-editor-actions">
                              <button type="button" disabled={busy} onClick={() => void saveArtworkText(selectedDesign)}>Save design changes</button>
                              <button type="button" onClick={() => { setEditingCopyId(""); setEditedDocument(null); }}>Cancel</button>
                            </div>
                          </> : <button type="button" onClick={() => {
                            setEditingCopyId(selectedDesign.id);
                            setEditedDocument(selectedDocument);
                            setEditedFontFamily(textLayers(selectedDocument)[0]?.fontFamily ?? "Arial, sans-serif");
                            setEditedFontScale(1);
                            void loadVisualAssets(selectedDesign);
                          }}>Edit artwork</button>}
                        </section>}
                        {content?.contentJson.caption && <p className="design-post-caption">{content.contentJson.caption}</p>}
                        {content?.contentJson.hashtags && content.contentJson.hashtags.length > 0 && <p className="design-post-hashtags">{content.contentJson.hashtags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`).join(" ")}</p>}
                        {content?.request && <details className="design-source-brief"><summary>Original creation brief</summary><p>{content.request}</p></details>}
                        {publishAvailability}
                        {publishingPlatformSelector}
                        {editingDesignId === selectedDesign.id ? <div className="content-editor">
                          <label>Design title<input value={editedTitle} onChange={(event) => setEditedTitle(event.target.value)} /></label>
                          <div className="content-editor-actions"><button type="button" disabled={busy} onClick={() => void saveDesignTitle(selectedDesign)}>Save version</button><button type="button" onClick={() => setEditingDesignId("")}>Cancel</button></div>
                        </div> : <div className="design-history-actions">
                          <button type="button" onClick={() => { setEditingDesignId(selectedDesign.id); setEditedTitle(selectedDesign.title); }}>Rename design</button>
                          <button type="button" onClick={() => void loadHistory(selectedDesign)}>Version history</button>
                        </div>}
                        {historyDesignId === selectedDesign.id && <div className="design-version-list">
                          <h3>Saved versions</h3>
                          {designVersions.length === 0 ? <p>No saved versions yet.</p> : designVersions.map((version) => (
                            <article key={version.id}>
                              <div><strong>Version {version.version}: {version.snapshot.title ?? "Untitled design"}</strong><small>{version.note ?? "Saved"} · {new Date(version.createdAt).toLocaleString()}</small></div>
                              <button type="button" disabled={busy} onClick={() => void restoreDesignVersion(selectedDesign, version)}>Restore</button>
                            </article>
                          ))}
                        </div>}
                        {set.designs.length > 1 && <div className="design-variant-picker" role="group" aria-label="Choose a design style">{set.designs.map((design, index) => {
                          const style = design.title.match(/· (.+) design$/i)?.[1] ?? `Design ${index + 1}`;
                          return <button type="button" key={design.id} aria-pressed={selectedDesign.id === design.id} onClick={() => setSelectedVariants((current) => ({ ...current, [set.id]: design.id }))}>{style}</button>;
                        })}</div>}
                        {postNowFeedback}
                        {error && <p className="form-error" role="alert">{error}</p>}
                      </>}
                      modalActions={<>
                        <button type="button" role="menuitem" disabled={busy || contentLoading || !generatedContentId} onClick={() => void postNow()}>Post now</button>
                        <button type="button" role="menuitem" disabled={busy || contentLoading || !generatedContentId} onClick={() => void toggleScheduleForm()}>Schedule post</button>
                        {selectedDesign.designJson.format !== "video" && (generatedContentId || selectedDesign.designJson.document?.metadata?.prompt) && <button type="button" role="menuitem" disabled={busy || contentLoading} onClick={() => void regenerateSelectedDesign()}>Generate new visual</button>}
                        {generatedContentId && <Link href={`/dashboard/content?edit=${encodeURIComponent(generatedContentId)}`} role="menuitem">Edit content</Link>}
                        <button type="button" role="menuitem" disabled={busy} onClick={() => void duplicate(selectedDesign)}>Duplicate design</button>
                        <button type="button" role="menuitem" onClick={() => toggleFavorite(set.id)}>{favorites.includes(set.id) ? "Remove favorite" : "Add favorite"}</button>
                        <button type="button" role="menuitem" disabled={busy} onClick={() => void remove(set)}>Delete design set</button>
                      </>}
                    />
                  : selectedDesign.previewUrl
                    ? <DesignImagePreview previewUrl={selectedDesign.previewUrl} title={set.title} subtitle={`${selectedDesign.brand.name} · ${selectedDesign.status.toLowerCase()}`} onImageError={(viewerOpen) => void loadDesignDocument(selectedDesign, viewerOpen)} modalDetails={<>
                        <p className="design-post-date">{new Date(selectedDesign.createdAt).toLocaleDateString()} · {set.designs.length} style option{set.designs.length === 1 ? "" : "s"}</p>
                      {scheduleForm}
                      {publishAvailability}
                      {publishingPlatformSelector}
                        {content?.contentJson.caption && <p className="design-post-caption">{content.contentJson.caption}</p>}
                        {content?.contentJson.hashtags?.length ? <p className="design-post-hashtags">{content.contentJson.hashtags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`).join(" ")}</p> : null}
                        {content?.request && <details className="design-source-brief"><summary>Original creation brief</summary><p>{content.request}</p></details>}
                        {postNowFeedback}
                      </>} modalActions={<>
                        <button type="button" role="menuitem" disabled={busy || contentLoading || !generatedContentId} onClick={() => void postNow()}>Post now</button>
                        <button type="button" role="menuitem" disabled={busy || contentLoading || !generatedContentId} onClick={() => void toggleScheduleForm()}>Schedule post</button>
                          <button type="button" role="menuitem" disabled={busy} onClick={() => void loadDesignDocument(selectedDesign)}>Load artwork for editing</button>
                        {generatedContentId && <Link href={`/dashboard/content?edit=${encodeURIComponent(generatedContentId)}`} role="menuitem">Edit content</Link>}
                        <button type="button" role="menuitem" disabled={busy} onClick={() => void duplicate(selectedDesign)}>Duplicate design</button>
                        <button type="button" role="menuitem" onClick={() => toggleFavorite(set.id)}>{favorites.includes(set.id) ? "Remove favorite" : "Add favorite"}</button>
                        <button type="button" role="menuitem" disabled={busy} onClick={() => void remove(set)}>Delete design set</button>
                      </>} />
                    : <div className="design-preview-unavailable">
                        <span>Preview not loaded</span>
                        <button type="button" disabled={busy} onClick={() => void loadDesignDocument(selectedDesign)}>{busy ? "Loading…" : "Load design preview"}</button>
                      </div>}
                {statusLabel !== "draft" && <span className={`design-card-status design-card-status-${statusLabel.replaceAll(" ", "-")}`}>{statusLabel.replace(/^./, (letter) => letter.toUpperCase())}</span>}
                <button type="button" className={`design-favorite ${favorites.includes(set.id) ? "is-favorite" : ""}`} aria-label={favorites.includes(set.id) ? `Remove ${set.title} from favorites` : `Add ${set.title} to favorites`} aria-pressed={favorites.includes(set.id)} onClick={() => toggleFavorite(set.id)}><Heart size={22} fill={favorites.includes(set.id) ? "currentColor" : "none"} aria-hidden="true" /></button>
              </div>
              <div className="design-card-details">
                <h2>{set.title}</h2>
              </div>
            </article>;
          })}
        </div>
      )}
      {!loading && hasMoreDesigns && <div className="design-pagination"><button className="button button-outline" type="button" disabled={loadingMoreDesigns} onClick={() => void loadDesigns({ append: true })}>{loadingMoreDesigns ? "Loading designs…" : "Load more designs"}</button></div>}
      {designs.length > 0 && designs.some((design) => design.designJson.demo) && <p className="demo-banner" role="note">Generated layouts and preview images are currently rendered by the built-in demo design provider.</p>}
    </section>
  );
}
