// Proto's viewer API (proto docs/VIEWER.md). The viewer only draws what Proto gives it.

export class ProtoError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
  }
}

export class Proto {
  constructor(baseUrl, tokenFn) {
    this.base = baseUrl.replace(/\/$/, "");
    this.tokenFn = tokenFn;
  }

  async call(path, { method = "GET", body, binary = false } = {}) {
    const tok = this.tokenFn();
    if (!tok) throw new ProtoError(401, "Please sign in.");
    const headers = { authorization: `Bearer ${tok}` };
    if (body) headers["content-type"] = "application/json";
    let r;
    try {
      r = await fetch(this.base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new ProtoError(0, `Could not reach Proto (${e.message}). If this keeps happening, Proto may not list this page's address for browser access yet.`);
    }
    if (!r.ok) {
      let detail = "";
      try { detail = (await r.json()).detail || ""; } catch (_) { /* not JSON */ }
      const why = { 401: "Proto did not accept the sign-in", 403: "Proto refused", 404: "Proto does not have this", 500: "Proto failed" }[r.status] || `Proto answered ${r.status}`;
      throw new ProtoError(r.status, `${why}${detail ? ": " + detail : ""}`);
    }
    if (binary === "text") return r.text();
    return binary ? r.arrayBuffer() : r.json();
  }

  versions(project) {
    return this.call(`/v1/versions?project=${encodeURIComponent(project)}`);
  }

  model(project, storeRef) {
    return this.call(`/v1/model?project=${encodeURIComponent(project)}&store_ref=${encodeURIComponent(storeRef)}`, { binary: true });
  }

  sketch(project, storeRef, edits, documents) {
    return this.call("/v1/sketch", { method: "POST", body: { project, store_ref: storeRef, edits, documents: !!documents } });
  }

  // Optional (asked of Proto): the version's parameters and levels. Returns null when Proto has no such call.
  async parameters(project, storeRef) {
    try {
      return await this.call(`/v1/parameters?project=${encodeURIComponent(project)}&store_ref=${encodeURIComponent(storeRef)}`);
    } catch (e) {
      if ([0, 404, 405].includes(e.status)) return null; // a missing route has no CORS headers, so the browser reports it as unreachable
      throw e;
    }
  }

  // Optional (asked of Proto): the version's drawn views (plans, sections) and one view as SVG.
  async views(project, storeRef) {
    try {
      const r = await this.call(`/v1/views?project=${encodeURIComponent(project)}&store_ref=${encodeURIComponent(storeRef)}`);
      return Array.isArray(r) ? r : r.views || [];
    } catch (e) {
      if ([0, 404, 405].includes(e.status)) return null;
      throw e;
    }
  }

  // Optional: category/level/kind per element for versions stored before Proto put them in the glTF.
  async elements(project, storeRef) {
    try {
      return await this.call(`/v1/elements?project=${encodeURIComponent(project)}&store_ref=${encodeURIComponent(storeRef)}`);
    } catch (e) {
      if ([0, 404, 405].includes(e.status)) return null;
      throw e;
    }
  }

  // Optional: selected elements' values and edit targets (proto#25). null when Proto has no such call.
  async elementAttrs(project, storeRef, paths) {
    try {
      const r = await this.call("/v1/elements/attrs", { method: "POST", body: { project, store_ref: storeRef, paths } });
      return Array.isArray(r) ? r : r.elements || [];
    } catch (e) {
      if ([0, 404, 405].includes(e.status)) return null;
      throw e;
    }
  }

  view(project, storeRef, name, categories) {
    const q = `project=${encodeURIComponent(project)}&store_ref=${encodeURIComponent(storeRef)}&view=${encodeURIComponent(name)}`
      + (categories && categories.length ? `&categories=${encodeURIComponent(categories.join(","))}` : "");
    return this.call(`/v1/view?${q}`, { binary: "text" });
  }
}
