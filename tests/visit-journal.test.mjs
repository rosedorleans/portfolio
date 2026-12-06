import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setEnvironmentContext } from "@netlify/blobs";
import { BlobsServer } from "@netlify/blobs/server";
import { openVisitStore, readVisits, recordVisit, visitLimit } from "../lib/visit-journal.mjs";
import handleVisit from "../netlify/edge-functions/record-visit.js";
import visitAdmin from "../netlify/functions/visit-admin.mjs";

test("a page opening reaches only the authenticated journal, with three anonymous fields", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "portfolio-visits-"));
  const token = randomUUID();
  const server = new BlobsServer({ directory, token });
  const { address } = await server.start();
  t.after(async () => {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  });
  setEnvironmentContext({
    siteID: "test", deployID: "preview", token, edgeURL: address, uncachedEdgeURL: address, primaryRegion: "eu-central-1",
  });
  const pendingWrites = [];
  const page = new Response("<h1>Portfolio</h1>", { headers: { "content-type": "text/html" } });
  const context = {
    deploy: { context: "production" }, geo: { country: { code: "FR" }, city: "Paris" }, ip: "192.0.2.10",
    next: async () => page, waitUntil: (promise) => pendingWrites.push(promise),
  };
  const adminURL = "https://portfolio.example/admin/visites";
  const adminRequest = () => new Request(adminURL, {
    headers: { authorization: "Basic " + Buffer.from("admin:" + token).toString("base64") },
  });
  delete process.env.VISITS_ADMIN_PASSWORD;
  assert.equal((await visitAdmin(adminRequest(), context)).status, 503);
  process.env.VISITS_ADMIN_PASSWORD = token;
  const anonymousResponse = await visitAdmin(new Request(adminURL), context);
  assert.equal(anonymousResponse.status, 401);
  assert.match(anonymousResponse.headers.get("www-authenticate"), /^Basic /);
  assert.match(anonymousResponse.headers.get("cache-control"), /no-store/);
  const empty = await visitAdmin(adminRequest(), context);
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /Aucune visite/);

  const publicURL = "https://portfolio.example/?contact=personne";
  for (const headers of [{ purpose: "prefetch" }, { dnt: "1" }, { "sec-gpc": "1" }, { "user-agent": "Googlebot/2.1" }]) {
    assert.equal(await handleVisit(new Request(publicURL, { headers }), context), page);
  }
  assert.equal(pendingWrites.length, 0);
  await t.test("US page openings are served without recording a visit", async () => {
    const usContext = { ...context, geo: { country: { code: "US" } } };
    assert.equal(await handleVisit(new Request(publicURL), usContext), page);
    assert.equal(pendingWrites.length, 0);
    assert.deepEqual(await readVisits(openVisitStore(context)), []);
  });
  for (const referer of ["https://www.linkedin.com/in/personne", "https://personne.example/profil?nom=prive"]) {
    const request = new Request(publicURL, { headers: { referer, cookie: "test=prive", "sec-fetch-dest": "document" } });
    assert.equal(await handleVisit(request, context), page);
    await pendingWrites.pop();
  }
  const entries = await readVisits(openVisitStore(context));
  assert.deepEqual(entries.map(({ source }) => source), ["Autre site", "LinkedIn"]);
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), ["country", "minute", "source"]);
    assert.equal(entry.country, "FR");
    assert.ok(Number.isInteger(entry.minute));
  }
  const wrongPassword = new Request(adminURL, { headers: { authorization: "Basic " + Buffer.from("admin:wrong").toString("base64") } });
  assert.equal((await visitAdmin(wrongPassword, context)).status, 401);
  const journal = await visitAdmin(adminRequest(), context);
  assert.equal(journal.status, 200);
  assert.match(journal.headers.get("cache-control"), /no-store/);
  const html = await journal.text();
  assert.match(html, /France/);
  assert.match(html, /LinkedIn/);
  assert.doesNotMatch(html, /personne|192\.0\.2|prive/);

  await t.test("the admin can exclude one browser and include it again", async () => {
    function changePreference(preference, origin = new URL(adminURL).origin) {
      const request = new Request(adminRequest(), { method: "POST", body: new URLSearchParams({ preference }) });
      request.headers.set("origin", origin);
      return request;
    }
    const unauthenticated = changePreference("exclude");
    unauthenticated.headers.delete("authorization");
    assert.equal((await visitAdmin(unauthenticated, context)).status, 401);
    assert.equal((await visitAdmin(changePreference("exclude", "https://other.example"), context)).status, 403);
    assert.equal((await visitAdmin(changePreference("unknown"), context)).status, 400);
    assert.match(html, />Exclure ce navigateur</);
    const excluded = await visitAdmin(changePreference("exclude"), context);
    assert.equal(excluded.status, 303);
    assert.equal(excluded.headers.get("location"), "/admin/visites");
    const setCookie = excluded.headers.get("set-cookie");
    assert.match(setCookie, /Max-Age=31536000/);
    const cookie = setCookie.split(";")[0];
    const marked = adminRequest();
    marked.headers.set("cookie", "other=value; " + cookie);
    assert.match(await (await visitAdmin(marked, context)).text(), />Réinclure ce navigateur</);
    const opening = new Request(publicURL, { headers: { cookie } });
    assert.equal(await handleVisit(opening, context), page);
    assert.equal(pendingWrites.length, 0);
    await handleVisit(new Request(publicURL), context);
    await pendingWrites.pop();
    assert.equal((await readVisits(openVisitStore(context))).length, entries.length + 1);
    const enabled = await visitAdmin(changePreference("include"), context);
    assert.equal(enabled.status, 303);
    assert.ok(enabled.headers.get("set-cookie").startsWith(cookie.split("=")[0] + "=; Max-Age=0;"));
  });
  await t.test("legacy US entries are hidden and cleared on the next retained visit", async () => {
    const store = openVisitStore(context);
    const retained = await readVisits(store);
    const usVisit = { minute: Math.floor(Date.now() / 60000), country: "US", source: "Excluded US source" };
    await store.setJSON("recent", [usVisit]);
    assert.deepEqual(await readVisits(store), []);
    assert.match(await (await visitAdmin(adminRequest(), context)).text(), /Aucune visite/);

    await store.setJSON("recent", [usVisit, ...retained]);
    assert.deepEqual(await readVisits(store), retained);
    const filteredHTML = await (await visitAdmin(adminRequest(), context)).text();
    assert.match(filteredHTML, /France/);
    assert.doesNotMatch(filteredHTML, /Excluded US source|<td>États-Unis<\/td>/);

    await recordVisit(store, usVisit);
    assert.deepEqual(await store.get("recent", { type: "json" }), [usVisit, ...retained]);
    assert.equal(await handleVisit(new Request(publicURL), { ...context, geo: undefined }), page);
    await pendingWrites.pop();
    const stored = await store.get("recent", { type: "json" });
    assert.equal(stored.length, retained.length + 1);
    assert.ok(stored.every(({ country }) => country !== "US"));
    assert.ok(stored.some(({ country }) => country === null));
    assert.ok(retained.every((entry) => stored.some((visit) => JSON.stringify(visit) === JSON.stringify(entry))));
    assert.match(await (await visitAdmin(adminRequest(), context)).text(), /Inconnu/);
  });
  const preview = await visitAdmin(adminRequest(), { deploy: { context: "deploy-preview" } });
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /Aucune visite/);
});

test("a conflicting write is retried and the journal keeps only the latest openings", async () => {
  let etag = 1;
  let data = Array.from({ length: visitLimit }, (_, minute) => ({ minute, source: "Portfolio", country: null }));
  data.push({ minute: 9999, source: "Portfolio", country: "US" });
  const store = {
    async getWithMetadata() { return { data, etag: String(etag) }; },
    async setJSON(key, next, condition) {
      if (condition.onlyIfMatch !== String(etag)) return { modified: false };
      etag++;
      data = next;
      return { modified: true };
    },
  };
  await Promise.all([100, 101].map((minute) => recordVisit(store, { minute, source: "Portfolio", country: null })));
  assert.equal(etag, 3);
  assert.deepEqual(data.map((visit) => visit.minute), Array.from({ length: visitLimit }, (_, index) => 101 - index));
});
