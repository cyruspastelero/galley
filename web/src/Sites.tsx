import { useEffect, useState } from "react";
import { confluence, onSitesChanged, type Sites } from "./confluence";
import { message } from "./model";

/**
 * Which Confluence site a panel is about. The docs may say. If they do not and several sites are connected, `site` stays
 * undefined until the reader picks one. The choice lives as long as the panel, so it is never carried over to another doc.
 */
export function useSites() {
  const [known, setKnown] = useState<Sites>();
  const [picked, pick] = useState<string>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    confluence.sites().then(
      (sites) => {
        if (active) setKnown(sites);
      },
      (reason) => {
        if (active) setError(message(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  useEffect(() => onSitesChanged(() => setAttempt((count) => count + 1)), []);
  const sites = known?.sites ?? [];
  // It may have been disconnected since.
  const own = picked && sites.includes(picked) ? picked : undefined;
  const several = sites.length > 1;
  return {
    sites,
    several,
    site: known?.isFixed ? (known.site ?? undefined) : (own ?? known?.site ?? undefined),
    isFixed: !!known?.isFixed,
    isLoaded: !!known,
    /** Several are connected, and nothing says which one this is for. */
    isOpen: several && !known?.isFixed && !own && !known?.site,
    pick,
    error,
    reload: () => setAttempt((count) => count + 1),
  };
}

export function SiteField({ sites, site, pick, disabled }: { sites: readonly string[]; site?: string; pick: (site: string) => void; disabled?: boolean }) {
  return (
    <label className="site-field">
      Confluence site
      <select name="site" value={site ?? ""} disabled={disabled} onChange={(event) => event.target.value && pick(event.target.value)}>
        {!site && <option value="">Choose a site</option>}
        {/* A doc can belong to a site that is not connected. */}
        {[...sites, ...(site && !sites.includes(site) ? [site] : [])].map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
