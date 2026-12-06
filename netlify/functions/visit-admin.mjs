import { createHash, timingSafeEqual } from "node:crypto";
import { exclusionCookie, isBrowserExcluded, openVisitStore, readVisits, visitLimit } from "../../lib/visit-journal.mjs";

const countryNames = new Intl.DisplayNames("fr", { type: "region" });
const visitDate = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris",
});
const visitTime = new Intl.DateTimeFormat("fr-FR", {
  hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris",
});

function reply(body, status, headers = {}) {
  return new Response(body, { status, headers: {
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  } });
}

function authorized(header, password) {
  const match = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(header ?? "");
  if (!match) return false;
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(Buffer.from(match[1], "base64")), digest("admin:" + password));
}

function escapeText(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function renderJournal(visits, excluded) {
  const rows = visits.map(({ minute, country, source }) => {
    const timestamp = minute * 60000;
    const countryName = country ? countryNames.of(country) : "Inconnu";
    return `<tr><td>${visitDate.format(timestamp)}</td><td>${visitTime.format(timestamp)}</td>
      <td>${escapeText(countryName)}</td><td>${escapeText(source)}</td></tr>`;
  }).join("");

  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Journal des visites · Rose Dorléans</title>
    <link rel="icon" href="/assets/images/favicon.png">
    <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/visit-admin.css">
  </head>
  <body>
    <main class="journal">
      <p class="eyebrow">Rose Dorléans / Backoffice</p>
      <header><h1>Journal des visites</h1><a href="/admin/visites">Actualiser</a></header>
      <form class="journal-preference" action="/admin/visites" method="post">
        <span>Exclusion de ce navigateur <strong>${excluded ? "activée" : "désactivée"}</strong></span>
        <button type="submit" name="preference" value="${excluded ? "include" : "exclude"}">${excluded ? "Réinclure ce navigateur" : "Exclure ce navigateur"}</button>
      </form>
      <p>Les ${visitLimit} dernières ouvertures du portfolio hors États-Unis. Heures de Paris.</p>
      ${visits.length ? `<div class="journal-scroll" role="region" aria-label="Dernières ouvertures" tabindex="0"><table>
        <thead><tr><th scope="col">Date</th><th scope="col">Heure</th><th scope="col">Pays estimé</th><th scope="col">Provenance</th></tr></thead>
        <tbody>${rows}</tbody></table></div>` : '<p class="journal-empty">Aucune visite enregistrée pour le moment.</p>'}
    </main>
  </body>
</html>`;
}

export default async function visitAdmin(request, context) {
  if (request.method !== "GET" && request.method !== "POST") return reply("Méthode non autorisée.", 405, { Allow: "GET, POST" });
  const password = process.env.VISITS_ADMIN_PASSWORD;
  if (!password) return reply("Le backoffice est en attente de configuration.", 503);
  if (!authorized(request.headers.get("authorization"), password)) {
    return reply("Connexion requise.", 401, { "WWW-Authenticate": 'Basic realm="Visites du portfolio", charset="UTF-8"' });
  }
  if (request.method === "POST") {
    if (request.headers.get("origin") !== new URL(request.url).origin) return reply("Origine non autorisée.", 403);
    const preference = new URLSearchParams(await request.text()).get("preference");
    if (preference !== "include" && preference !== "exclude") return reply("Préférence inconnue.", 400);
    const value = preference === "exclude" ? "1; Max-Age=31536000" : "; Max-Age=0";
    return reply(null, 303, {
      Location: "/admin/visites",
      "Set-Cookie": `${exclusionCookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax`,
    });
  }
  try {
    const visits = await readVisits(openVisitStore(context));
    return reply(renderJournal(visits ?? [], isBrowserExcluded(request)), 200, { "Content-Type": "text/html; charset=utf-8" });
  } catch {
    return reply("Le journal est temporairement indisponible. Réessayez dans un instant.", 503);
  }
}

export const config = { path: "/admin/visites" };
