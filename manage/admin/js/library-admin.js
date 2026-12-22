/**
 * Admin Library Manager (/manage/admin/library.html)
 * Upload geophysics notes, presentations, books, and research papers to the
 * public `public-library` Supabase Storage bucket, manage metadata/visibility,
 * copy direct download links, and publish to /library/.
 */
(async function () {
  "use strict";

  const user = await Auth.requireAuth();
  if (!user) return;

  const BUCKET = (window.VAULT_CONFIG && window.VAULT_CONFIG.LIBRARY_BUCKET) || "public-library";
  const MAX_MB = (window.VAULT_CONFIG && window.VAULT_CONFIG.MAX_FILE_SIZE_MB) || 100;
  const ALLOWED_EXTS = (window.VAULT_CONFIG && window.VAULT_CONFIG.ALLOWED_LIBRARY_EXTS) || [
    "pdf", "ppt", "pptx", "doc", "docx", "xls", "xlsx", "txt", "csv", "md",
    "zip", "epub", "las", "png", "jpg", "jpeg", "webp"
  ];

  const setupBanner = document.getElementById("lib-setup-banner");
  const editorPanel = document.getElementById("doc-editor-panel");
  const tbody = document.getElementById("lib-tbody");
  const searchInput = document.getElementById("global-search");
  const catFilter = document.getElementById("filter-lib-cat");

  // Form fields
  const form = document.getElementById("doc-form");
  const fId = document.getElementById("doc-id");
  const fStoragePath = document.getElementById("doc-storage-path");
  const fMime = document.getElementById("doc-mime");
  const fSize = document.getElementById("doc-size");
  const fUrl = document.getElementById("doc-file-url");
  const fFileName = document.getElementById("doc-file-name");
  const fTitle = document.getElementById("doc-title");
  const fCategory = document.getElementById("doc-category");
  const fYear = document.getElementById("doc-year");
  const fAuthor = document.getElementById("doc-author");
  const fTags = document.getElementById("doc-tags");
  const fDesc = document.getElementById("doc-desc");
  const fStatus = document.getElementById("doc-status");
  const fFeatured = document.getElementById("doc-featured");
  const formStatus = document.getElementById("doc-form-status");
  const saveDraftBtn = document.getElementById("save-doc-draft-btn");
  const publishBtn = document.getElementById("publish-doc-btn");

  const dropzone = document.getElementById("lib-dropzone");
  const fileInput = document.getElementById("lib-file-input");
  const uploadRow = document.getElementById("lib-upload-row");
  const uploadIco = document.getElementById("lib-upload-ico");
  const uploadName = document.getElementById("lib-upload-name");
  const uploadBar = document.getElementById("lib-upload-bar");
  const uploadPct = document.getElementById("lib-upload-pct");

  const state = {
    docs: [],
    statusFilter: "all",
    catFilter: "all",
    search: "",
    uploading: false,
    saving: false,
  };

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function cleanFilename(name) {
    return String(name || "document").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120);
  }

  function titleFromFilename(name) {
    return String(name || "")
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function guessCategory(name) {
    const ext = UI.extOf(name);
    if (["ppt", "pptx"].includes(ext)) return "Presentations";
    if (ext === "epub") return "Books";
    if (["las", "csv", "xls", "xlsx"].includes(ext)) return "Well Logs & Data";
    return "Geophysics Notes";
  }

  function downloadUrlFor(doc) {
    const url = String(doc.file_url || "");
    if (url.includes("/storage/v1/object/public/")) {
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}download=${encodeURIComponent(doc.file_name || "document")}`;
    }
    return url;
  }

  /* ---------------- File upload to `public-library` ---------------- */
  async function handleFileUpload(file) {
    const ext = UI.extOf(file.name);
    if (!ALLOWED_EXTS.includes(ext)) {
      UI.toast(`.${ext} is not allowed. Supported: ${ALLOWED_EXTS.join(", ")}`, "error");
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      UI.toast(`File exceeds ${MAX_MB} MB. For larger books, paste an external Google Drive / OneDrive URL below.`, "error");
      return;
    }

    state.uploading = true;
    uploadRow.classList.remove("hidden", "done", "error");
    uploadIco.className = "file-ico " + UI.fileIconClass(file.name);
    uploadIco.textContent = UI.fileIconGlyph(file.name);
    uploadName.textContent = `${file.name} (${UI.formatBytes(file.size)})`;
    uploadBar.style.width = "0%";
    uploadPct.textContent = "0%";
    formStatus.textContent = "Uploading document to public library…";

    const path = `${user.id}/${Date.now()}-${cleanFilename(file.name)}`;

    try {
      const { data: signed, error: signErr } = await window.sb.storage
        .from(BUCKET)
        .createSignedUploadUrl(path);
      if (signErr) throw signErr;

      await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", signed.signedUrl);
        xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            const pct = Math.round((e.loaded / e.total) * 100);
            uploadBar.style.width = pct + "%";
            uploadPct.textContent = pct + "%";
          }
        };
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
        xhr.onerror = () => reject(new Error("Network error during upload."));
        xhr.send(file);
      });

      const { data: pub } = window.sb.storage.from(BUCKET).getPublicUrl(path);
      if (!pub || !pub.publicUrl) throw new Error("Could not resolve public file URL.");

      fStoragePath.value = path;
      fUrl.value = pub.publicUrl;
      fFileName.value = file.name;
      fMime.value = file.type || "application/octet-stream";
      fSize.value = String(file.size || 0);
      if (!fTitle.value.trim()) fTitle.value = titleFromFilename(file.name);
      if (!fId.value) fCategory.value = guessCategory(file.name);
      if (!fYear.value.trim()) fYear.value = String(new Date().getFullYear());

      uploadBar.style.width = "100%";
      uploadPct.textContent = "✓ Done";
      uploadRow.classList.add("done");
      formStatus.textContent = "File uploaded — review metadata and click Publish to /library/.";
      UI.toast(`"${file.name}" uploaded successfully`, "success");
    } catch (err) {
      uploadRow.classList.add("error");
      uploadPct.textContent = "Failed";
      formStatus.textContent = err.message || "Upload failed.";
      UI.toast(err.message || "Upload failed", "error");
    } finally {
      state.uploading = false;
    }
  }

  /* ---------------- Data loading & table rendering ---------------- */
  async function loadDocs() {
    tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><p>Loading documents…</p></div></td></tr>';
    const { data, error } = await window.sb
      .from("library_documents")
      .select("*")
      .order("updated_at", { ascending: false });

    if (error) {
      if (String(error.message || "").toLowerCase().includes("library_documents") || error.code === "42P01") {
        setupBanner.classList.remove("hidden");
      }
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><h4>Could not load library</h4><p>${escapeHtml(error.message)}</p></div></td></tr>`;
      return;
    }

    setupBanner.classList.add("hidden");
    state.docs = data || [];
    updateStats();
    renderTable();
  }

  function updateStats() {
    const total = state.docs.length;
    const pub = state.docs.filter((d) => d.status === "published").length;
    const totalBytes = state.docs.reduce((sum, d) => sum + (Number(d.file_size) || 0), 0);
    document.getElementById("stat-lib-total").textContent = total;
    document.getElementById("stat-lib-pub").textContent = pub;
    document.getElementById("stat-lib-draft").textContent = total - pub;
    document.getElementById("stat-lib-size").textContent = UI.formatBytes(totalBytes);
  }

  function renderTable() {
    const q = state.search.toLowerCase();
    const rows = state.docs.filter((d) => {
      if (state.statusFilter !== "all" && d.status !== state.statusFilter) return false;
      if (state.catFilter !== "all" && d.category !== state.catFilter) return false;
      if (!q) return true;
      const hay = `${d.title} ${d.description} ${d.category} ${d.file_name} ${d.author_source || ""} ${(d.tags || []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">
        <h4>No documents found</h4>
        <p>Click <strong>Upload &amp; Publish</strong> above to add geophysics notes, presentations, books, or research papers.</p>
      </div></td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((d) => {
      const isPub = d.status === "published";
      const dlUrl = downloadUrlFor(d);
      return `
        <tr data-id="${escapeHtml(d.id)}">
          <td class="file-name-td">
            <div class="post-table-title">
              <div class="file-ico ${UI.fileIconClass(d.file_name)}">${UI.fileIconGlyph(d.file_name)}</div>
              <div style="min-width:0;">
                <b class="post-row-name">${d.featured ? "★ " : ""}${escapeHtml(d.title)}</b>
                <div class="post-row-slug">${escapeHtml(d.file_name)}${d.author_source ? " · " + escapeHtml(d.author_source) : ""}</div>
              </div>
            </div>
          </td>
          <td data-label="Category"><span class="badge b-geophysics">${escapeHtml(d.category)}</span></td>
          <td data-label="Status"><span class="badge ${isPub ? "b-certificates" : "b-career"}">${isPub ? "Published" : "Private"}</span></td>
          <td data-label="Size">${d.file_size ? UI.formatBytes(d.file_size) : "External"}</td>
          <td data-label="Updated">${UI.timeAgo(d.updated_at || d.created_at)}</td>
          <td style="text-align:right;white-space:nowrap;">
            <a class="icon-action" href="${escapeHtml(dlUrl)}" download="${escapeHtml(d.file_name)}" target="_blank" rel="noopener noreferrer" title="Download"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4v12m-5-5 5 5 5-5"/><path d="M4 20h16"/></svg></a>
            <button type="button" class="icon-action" data-row-act="copy" title="Copy direct download link"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>
            <button type="button" class="icon-action" data-row-act="edit" title="Edit details"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
            <button type="button" class="icon-action" data-row-act="toggle" title="${isPub ? "Make Private" : "Publish to /library/"}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></button>
            <button type="button" class="icon-action" data-row-act="delete" title="Delete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0 1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12"/></svg></button>
          </td>
        </tr>`;
    }).join("");
  }

  /* ---------------- Open / Close Editor ---------------- */
  function openEditor(doc) {
    editorPanel.classList.remove("hidden");
    uploadRow.classList.add("hidden");
    formStatus.textContent = "";

    if (doc) {
      document.getElementById("editor-panel-title").textContent = "Edit Document Details";
      fId.value = doc.id;
      fStoragePath.value = doc.storage_path || "";
      fMime.value = doc.mime_type || "";
      fSize.value = String(doc.file_size || 0);
      fUrl.value = doc.file_url || "";
      fFileName.value = doc.file_name || "";
      fTitle.value = doc.title || "";
      fCategory.value = doc.category || "Geophysics Notes";
      fYear.value = doc.doc_year || "";
      fAuthor.value = doc.author_source || "";
      fTags.value = Array.isArray(doc.tags) ? doc.tags.join(", ") : "";
      fDesc.value = doc.description || "";
      fStatus.value = doc.status || "published";
      fFeatured.checked = !!doc.featured;
    } else {
      document.getElementById("editor-panel-title").textContent = "Upload & Publish Document";
      form.reset();
      fId.value = "";
      fStoragePath.value = "";
      fMime.value = "";
      fSize.value = "0";
      fStatus.value = "published";
      fYear.value = String(new Date().getFullYear());
      fAuthor.value = "Md Ashraf Ali";
    }
    editorPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeEditor() {
    editorPanel.classList.add("hidden");
  }

  /* ---------------- Save / Publish ---------------- */
  async function saveDoc(overrideStatus) {
    if (state.saving || state.uploading) return;
    const title = fTitle.value.trim();
    const fileUrl = fUrl.value.trim();
    const fileName = fFileName.value.trim() || (fileUrl.split("/").pop() || "document").split("?")[0];
    const targetStatus = overrideStatus || fStatus.value || "published";

    if (!fileUrl) {
      fUrl.focus();
      UI.toast("Please upload a file or paste a direct download URL.", "error");
      return;
    }
    if (!title) {
      fTitle.focus();
      UI.toast("Please enter a document title.", "error");
      return;
    }

    const existing = state.docs.find((d) => d.id === fId.value);
    const payload = {
      user_id: user.id,
      title,
      description: fDesc.value.trim(),
      category: fCategory.value || "Geophysics Notes",
      tags: fTags.value.split(",").map((t) => t.trim()).filter(Boolean),
      author_source: fAuthor.value.trim() || null,
      doc_year: fYear.value.trim() || null,
      file_name: fileName,
      storage_path: fStoragePath.value.trim() || null,
      file_url: fileUrl,
      mime_type: fMime.value.trim() || null,
      file_size: parseInt(fSize.value, 10) || 0,
      status: targetStatus,
      featured: !!fFeatured.checked,
      published_at: targetStatus === "published"
        ? (existing && existing.published_at ? existing.published_at : new Date().toISOString())
        : (existing ? existing.published_at : null),
    };

    state.saving = true;
    saveDraftBtn.disabled = true;
    publishBtn.disabled = true;
    formStatus.textContent = targetStatus === "published" ? "Publishing to /library/…" : "Saving private draft…";

    try {
      const res = fId.value
        ? await window.sb.from("library_documents").update(payload).eq("id", fId.value).select().single()
        : await window.sb.from("library_documents").insert(payload).select().single();
      if (res.error) throw res.error;

      UI.toast(targetStatus === "published" ? "Published live to /library/!" : "Saved as private draft", "success");
      closeEditor();
      await loadDocs();
    } catch (err) {
      formStatus.textContent = err.message || "Save failed.";
      UI.toast(err.message || "Could not save document", "error");
    } finally {
      state.saving = false;
      saveDraftBtn.disabled = false;
      publishBtn.disabled = false;
    }
  }

  /* ---------------- Wiring ---------------- */
  document.getElementById("new-doc-btn").addEventListener("click", () => openEditor(null));
  document.getElementById("close-editor-btn").addEventListener("click", closeEditor);

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); } });
  ["dragenter", "dragover"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("drag-over"); })
  );
  ["dragleave", "drop"].forEach((ev) =>
    dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove("drag-over"); })
  );
  dropzone.addEventListener("drop", (e) => {
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFileUpload(file);
  });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (file) handleFileUpload(file);
  });

  saveDraftBtn.addEventListener("click", () => saveDoc("draft"));
  form.addEventListener("submit", (e) => { e.preventDefault(); saveDoc("published"); });

  document.querySelectorAll("[data-lib-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.statusFilter = btn.dataset.libStatus;
      document.querySelectorAll("[data-lib-status]").forEach((b) => {
        const active = b === btn;
        b.className = "btn btn-sm " + (active ? "btn-primary" : "btn-ghost");
        b.setAttribute("aria-pressed", String(active));
      });
      renderTable();
    });
  });

  catFilter.addEventListener("change", () => { state.catFilter = catFilter.value; renderTable(); });
  searchInput.addEventListener("input", () => { state.search = searchInput.value.trim(); renderTable(); });

  tbody.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-row-act]");
    if (!btn) return;
    const id = btn.closest("tr")?.dataset.id;
    const doc = state.docs.find((d) => d.id === id);
    if (!doc) return;

    const act = btn.dataset.rowAct;
    if (act === "copy") {
      await navigator.clipboard.writeText(downloadUrlFor(doc)).catch(() => {});
      UI.toast("Direct download link copied!", "success");
    } else if (act === "edit") {
      openEditor(doc);
    } else if (act === "toggle") {
      const next = doc.status === "published" ? "draft" : "published";
      const { error } = await window.sb
        .from("library_documents")
        .update({
          status: next,
          published_at: next === "published" ? (doc.published_at || new Date().toISOString()) : doc.published_at,
        })
        .eq("id", doc.id);
      if (error) { UI.toast(error.message, "error"); return; }
      UI.toast(next === "published" ? "Published live to /library/" : "Moved to private drafts", "success");
      loadDocs();
    } else if (act === "delete") {
      const ok = await UI.confirmDialog({
        title: "Delete document?",
        body: `"${doc.title}" will be permanently removed from your library${doc.storage_path ? " and storage" : ""}.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      if (doc.storage_path) {
        await window.sb.storage.from(BUCKET).remove([doc.storage_path]);
      }
      const { error } = await window.sb.from("library_documents").delete().eq("id", doc.id);
      if (error) { UI.toast(error.message, "error"); return; }
      UI.toast("Document deleted", "success");
      loadDocs();
    }
  });

  loadDocs();
})();
