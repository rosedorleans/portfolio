import { getDeployStore, getStore } from "@netlify/blobs";

export const visitLimit = 100;
export const exclusionCookie = "__Host-portfolio-exclude-visits";
const journalKey = "recent";

export function isBrowserExcluded(request) {
  const cookies = request.headers.get("cookie") ?? "";
  return cookies.split(";").some((part) => part.trim() === exclusionCookie + "=1");
}

export function openVisitStore(context) {
  const options = { name: "portfolio-visits", consistency: "strong" };
  return context.deploy.context === "production" ? getStore(options) : getDeployStore(options);
}

export function readVisits(store) {
  return store.get(journalKey, { type: "json" });
}

export async function recordVisit(store, visit) {
  // Two simultaneous openings must not overwrite one another's entries.
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await store.getWithMetadata(journalKey, { type: "json" });
    const visits = [visit, ...(current?.data ?? [])];
    visits.sort((a, b) => b.minute - a.minute);
    const condition = current ? { onlyIfMatch: current.etag } : { onlyIfNew: true };
    const result = await store.setJSON(journalKey, visits.slice(0, visitLimit), condition);
    if (result.modified) return;
    await new Promise((resolve) => setTimeout(resolve, (10 + Math.random() * 20) * 2 ** attempt));
  }
  throw new Error("Visit journal is busy");
}
