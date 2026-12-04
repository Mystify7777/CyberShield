import assert from "node:assert/strict";

const baseUrl = String(process.env.SMOKE_BASE_URL || "").trim();
const email = String(process.env.SMOKE_EMAIL || "").trim();
const password = String(process.env.SMOKE_PASSWORD || "");
const imagePath = String(process.env.SMOKE_UPLOAD_IMAGE_PATH || "").trim();
const evidencePath = String(process.env.SMOKE_REPORT_EVIDENCE_PATH || "").trim();
const trustScanUrl = String(process.env.SMOKE_TRUSTSCAN_URL || "").trim();
const requestTimeoutMs = Number(process.env.SMOKE_REQUEST_TIMEOUT_MS) || 20_000;
const trustScanTimeoutMs = Number(process.env.SMOKE_TRUSTSCAN_TIMEOUT_MS) || 180_000;
const pollIntervalMs = Number(process.env.SMOKE_POLL_INTERVAL_MS) || 3_000;
const refreshCookieName = "cybershield_refresh_token";

const required = {
  SMOKE_BASE_URL: baseUrl,
  SMOKE_EMAIL: email,
  SMOKE_PASSWORD: password,
  SMOKE_UPLOAD_IMAGE_PATH: imagePath,
  SMOKE_REPORT_EVIDENCE_PATH: evidencePath,
  SMOKE_TRUSTSCAN_URL: trustScanUrl
};

const missing = Object.entries(required)
  .filter(([, value]) => !value)
  .map(([name]) => name);

if (missing.length) {
  console.error(`[SMOKE] Missing required environment variables: ${missing.join(", ")}`);
  process.exit(2);
}

const base = new URL(baseUrl);
assert.equal(base.protocol, "https:", "SMOKE_BASE_URL must use HTTPS");
assert.equal(base.pathname, "/", "SMOKE_BASE_URL must be an origin without a path");
assert.equal(base.search, "", "SMOKE_BASE_URL must not include a query string");
assert.equal(base.hash, "", "SMOKE_BASE_URL must not include a fragment");

const request = async (route, options = {}) => {
  const url = new URL(route, base);
  assert.equal(url.origin, base.origin, "Smoke requests must remain on the configured frontend origin");

  const response = await fetch(url, {
    ...options,
    redirect: "follow",
    signal: AbortSignal.timeout(requestTimeoutMs),
    headers: {
      Accept: "application/json",
      ...options.headers
    }
  });

  if (new URL(response.url).origin !== base.origin) {
    throw new Error(`Request to ${route} redirected outside the configured frontend origin`);
  }

  return response;
};

const readJson = async (response, scenario) => {
  const text = await response.text();
  let payload;

  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`${scenario}: expected JSON, received HTTP ${response.status}: ${text.slice(0, 240)}`);
  }

  return payload;
};

const expectStatus = (response, expected, scenario) => {
  if (!expected.includes(response.status)) {
    throw new Error(`${scenario}: expected HTTP ${expected.join("/")}, received ${response.status}`);
  }
};

const expectSuccessEnvelope = (payload, scenario) => {
  if (payload?.success !== true || !("data" in payload)) {
    throw new Error(`${scenario}: expected { success: true, data: ... } response envelope`);
  }

  return payload.data;
};

const getCookiePair = (response) => {
  const cookieHeaders = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") || ""];
  const header = cookieHeaders.find((value) => value.startsWith(`${refreshCookieName}=`));

  if (!header) {
    throw new Error("Authentication: refresh-token Set-Cookie header is missing");
  }

  const pair = header.split(";")[0];
  const attributes = header.toLowerCase();

  for (const attribute of ["httponly", "secure", "samesite=none", "path=/api/auth"]) {
    if (!attributes.includes(attribute)) {
      throw new Error(`Authentication: refresh cookie is missing required attribute ${attribute}`);
    }
  }

  return pair;
};

const assertAssetPath = (value, name) => {
  if (!value.startsWith("/uploads/") || value.startsWith("/api/uploads/")) {
    throw new Error(`${name}: expected a same-origin /uploads/* path, received ${value}`);
  }

  const parsed = new URL(value, base);
  if (
    parsed.origin !== base.origin ||
    (parsed.pathname !== "/uploads" && !parsed.pathname.startsWith("/uploads/")) ||
    parsed.pathname.split("/").includes("..")
  ) {
    throw new Error(`${name}: asset path must remain on the frontend origin and within /uploads`);
  }

  return parsed.pathname + parsed.search;
};

const run = async (name, operation) => {
  const startedAt = Date.now();

  try {
    await operation();
    console.log(`[SMOKE] PASS ${name} (${Date.now() - startedAt}ms)`);
    return true;
  } catch (error) {
    console.error(`[SMOKE] FAIL ${name}: ${error?.message || error}`);
    return false;
  }
};

const checks = [];

checks.push(await run("frontend availability", async () => {
  const response = await request("/");
  expectStatus(response, [200], "Frontend availability");

  const contentType = response.headers.get("content-type") || "";
  assert.match(contentType, /text\/html/i, "Frontend availability: expected HTML");
  const html = await response.text();
  assert.match(html, /<div[^>]+id=["']root["']/, "Frontend availability: app root is missing");
}));

checks.push(await run("same-origin API health proxy", async () => {
  const response = await request("/api/system/health");
  expectStatus(response, [200], "API health");
  const payload = await readJson(response, "API health");
  assert.equal(payload?.status, "ok", "API health: expected status=ok");
}));

checks.push(await run("AI prediction end-to-end contract", async () => {
  const response = await request("/api/ai/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: "Urgent: verify your account using this suspicious payment link."
    })
  });
  expectStatus(response, [200], "AI prediction");
  const data = expectSuccessEnvelope(await readJson(response, "AI prediction"), "AI prediction");

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("AI prediction: expected a prediction object in data");
  }

  if (typeof data.label !== "string" || !data.label.trim()) {
    throw new Error("AI prediction: response data.label is missing");
  }
}));

let refreshCookie = "";
let accessToken = "";

checks.push(await run("login and refresh-cookie rotation", async () => {
  const loginResponse = await request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  expectStatus(loginResponse, [200], "Login");
  const loginData = expectSuccessEnvelope(await readJson(loginResponse, "Login"), "Login");

  if (typeof loginData?.accessToken !== "string" || !loginData.accessToken) {
    throw new Error("Login: accessToken is missing");
  }

  accessToken = loginData.accessToken;
  refreshCookie = getCookiePair(loginResponse);

  const refreshResponse = await request("/api/auth/refresh", {
    method: "POST",
    headers: { Cookie: refreshCookie }
  });
  expectStatus(refreshResponse, [200], "Refresh");
  const refreshData = expectSuccessEnvelope(await readJson(refreshResponse, "Refresh"), "Refresh");

  if (typeof refreshData?.accessToken !== "string" || !refreshData.accessToken) {
    throw new Error("Refresh: accessToken is missing");
  }

  const rotatedCookie = getCookiePair(refreshResponse);
  if (rotatedCookie === refreshCookie) {
    throw new Error("Refresh: refresh cookie did not rotate");
  }

  accessToken = refreshData.accessToken;
  refreshCookie = rotatedCookie;
}));

checks.push(await run("uploaded image same-origin delivery", async () => {
  const path = assertAssetPath(imagePath, "Uploaded image");
  const response = await request(path);
  expectStatus(response, [200], "Uploaded image");

  const contentType = response.headers.get("content-type") || "";
  if (!/^image\/(jpeg|png|gif|webp)$/i.test(contentType)) {
    throw new Error(`Uploaded image: expected image MIME type, received ${contentType || "missing"}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) throw new Error("Uploaded image: response body is empty");
}));

checks.push(await run("report evidence delivery", async () => {
  const path = assertAssetPath(evidencePath, "Report evidence");
  const response = await request(path);
  expectStatus(response, [200], "Report evidence");

  const contentType = response.headers.get("content-type") || "";
  if (!/^image\/(jpeg|png|gif|webp)$/i.test(contentType) && !/application\/pdf/i.test(contentType)) {
    throw new Error(`Report evidence: unsupported or missing content type ${contentType || "(missing)"}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length) throw new Error("Report evidence: response body is empty");
  if (/application\/pdf/i.test(contentType)) {
    const signature = new TextDecoder().decode(bytes.slice(0, 5));
    assert.equal(signature, "%PDF-", "Report evidence: PDF signature is invalid");
  }
}));

checks.push(await run("TrustScan create, status, and report retrieval", async () => {
  const createResponse = await request("/api/trustscan", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      Cookie: refreshCookie
    },
    body: JSON.stringify({ url: trustScanUrl })
  });
  expectStatus(createResponse, [201], "TrustScan creation");
  const created = expectSuccessEnvelope(await readJson(createResponse, "TrustScan creation"), "TrustScan creation");

  if (!created?.jobId || created.status !== "queued") {
    throw new Error("TrustScan creation: expected jobId and initial queued status");
  }

  const deadline = Date.now() + trustScanTimeoutMs;
  let statusData = null;

  while (Date.now() < deadline) {
    const statusResponse = await request(`/api/trustscan/${encodeURIComponent(created.jobId)}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Cookie: refreshCookie
      }
    });
    expectStatus(statusResponse, [200], "TrustScan status");
    statusData = expectSuccessEnvelope(await readJson(statusResponse, "TrustScan status"), "TrustScan status");

    const status = statusData?.job?.status;
    if (status === "failed") {
      throw new Error(`TrustScan job failed: ${statusData.job.error || "no public error detail"}`);
    }

    if (status === "completed") break;
    if (status !== "queued" && status !== "running") {
      throw new Error(`TrustScan status: unexpected lifecycle state ${String(status)}`);
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  if (statusData?.job?.status !== "completed") {
    throw new Error(`TrustScan did not complete within ${trustScanTimeoutMs}ms`);
  }

  const report = statusData.report;
  if (!report || typeof report.score !== "number" || typeof report.verdict !== "string") {
    throw new Error("TrustScan status: completed job is missing a valid report");
  }

  const reportId = report._id || report.id;
  if (!reportId) throw new Error("TrustScan report: report identifier is missing");

  const publicResponse = await request(`/api/trustscan/report/${encodeURIComponent(reportId)}/public`);
  expectStatus(publicResponse, [200], "TrustScan public report");
  const publicData = expectSuccessEnvelope(
    await readJson(publicResponse, "TrustScan public report"),
    "TrustScan public report"
  );

  if (typeof publicData?.report?.score !== "number" || typeof publicData.report.verdict !== "string") {
    throw new Error("TrustScan public report: score/verdict contract is incomplete");
  }
}));

const passed = checks.filter(Boolean).length;
const failed = checks.length - passed;
console.log(`[SMOKE] Summary: ${passed} passed, ${failed} failed, ${checks.length} total`);

if (failed) process.exitCode = 1;
