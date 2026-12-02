import { abortableDelay } from "./client.mjs";

export function createApi(request) {
  const get = (url, options) => request(url, options);
  const post = (url, json, options = {}) =>
    request(url, {
      method: "POST",
      ...options,
      ...(json === undefined ? {} : { json }),
    });
  return {
    status: () => get("/api/platform/status"),
    login: (credentials) => post("/api/platform/login", credentials),
    logout: () => post("/api/platform/logout"),
    config: (reveal = false) =>
      get("/api/platform/config" + (reveal ? "?reveal=1" : "")),
    save: (patch, revision) =>
      request("/api/platform/config", {
        method: "PUT",
        json: { mode: "form", patch, ...(revision ? { revision } : {}) },
      }),
    saveRaw: (rawYaml, revision) =>
      request("/api/platform/config", {
        method: "PUT",
        json: { mode: "raw", rawYaml, revision },
      }),
    validateRaw: (rawYaml, revision) => post("/api/platform/config/preview", { rawYaml, revision }),
    healthPreview: (options) => get("/api/platform/health-preview", options),
    metrics: (options) => get("/api/platform/metrics", options),
    files: () => get("/api/modules/image-host/list"),
    filesPage: (params = {}, options = {}) => {
      const sp = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") {
          sp.set(key, String(value));
        }
      }
      return get("/api/modules/image-host/list" + (sp.size ? "?" + sp.toString() : ""), options);
    },
    uploadCheck: (items, signal) => post("/api/image/upload-check", { items }, { signal }),
    trash: () => get("/api/modules/image-host/trash"),
    restoreTrash: (id, options) =>
      post(
        "/api/modules/image-host/trash/" + encodeURIComponent(id) + "/restore",
        options,
      ),
    deleteTrash: (id) =>
      request("/api/modules/image-host/trash/" + encodeURIComponent(id), {
        method: "DELETE",
      }),
    restoreTrashBatch: (ids) =>
      post("/api/modules/image-host/trash/batch/restore", { ids }),
    deleteTrashBatch: (ids) =>
      post("/api/modules/image-host/trash/batch/delete", { ids }),
    emptyTrash: () => post("/api/modules/image-host/trash/empty"),
    backupFiles: () => get("/api/platform/backup/files"),
    watermarkFonts: (signal) => get("/api/modules/image-host/watermark-fonts", { signal }),
    previewDraft: (data, signal) =>
      post("/api/modules/image-host/preview", data, {
        signal,
        responseType: "blob",
      }),
    lock: (item, locked) =>
      post("/api/modules/image-host/lock", {
        year: item.year,
        month: item.month,
        filename: item.filename,
        locked,
      }),
    remove: (item) =>
      request(
        "/api/modules/image-host/item/" +
        [item.year, item.month, item.filename]
          .map(encodeURIComponent)
          .join("/"),
        { method: "DELETE" },
      ),
    clearCache: () => post("/api/modules/image-host/cache/clear"),
    integrity: () => get("/api/modules/image-host/integrity"),
    startIntegrity: () => post("/api/modules/image-host/integrity"),
    cancelIntegrity: () =>
      request("/api/modules/image-host/integrity", { method: "DELETE" }),
    shares: () => get("/api/modules/share/list"),
    verifyShares: () => post("/api/modules/share/verify"),
    cleanupInvalidShares: () => post("/api/modules/share/cleanup-invalid"),
    share: (item, options) =>
      post("/api/modules/share/create", {
        year: item.year,
        month: item.month,
        filename: item.filename,
        ...options,
      }),
    revoke: (id) =>
      request("/api/modules/share/" + encodeURIComponent(id), {
        method: "DELETE",
      }),
    backup: () => get("/api/platform/backup/status"),
    runBackup: () => post("/api/platform/backup/run"),
    testBackup: (kind, value) =>
      post("/api/platform/backup/test-" + kind, {
        [kind === "bark" ? "bark_url" : "rclone_target"]: value,
      }),
    update: (remote = false) =>
      get("/api/platform/update/status" + (remote ? "?fetch=1" : "")),
    install: () => post("/api/platform/update/pull"),
    restart: () => post("/api/platform/restart"),
    async upload(file, signal, {
      filename = file.name, conflictStrategy = "", conflictTargetYear = "", conflictTargetMonth = "",
      conflictTargetFilename = "", conflictTargetSha256 = "",
    } = {}) {
      // Every replacement retry revalidates the same confirmed target and version.
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const body = new FormData();
        body.append("file", file);
        const headers = { "X-File-Name": encodeURIComponent(filename) };
        if (conflictStrategy) headers["X-Conflict-Strategy"] = conflictStrategy;
        if (conflictTargetYear) headers["X-Conflict-Target-Year"] = String(conflictTargetYear);
        if (conflictTargetMonth) headers["X-Conflict-Target-Month"] = String(conflictTargetMonth);
        if (conflictTargetFilename) headers["X-Conflict-Target-Filename"] = encodeURIComponent(String(conflictTargetFilename));
        if (conflictTargetSha256) headers["X-Conflict-Target-Sha256"] = String(conflictTargetSha256);
        try {
          return await request("/api/image/upload", {
            method: "POST",
            headers,
            body,
            signal,
          });
        } catch (error) {
          if (
            signal.aborted ||
            attempt >= 4 ||
            (error.status && ![429, 500, 502, 503, 504].includes(error.status))
          )
            throw error;
          await abortableDelay(
            error.retryAfterMs ?? 1000 * 2 ** attempt + Math.random() * 250,
            signal,
          );
        }
      }
    },
  };
}
