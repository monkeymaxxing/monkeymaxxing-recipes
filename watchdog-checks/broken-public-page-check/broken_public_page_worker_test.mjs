// Unit tests for broken_public_page_worker.js. Run from the repository root:
//   node --test watchdog-checks/broken-public-page-check/broken_public_page_worker_test.mjs
// Uses fake fetch and fake Workers AI, so no Cloudflare account is needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handleRequest,
  stripHtmlToVisibleText,
  parsePagesConfig,
  evaluateDecision,
} from "./broken_public_page_worker.js";

const PAGES_JSON = JSON.stringify([
  {
    id: "homepage",
    url: "https://example.com/",
    purpose: "Public homepage for Example Shop, an online store selling ceramic mugs.",
  },
]);

function makeEnv(aiRun, overrides = {}) {
  return {
    CHECK_TOKEN: "test-secret-token",
    PAGES_JSON,
    AI: aiRun ? { run: aiRun } : undefined,
    ...overrides,
  };
}

function makeReq(path = "/check?page=homepage", token = "test-secret-token", method = "GET") {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  return new Request(`https://worker.example.workers.dev${path}`, { method, headers });
}

test("rejects wrong path, wrong method, and wrong bearer token", async () => {
  const env = makeEnv(async () => ({}));
  assert.equal((await handleRequest(makeReq("/other"), env)).status, 404);
  assert.equal((await handleRequest(makeReq("/check?page=homepage", "test-secret-token", "POST"), env)).status, 404);
  assert.equal((await handleRequest(makeReq("/check?page=homepage", "wrong"), env)).status, 401);
  assert.equal((await handleRequest(makeReq("/check?page=homepage", ""), env)).status, 401);
  assert.equal((await handleRequest(makeReq("/check?page=unknown"), env)).status, 404);
});

test("returns 503 when CHECK_TOKEN or PAGES_JSON is missing or invalid", async () => {
  assert.equal((await handleRequest(makeReq(), makeEnv(null, { CHECK_TOKEN: "" }))).status, 503);
  assert.equal((await handleRequest(makeReq(), makeEnv(null, { PAGES_JSON: "not json" }))).status, 503);
  assert.equal(parsePagesConfig(JSON.stringify([{ id: "a", url: "http://insecure.example/", purpose: "x" }])), null);
  assert.equal(parsePagesConfig(JSON.stringify([{ id: "bad-hyphen", url: "https://example.com/", purpose: "x" }])), null);
});

test("strips scripts, styles, and comments while keeping title and bounding length", () => {
  const html = `
    <html>
      <head>
        <title>Example &amp; Co</title>
        <style>body { color: red; }</style>
      </head>
      <body>
        <!-- secret comment -->
        <script>console.log("hidden");</script>
        <h1>Hello &quot;World&quot;</h1>
        <p>Welcome   home.</p>
      </body>
    </html>`;
  const text = stripHtmlToVisibleText(html, 500);
  assert.equal(text, 'Title: Example & Co\nHello "World" Welcome home.');
  assert.equal(stripHtmlToVisibleText("a".repeat(6000), 100).length, 100);
});

test("returns HTTP 200 on a healthy plausible page", async () => {
  const fakeFetch = async () => new Response("<html><title>Example Shop</title><body>Ceramic mugs</body></html>", { status: 200 });
  const fakeAi = async () => ({
    answers: {
      page_state: {
        choice: "plausible_page",
        probabilities: { plausible_page: 0.91, application_error: 0.01 },
        confidence: 0.79,
      },
      clear_obstruction: { noul: 0.06 },
    },
  });
  const res = await handleRequest(makeReq(), makeEnv(fakeAi), fakeFetch);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.verdict, "ok");
  assert.equal(body.page_state, "plausible_page");
});

test("returns HTTP 502 only when broken state passes all calibrated thresholds", async () => {
  const fakeFetch = async () => new Response("<html><title>Error</title><body>Traceback: FATAL database error</body></html>", { status: 200 });
  const fakeAi = async () => ({
    answers: {
      page_state: {
        choice: "application_error",
        probabilities: { application_error: 0.94, plausible_page: 0.02 },
        confidence: 0.87,
      },
      clear_obstruction: { noul: 0.86 },
    },
  });
  const res = await handleRequest(makeReq(), makeEnv(fakeAi), fakeFetch);
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.verdict, "broken");
  assert.equal(body.page_state, "application_error");
});

test("returns HTTP 200 (uncertain) on sparse SPA or below-threshold classification", async () => {
  const fakeFetch = async () => new Response("<html><title>App</title><body><div id='root'></div></body></html>", { status: 200 });
  const fakeAi = async () => ({
    answers: {
      page_state: {
        choice: "wrong_site_or_placeholder",
        probabilities: { wrong_site_or_placeholder: 0.52, cannot_tell: 0.35 },
        confidence: 0.24,
      },
      clear_obstruction: { noul: 0.29 },
    },
  });
  const res = await handleRequest(makeReq(), makeEnv(fakeAi), fakeFetch);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.verdict, "uncertain");
});

test("fails open with HTTP 200 on non-200 target, fetch error, AI outage, or malformed AI output", async () => {
  const resNon200 = await handleRequest(makeReq(), makeEnv(async () => { throw new Error("should not call AI"); }), async () => new Response("down", { status: 503 }));
  assert.equal(resNon200.status, 200);
  assert.equal((await resNon200.json()).verdict, "skipped_non_200");

  const resFetchErr = await handleRequest(makeReq(), makeEnv(async () => ({})), async () => { throw new Error("network"); });
  assert.equal(resFetchErr.status, 200);
  assert.equal((await resFetchErr.json()).verdict, "skipped_fetch_error");

  const resAiErr = await handleRequest(makeReq(), makeEnv(async () => { throw new Error("quota exceeded"); }), async () => new Response("ok", { status: 200 }));
  assert.equal(resAiErr.status, 200);
  assert.equal((await resAiErr.json()).verdict, "uncertain_ai_unavailable");

  const resNoAi = await handleRequest(makeReq(), makeEnv(null), async () => new Response("ok", { status: 200 }));
  assert.equal(resNoAi.status, 200);
  assert.equal((await resNoAi.json()).verdict, "uncertain_ai_unavailable");

  assert.equal(evaluateDecision({}).verdict, "uncertain_malformed_ai_response");
});
