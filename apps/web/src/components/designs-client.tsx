"use client";

import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Star } from "lucide-react";
import type { DesignDocument, DesignLayer } from "@united-technologies/shared/design-document";
import { apiRequest } from "@/lib/api";
import { CompactSelect } from "@/components/compact-select";
import { DesignDocumentPreview, DesignImagePreview } from "@/components/design-document-preview";
import { getDateTimeInputValue, getTimezoneLabel, localDateTimeToIso } from "@/lib/timezone";

type Design = {
  id: string;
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

type BrandOption = { id: string; name: string };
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
type DesignVersion = {
  id: string;
  version: number;
  note: string | null;
  createdAt: string;
  snapshot: { title?: string; status?: string };
};
const favoritesStorageKey = "united-technologies.design-favorites";

function textLayers(document: DesignDocument): Array<{ id: string; text: string; page: number; name: string }> {
  const layers: Array<{ id: string; text: string; page: number; name: string }> = [];
  const visit = (items: DesignLayer[], page: number) => items.forEach((layer) => {
    if (layer.type === "text") layers.push({ id: layer.id, text: layer.text, page, name: layer.name ?? layer.id.replaceAll("-", " ") });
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

function designPlatforms(design: Design, content: GeneratedContent) {
  const platforms = design.designJson.platforms?.length
    ? design.designJson.platforms
    : content.contentJson.platforms?.length
      ? content.contentJson.platforms
      : ["Instagram"];
  return [...new Set(platforms)];
}

function designCaption(content: GeneratedContent, platform: string) {
  return content.contentJson.platformCaptions?.find((item) => item.platform === platform)?.caption
    ?? content.contentJson.caption
    ?? "";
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
  })).sort((left, right) => right.designs[0]!.createdAt.localeCompare(left.designs[0]!.createdAt));
}

export function DesignsClient() {
  const [designs, setDesigns] = useState<Design[]>([]);
  const [contentById, setContentById] = useState<Record<string, GeneratedContent>>({});
  const [format, setFormat] = useState("all");
  const [status, setStatus] = useState("all");
  const [brandFilter, setBrandFilter] = useState("active");
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState("all");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sortOrder, setSortOrder] = useState("newest");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>({});
  const [previewDocumentId, setPreviewDocumentId] = useState("");
  const [brands, setBrands] = useState<BrandOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [contentLoading, setContentLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [contentLoadError, setContentLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [historyDesignId, setHistoryDesignId] = useState("");
  const [designVersions, setDesignVersions] = useState<DesignVersion[]>([]);
  const [editingDesignId, setEditingDesignId] = useState("");
  const [editedTitle, setEditedTitle] = useState("");
  const [editingCopyId, setEditingCopyId] = useState("");
  const [editedDocument, setEditedDocument] = useState<DesignDocument | null>(null);
  const [schedulingDesignId, setSchedulingDesignId] = useState("");
  const [scheduleDateTime, setScheduleDateTime] = useState("");
  const [scheduleMinimum, setScheduleMinimum] = useState("");
  const [scheduleError, setScheduleError] = useState("");
  const [scheduleConfirmation, setScheduleConfirmation] = useState("");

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

  const loadDesigns = useCallback(async (selectedBrand = brandFilter) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ summary: "true" });
      if (selectedBrand !== "active") params.set("brandId", selectedBrand);
      const filter = `?${params}`;
      setContentLoadError("");
      setContentLoading(true);
      const contentRequest = apiRequest<{ items: GeneratedContent[] }>(`/api/content${filter}`)
        .then((response) => setContentById(Object.fromEntries(response.items.map((item) => [item.id, item]))))
        .catch((requestError: unknown) => setContentLoadError(requestError instanceof Error ? requestError.message : "Could not load related post details."))
        .finally(() => setContentLoading(false));
      const response = await apiRequest<{ designs: Design[] }>(`/api/designs${filter}`);
      setDesigns(response.designs);
      void contentRequest;
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load designs.");
    } finally {
      setLoading(false);
    }
  }, [brandFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadDesigns(), 0);
    return () => window.clearTimeout(timer);
  }, [loadDesigns]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      apiRequest<{ workspaces: Array<{ id: string; brands: BrandOption[] }> }>("/api/workspaces")
        .then((response) => {
          const workspaceId = window.localStorage.getItem("united-technologies.workspaceId");
          setBrands(response.workspaces.find((workspace) => workspace.id === workspaceId)?.brands ?? []);
        })
        .catch((requestError: unknown) => setError(requestError instanceof Error ? requestError.message : "Could not load brands."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const formats = useMemo(() => [...new Set(designs.map((design) => design.designJson.format ?? "Other"))].sort(), [designs]);
  const platforms = useMemo(() => [...new Set(designs.flatMap((design) => design.designJson.platforms ?? []))].sort(), [designs]);
  const designSets = useMemo(() => groupDesigns(designs), [designs]);
  const visibleSets = useMemo(() => designSets.filter((set) => {
    const design = set.designs[0]!;
    const designFormat = design.designJson.format ?? "Other";
    const searchText = `${set.title} ${design.brand.name} ${design.designJson.platforms?.join(" ") ?? ""}`.toLowerCase();
    return (format === "all" || designFormat === format)
      && (status === "all" || design.status.toLowerCase() === status)
      && (platform === "all" || set.designs.some((item) => item.designJson.platforms?.includes(platform)))
      && (!query.trim() || searchText.includes(query.trim().toLowerCase()))
      && (!favoritesOnly || favorites.includes(set.id));
  }).sort((left, right) => {
    if (sortOrder === "oldest") return left.designs[0]!.createdAt.localeCompare(right.designs[0]!.createdAt);
    if (sortOrder === "title") return left.title.localeCompare(right.title);
    return right.designs[0]!.createdAt.localeCompare(left.designs[0]!.createdAt);
  }), [designSets, format, status, platform, query, favoritesOnly, favorites, sortOrder]);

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
      setNotice("Artwork copy saved as a new design version.");
      if (historyDesignId === design.id) await loadHistory(design);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the artwork copy.");
    } finally {
      setBusyId("");
    }
  }

  async function scheduleSavedDesign(event: FormEvent<HTMLFormElement>, design: Design, content: GeneratedContent) {
    event.preventDefault();
    setScheduleError("");
    setNotice("");

    const scheduledAt = localDateTimeToIso(scheduleDateTime, design.brand.timezone);
    if (!scheduledAt) {
      setScheduleError("Choose a valid date and time in the brand time zone.");
      return;
    }
    if (new Date(scheduledAt) <= new Date()) {
      setScheduleError("Choose a future date and time.");
      return;
    }

    const platforms = designPlatforms(design, content);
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
          timezone: design.brand.timezone,
        }),
      });
      const scheduleLabel = new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: design.brand.timezone,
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
      <p className="eyebrow">YOUR STUDIO · LIBRARY</p>
      <h1>Saved designs</h1>
      <p className="dashboard-lead">Review, edit, and restore your saved brand designs.</p>
      <div className="design-library-toolbar">
        <label className="design-search"><span>Search designs</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name, brand, or platform" /></label>
        <label>Format<CompactSelect aria-label="Format filter" value={format} onChange={(event) => setFormat(event.target.value)}><option value="all">All formats</option>{formats.map((item) => <option key={item} value={item}>{item}</option>)}</CompactSelect></label>
        <label>Status<CompactSelect aria-label="Status filter" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All statuses</option>{[...new Set(designs.map((design) => design.status.toLowerCase()))].sort().map((item) => <option key={item} value={item}>{item.replace(/^./, (letter) => letter.toUpperCase())}</option>)}</CompactSelect></label>
        <label>Platform<CompactSelect aria-label="Platform filter" value={platform} onChange={(event) => setPlatform(event.target.value)}><option value="all">All platforms</option>{platforms.map((item) => <option key={item} value={item}>{item}</option>)}</CompactSelect></label>
        <label>Brand<CompactSelect aria-label="Brand filter" value={brandFilter} onChange={(event) => setBrandFilter(event.target.value)}><option value="active">Current brand</option><option value="all">All brands</option>{brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</CompactSelect></label>
        <label>Sort by<CompactSelect aria-label="Sort designs" value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}><option value="newest">Recently saved</option><option value="oldest">Oldest first</option><option value="title">Title A-Z</option></CompactSelect></label>
        <label className="design-favorites-filter"><input type="checkbox" checked={favoritesOnly} onChange={(event) => setFavoritesOnly(event.target.checked)} /> Favorites only</label>
      </div>
      <div className="design-library-summary"><span><strong>{visibleSets.length}</strong> design sets <span className="design-summary-divider">/</span> {designs.length} saved designs</span>{(query || format !== "all" || status !== "all" || platform !== "all" || favoritesOnly) && <button type="button" onClick={() => { setQuery(""); setFormat("all"); setStatus("all"); setPlatform("all"); setFavoritesOnly(false); }}>Clear filters</button>}</div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {contentLoadError && <p className="form-error" role="alert">Related post details could not be loaded: {contentLoadError}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      {loading ? <p role="status">Loading designs…</p> : designs.length === 0 ? (
        <article className="section-empty-state"><h2>No designs saved yet</h2><p>Create a post or campaign asset to save its design variations here.</p><Link className="button button-gold" href="/dashboard/create">Create content</Link></article>
      ) : visibleSets.length === 0 ? (
        <article className="section-empty-state"><h2>No designs match these filters.</h2><p>Choose another format or status.</p></article>
      ) : (
        <div className="design-grid">
          {visibleSets.map((set) => {
            const selectedDesign = set.designs.find((design) => design.id === selectedVariants[set.id]) ?? set.designs[0]!;
            const busy = busyId === set.id || busyId === selectedDesign.id;
            const generatedContentId = selectedDesign.designJson.generatedContentId;
            const content = generatedContentId ? contentById[generatedContentId] : undefined;
            const selectedDocument = selectedDesign.designJson.document;
            const editableText = selectedDocument ? textLayers(selectedDocument) : [];
            const toggleScheduleForm = () => {
              const opening = schedulingDesignId !== selectedDesign.id;
              setSchedulingDesignId(opening ? selectedDesign.id : "");
              const minimumDate = opening ? new Date(Date.now() + 2 * 60_000) : null;
              setScheduleMinimum(minimumDate ? getDateTimeInputValue(minimumDate, selectedDesign.brand.timezone) : "");
              setScheduleDateTime(minimumDate
                ? getDateTimeInputValue(new Date(minimumDate.getTime() + 13 * 60_000), selectedDesign.brand.timezone)
                : "");
              setScheduleError("");
              setScheduleConfirmation("");
              setError("");
              setNotice("");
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
                <h3>Schedule this design</h3>
                <p>Choose when to publish this saved design with its source post caption.</p>
                {scheduleError && <p className="form-error" role="alert">{scheduleError}</p>}
                <label className="refine-input">Schedule for
                  <input
                    type="datetime-local"
                    required
                    min={scheduleMinimum}
                    value={scheduleDateTime}
                    onChange={(event) => setScheduleDateTime(event.target.value)}
                  />
                  <small>Time shown in {getTimezoneLabel(selectedDesign.brand.timezone)}.</small>
                </label>
                <p>Platforms: {designPlatforms(selectedDesign, content).join(", ")}</p>
                <div className="content-editor-actions">
                  <button type="submit" disabled={busy}>{busy ? "Scheduling…" : "Schedule post"}</button>
                  <button type="button" disabled={busy} onClick={() => setSchedulingDesignId("")}>Cancel</button>
                </div>
              </form>
            ) : generatedContentId && contentLoading ? (
              <p className="design-schedule-feedback" role="status">Loading the source post details…</p>
            ) : generatedContentId ? (
              <div className="design-schedule-feedback" role="alert">
                <p>The source post details are unavailable, so this design cannot be scheduled yet.</p>
                <button type="button" onClick={() => void loadDesigns()}>Retry loading</button>
              </div>
            ) : (
              <div className="design-schedule-feedback">
                <p>This saved design has no linked post or caption. Create or link post content before scheduling.</p>
                <Link href="/dashboard/create">Create content</Link>
              </div>
            ) : null;
            return <article className="design-card" key={set.id}>
              <div className="design-card-preview">
                {selectedDesign.designJson.document
                  ? <DesignDocumentPreview
                      document={selectedDesign.designJson.document}
                      title={set.title}
                      compact
                      open={previewDocumentId === selectedDesign.id}
                      onOpenChange={(open) => setPreviewDocumentId(open ? selectedDesign.id : "")}
                      subtitle={`${selectedDesign.brand.name} · ${selectedDesign.status.toLowerCase()}${selectedDesign.templateId ? " · Template applied" : ""}`}
                      modalDetails={<>
                        <p className="design-post-date">{new Date(selectedDesign.createdAt).toLocaleDateString()} · {set.designs.length} style option{set.designs.length === 1 ? "" : "s"}</p>
                        {selectedDocument && editableText.length > 0 && <section className="design-copy-editor">
                          {editingCopyId === selectedDesign.id && editedDocument ? <>
                            <h3>Edit artwork text</h3>
                            <p>Change the copy over the generated artwork. Each save creates a restorable design version.</p>
                            {textLayers(editedDocument).map((layer) => (
                              <label key={`${layer.page}-${layer.id}`}>Page {layer.page + 1} · {layer.name}
                                <textarea rows={layer.text.length > 70 ? 3 : 2} value={layer.text} onChange={(event) => setEditedDocument((current) => current ? replaceDesignText(current, layer.id, event.target.value) : current)} />
                              </label>
                            ))}
                            <div className="content-editor-actions"><button type="button" disabled={busy} onClick={() => void saveArtworkText(selectedDesign)}>Save artwork text</button><button type="button" onClick={() => { setEditingCopyId(""); setEditedDocument(null); }}>Cancel</button></div>
                          </> : <button type="button" onClick={() => { setEditingCopyId(selectedDesign.id); setEditedDocument(selectedDocument); }}>Edit artwork text</button>}
                        </section>}
                        {content?.contentJson.caption && <p className="design-post-caption">{content.contentJson.caption}</p>}
                        {content?.contentJson.hashtags && content.contentJson.hashtags.length > 0 && <p className="design-post-hashtags">{content.contentJson.hashtags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`).join(" ")}</p>}
                        {content?.request && <details className="design-source-brief"><summary>Original creation brief</summary><p>{content.request}</p></details>}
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
                        {error && <p className="form-error" role="alert">{error}</p>}
                      </>}
                      modalActions={<>
                        {generatedContentId && <Link href={`/dashboard/content?edit=${encodeURIComponent(generatedContentId)}`} role="menuitem">Edit content</Link>}
                        <button type="button" role="menuitem" disabled={busy} onClick={() => void duplicate(selectedDesign)}>Duplicate design</button>
                        <button type="button" role="menuitem" onClick={() => toggleFavorite(set.id)}>{favorites.includes(set.id) ? "Remove favorite" : "Add favorite"}</button>
                        <button type="button" role="menuitem" disabled={busy} onClick={() => void remove(set)}>Delete design set</button>
                      </>}
                    />
                  : selectedDesign.previewUrl
                    ? <DesignImagePreview previewUrl={selectedDesign.previewUrl} title={set.title} subtitle={`${selectedDesign.brand.name} · ${selectedDesign.status.toLowerCase()}`} onImageError={(viewerOpen) => void loadDesignDocument(selectedDesign, viewerOpen)} modalDetails={<>
                        <p className="design-post-date">{new Date(selectedDesign.createdAt).toLocaleDateString()} · {set.designs.length} style option{set.designs.length === 1 ? "" : "s"}</p>
                        {content?.contentJson.caption && <p className="design-post-caption">{content.contentJson.caption}</p>}
                        {content?.contentJson.hashtags?.length ? <p className="design-post-hashtags">{content.contentJson.hashtags.map((tag) => tag.startsWith("#") ? tag : `#${tag}`).join(" ")}</p> : null}
                        {content?.request && <details className="design-source-brief"><summary>Original creation brief</summary><p>{content.request}</p></details>}
                      </>} modalActions={<>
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
                <span className="design-card-status">{selectedDesign.status}</span>
                <button type="button" className={`design-favorite ${favorites.includes(set.id) ? "is-favorite" : ""}`} aria-label={favorites.includes(set.id) ? `Remove ${set.title} from favorites` : `Add ${set.title} to favorites`} aria-pressed={favorites.includes(set.id)} onClick={() => toggleFavorite(set.id)}><Star size={16} fill={favorites.includes(set.id) ? "currentColor" : "none"} aria-hidden="true" /></button>
              </div>
              <div className="design-card-details">
                <div className="design-card-title-row"><div><h2>{set.title}</h2><p>{selectedDesign.brand.name}</p></div><span className="design-variant-count">{set.designs.length} {set.designs.length === 1 ? "version" : "versions"}</span></div>
                <div className="design-card-meta"><span>{selectedDesign.designJson.format ?? "Design"}</span>{selectedDesign.designJson.platforms?.slice(0, 2).map((item) => <span key={item}>{item}</span>)}<time dateTime={selectedDesign.createdAt}>{new Date(selectedDesign.createdAt).toLocaleDateString()}</time></div>
                {content?.contentJson.title && content.contentJson.title !== set.title && <p className="design-card-source-title">From post: {content.contentJson.title}</p>}
                <details className="design-origin-summary">
                  <summary>Creation brief</summary>
                  {content?.request ? <p>{content.request}</p> : <p>Source prompt is not available for this saved design.</p>}
                  {generatedContentId && <Link href={`/dashboard/content?edit=${encodeURIComponent(generatedContentId)}`}>View source post</Link>}
                </details>
                <div className="design-card-actions">
                  <button type="button" className="button button-gold" disabled={busy || contentLoading || !generatedContentId} onClick={toggleScheduleForm}>
                    {contentLoading && generatedContentId ? "Loading post…" : schedulingDesignId === selectedDesign.id ? "Close scheduler" : "Schedule post"}
                  </button>
                  {!generatedContentId && <span>This design needs a linked post and caption before it can be scheduled.</span>}
                  {generatedContentId && !content && !contentLoading && <span>Post details could not be loaded. Retry to schedule this design.</span>}
                </div>
                {scheduleForm}
              </div>
            </article>;
          })}
        </div>
      )}
      {designs.length > 0 && designs.some((design) => design.designJson.demo) && <p className="demo-banner" role="note">Generated layouts and preview images are currently rendered by the built-in demo design provider.</p>}
    </section>
  );
}
