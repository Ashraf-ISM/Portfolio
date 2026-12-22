/**
 * Public Geophysics Library Controller (/library/)
 *
 * - Reads published rows from Supabase REST with the public anon key, which
 *   is loaded ONLY from /manage/admin/js/config.js (Netlify secrets-scan safe).
 * - Collections, file-type filter, sort, grid/list layout, instant search,
 *   URL-synced state (?q=&cat=&type=&sort=&doc=), shareable deep links.
 * - Rich <dialog> previewer: PDF, images, Office files (via Office Online
 *   viewer) and plain-text formats (TXT / MD / CSV / LAS).
 * - Animated filtering with View Transitions (progressive enhancement).
 */
(function () {
  "use strict";

  const SITE = "https://ash-geophysics.netlify.app";
  const NEW_WINDOW_DAYS = 21;
  const TEXT_PREVIEW_MAX = 2 * 1024 * 1024; // 2 MB
  const TEXT_PREVIEW_LINES = 1500;

  const KINDS = {
    pdf:     { label: "PDF",       icon: "i-paper",    exts: ["pdf"] },
    slides:  { label: "Slides",    icon: "i-slides",   exts: ["ppt", "pptx", "pps", "ppsx", "key", "odp"] },
    docs:    { label: "Document",  icon: "i-notes",    exts: ["doc", "docx", "txt", "md", "rtf", "odt"] },
    data:    { label: "Data",      icon: "i-table",    exts: ["xls", "xlsx", "csv", "las", "json", "dlis", "segy", "sgy"] },
    book:    { label: "E-book",    icon: "i-book",     exts: ["epub", "djvu", "mobi"] },
    image:   { label: "Image",     icon: "i-image",    exts: ["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"] },
    archive: { label: "Archive",   icon: "i-archive",  exts: ["zip", "rar", "7z", "tar", "gz"] },
    link:    { label: "Link",      icon: "i-external", exts: [] },
  };
  const OFFICE_EXTS = ["doc", "docx", "ppt", "pptx", "pps", "ppsx", "xls", "xlsx"];
  const TEXT_EXTS = ["txt", "md", "csv", "las", "json"];
  const IMAGE_EXTS = KINDS.image.exts;

  const CATEGORY_ICON = {
    "Geophysics Notes": "i-notes",
    "Presentations": "i-slides",
    "Books": "i-book",
    "Research Papers": "i-paper",
    "Well Logs & Data": "i-wave",
    "Study Material": "i-cap",
    "Other": "i-folder",
  };

  /* ------------------------------------------------------------ helpers --- */
  function escapeHtml(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function safeUrl(raw) {
    const val = String(raw || "").trim();
    if (!val) return "";
    if (val.startsWith("/") && !val.startsWith("//")) return val;
    try {
      const u = new URL(val);
      if (u.protocol === "https:" || u.protocol === "http:") return u.href;
    } catch (_) { /* invalid URL */ }
    return "";
  }

  function extOf(doc) {
    const src = String(doc.file_name || doc.file_url || "").split(/[?#]/)[0];
    const last = src.split("/").pop() || "";
    const dot = last.lastIndexOf(".");
    return dot > 0 ? last.slice(dot + 1).toLowerCase().slice(0, 6) : "";
  }

  function kindOf(ext) {
    if (!ext) return "link";
    for (const [key, k] of Object.entries(KINDS)) {
      if (k.exts.includes(ext)) return key;
    }
    return "link";
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : dateFmt.format(d);
  }
  function timeOf(doc) {
    const t = new Date(doc.published_at || doc.created_at || 0).getTime();
    return Number.isNaN(t) ? 0 : t;
  }

  function downloadUrlFor(doc) {
    const clean = safeUrl(doc.file_url);
    if (!clean) return "";
    // Supabase Storage: ?download=<name> forces Content-Disposition: attachment
    if (clean.includes("/storage/v1/object/public/")) {
      const sep = clean.includes("?") ? "&" : "?";
      return `${clean}${sep}download=${encodeURIComponent(doc.file_name || "document")}`;
    }
    return clean;
  }

  function deepLinkFor(doc) {
    const origin = location.origin.startsWith("http") ? location.origin : SITE;
    return `${origin}/library/?doc=${encodeURIComponent(doc.id)}`;
  }

  function previewModeFor(ext, url) {
    if (!url) return "";
    if (ext === "pdf") return "pdf";
    if (IMAGE_EXTS.includes(ext)) return "image";
    if (TEXT_EXTS.includes(ext)) return "text";
    if (OFFICE_EXTS.includes(ext) && /^https:\/\//.test(url)) return "office";
    return "";
  }

  function icon(id, cls) {
    return `<svg class="lib-icon${cls ? " " + cls : ""}" aria-hidden="true"><use href="#${id}"/></svg>`;
  }

  function vtName(id) {
    return "doc-" + String(id).replace(/[^a-zA-Z0-9_-]/g, "");
  }

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  /* ------------------------------------------------------------- data --- */
  async function fetchPublishedDocuments() {
    const cfg = window.ASHRAF_VAULT_CONFIG || {};
    const url = cfg.SUPABASE_URL || "";
    const anonKey = cfg.SUPABASE_ANON_KEY || "";
    if (!url || !anonKey || url.includes("YOUR-PROJECT-REF")) {
      return { ok: false, rows: [], reason: "Supabase config missing" };
    }
    const qs = new URLSearchParams({
      select: "id,title,description,category,tags,author_source,doc_year,file_name,file_url,mime_type,file_size,featured,published_at,created_at,updated_at",
      status: "eq.published",
      order: "featured.desc,published_at.desc.nullslast,created_at.desc",
    });
    try {
      const res = await fetch(`${url}/rest/v1/library_documents?${qs}`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, Accept: "application/json" },
      });
      if (!res.ok) return { ok: false, rows: [], reason: `HTTP ${res.status}` };
      const rows = await res.json();
      return { ok: true, rows: Array.isArray(rows) ? rows : [] };
    } catch (err) {
      return { ok: false, rows: [], reason: err && err.message ? err.message : "network error" };
    }
  }

  /* -------------------------------------------------------------- init --- */
  document.addEventListener("DOMContentLoaded", async () => {
    const $ = (id) => document.getElementById(id);
    const grid = $("lib-grid");
    const featuredSection = $("lib-featured");
    const featuredGrid = $("lib-featured-grid");
    const summaryEl = $("lib-summary");
    const resultsTitle = $("results-title");
    const activeEl = $("lib-active");
    const searchInput = $("lib-search");
    const typeSelect = $("lib-type");
    const sortSelect = $("lib-sort");
    const collList = $("lib-collections");
    const viewBtns = document.querySelectorAll(".lib-view [data-view]");
    const dialog = $("previewDialog");
    const dialogTitle = $("previewDialogTitle");
    const dialogMeta = $("previewDialogMeta");
    const dialogIco = $("previewDialogIco");
    const dialogBody = $("previewDialogBody");
    const dialogDownload = $("previewDownloadBtn");
    const dialogOpen = $("previewOpenBtn");
    const toastEl = $("lib-toast");

    let allDocs = [];
    let loaded = false;
    let previewAbort = null;
    let toastTimer = 0;

    const params = new URLSearchParams(location.search);
    const state = {
      q: params.get("q") || "",
      cat: params.get("cat") || "all",
      type: params.get("type") || "all",
      sort: params.get("sort") || "featured",
      view: params.get("view") || localStorage.getItem("lib-view") || "grid",
    };
    searchInput.value = state.q;
    if ([...typeSelect.options].some((o) => o.value === state.type)) typeSelect.value = state.type; else state.type = "all";
    if ([...sortSelect.options].some((o) => o.value === state.sort)) sortSelect.value = state.sort; else state.sort = "featured";
    if (state.view !== "list") state.view = "grid";

    /* ---------- utilities ---------- */
    function toast(msg) {
      toastEl.querySelector("span").textContent = msg;
      toastEl.classList.add("is-on");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove("is-on"), 2200);
    }

    function syncUrl() {
      const p = new URLSearchParams();
      if (state.q) p.set("q", state.q);
      if (state.cat !== "all") p.set("cat", state.cat);
      if (state.type !== "all") p.set("type", state.type);
      if (state.sort !== "featured") p.set("sort", state.sort);
      const qs = p.toString();
      history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
    }

    function withTransition(update) {
      if (!document.startViewTransition || reduceMotion.matches || !loaded) {
        update();
        return;
      }
      document.startViewTransition(update);
    }

    /* ---------- enrich ---------- */
    function enrich(doc) {
      const ext = extOf(doc);
      const kind = kindOf(ext);
      const url = safeUrl(doc.file_url);
      const t = timeOf(doc);
      return {
        ...doc,
        _ext: ext,
        _kind: kind,
        _url: url,
        _dl: downloadUrlFor(doc),
        _preview: previewModeFor(ext, url),
        _time: t,
        _isNew: t > 0 && Date.now() - t < NEW_WINDOW_DAYS * 864e5,
        _hay: [doc.title, doc.description, doc.category, doc.author_source, doc.doc_year, doc.file_name, ...(doc.tags || [])]
          .filter(Boolean).join(" ").toLowerCase(),
      };
    }

    /* ---------- stats & collections ---------- */
    function renderStats() {
      const cats = new Set(allDocs.map((d) => d.category || "Other"));
      const bytes = allDocs.reduce((s, d) => s + (Number(d.file_size) || 0), 0);
      const latest = allDocs.reduce((m, d) => Math.max(m, new Date(d.updated_at || d.published_at || d.created_at || 0).getTime() || 0), 0);
      $("stat-docs").textContent = String(allDocs.length);
      $("stat-colls").textContent = String(cats.size);
      $("stat-size").textContent = formatBytes(bytes) || "—";
      $("stat-updated").textContent = latest ? new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric" }).format(latest) : "—";
    }

    function renderCollections() {
      const counts = {};
      allDocs.forEach((d) => { const c = d.category || "Other"; counts[c] = (counts[c] || 0) + 1; });

      // Add tiles for categories that exist in data but not in markup (e.g. "Other")
      Object.keys(counts).forEach((c) => {
        if (collList.querySelector(`[data-cat="${CSS.escape(c)}"]`)) return;
        const li = document.createElement("li");
        li.innerHTML = `<button type="button" class="lib-coll" data-cat="${escapeHtml(c)}" aria-pressed="false">
          <span class="lib-coll-ico" aria-hidden="true">${icon(CATEGORY_ICON[c] || "i-folder")}</span>
          <span class="lib-coll-name">${escapeHtml(c)} <span class="lib-coll-count" data-count>—</span></span>
          <span class="lib-coll-desc">Miscellaneous resources and references.</span>
        </button>`;
        collList.appendChild(li);
      });

      collList.querySelectorAll(".lib-coll").forEach((btn) => {
        const n = counts[btn.dataset.cat] || 0;
        const countEl = btn.querySelector("[data-count]");
        countEl.textContent = loaded ? (n ? `${n} ${n === 1 ? "file" : "files"}` : "Soon") : "—";
        btn.classList.toggle("is-empty", loaded && !n);
        btn.setAttribute("aria-pressed", String(state.cat === btn.dataset.cat));
      });
    }

    /* ---------- filtering ---------- */
    function filtered() {
      const terms = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let list = allDocs.filter((d) => {
        if (state.cat !== "all" && (d.category || "Other") !== state.cat) return false;
        if (state.type !== "all" && d._kind !== state.type) return false;
        return terms.every((t) => d._hay.includes(t));
      });
      const byTitle = (a, b) => (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" });
      switch (state.sort) {
        case "newest": list.sort((a, b) => b._time - a._time); break;
        case "oldest": list.sort((a, b) => a._time - b._time); break;
        case "title": list.sort(byTitle); break;
        case "year": list.sort((a, b) => (parseInt(b.doc_year, 10) || 0) - (parseInt(a.doc_year, 10) || 0) || byTitle(a, b)); break;
        case "largest": list.sort((a, b) => (Number(b.file_size) || 0) - (Number(a.file_size) || 0)); break;
        default: list.sort((a, b) => (Number(!!b.featured) - Number(!!a.featured)) || (b._time - a._time));
      }
      return list;
    }

    function isFiltering() {
      return Boolean(state.q.trim()) || state.cat !== "all" || state.type !== "all";
    }

    /* ---------- card markup ---------- */
    function cardHtml(doc) {
      const k = KINDS[doc._kind];
      const extLabel = doc._ext ? doc._ext.toUpperCase() : "LINK";
      const facts = [
        doc.author_source ? `<li>${icon("i-user")}<span class="sr-only">Author: </span>${escapeHtml(doc.author_source)}</li>` : "",
        doc.doc_year ? `<li>${icon("i-calendar")}<span class="sr-only">Year: </span>${escapeHtml(doc.doc_year)}</li>` : "",
        formatBytes(doc.file_size) ? `<li>${icon("i-size")}<span class="sr-only">Size: </span>${escapeHtml(formatBytes(doc.file_size))}</li>` : "",
        !doc.doc_year && doc._time ? `<li>${icon("i-calendar")}Added ${escapeHtml(formatDate(doc.published_at || doc.created_at))}</li>` : "",
      ].filter(Boolean).join("");
      const tags = Array.isArray(doc.tags) && doc.tags.length
        ? `<ul class="doc-tags" aria-label="Tags">${doc.tags.slice(0, 5).map((t) =>
            `<li><button type="button" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button></li>`).join("")}</ul>`
        : "";
      const badges = [
        doc.featured ? `<span class="doc-badge is-featured">${icon("i-star")}Featured</span>` : "",
        doc._isNew ? `<span class="doc-badge is-new">New</span>` : "",
      ].join("");
      const titleSafe = escapeHtml(doc.title || "Untitled document");

      return `
        <li class="doc-item">
          <article class="doc-card" id="doc-${escapeHtml(doc.id)}" data-kind="${doc._kind}" style="view-transition-name:${vtName(doc.id)}">
            <div class="media doc-cover" aria-hidden="true">
              ${badges ? `<div class="doc-badges">${badges}</div>` : ""}
              <span class="doc-cover-ico">${icon(k.icon)}</span>
              <span class="doc-cover-ext">${escapeHtml(extLabel)}</span>
            </div>
            <header>
              <span class="doc-cat">${escapeHtml(doc.category || "Geophysics Notes")} · ${escapeHtml(k.label)}</span>
              <h3>${titleSafe}</h3>
            </header>
            <div class="doc-body">
              ${doc.description ? `<p class="doc-desc">${escapeHtml(doc.description)}</p>` : ""}
              ${facts ? `<ul class="doc-facts">${facts}</ul>` : ""}
              ${tags}
            </div>
            <footer>
              ${doc._dl
                ? `<a class="doc-btn doc-btn-primary" href="${escapeHtml(doc._dl)}" ${doc._kind === "link" ? 'target="_blank" rel="noopener noreferrer"' : `download="${escapeHtml(doc.file_name || "")}"`}>
                    ${icon(doc._kind === "link" ? "i-external" : "i-download")}${doc._kind === "link" ? "Open" : "Download"}<span class="sr-only"> ${titleSafe}</span>
                  </a>`
                : `<button type="button" class="doc-btn doc-btn-primary" disabled>Unavailable</button>`}
              ${doc._preview ? `<button type="button" class="doc-btn" data-act="preview" data-id="${escapeHtml(doc.id)}">${icon("i-eye")}Preview<span class="sr-only"> ${titleSafe}</span></button>` : ""}
              <button type="button" class="doc-btn doc-btn-icon" data-act="copy" data-id="${escapeHtml(doc.id)}" title="Copy direct download link">
                ${icon("i-link")}<span class="sr-only">Copy download link for ${titleSafe}</span>
              </button>
              ${navigator.share ? `<button type="button" class="doc-btn doc-btn-icon" data-act="share" data-id="${escapeHtml(doc.id)}" title="Share">
                ${icon("i-share")}<span class="sr-only">Share ${titleSafe}</span>
              </button>` : ""}
            </footer>
          </article>
        </li>`;
    }

    function emptyHtml(kind) {
      if (kind === "unavailable") {
        return `<li class="lib-empty">
          <span class="lib-empty-ico" aria-hidden="true">${icon("i-library")}</span>
          <h3>The archive is being curated</h3>
          <p>New notes, lecture decks, books and research papers are being prepared for publication. Check back soon — or explore the writing in the meantime.</p>
          <div class="lib-empty-actions">
            <a class="doc-btn doc-btn-primary" href="/blog/">Read the blog</a>
            <a class="doc-btn" href="/">Back to portfolio</a>
          </div>
        </li>`;
      }
      if (kind === "none") {
        return `<li class="lib-empty">
          <span class="lib-empty-ico" aria-hidden="true">${icon("i-library")}</span>
          <h3>First documents coming soon</h3>
          <p>The shelves are set up and ready. Geophysics notes, presentations, books and papers will appear here as they are published.</p>
        </li>`;
      }
      return `<li class="lib-empty">
        <span class="lib-empty-ico" aria-hidden="true">${icon("i-search")}</span>
        <h3>No documents match your filters</h3>
        <p>Try a broader keyword, another collection, or a different file type.</p>
        <div class="lib-empty-actions"><button type="button" class="doc-btn doc-btn-primary" data-act="reset">Clear all filters</button></div>
      </li>`;
    }

    /* ---------- render ---------- */
    function renderActive() {
      const chips = [];
      if (state.cat !== "all") chips.push(`<button type="button" class="lib-chip" data-clear="cat">${escapeHtml(state.cat)}${icon("i-close")}<span class="sr-only">Remove filter</span></button>`);
      if (state.type !== "all") chips.push(`<button type="button" class="lib-chip" data-clear="type">${escapeHtml(typeSelect.selectedOptions[0].textContent)}${icon("i-close")}<span class="sr-only">Remove filter</span></button>`);
      if (state.q.trim()) chips.push(`<button type="button" class="lib-chip" data-clear="q">“${escapeHtml(state.q.trim())}”${icon("i-close")}<span class="sr-only">Remove search</span></button>`);
      if (chips.length > 1) chips.push(`<button type="button" class="lib-clear" data-act="reset">Clear all</button>`);
      activeEl.innerHTML = chips.join("");
    }

    function render() {
      if (!loaded) return;
      const list = filtered();
      const showFeatured = !isFiltering() && state.sort === "featured" && allDocs.some((d) => d.featured);
      let featured = showFeatured ? list.filter((d) => d.featured).slice(0, 3) : [];
      if (featured.length >= list.length) featured = []; // keep the main grid non-empty
      const featuredIds = new Set(featured.map((d) => d.id));
      const main = list.filter((d) => !featuredIds.has(d.id));

      featuredSection.hidden = !featured.length;
      featuredGrid.innerHTML = featured.map(cardHtml).join("");

      grid.classList.toggle("is-list", state.view === "list");
      grid.setAttribute("aria-busy", "false");
      resultsTitle.textContent = state.cat !== "all" ? state.cat : (featured.length ? "More from the archive" : "All documents");

      if (!allDocs.length) {
        grid.innerHTML = emptyHtml("none");
        summaryEl.textContent = "No documents published yet.";
      } else if (!list.length) {
        grid.innerHTML = emptyHtml("filtered");
        summaryEl.innerHTML = `<strong>0</strong> of ${allDocs.length} documents match.`;
      } else {
        grid.innerHTML = main.map(cardHtml).join("");
        summaryEl.innerHTML = isFiltering()
          ? `<strong>${list.length}</strong> of ${allDocs.length} documents match.`
          : `<strong>${allDocs.length}</strong> ${allDocs.length === 1 ? "document" : "documents"} across ${new Set(allDocs.map((d) => d.category || "Other")).size} collections.`;
      }
      renderActive();
      renderCollections();
    }

    function update(mutator, animate = true) {
      mutator();
      syncUrl();
      if (animate && allDocs.length <= 60) withTransition(render); else render();
    }

    /* ---------- JSON-LD for crawlers ---------- */
    function injectStructuredData() {
      if (!allDocs.length) return;
      const data = {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: "Geophysics Library documents",
        numberOfItems: allDocs.length,
        itemListElement: allDocs.slice(0, 50).map((d, i) => ({
          "@type": "ListItem",
          position: i + 1,
          item: {
            "@type": "DigitalDocument",
            name: d.title,
            description: d.description || undefined,
            url: `${SITE}/library/?doc=${encodeURIComponent(d.id)}`,
            encodingFormat: d.mime_type || undefined,
            dateCreated: d.doc_year || undefined,
            datePublished: d.published_at || undefined,
            keywords: Array.isArray(d.tags) && d.tags.length ? d.tags.join(", ") : undefined,
            author: d.author_source ? { "@type": "Person", name: d.author_source } : undefined,
            isAccessibleForFree: true,
          },
        })),
      };
      const s = document.createElement("script");
      s.type = "application/ld+json";
      s.textContent = JSON.stringify(data);
      document.head.appendChild(s);
    }

    /* ---------- preview ---------- */
    function setDialogMessage(html) {
      dialogBody.innerHTML = `<div class="lib-dialog-msg">${html}</div>`;
    }

    async function loadTextPreview(doc, signal) {
      setDialogMessage(`<div class="lib-spinner"></div>Loading preview…`);
      if (Number(doc.file_size) > TEXT_PREVIEW_MAX) {
        setDialogMessage(`${icon("i-size")}<p>This file is ${escapeHtml(formatBytes(doc.file_size))} — too large to preview in the browser. Use Download instead.</p>`);
        return;
      }
      try {
        const res = await fetch(doc._url, { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const lines = text.split(/\r?\n/);
        const pre = document.createElement("pre");
        pre.tabIndex = 0;
        pre.setAttribute("aria-label", `Contents of ${doc.file_name || doc.title}`);
        pre.textContent = lines.slice(0, TEXT_PREVIEW_LINES).join("\n") +
          (lines.length > TEXT_PREVIEW_LINES ? `\n\n… ${lines.length - TEXT_PREVIEW_LINES} more lines — download the file to see everything.` : "");
        dialogBody.replaceChildren(pre);
      } catch (err) {
        if (err.name === "AbortError") return;
        setDialogMessage(`${icon("i-external")}<p>Preview isn't available for this file here. <a href="${escapeHtml(doc._url)}" target="_blank" rel="noopener noreferrer" style="color:#5eead4">Open it in a new tab</a> instead.</p>`);
      }
    }

    function openPreview(doc) {
      if (!doc || !doc._preview) return;
      if (previewAbort) previewAbort.abort();
      previewAbort = new AbortController();

      const k = KINDS[doc._kind];
      dialog.style.setProperty("--accent", getComputedStyle(document.documentElement).getPropertyValue(`--k-${doc._kind}`) || "");
      dialogIco.innerHTML = icon(k.icon);
      dialogTitle.textContent = doc.title || "Document preview";
      dialogMeta.textContent = [doc.category, (doc._ext || "").toUpperCase(), formatBytes(doc.file_size), doc.author_source].filter(Boolean).join(" · ");
      dialogDownload.href = doc._dl;
      dialogDownload.setAttribute("download", doc.file_name || "document");
      dialogOpen.href = doc._url;

      if (doc._preview === "image") {
        const img = document.createElement("img");
        img.src = doc._url;
        img.alt = doc.title || "";
        img.decoding = "async";
        dialogBody.replaceChildren(img);
      } else if (doc._preview === "text") {
        loadTextPreview(doc, previewAbort.signal);
      } else {
        const iframe = document.createElement("iframe");
        iframe.title = `Preview of ${doc.title || "document"}`;
        iframe.loading = "eager";
        iframe.referrerPolicy = "no-referrer";
        iframe.src = doc._preview === "office"
          ? `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(doc._url)}`
          : doc._url;
        dialogBody.replaceChildren(iframe);
      }

      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        window.open(doc._url, "_blank", "noopener,noreferrer");
      }
    }

    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); }); // closedby fallback
    dialog.addEventListener("close", () => {
      if (previewAbort) previewAbort.abort();
      dialogBody.replaceChildren();
      const p = new URLSearchParams(location.search);
      if (p.has("doc")) { p.delete("doc"); const qs = p.toString(); history.replaceState(null, "", qs ? `?${qs}` : location.pathname); }
    });

    /* ---------- actions ---------- */
    async function copyText(text, okMsg) {
      try {
        await navigator.clipboard.writeText(text);
        toast(okMsg);
      } catch (_) {
        window.prompt("Copy this link:", text);
      }
    }

    function handleAction(e) {
      const el = e.target.closest("[data-act], [data-tag], [data-clear]");
      if (!el) return;
      if (el.dataset.tag) {
        update(() => { state.q = el.dataset.tag; searchInput.value = state.q; });
        document.getElementById("lib-results").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
        return;
      }
      if (el.dataset.clear) {
        const key = el.dataset.clear;
        update(() => {
          if (key === "q") { state.q = ""; searchInput.value = ""; }
          if (key === "cat") state.cat = "all";
          if (key === "type") { state.type = "all"; typeSelect.value = "all"; }
        });
        return;
      }
      const doc = allDocs.find((d) => d.id === el.dataset.id);
      switch (el.dataset.act) {
        case "preview": openPreview(doc); break;
        case "copy": if (doc && doc._dl) copyText(doc._dl, "Direct download link copied"); break;
        case "share":
          if (doc && navigator.share) {
            navigator.share({ title: doc.title, text: doc.description || doc.title, url: deepLinkFor(doc) }).catch(() => {});
          }
          break;
        case "reset":
          update(() => {
            state.q = ""; state.cat = "all"; state.type = "all";
            searchInput.value = ""; typeSelect.value = "all";
          });
          break;
      }
    }
    document.getElementById("main").addEventListener("click", handleAction);

    collList.addEventListener("click", (e) => {
      const btn = e.target.closest(".lib-coll");
      if (!btn) return;
      update(() => { state.cat = state.cat === btn.dataset.cat ? "all" : btn.dataset.cat; });
    });

    document.querySelectorAll(".lib-topic").forEach((btn) => {
      btn.addEventListener("click", () => {
        update(() => { state.q = btn.dataset.topic; searchInput.value = state.q; });
        document.getElementById("lib-results").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
      });
    });

    let searchTimer = 0;
    searchInput.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => update(() => { state.q = searchInput.value; }, false), 120);
    });
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && searchInput.value) {
        e.preventDefault();
        searchInput.value = "";
        update(() => { state.q = ""; }, false);
      }
    });
    typeSelect.addEventListener("change", () => update(() => { state.type = typeSelect.value; }));
    sortSelect.addEventListener("change", () => update(() => { state.sort = sortSelect.value; }));

    function applyView() {
      viewBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    }
    viewBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        update(() => { state.view = btn.dataset.view; localStorage.setItem("lib-view", state.view); applyView(); });
      });
    });
    applyView();

    // "/" focuses search (ignored while typing in a field)
    document.addEventListener("keydown", (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (dialog.open) return;
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    });

    /* ---------- load ---------- */
    renderCollections();
    const res = await fetchPublishedDocuments();
    loaded = true;
    grid.setAttribute("aria-busy", "false");

    if (!res.ok) {
      console.info("[Library] Documents unavailable:", res.reason,
        "— run Sections 8 & 9 of manage/admin/schema.sql in Supabase, then publish from /manage/admin/library.html.");
      grid.innerHTML = emptyHtml("unavailable");
      summaryEl.textContent = "The archive will open shortly.";
      ["stat-docs", "stat-colls", "stat-size", "stat-updated"].forEach((id) => { $(id).textContent = "—"; });
      collList.querySelectorAll("[data-count]").forEach((el) => { el.textContent = "Soon"; });
      collList.querySelectorAll(".lib-coll").forEach((b) => b.classList.add("is-empty"));
      return;
    }

    allDocs = res.rows.map(enrich);
    renderStats();
    render();
    injectStructuredData();

    // Deep link: /library/?doc=<id>
    const target = params.get("doc");
    if (target) {
      const doc = allDocs.find((d) => d.id === target);
      const card = doc && document.getElementById(`doc-${doc.id}`);
      if (card) {
        card.classList.add("is-target");
        card.scrollIntoView({ behavior: "auto", block: "center" });
        setTimeout(() => card.classList.remove("is-target"), 4000);
        if (doc._preview) openPreview(doc);
      }
    }
  });
})();
