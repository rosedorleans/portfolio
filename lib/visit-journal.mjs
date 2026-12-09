import { getDeployStore, getStore } from "@netlify/blobs";

export const exclusionCookie = "__Host-portfolio-exclude-visits";
const legacyKey = "recent";
const monthPrefix = "months/";
const monthDate = new Intl.DateTimeFormat("en-CA", {
  year: "numeric", month: "2-digit", timeZone: "Europe/Paris",
});

export function isVisitMonth(value) {
  return typeof value === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value);
}

export function getVisitMonth(minute = Math.floor(Date.now() / 60000)) {
  const parts = monthDate.formatToParts(minute * 60000);
  return `${parts.find(({ type }) => type === "year").value}-${parts.find(({ type }) => type === "month").value}`;
}

export function isCountryExcluded(country) {
  return country === "US" || country === "SG";
}

export function isBrowserExcluded(request) {
  const cookies = request.headers.get("cookie") ?? "";
  return cookies.split(";").some((part) => part.trim() === exclusionCookie + "=1");
}

export function openVisitStore(context) {
  const options = { name: "portfolio-visits", consistency: "strong" };
  return context.deploy.context === "production" ? getStore(options) : getDeployStore(options);
}

async function readLegacyVisits(store) {
  const visits = await store.get(legacyKey, { type: "json" });
  return (visits ?? []).filter(({ country }) => !isCountryExcluded(country));
}

export async function listVisitMonths(store) {
  const [legacy, { blobs }] = await Promise.all([
    readLegacyVisits(store), store.list({ prefix: monthPrefix }),
  ]);
  const months = new Set([getVisitMonth(), ...legacy.map(({ minute }) => getVisitMonth(minute))]);
  for (const { key } of blobs) {
    const month = key.slice(monthPrefix.length);
    if (isVisitMonth(month)) months.add(month);
  }
  return [...months].sort().reverse();
}

export async function readVisits(store, month = getVisitMonth()) {
  if (!isVisitMonth(month)) throw new Error("Invalid visit month");
  const [legacy, visits] = await Promise.all([
    readLegacyVisits(store), store.get(monthPrefix + month, { type: "json" }),
  ]);
  // Keep the remaining legacy entries separate: new visits only enter monthly archives.
  return [...legacy, ...(visits ?? [])]
    .filter(({ country, minute }) => !isCountryExcluded(country) && getVisitMonth(minute) === month)
    .sort((a, b) => b.minute - a.minute);
}

export async function recordVisit(store, visit) {
  if (isCountryExcluded(visit.country)) return;
  const journalKey = monthPrefix + getVisitMonth(visit.minute);
  // Two simultaneous openings must not overwrite one another's entries.
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await store.getWithMetadata(journalKey, { type: "json" });
    const visits = [visit, ...(current?.data ?? [])].filter(({ country }) => !isCountryExcluded(country));
    visits.sort((a, b) => b.minute - a.minute);
    const condition = current ? { onlyIfMatch: current.etag } : { onlyIfNew: true };
    const result = await store.setJSON(journalKey, visits, condition);
    if (result.modified) return;
    await new Promise((resolve) => setTimeout(resolve, (10 + Math.random() * 20) * 2 ** attempt));
  }
  throw new Error("Visit journal is busy");
}
