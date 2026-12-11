"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "@/lib/api";

type Site = {
  siteId: string;
  name: string;
  url: string | null;
  isActive: boolean;
  createdAt: string;
};

export function SiteSettingsPanel() {
  const [sites, setSites] = useState<Site[]>([]);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    apiRequest<{ sites: Site[] }>("/api/sites")
      .then(({ sites: workspaceSites }) => {
        if (active) {
          setSites(workspaceSites);
          const savedSiteId = window.localStorage.getItem("united-technologies.siteId");
          if (!savedSiteId && workspaceSites[0]?.isActive) {
            window.localStorage.setItem("united-technologies.siteId", workspaceSites[0].siteId);
          }
        }
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "Could not load sites.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function createSite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const { site } = await apiRequest<{ site: Site }>("/api/sites", {
        method: "POST",
        body: JSON.stringify({ name, url: url.trim() || null }),
      });
      setSites((current) => [...current, site]);
      window.localStorage.setItem("united-technologies.siteId", site.siteId);
      setName("");
      setUrl("");
      setNotice("Site added. Its Site ID will remain stable for this workspace.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not add this site.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleSite(site: Site) {
    setError("");
    setNotice("");
    try {
      const { site: updated } = await apiRequest<{ site: Site }>(`/api/sites/${encodeURIComponent(site.siteId)}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !site.isActive }),
      });
      setSites((current) => current.map((item) => item.siteId === updated.siteId ? updated : item));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not update this site.");
    }
  }

  return (
    <section className="account-settings-page">
      <header className="account-settings-heading">
        <p className="eyebrow">WORKSPACE SITES</p>
        <h2>Sites</h2>
        <p className="dashboard-lead">Register each website once. Content and media can then be associated with its permanent Site ID.</p>
      </header>
      <form className="account-settings-card" onSubmit={(event) => void createSite(event)}>
        <div><h3>Add a site</h3><p>Each site belongs to this workspace and shares its tenant database with workspace members.</p></div>
        <label>Site name<input required maxLength={191} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>Website URL<input type="url" maxLength={2048} placeholder="https://example.com" value={url} onChange={(event) => setUrl(event.target.value)} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        {notice && <p className="form-success" role="status">{notice}</p>}
        <button className="button button-gold" type="submit" disabled={saving}>{saving ? "Adding site…" : "Add site"}</button>
      </form>
      <div className="account-settings-card">
        <div><h3>Registered sites</h3><p>Site IDs are not deleted when a site is deactivated.</p></div>
        {loading ? <p className="loading-label">Loading sites…</p> : sites.length ? (
          <ul className="site-settings-list">
            {sites.map((site) => (
              <li key={site.siteId}>
                <div>
                  <strong>{site.name}</strong>
                  {site.url && <a href={site.url} target="_blank" rel="noreferrer">{site.url}</a>}
                  <code>{site.siteId}</code>
                  <span>{site.isActive ? "Active" : "Inactive"}</span>
                </div>
                <button className="button button-outline" type="button" onClick={() => void toggleSite(site)}>
                  {site.isActive ? "Deactivate" : "Reactivate"}
                </button>
              </li>
            ))}
          </ul>
        ) : <p>No sites registered yet.</p>}
      </div>
    </section>
  );
}
