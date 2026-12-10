"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Files, MoreHorizontal } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { CompactSelect } from "@/components/compact-select";

type LibraryItem = {
  id: string;
  request: string | null;
  contentJson: {
    format?: string;
    title?: string;
    caption?: string;
    idea?: string;
    pillar?: string;
    firstComment?: string;
    hashtags?: string[];
    platforms?: string[];
    tone?: string;
    language?: string;
    slides?: Array<string | { headline: string; subheading?: string; body?: string }>;
    sections?: string[];
    scenes?: string[];
    posterText?: { headline: string; supportingLine: string; callToAction: string };
    videoBrief?: { durationSeconds: number; storyType: string; visualStyle: string; narration: string; musicMood: string; imageDirection: string; onScreenText: boolean };
    platformCaptions?: Array<{ platform: string; caption: string; hashtags: string[]; hook?: string; title?: string; description?: string; callToAction?: string; altText?: string; bestFormat?: string; formatReason?: string; imageRatio?: string; recommendedTemplate?: string; firstComment?: string }>;
  };
  provider: string;
  status: string;
  createdAt: string;
  brand: { name: string; profile: { country: string | null } | null };
};
type CountrySummary = { country: string; brandCount: number; itemCount: number };
type ContentResponse = { items: LibraryItem[]; countries: CountrySummary[]; configured: boolean };
type BrandOption = { id: string; name: string };
type ContentVersion = {
  id: string;
  version: number;
  note: string | null;
  createdAt: string;
  snapshot: { title?: string; caption?: string; hashtags?: string[] };
};

export function ContentLibraryClient() {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [countries, setCountries] = useState<CountrySummary[]>([]);
  const [selectedCountry, setSelectedCountry] = useState("");
  const [aiConfigured, setAiConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formatFilter, setFormatFilter] = useState("all");
  const [platformFilter, setPlatformFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [brandFilter, setBrandFilter] = useState("all");
  const [brands, setBrands] = useState<BrandOption[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editingId, setEditingId] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editCaption, setEditCaption] = useState("");
  const [editHashtags, setEditHashtags] = useState("");
  const [refinements, setRefinements] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const autoEditId = useRef("");
  const [search, setSearch] = useState("");
  const [historyItemId, setHistoryItemId] = useState("");
  const [historyVersions, setHistoryVersions] = useState<ContentVersion[]>([]);
  const [sortOrder, setSortOrder] = useState("newest");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [openActionsItemId, setOpenActionsItemId] = useState<string | null>(null);

  useEffect(() => {
    if (!openActionsItemId) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Element &&
        event.target.closest("[data-library-menu-id]")?.getAttribute("data-library-menu-id") !== openActionsItemId) {
        setOpenActionsItemId(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenActionsItemId(null);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openActionsItemId]);

  const filteredItems = items.filter((item) => {
    const query = search.trim().toLocaleLowerCase();
    const country = item.brand.profile?.country?.trim() || "Country not set";
    return (!selectedCountry || country === selectedCountry) &&
      (!query || [item.request, item.contentJson.title, item.contentJson.caption, item.brand.name, country,
      ...(item.contentJson.hashtags ?? []), ...(item.contentJson.platforms ?? [])]
      .some((value) => value?.toLocaleLowerCase().includes(query)));
  });
  const visibleItems = [...filteredItems].sort((a, b) => sortOrder === "oldest"
    ? a.createdAt.localeCompare(b.createdAt)
    : sortOrder === "title"
      ? (a.contentJson.title ?? "Untitled content").localeCompare(b.contentJson.title ?? "Untitled content")
      : b.createdAt.localeCompare(a.createdAt));
  const selectedItems = items.filter((item) => selectedIds.includes(item.id));
  const selectedVisibleItems = visibleItems.filter((item) => selectedIds.includes(item.id));
  const allVisibleSelected = visibleItems.length > 0 && selectedVisibleItems.length === visibleItems.length;
  const formatCount = new Set(items.map((item) => item.contentJson.format ?? "content")).size;
  const hasActiveFilters = Boolean(search.trim() || selectedCountry || formatFilter !== "all" ||
    platformFilter !== "all" || statusFilter !== "all" || brandFilter !== "all");

  useEffect(() => {
    const query = new URLSearchParams({
      brandId: brandFilter,
      ...(formatFilter !== "all" ? { format: formatFilter } : {}),
      ...(platformFilter !== "all" ? { platform: platformFilter } : {}),
      ...(statusFilter !== "all" ? { status: statusFilter } : {}),
    });
    Promise.all([
      apiRequest<ContentResponse>(`/api/content?${query}`),
      apiRequest<{ workspaces: Array<{ brands: BrandOption[] }> }>("/api/workspaces"),
    ])
      .then(([response, workspaceData]) => {
        setItems(response.items);
        setCountries(response.countries ?? []);
        setAiConfigured(response.configured);
        setBrands([...new Map(workspaceData.workspaces.flatMap((workspace) => workspace.brands).map((item) => [item.id, item])).values()]);
        setError("");
      })
      .catch((requestError: unknown) => setError(requestError instanceof Error ? requestError.message : "Could not load your content."))
      .finally(() => setLoading(false));
  }, [brandFilter, formatFilter, platformFilter, refreshKey, statusFilter]);

  function beginEdit(item: LibraryItem) {
    setEditingId(item.id);
    setEditTitle(item.contentJson.title ?? "");
    setEditCaption(item.contentJson.caption ?? "");
    setEditHashtags(item.contentJson.hashtags?.join(", ") ?? "");
    setError("");
    setNotice("");
  }

  useEffect(() => {
    const requestedId = new URLSearchParams(window.location.search).get("edit");
    if (!requestedId || requestedId === autoEditId.current) return;
    const item = items.find((candidate) => candidate.id === requestedId);
    if (!item) return;
    autoEditId.current = requestedId;
    const timer = window.setTimeout(() => beginEdit(item), 0);
    return () => window.clearTimeout(timer);
  }, [items]);

  async function saveEdit(itemId: string) {
    setError("");
    try {
      await apiRequest(`/api/content/${itemId}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: editTitle,
          caption: editCaption,
          hashtags: editHashtags.split(",").map((tag) => tag.trim()).filter(Boolean),
        }),
      });
      setEditingId("");
      setNotice("Your content changes have been saved.");
      setRefreshKey((key) => key + 1);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save your content.");
    }
  }

  async function loadHistory(itemId: string) {
    setHistoryItemId(itemId);
    setError("");
    try {
      const response = await apiRequest<{ versions: ContentVersion[] }>(`/api/content/${encodeURIComponent(itemId)}/versions`);
      setHistoryVersions(response.versions);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not load content version history.");
    }
  }

  async function restoreVersion(item: LibraryItem, version: ContentVersion) {
    if (!window.confirm(`Restore content version ${version.version}? The current content will remain in history.`)) return;
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/content/${encodeURIComponent(item.id)}/versions/${version.version}/restore`, { method: "POST" });
      setNotice(`Content version ${version.version} restored.`);
      setRefreshKey((key) => key + 1);
      await loadHistory(item.id);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not restore this content version.");
    }
  }

  async function duplicateItem(itemId: string) {
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/content/${itemId}/duplicate`, { method: "POST" });
      setNotice("A copy of this content was added to your library.");
      setRefreshKey((key) => key + 1);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not duplicate this content.");
    }
  }

  async function deleteItem(itemId: string) {
    if (!window.confirm("Delete this content and its saved design options?")) return;
    setError("");
    setNotice("");
    try {
      await apiRequest<void>(`/api/content/${itemId}`, { method: "DELETE" });
      setNotice("Content and its design options were deleted.");
      setRefreshKey((key) => key + 1);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not delete this content.");
    }
  }

  async function duplicateSelected() {
    const selected = selectedItems;
    if (!selected.length) return;
    setBulkBusy(true);
    setError("");
    setNotice("");
    const results = await Promise.allSettled(selected.map((item) => apiRequest(`/api/content/${encodeURIComponent(item.id)}/duplicate`, { method: "POST" })));
    const succeeded = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - succeeded;
    setSelectedIds([]);
    if (succeeded) {
      setNotice(`${succeeded} ${succeeded === 1 ? "copy was" : "copies were"} added to your library${failed ? `; ${failed} could not be duplicated` : ""}.`);
      setRefreshKey((key) => key + 1);
    }
    if (failed) setError(`${failed} selected ${failed === 1 ? "item could" : "items could"} not be duplicated.`);
    setBulkBusy(false);
  }

  async function deleteSelected() {
    const selected = selectedItems;
    if (!selected.length || !window.confirm(`Delete ${selected.length} selected ${selected.length === 1 ? "item" : "items"} and their saved design options?`)) return;
    setBulkBusy(true);
    setError("");
    setNotice("");
    const results = await Promise.allSettled(selected.map((item) => apiRequest<void>(`/api/content/${encodeURIComponent(item.id)}`, { method: "DELETE" })));
    const succeededIds = selected.filter((_, index) => results[index]?.status === "fulfilled").map((item) => item.id);
    const failedCount = results.length - succeededIds.length;
    setSelectedIds((current) => current.filter((id) => !succeededIds.includes(id)));
    if (succeededIds.length) {
      setNotice(`${succeededIds.length} ${succeededIds.length === 1 ? "item was" : "items were"} deleted${failedCount ? `; ${failedCount} could not be deleted` : ""}.`);
      setRefreshKey((key) => key + 1);
    }
    if (failedCount) setError(`${failedCount} selected ${failedCount === 1 ? "item could" : "items could"} not be deleted.`);
    setBulkBusy(false);
  }

  function clearFilters() {
    setSearch("");
    setSelectedCountry("");
    setFormatFilter("all");
    setPlatformFilter("all");
    setStatusFilter("all");
    setBrandFilter("all");
    setSortOrder("newest");
  }

  async function regenerate(item: LibraryItem, refine = "") {
    setError("");
    setNotice("");
    try {
      await apiRequest("/api/content/generate", {
        method: "POST",
        body: JSON.stringify({
          idea: [item.request, refine].filter(Boolean).join(" — "),
          formats: [item.contentJson.format ?? "post"],
          platforms: item.contentJson.platforms?.length ? item.contentJson.platforms : ["Instagram"],
          tone: "Warm and confident",
          language: "English",
        }),
      });
      setNotice(refine ? "A refined version was created." : "A new version was generated.");
      setRefreshKey((key) => key + 1);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not regenerate this content.");
    }
  }

  return (
    <section className="dashboard-content library-page">
      <header className="library-heading">
        <div>
          <p className="eyebrow">YOUR STUDIO · LIBRARY</p>
          <h1>Content library</h1>
          <p className="dashboard-lead">Ideas, captions, scripts and creative briefs created for your brands.</p>
        </div>
        <Link className="button button-gold library-create-button" href="/dashboard/create">Create content</Link>
      </header>
      {!loading && <div className="library-summary" aria-label="Content library totals">
        <div><span>Items loaded</span><strong>{items.length}</strong></div>
        <div><span>Formats</span><strong>{formatCount}</strong></div>
        <div><span>Brands</span><strong>{countries.reduce((total, country) => total + country.brandCount, 0)}</strong></div>
      </div>}
      {!loading && !aiConfigured && <div className="notice notice-error" role="alert">AI generation is unavailable. Add <code>CLOUDFLARE_ACCOUNT_ID</code> and <code>CLOUDFLARE_API_TOKEN</code>, <code>GROQ_API_KEY</code>, or <code>OPENAI_API_KEY</code> to <code>apps/api/.env</code>, then restart the API.</div>}
      {error && <div className="notice notice-error" role="alert">{error}</div>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      {!loading && countries.length > 0 && <section className="library-country-browser" aria-labelledby="library-country-heading">
        <div className="library-country-heading">
          <div><h2 id="library-country-heading">Browse by country</h2><p>Choose a country to see its saved content and full creative briefs.</p></div>
          {selectedCountry && <button type="button" className="library-country-reset" onClick={() => setSelectedCountry("")}>Show all countries</button>}
        </div>
        <div className="library-country-grid">
          {countries.map((country) => (
            <button
              type="button"
              className={`library-country-card${selectedCountry === country.country ? " is-selected" : ""}`}
              key={country.country}
              aria-pressed={selectedCountry === country.country}
              onClick={() => setSelectedCountry((current) => current === country.country ? "" : country.country)}
            >
              <span>{country.country}</span>
              <strong>{country.itemCount}</strong>
              <small>{country.brandCount} {country.brandCount === 1 ? "brand" : "brands"} · {country.itemCount === 1 ? "item" : "items"}</small>
            </button>
          ))}
        </div>
      </section>}
      <div className="library-toolbar">
        <label className="library-search">Search content<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search title, brief, caption, hashtag or brand" /></label>
        <label>Format<CompactSelect aria-label="Format filter" value={formatFilter} onChange={(event) => setFormatFilter(event.target.value)}><option value="all">All formats</option>{["post", "carousel", "story", "poster", "brochure", "flyer", "thumbnail", "video"].map((format) => <option key={format}>{format}</option>)}</CompactSelect></label>
        <label>Platform<CompactSelect aria-label="Platform filter" value={platformFilter} onChange={(event) => setPlatformFilter(event.target.value)}><option value="all">All platforms</option>{["Instagram", "Facebook", "LinkedIn", "TikTok", "YouTube", "Pinterest", "X"].map((platform) => <option key={platform}>{platform}</option>)}</CompactSelect></label>
        <label>Status<CompactSelect aria-label="Status filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="completed">Completed</option></CompactSelect></label>
        <label>Brand<CompactSelect aria-label="Brand filter" value={brandFilter} onChange={(event) => setBrandFilter(event.target.value)}><option value="all">All brands</option>{brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}</CompactSelect></label>
        <label>Sort by<CompactSelect aria-label="Sort content" value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="title">Title A–Z</option></CompactSelect></label>
      </div>
      {!loading && items.length > 0 && <div className="library-results-bar">
        <label className="library-select-all"><input type="checkbox" checked={allVisibleSelected} onChange={(event) => setSelectedIds((current) => event.target.checked
          ? [...new Set([...current, ...visibleItems.map((item) => item.id)])]
          : current.filter((id) => !visibleItems.some((item) => item.id === id)))} /> Select visible</label>
        <p>{visibleItems.length} {visibleItems.length === 1 ? "item" : "items"}{visibleItems.length !== items.length ? ` shown · ${items.length} loaded` : " loaded"}</p>
        {(search || selectedCountry || formatFilter !== "all" || platformFilter !== "all" || statusFilter !== "all" || brandFilter !== "all" || sortOrder !== "newest") && <button type="button" className="library-clear-filters" onClick={clearFilters}>Clear filters</button>}
      </div>}
      {selectedItems.length > 0 && <div className="library-selection-bar" role="region" aria-label="Selected content actions">
        <strong>{selectedItems.length} selected</strong>
        <div><button type="button" className="button button-primary" disabled={bulkBusy} onClick={() => void duplicateSelected()}>{bulkBusy ? "Working…" : "Duplicate selected"}</button><button type="button" className="button button-outline library-bulk-delete" disabled={bulkBusy} onClick={() => void deleteSelected()}>Delete selected</button><button type="button" className="button button-outline library-selection-clear" disabled={bulkBusy} onClick={() => setSelectedIds([])}>Clear selection</button></div>
      </div>}
      {loading ? <p className="loading-label">Loading your content library…</p> : items.length === 0 && !hasActiveFilters ? (
        <article className="section-empty-state"><span className="section-empty-icon"><Files size={22} aria-hidden="true" /></span><h2>No content saved yet</h2><p>Create a caption, carousel, story or video script to add it to this library.</p><Link className="button button-gold" href="/dashboard/create">Create content</Link></article>
      ) : visibleItems.length === 0 ? (
        <article className="section-empty-state"><h2>No matching content</h2><p>Try a different search or update your filters.</p><button className="button button-outline" type="button" onClick={clearFilters}>Clear filters</button></article>
      ) : (
        <div className="library-card-grid">{visibleItems.map((item) => (
          <article className={`library-item${selectedIds.includes(item.id) ? " is-selected" : ""}${openActionsItemId === item.id ? " is-menu-open" : ""}`} key={item.id}>
            <div className="library-item-type">{(item.contentJson.format ?? "content").slice(0, 1).toUpperCase()}</div>
            <div className="library-item-copy">
              <div className="library-item-badges"><span className="library-badge">{item.contentJson.format ?? "content"}</span><span className="library-badge">{item.provider === "cloudflare" || item.provider === "cloudflare-image" ? "Cloudflare Workers AI" : item.provider === "groq" ? "Groq" : item.provider === "openai" ? "OpenAI" : item.provider === "template" ? "Local template fallback" : item.provider === "media-upload" ? "Imported" : "Legacy"}</span><span className="library-status" data-status={item.status.toLowerCase()}>{item.status.replaceAll("_", " ").toLocaleLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase())}</span></div>
              {editingId === item.id ? (
                <div className="content-editor">
                  <label>Title<input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} /></label>
                  <label>Caption<textarea rows={5} value={editCaption} onChange={(event) => setEditCaption(event.target.value)} /></label>
                  <label>Hashtags<input value={editHashtags} onChange={(event) => setEditHashtags(event.target.value)} /></label>
                  <div className="content-editor-actions"><button type="button" onClick={() => saveEdit(item.id)}>Save changes</button><button type="button" onClick={() => setEditingId("")}>Cancel</button></div>
                </div>
              ) : (
                <>
                  <h2>{item.contentJson.title ?? "Untitled content"}</h2>
                  {(item.contentJson.caption || item.request) && <p>{item.contentJson.caption || `Brief: ${item.request}`}</p>}
                  <div className="library-item-meta"><strong>{item.brand.name}</strong><span>{item.brand.profile?.country?.trim() || "Country not set"}</span><span>{new Date(item.createdAt).toLocaleDateString()}</span></div>
                  {item.contentJson.platforms?.length ? <div className="library-platforms" aria-label="Target platforms">{item.contentJson.platforms.map((platform) => <span key={platform}>{platform}</span>)}</div> : null}
                  <details className="content-detail"><summary>View full content and brief</summary>
                    <p><strong>Brief:</strong> {item.request || "No brief provided"}</p>
                    {item.contentJson.idea && <p><strong>Idea:</strong> {item.contentJson.idea}</p>}
                    {item.contentJson.pillar && <p><strong>Content pillar:</strong> {item.contentJson.pillar}</p>}
                    {item.contentJson.caption && <p><strong>Caption:</strong> {item.contentJson.caption}</p>}
                    {item.contentJson.tone && <p><strong>Tone:</strong> {item.contentJson.tone}</p>}
                    {item.contentJson.language && <p><strong>Language:</strong> {item.contentJson.language}</p>}
                    {item.contentJson.posterText && <p><strong>Creative text:</strong> {item.contentJson.posterText.headline}<br />{item.contentJson.posterText.supportingLine}<br />{item.contentJson.posterText.callToAction}</p>}
                    {item.contentJson.videoBrief && <p><strong>Video brief:</strong> {item.contentJson.videoBrief.storyType}, {item.contentJson.videoBrief.durationSeconds} seconds, {item.contentJson.videoBrief.visualStyle}, {item.contentJson.videoBrief.narration}, {item.contentJson.videoBrief.musicMood}. {item.contentJson.videoBrief.imageDirection}</p>}
                    {item.contentJson.slides?.map((slide, index) => <p key={`slide-${index}`}><strong>Slide {index + 1}:</strong> {typeof slide === "string" ? slide : [slide.headline, slide.subheading, slide.body].filter(Boolean).join(" ")}</p>)}
                    {item.contentJson.sections?.map((section, index) => <p key={`section-${index}`}><strong>Section {index + 1}:</strong> {section}</p>)}
                    {item.contentJson.scenes?.map((scene, index) => <p key={`scene-${index}`}><strong>Scene {index + 1}:</strong> {scene}</p>)}
                    {item.contentJson.platformCaptions?.map((copy) => <p key={copy.platform}>
                      <strong>{copy.platform} copy:</strong> {copy.caption}{copy.hashtags?.length ? ` ${copy.hashtags.join(" ")}` : ""}
                      {copy.hook && <> <br /><strong>Hook:</strong> {copy.hook}</>}
                      {copy.title && <> <br /><strong>Title:</strong> {copy.title}</>}
                      {copy.description && <> <br /><strong>Description:</strong> {copy.description}</>}
                      {copy.callToAction && <> <br /><strong>Call to action:</strong> {copy.callToAction}</>}
                      {copy.altText && <> <br /><strong>Alt text:</strong> {copy.altText}</>}
                      {copy.bestFormat && <> <br /><strong>Recommended format:</strong> {copy.bestFormat}</>}
                      {copy.formatReason && <> <br /><strong>Format rationale:</strong> {copy.formatReason}</>}
                      {copy.imageRatio && <> <br /><strong>Image ratio:</strong> {copy.imageRatio}</>}
                      {copy.recommendedTemplate && <> <br /><strong>Recommended template:</strong> {copy.recommendedTemplate}</>}
                      {copy.firstComment && <> <br /><strong>First comment:</strong> {copy.firstComment}</>}
                    </p>)}
                    <p><strong>Hashtags:</strong> {item.contentJson.hashtags?.join(" ") || "None"}</p>
                    <p><strong>Platforms:</strong> {item.contentJson.platforms?.join(", ") || "Not set"}</p>
                    {item.contentJson.firstComment && <p><strong>First comment:</strong> {item.contentJson.firstComment}</p>}
                  </details>
                  {historyItemId === item.id && <div className="content-version-list">
                    <h3>Saved versions</h3>
                    {historyVersions.length === 0 ? <p>No saved versions yet.</p> : historyVersions.map((version) => (
                      <article key={version.id}>
                        <div>
                          <strong>Version {version.version}: {version.snapshot.title ?? "Untitled content"}</strong>
                          <p>{version.snapshot.caption ?? ""}</p>
                          <small>{version.note ?? "Saved"} · {new Date(version.createdAt).toLocaleString()}</small>
                        </div>
                        <button type="button" onClick={() => void restoreVersion(item, version)}>Restore</button>
                      </article>
                    ))}
                  </div>}
                  <label className="library-refine">Refinement <input value={refinements[item.id] ?? ""} onChange={(event) => setRefinements((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="e.g. shorter, more premium" /></label>
                </>
              )}
            </div>
            <div className="library-item-controls">
              <label className="library-item-select"><input type="checkbox" checked={selectedIds.includes(item.id)} aria-label={`Select ${item.contentJson.title ?? "content item"}`} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...new Set([...current, item.id])] : current.filter((id) => id !== item.id))} /></label>
              <div className="library-item-actions-menu" data-library-menu-id={item.id}>
                <button
                  type="button"
                  className="library-item-actions-trigger"
                  aria-label={`Actions for ${item.contentJson.title ?? "content item"}`}
                  aria-haspopup="menu"
                  aria-expanded={openActionsItemId === item.id}
                  aria-controls={openActionsItemId === item.id ? `library-actions-${item.id}` : undefined}
                  onClick={() => setOpenActionsItemId((current) => current === item.id ? null : item.id)}
                ><MoreHorizontal size={20} aria-hidden="true" /></button>
                {openActionsItemId === item.id && <div className="library-item-actions-popover" id={`library-actions-${item.id}`} role="menu" aria-label="Content actions">
                  <strong>Content actions</strong>
                  <button type="button" role="menuitem" onClick={() => { setOpenActionsItemId(null); beginEdit(item); }}>Edit</button>
                  <button type="button" role="menuitem" onClick={() => { setOpenActionsItemId(null); void duplicateItem(item.id); }}>Duplicate</button>
                  <button type="button" role="menuitem" onClick={() => { setOpenActionsItemId(null); void loadHistory(item.id); }}>Version history</button>
                  <button type="button" role="menuitem" disabled={!refinements[item.id]?.trim()} onClick={() => { setOpenActionsItemId(null); void regenerate(item, refinements[item.id]); }}>Refine</button>
                  <button type="button" role="menuitem" onClick={() => { setOpenActionsItemId(null); void regenerate(item); }}>Regenerate</button>
                  <button type="button" role="menuitem" onClick={() => { setOpenActionsItemId(null); void deleteItem(item.id); }}>Delete</button>
                </div>}
              </div>
            </div>
            {item.contentJson.hashtags && <div className="library-tags">{item.contentJson.hashtags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
          </article>
        ))}</div>
      )}
    </section>
  );
}
