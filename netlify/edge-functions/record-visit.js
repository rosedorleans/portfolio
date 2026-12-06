import { isBrowserExcluded, isCountryExcluded, openVisitStore, recordVisit } from "../../lib/visit-journal.mjs";

const referrerDomains = {
  LinkedIn: ["linkedin.com", "lnkd.in"],
  Instagram: ["instagram.com"],
  Recherche: ["google.fr", "google.com", "bing.com", "duckduckgo.com", "search.yahoo.com", "ecosia.org", "qwant.com"],
  "Réseau social": ["facebook.com", "t.co", "x.com", "youtube.com", "bsky.app", "threads.net"],
};

function visitSource(request) {
  const referrer = request.headers.get("referer");
  if (!referrer) return "Direct ou inconnu";
  try {
    const { hostname, protocol } = new URL(referrer);
    if (protocol !== "https:" && protocol !== "http:") return "Direct ou inconnu";
    if (hostname === new URL(request.url).hostname) return "Portfolio";
    for (const [source, domains] of Object.entries(referrerDomains)) {
      if (domains.some((domain) => hostname === domain || hostname.endsWith("." + domain))) return source;
    }
    return "Autre site";
  } catch {
    return "Direct ou inconnu";
  }
}

export default async function handleVisit(request, context) {
  const response = await context.next({ sendConditionalRequest: true });
  if (isBrowserExcluded(request)) return response;
  const { headers } = request;
  const destination = headers.get("sec-fetch-dest");
  const purpose = [headers.get("purpose"), headers.get("sec-purpose")].join(" ");
  const isPage = response.status === 304 ||
    (response.ok && response.headers.get("content-type")?.startsWith("text/html"));
  if (request.method !== "GET" || !isPage || (destination && destination !== "document") ||
      /prefetch|prerender/i.test(purpose) || /bot\b|crawler|spider|preview/i.test(headers.get("user-agent") ?? "") ||
      headers.get("dnt") === "1" || headers.get("sec-gpc") === "1") return response;

  const code = context.geo?.country?.code;
  if (isCountryExcluded(code)) return response;
  const visit = {
    minute: Math.floor(Date.now() / 60000),
    country: /^[A-Z]{2}$/.test(code ?? "") ? code : null,
    source: visitSource(request),
  };
  // Only these three coarse fields enter storage. The original request stays at the edge.
  context.waitUntil(saveVisit(context, visit));
  return response;
}

async function saveVisit(context, visit) {
  try {
    await recordVisit(openVisitStore(context), visit);
  } catch {
    console.error("Écriture du journal des visites indisponible.");
  }
}

export const config = { path: ["/", "/index.html"], method: "GET", onError: "bypass" };
