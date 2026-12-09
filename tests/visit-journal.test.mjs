import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setEnvironmentContext } from "@netlify/blobs";
import { BlobsServer } from "@netlify/blobs/server";
import { getVisitMonth, listVisitMonths, openVisitStore, readVisits, recordVisit } from "../lib/visit-journal.mjs";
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
  const adminRequest = (month) => new Request(month ? `${adminURL}?month=${encodeURIComponent(month)}` : adminURL, {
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
  await t.test("US and Singapore page openings are served without recording a visit", async () => {
    for (const code of ["US", "SG"]) {
      const excludedContext = { ...context, geo: { country: { code } } };
      assert.equal(await handleVisit(new Request(publicURL), excludedContext), page);
      assert.equal(pendingWrites.length, 0);
      assert.deepEqual(await readVisits(openVisitStore(context)), []);
    }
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
  await t.test("legacy visits remain in their month without duplicating or including excluded countries", async () => {
    const store = openVisitStore(context);
    const minute = Date.parse("2020-01-15T12:00:00Z") / 60000;
    const usVisit = { minute: Date.parse("2019-12-15T12:00:00Z") / 60000, country: "US", source: "Excluded US source" };
    const singaporeVisit = { minute, country: "SG", source: "Excluded Singapore source" };
    const frenchVisit = { minute, country: "FR", source: "Legacy visit" };
    const unknownVisit = { minute: minute + 1, country: null, source: "Legacy unknown" };
    const legacy = [usVisit, singaporeVisit, unknownVisit, frenchVisit, frenchVisit];
    await store.setJSON("recent", legacy);
    assert.deepEqual(await readVisits(store, "2020-01"), [unknownVisit, frenchVisit, frenchVisit]);
    assert.deepEqual(await readVisits(store, "2019-12"), []);
    assert.ok((await listVisitMonths(store)).includes("2020-01"));
    assert.ok(!(await listVisitMonths(store)).includes("2019-12"));
    const filteredHTML = await (await visitAdmin(adminRequest("2020-01"), context)).text();
    assert.match(filteredHTML, /France/);
    assert.match(filteredHTML, /Inconnu/);
    assert.match(filteredHTML, /3 visites/);
    assert.doesNotMatch(filteredHTML, /Excluded (US|Singapore) source|<td>(États-Unis|Singapour)<\/td>/);

    await recordVisit(store, usVisit);
    assert.equal(await store.get("months/2019-12", { type: "json" }), null);
    await recordVisit(store, singaporeVisit);
    assert.equal(await store.get("months/2020-01", { type: "json" }), null);
    const newVisit = { ...frenchVisit, minute: minute + 2 };
    await recordVisit(store, newVisit);
    assert.deepEqual(await readVisits(store, "2020-01"), [newVisit, unknownVisit, frenchVisit, frenchVisit]);
    assert.deepEqual(await store.get("recent", { type: "json" }), legacy);
    const retained = await readVisits(store);
    assert.equal(await handleVisit(new Request(publicURL), { ...context, geo: undefined }), page);
    await pendingWrites.pop();
    const stored = await readVisits(store);
    assert.equal(stored.length, retained.length + 1);
    assert.ok(stored.every(({ country }) => country !== "US" && country !== "SG"));
    assert.ok(stored.some(({ country }) => country === null));
  });
  await t.test("existing Singapore visits disappear from monthly pages and their counts", async () => {
    const store = openVisitStore(context);
    const minute = Date.parse("2020-02-15T12:00:00Z") / 60000;
    const singaporeVisit = { minute, country: "SG", source: "Excluded Singapore archive" };
    const frenchVisit = { minute: minute + 1, country: "FR", source: "Monthly visit" };
    await store.setJSON("months/2020-02", [frenchVisit, singaporeVisit]);
    assert.deepEqual(await readVisits(store, "2020-02"), [frenchVisit]);
    const filteredHTML = await (await visitAdmin(adminRequest("2020-02"), context)).text();
    assert.match(filteredHTML, /1 visite<\/strong> en février 2020/);
    assert.match(filteredHTML, /Monthly visit/);
    assert.doesNotMatch(filteredHTML, /Excluded Singapore archive|<td>Singapour<\/td>/);
    const newVisit = { minute: minute + 2, country: null, source: "Unknown country" };
    await recordVisit(store, newVisit);
    assert.deepEqual(await store.get("months/2020-02", { type: "json" }), [newVisit, frenchVisit]);
  });
  await t.test("monthly pages navigate Paris months and preserve selection on refresh and preferences", async () => {
    const store = openVisitStore(context);
    for (const [timestamp, source] of [
      ["2021-12-31T22:59:00Z", "December visit"],
      ["2021-12-31T23:00:00Z", "January visit"],
      ["2022-02-28T23:00:00Z", "March visit"],
    ]) {
      await recordVisit(store, { minute: Date.parse(timestamp) / 60000, country: "FR", source });
    }
    assert.equal((await readVisits(store, "2021-12"))[0].source, "December visit");
    assert.equal((await readVisits(store, "2022-01"))[0].source, "January visit");
    const january = await visitAdmin(adminRequest("2022-01"), context);
    assert.equal(january.status, 200);
    const januaryHTML = await january.text();
    assert.match(januaryHTML, /January visit/);
    assert.doesNotMatch(januaryHTML, /December visit|March visit|Legacy visit/);
    assert.match(januaryHTML, /1 visite<\/strong> en janvier 2022/);
    assert.match(januaryHTML, /value="2022-01" selected/);
    assert.match(januaryHTML, /href="\/admin\/visites\?month=2021-12" rel="prev"/);
    assert.match(januaryHTML, /href="\/admin\/visites\?month=2022-03" rel="next"/);
    assert.match(januaryHTML, /href="\/admin\/visites\?month=2022-01">Actualiser/);
    assert.match(januaryHTML, /action="\/admin\/visites\?month=2022-01" method="post"/);
    const preference = new Request(adminRequest("2022-01"), { method: "POST", body: "preference=exclude" });
    preference.headers.set("origin", new URL(adminURL).origin);
    const changed = await visitAdmin(preference, context);
    assert.equal(changed.status, 303);
    assert.equal(changed.headers.get("location"), "/admin/visites?month=2022-01");

    const oldestHTML = await (await visitAdmin(adminRequest("2020-01"), context)).text();
    assert.doesNotMatch(oldestHTML, /rel="prev"/);
    assert.match(oldestHTML, /disabled>← Mois précédent/);
    for (const month of [undefined, "2022-13", "2022-02", '<script>alert(1)</script>']) {
      const current = await visitAdmin(adminRequest(month), context);
      assert.equal(current.status, 200);
      const currentHTML = await current.text();
      assert.ok(currentHTML.includes(`value="${getVisitMonth()}" selected`));
      assert.doesNotMatch(currentHTML, /rel="next"|<script>/);
    }
  });
  const preview = await visitAdmin(adminRequest(), { deploy: { context: "deploy-preview" } });
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /Aucune visite/);
});

test("Paris month boundaries account for winter and summer time", () => {
  for (const [timestamp, month] of [
    ["2026-12-31T22:59:00Z", "2026-12"],
    ["2026-12-31T23:00:00Z", "2027-01"],
    ["2026-06-30T21:59:00Z", "2026-06"],
    ["2026-06-30T22:00:00Z", "2026-07"],
  ]) {
    assert.equal(getVisitMonth(Date.parse(timestamp) / 60000), month);
  }
});

test("conflicting writes are retried and monthly archives retain more than 100 visits", async () => {
  let etag = 1;
  const start = Date.parse("2026-01-15T12:00:00Z") / 60000;
  let data = Array.from({ length: 120 }, (_, index) => ({ minute: start + index, source: "Portfolio", country: null }));
  data.push({ minute: start + 9999, source: "Portfolio", country: "US" });
  const store = {
    async getWithMetadata(key) {
      assert.equal(key, "months/2026-01");
      return { data, etag: String(etag) };
    },
    async setJSON(key, next, condition) {
      if (condition.onlyIfMatch !== String(etag)) return { modified: false };
      etag++;
      data = next;
      return { modified: true };
    },
  };
  await Promise.all([120, 121].map((offset) => recordVisit(store, { minute: start + offset, source: "Portfolio", country: null })));
  assert.equal(etag, 3);
  assert.deepEqual(data.map((visit) => visit.minute), Array.from({ length: 122 }, (_, index) => start + 121 - index));
});
