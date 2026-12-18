export type StudyConfig = { projectUrl: string; publishableKey: string; serviceKey: string };

const bucket = "routinee-study";
const maxPdfBytes = 20 * 1024 * 1024;
const maxBodyBytes = maxPdfBytes + 16 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer", vary: "Authorization" };

function reply(status: number, error: string) {
  return Response.json({ error }, { status, headers: privateHeaders });
}

export function studyConfig(): StudyConfig | null {
  const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!projectUrl || !publishableKey || !serviceKey) return null;
  return { projectUrl, publishableKey, serviceKey };
}

function validConfig(config: StudyConfig) {
  const project = URL.parse(config.projectUrl);
  return project && (project.protocol === "https:" || project.protocol === "http:" && ["127.0.0.1", "localhost"].includes(project.hostname))
    && project.pathname === "/" && !project.username && !project.password && !project.search && !project.hash
    && !!config.publishableKey && !!config.serviceKey;
}

function sameOrigin(request: Request) {
  const site = new URL(request.url);
  if (site.protocol === "http:" && site.hostname === "localhost" && request.headers.get("host") === `127.0.0.1:${site.port}`) site.hostname = "127.0.0.1";
  const origin = request.headers.get("origin");
  return !origin || origin === site.origin;
}

async function userHeaders(request: Request, config: StudyConfig, send: typeof fetch): Promise<{ headers: Headers; userId: string } | Response> {
  if (!sameOrigin(request)) return reply(403, "This request must come from Routinee.");
  const token = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return reply(401, "Sign in to continue.");
  const headers = new Headers({ apikey: config.publishableKey, Authorization: `Bearer ${token}` });
  const response = await send(new URL("/auth/v1/user", config.projectUrl), {
    headers, cache: "no-store", signal: AbortSignal.timeout(20_000), redirect: "manual",
  });
  if (!response.ok) return reply(response.status >= 500 ? 503 : 401, "Sign in again to continue.");
  const user = await response.json().catch(() => null);
  return typeof user?.id === "string" && uuid.test(user.id) ? { headers, userId: user.id } : reply(401, "Sign in again to continue.");
}

function rpc(config: StudyConfig, headers: Headers, name: string, body: object, send: typeof fetch) {
  const rpcHeaders = new Headers(headers);
  rpcHeaders.set("content-type", "application/json");
  return send(new URL(`/rest/v1/rpc/${name}`, config.projectUrl), {
    method: "POST", headers: rpcHeaders, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000), redirect: "manual", cache: "no-store",
  });
}

function storageHeaders(config: StudyConfig) {
  const headers = new Headers({ apikey: config.serviceKey });
  if (!config.serviceKey.startsWith("sb_secret_")) headers.set("Authorization", `Bearer ${config.serviceKey}`);
  return headers;
}

async function ensurePrivateBucket(config: StudyConfig, send: typeof fetch) {
  const headers = storageHeaders(config);
  const address = new URL(`/storage/v1/bucket/${bucket}`, config.projectUrl);
  let response = await send(address, { headers, signal: AbortSignal.timeout(20_000), redirect: "manual" });
  if (response.status === 404) {
    const createHeaders = new Headers(headers);
    createHeaders.set("content-type", "application/json");
    const created = await send(new URL("/storage/v1/bucket", config.projectUrl), {
      method: "POST", headers: createHeaders,
      body: JSON.stringify({ id: bucket, name: bucket, public: false, file_size_limit: maxPdfBytes, allowed_mime_types: ["application/pdf"] }),
      signal: AbortSignal.timeout(20_000), redirect: "manual",
    });
    if (created.ok) return true;
    // A second owner upload may have created the same private bucket meanwhile.
    response = await send(address, { headers, signal: AbortSignal.timeout(20_000), redirect: "manual" });
  }
  if (!response.ok) return false;
  const existing = await response.json().catch(() => null);
  return existing?.public === false;
}

async function limitedBody(request: Request) {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBodyBytes)) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function uploadStudyPdf(request: Request, config: StudyConfig, send = fetch) {
  if (!validConfig(config)) return reply(503, "Study publishing is temporarily unavailable.");
  try {
    const user = await userHeaders(request, config, send);
    if (user instanceof Response) return user;
    const { headers } = user;
    const catalogResponse = await rpc(config, headers, "study_catalog", {}, send);
    if (!catalogResponse.ok) return reply(503, "Could not check publishing permissions.");
    const catalog = await catalogResponse.json();
    if (catalog?.is_owner !== true) return reply(403, "Only the owner can publish study files.");
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data\s*;/i.test(contentType)) return reply(415, "Choose a PDF file to upload.");
    const payload = await limitedBody(request);
    if (payload === null) return reply(413, "PDFs must be 20 MB or smaller.");
    const form = await new Response(payload, { headers: { "content-type": contentType } }).formData().catch(() => null);
    if (!form) return reply(400, "The upload could not be read. Choose your PDF again.");
    const text = (name: string) => typeof form.get(name) === "string" ? String(form.get(name)).trim() : "";
    const title = text("title");
    const subject = text("subject");
    const description = text("description");
    if (!title || title.length > 160 || subject.length > 80 || description.length > 2000) {
      return reply(400, "Enter a title up to 160 characters, a subject up to 80 characters, and a description up to 2,000 characters.");
    }
    const file = form.get("file");
    if (!(file instanceof File) || !/\.pdf$/i.test(file.name) || !["", "application/pdf", "application/octet-stream"].includes(file.type)) {
      return reply(415, "Choose a PDF file.");
    }
    if (file.size > maxPdfBytes) return reply(413, "PDFs must be 20 MB or smaller.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 8 || !/^%PDF-\d\.\d/.test(new TextDecoder().decode(bytes.subarray(0, 8)))) {
      return reply(400, "This file does not contain a valid PDF header.");
    }
    const originalName = file.name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim();
    const filename = originalName.length <= 180 ? originalName : originalName.slice(0, 176) + ".pdf";
    if (!await ensurePrivateBucket(config, send)) return reply(503, "Private PDF storage is unavailable. Please try again later.");
    const id = crypto.randomUUID();
    const path = `materials/${id}.pdf`;
    const uploadHeaders = storageHeaders(config);
    uploadHeaders.set("content-type", "application/pdf");
    uploadHeaders.set("cache-control", "0");
    uploadHeaders.set("x-upsert", "false");
    const uploaded = await send(new URL(`/storage/v1/object/${bucket}/${path}`, config.projectUrl), {
      method: "POST", headers: uploadHeaders, body: bytes, signal: AbortSignal.timeout(60_000), redirect: "manual",
    });
    if (!uploaded.ok) return reply(503, "The PDF could not be stored. Please try again.");
    let published = false;
    let rejected = false;
    const publication = {
      p_id: id, p_title: title, p_subject: subject, p_description: description, p_filename: filename, p_bytes: bytes.length,
    };
    // Publishing is idempotent by UUID. A transport failure can happen after
    // commit, so retry before deciding whether the stored object is unused.
    for (let attempt = 0; attempt < 2 && !published; attempt++) {
      try {
        const result = await rpc(config, headers, "study_publish", publication, send);
        const data = await result.json().catch(() => null);
        published = result.ok && data === id;
        if (!result.ok && result.status >= 400 && result.status < 500 && typeof data?.code === "string") {
          rejected = true;
          break;
        }
      } catch { /* Reconcile a possibly committed transaction below. */ }
    }
    if (!published) {
      let confirmedAbsent = false;
      try {
        const result = await rpc(config, headers, "study_catalog", {}, send);
        const current = result.ok ? await result.json() : null;
        if (current?.is_owner === true && Array.isArray(current.materials)) {
          published = current.materials.some((material: { id?: string }) => material.id === id);
          confirmedAbsent = !published;
        }
      } catch { /* Keep private bytes when the database outcome is uncertain. */ }
      if (!published && rejected && confirmedAbsent) {
        const cleanupHeaders = storageHeaders(config);
        cleanupHeaders.set("content-type", "application/json");
        await send(new URL(`/storage/v1/object/${bucket}`, config.projectUrl), {
          method: "DELETE", headers: cleanupHeaders, body: JSON.stringify({ prefixes: [path] }),
          signal: AbortSignal.timeout(20_000), redirect: "manual",
        }).catch(() => {});
      }
    }
    return published ? Response.json({ id }, { status: 201, headers: privateHeaders })
      : reply(503, "Publishing could not be confirmed. Refresh the library before trying again.");
  } catch {
    return reply(503, "Study publishing is temporarily unavailable. Please try again.");
  }
}

export async function downloadStudyPdf(request: Request, id: string, config: StudyConfig, send = fetch, defer?: (callback: () => Promise<void>) => void) {
  if (!uuid.test(id)) return reply(400, "Choose a valid study file.");
  if (!validConfig(config)) return reply(503, "Study files are temporarily unavailable.");
  try {
    const user = await userHeaders(request, config, send);
    if (user instanceof Response) return user;
    const { headers, userId } = user;
    const permission = await rpc(config, headers, "study_file", { p_id: id }, send);
    if (!permission.ok) return reply(permission.status >= 500 ? 503 : 403, "An active Pro plan is required to open this published PDF.");
    const material = await permission.json();
    const path = `materials/${id.toLowerCase()}.pdf`;
    if (material?.storage_path !== path || typeof material.filename !== "string") return reply(503, "This study file is unavailable.");
    const upstream = await send(new URL(`/storage/v1/object/authenticated/${bucket}/${path}`, config.projectUrl), {
      headers: storageHeaders(config), cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(60_000),
    });
    if (!upstream.ok) return reply(503, "The PDF could not be opened. Please try again.");
    const recordOpen = async () => {
      try {
        await rpc(config, storageHeaders(config), "study_record_access", { p_user: userId, p_material: id }, send);
      } catch { /* Aggregate statistics must never prevent an authorized member from reading. */ }
    };
    if (defer) {
      try { defer(recordOpen); } catch { /* A scheduler failure must also leave the PDF readable. */ }
    } else await recordOpen();
    const filename = material.filename.replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 180) || "study.pdf";
    const safeName = filename.replace(/[^A-Za-z0-9 ._-]/g, "_");
    const responseHeaders = new Headers(privateHeaders);
    responseHeaders.set("content-type", "application/pdf");
    responseHeaders.set("content-disposition", `inline; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    responseHeaders.set("x-content-type-options", "nosniff");
    const length = upstream.headers.get("content-length");
    if (length && /^\d+$/.test(length)) responseHeaders.set("content-length", length);
    return new Response(upstream.body, { headers: responseHeaders });
  } catch {
    return reply(503, "The PDF could not be opened. Please try again.");
  }
}
