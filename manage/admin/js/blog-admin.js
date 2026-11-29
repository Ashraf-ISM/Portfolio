/**
 * Blog Studio Admin Controller — full CRUD on public.blog_posts, direct photo
 * and video uploads to Supabase public `blog-media` bucket with byte-level XHR
 * progress, live editorial preview, Google SERP preview, and static HTML export.
 */
(async function () {
  "use strict";

  const user = await Auth.requireAuth();
  if (!user) return;

  const E = window.BlogEngine;
  const BLOG_BUCKET = (window.VAULT_CONFIG && window.VAULT_CONFIG.BLOG_BUCKET) || "blog-media";
  const MAX_MB = (window.VAULT_CONFIG && window.VAULT_CONFIG.MAX_BLOG_MEDIA_MB) || 50;

  // Views & DOM refs
  const listView = document.getElementById("posts-list-view");
  const composerView = document.getElementById("post-composer-view");
  const topActions = document.getElementById("composer-top-actions");
  const setupBanner = document.getElementById("setup-banner");
  const tbody = document.getElementById("posts-tbody");
  const searchInput = document.getElementById("global-search");

  // Form refs
  const form = document.getElementById("post-form");
  const fId = document.getElementById("post-id");
  const fTitle = document.getElementById("post-title");
  const fSlug = document.getElementById("post-slug");
  const fCategory = document.getElementById("post-category");
  const fExcerpt = document.getElementById("post-excerpt");
  const fTags = document.getElementById("post-tags");
  const fReadTime = document.getElementById("post-readtime");
  const fCoverUrl = document.getElementById("cover-url-input");
  const fCoverAlt = document.getElementById("cover-alt-input");
  const fSeoTitle = document.getElementById("seo-title");
  const fSeoDesc = document.getElementById("seo-desc");
  const fContent = document.getElementById("post-content");

  const coverPreviewImg = document.getElementById("cover-preview-img");
  const coverPlaceholder = document.getElementById("cover-placeholder");
  const removeCoverBtn = document.getElementById("remove-cover-btn");
  const coverUploadStatus = document.getElementById("cover-upload-status");
  const mediaProgress = document.getElementById("media-upload-progress");
  const composerStatus = document.getElementById("composer-status");
  const saveDraftBtn = document.getElementById("save-draft-btn");
  const publishBtn = document.getElementById("publish-btn");

  const state = {
    posts: [],
    statusFilter: "all",
    search: "",
    slugTouched: false,
    saving: false,
  };

  /* ---------------- Media upload to Supabase `blog-media` ---------------- */
  function cleanFilename(name) {
    return String(name || "media").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100);
  }

  async function uploadBlogMedia(file, kind, onProgress) {
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const imgExts = (window.VAULT_CONFIG && window.VAULT_CONFIG.ALLOWED_BLOG_IMAGE_EXTS) || ["png", "jpg", "jpeg", "webp", "gif", "avif"];
    const vidExts = (window.VAULT_CONFIG && window.VAULT_CONFIG.ALLOWED_BLOG_VIDEO_EXTS) || ["mp4", "webm", "mov", "ogg"];
    const allowed = kind === "video" ? vidExts : imgExts;

    if (!allowed.includes(ext)) {
      throw new Error(`.${ext} is not a supported ${kind} format (${allowed.join(", ")}).`);
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      throw new Error(`File exceeds the ${MAX_MB} MB upload limit.`);
    }

    const folder = kind === "video" ? "videos" : "images";
    const path = `${user.id}/${folder}/${Date.now()}-${cleanFilename(file.name)}`;

    const { data: signed, error: signErr } = await window.sb.storage
      .from(BLOG_BUCKET)
      .createSignedUploadUrl(path);
    if (signErr) throw signErr;

    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", signed.signedUrl);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
      xhr.onerror = () => reject(new Error("Network error during media upload."));
      xhr.send(file);
    });

    const { data: pub } = window.sb.storage.from(BLOG_BUCKET).getPublicUrl(path);
    if (!pub || !pub.publicUrl) throw new Error("Could not resolve public URL for uploaded media.");
    return pub.publicUrl;
  }

  /* ---------------- Posts List ---------------- */
  async function loadPosts() {
    tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><p>Loading articles…</p></div></td></tr>';
    const { data, error } = await window.sb
      .from("blog_posts")
      .select("*")
      .order("updated_at", { ascending: false });

    if (error) {
      if (String(error.message || "").toLowerCase().includes("blog_posts") || error.code === "42P01") {
        setupBanner.classList.remove("hidden");
      }
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state"><h4>Could not load posts</h4><p>${E.escapeHtml(error.message)}</p></div></td></tr>`;
      return;
    }

    setupBanner.classList.add("hidden");
    state.posts = data || [];
    updateStats();
    renderTable();
  }

  function updateStats() {
    const total = state.posts.length;
    const pub = state.posts.filter((p) => p.status === "published").length;
    document.getElementById("stat-posts-total").textContent = total;
    document.getElementById("stat-posts-published").textContent = pub;
    document.getElementById("stat-posts-drafts").textContent = total - pub;
  }

  function renderTable() {
    const q = state.search.toLowerCase();
    const rows = state.posts.filter((p) => {
      if (state.statusFilter !== "all" && p.status !== state.statusFilter) return false;
      if (!q) return true;
      const hay = `${p.title} ${p.category} ${(p.tags || []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">
        <h4>No articles yet</h4>
        <p>Click <strong>New Article</strong> above to write your first post with photos and videos.</p>
      </div></td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((p) => {
      const isPub = p.status === "published";
      const thumb = E.safeUrl(p.cover_image_url, false);
      return `
        <tr data-id="${E.escapeHtml(p.id)}">
          <td class="file-name-td">
            <div class="post-table-title">
              ${thumb ? `<img class="post-mini-thumb" src="${E.escapeHtml(thumb)}" alt="">` : '<div class="file-ico doc">MD</div>'}
              <div style="min-width:0;">
                <b class="post-row-name">${E.escapeHtml(p.title)}</b>
                <div class="post-row-slug">/blog/post.html?slug=${E.escapeHtml(p.slug)}</div>
              </div>
            </div>
          </td>
          <td data-label="Category"><span class="badge b-geophysics">${E.escapeHtml(p.category || "Geoscience")}</span></td>
          <td data-label="Status"><span class="badge ${isPub ? "b-certificates" : "b-career"}">${isPub ? "Published" : "Draft"}</span></td>
          <td data-label="Read Time">${p.read_time_min || 5} min</td>
          <td data-label="Updated">${UI.timeAgo(p.updated_at || p.created_at)}</td>
          <td style="text-align:right;white-space:nowrap;">
            ${isPub ? `<a class="icon-action" href="/blog/post.html?slug=${encodeURIComponent(p.slug)}" target="_blank" rel="noopener noreferrer" title="View live"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></a>` : ""}
            <button type="button" class="icon-action" data-row-act="edit" title="Edit"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
            <button type="button" class="icon-action" data-row-act="toggle" title="${isPub ? "Move to Draft" : "Publish Live"}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></button>
            <button type="button" class="icon-action" data-row-act="delete" title="Delete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0 1 12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-12"/></svg></button>
          </td>
        </tr>`;
    }).join("");
  }

  /* ---------------- View switching ---------------- */
  function openListView() {
    composerView.classList.add("hidden");
    topActions.classList.add("hidden");
    listView.classList.remove("hidden");
    document.getElementById("studio-heading").textContent = "Blog Studio";
    document.getElementById("studio-subtitle").textContent = "Write, upload photos & videos, preview in real time, and publish directly to your portfolio.";
    loadPosts();
  }

  function openComposer(post) {
    listView.classList.add("hidden");
    composerView.classList.remove("hidden");
    topActions.classList.remove("hidden");
    composerStatus.textContent = "";

    if (post) {
      document.getElementById("studio-heading").textContent = "Edit Article";
      document.getElementById("studio-subtitle").textContent = `Editing "${post.title}" (${post.status})`;
      fId.value = post.id;
      fTitle.value = post.title || "";
      fSlug.value = post.slug || "";
      fCategory.value = post.category || "Geoscience AI/ML";
      fExcerpt.value = post.excerpt || "";
      fTags.value = Array.isArray(post.tags) ? post.tags.join(", ") : "";
      fReadTime.value = post.read_time_min || 5;
      fCoverUrl.value = post.cover_image_url || "";
      fCoverAlt.value = post.cover_image_alt || "";
      fSeoTitle.value = post.seo_title || "";
      fSeoDesc.value = post.seo_description || "";
      fContent.value = post.content_md || "";
      state.slugTouched = true;
    } else {
      document.getElementById("studio-heading").textContent = "New Article";
      document.getElementById("studio-subtitle").textContent = "Draft with Markdown, upload photos & videos, and publish straight to your portfolio.";
      form.reset();
      fId.value = "";
      fReadTime.value = 5;
      state.slugTouched = false;
    }

    syncCoverPreview();
    updatePreview();
    fTitle.focus();
  }

  /* ---------------- Live Preview & SERP Preview ---------------- */
  let previewTimer = null;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, 120);
  }

  function syncCoverPreview() {
    const src = E.safeUrl(fCoverUrl.value, false);
    if (src) {
      coverPreviewImg.src = src;
      coverPreviewImg.classList.remove("hidden");
      coverPlaceholder.classList.add("hidden");
      removeCoverBtn.classList.remove("hidden");
    } else {
      coverPreviewImg.src = "";
      coverPreviewImg.classList.add("hidden");
      coverPlaceholder.classList.remove("hidden");
      removeCoverBtn.classList.add("hidden");
    }
  }

  async function updatePreview() {
    const title = fTitle.value.trim() || "Article Headline Preview";
    const excerpt = fExcerpt.value.trim();
    const md = fContent.value;
    const slug = fSlug.value.trim() || "your-article";

    document.getElementById("pv-cat").textContent = fCategory.value || "Geoscience";
    document.getElementById("pv-title").textContent = title;
    document.getElementById("pv-excerpt").textContent = excerpt;

    const coverSrc = E.safeUrl(fCoverUrl.value, false);
    const pvCover = document.getElementById("pv-cover");
    if (coverSrc) {
      document.getElementById("pv-cover-img").src = coverSrc;
      document.getElementById("pv-cover-img").alt = fCoverAlt.value.trim() || title;
      pvCover.classList.remove("hidden");
    } else {
      pvCover.classList.add("hidden");
    }

    // Auto read time
    if (md.trim()) {
      fReadTime.value = E.estimateReadTime(md);
    }

    // SEO SERP preview & counters
    const seoT = fSeoTitle.value.trim() || title;
    const seoD = fSeoDesc.value.trim() || excerpt || "Your meta description will preview here…";
    document.getElementById("serp-slug").textContent = slug;
    document.getElementById("serp-title").textContent = `${seoT} | Md Ashraf Ali`;
    document.getElementById("serp-desc").textContent = seoD;
    document.getElementById("seo-title-count").textContent = `${seoT.length}/60`;
    document.getElementById("seo-desc-count").textContent = `${seoD.length}/160`;

    await E.renderMarkdownInto(document.getElementById("pv-body"), md || "_Start typing on the left to see a live preview with photos, videos, tables, and callouts._");
  }

  /* ---------------- Toolbar helpers ---------------- */
  function insertAtCursor(before, after, fallback) {
    const start = fContent.selectionStart || 0;
    const end = fContent.selectionEnd || 0;
    const selected = fContent.value.slice(start, end) || fallback || "";
    const replacement = before + selected + (after || "");
    fContent.setRangeText(replacement, start, end, "end");
    fContent.focus();
    schedulePreview();
  }

  document.querySelectorAll(".tb-btn[data-md]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cmd = btn.dataset.md;
      if (cmd === "h2") insertAtCursor("\n## ", "\n", "Section Heading");
      else if (cmd === "h3") insertAtCursor("\n### ", "\n", "Subheading");
      else if (cmd === "bold") insertAtCursor("**", "**", "bold text");
      else if (cmd === "italic") insertAtCursor("*", "*", "italic text");
      else if (cmd === "code") insertAtCursor("`", "`", "code");
      else if (cmd === "codeblock") insertAtCursor("\n```python\n", "\n```\n", "# Python snippet");
      else if (cmd === "quote") insertAtCursor("\n> ", "\n", "Key takeaway or quote");
      else if (cmd === "callout") insertAtCursor("\n:::callout Key Insight\n", "\n:::\n", "Highlight an important geoscience principle here.");
      else if (cmd === "table") insertAtCursor("\n| Parameter | Model A | Model B |\n|---|---|---|\n| Accuracy | 94.2% | 97.4% |\n", "", "");
      else if (cmd === "link") {
        const url = prompt("Enter URL (https://… or /blog/…):", "https://");
        if (url) insertAtCursor("[", `](${url.trim()})`, "link text");
      }
    });
  });

  // Inline Photo upload
  const inlinePhotoInput = document.getElementById("inline-photo-input");
  document.getElementById("insert-photo-btn").addEventListener("click", () => inlinePhotoInput.click());
  inlinePhotoInput.addEventListener("change", async () => {
    const file = inlinePhotoInput.files && inlinePhotoInput.files[0];
    inlinePhotoInput.value = "";
    if (!file) return;
    mediaProgress.textContent = "Uploading photo… 0%";
    try {
      const url = await uploadBlogMedia(file, "image", (pct) => {
        mediaProgress.textContent = `Uploading photo… ${pct}%`;
      });
      const caption = prompt("Optional figure caption / alt text:", file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ")) || "";
      const alt = caption || "Article figure";
      const snippet = caption ? `\n![${alt}](${url} "${caption}")\n` : `\n![${alt}](${url})\n`;
      insertAtCursor(snippet, "", "");
      mediaProgress.textContent = "Photo inserted ✓";
      UI.toast("Photo uploaded and inserted", "success");
    } catch (err) {
      mediaProgress.textContent = "";
      UI.toast(err.message || "Photo upload failed", "error");
    }
  });

  // Inline Video upload
  const inlineVideoInput = document.getElementById("inline-video-input");
  document.getElementById("insert-video-btn").addEventListener("click", () => inlineVideoInput.click());
  inlineVideoInput.addEventListener("change", async () => {
    const file = inlineVideoInput.files && inlineVideoInput.files[0];
    inlineVideoInput.value = "";
    if (!file) return;
    mediaProgress.textContent = "Uploading video… 0%";
    try {
      const url = await uploadBlogMedia(file, "video", (pct) => {
        mediaProgress.textContent = `Uploading video… ${pct}%`;
      });
      const caption = prompt("Optional video caption:", "Walkthrough video") || "";
      const snippet = caption ? `\n@[video](${url} "${caption}")\n` : `\n@[video](${url})\n`;
      insertAtCursor(snippet, "", "");
      mediaProgress.textContent = "Video inserted ✓";
      UI.toast("Video uploaded and inserted", "success");
    } catch (err) {
      mediaProgress.textContent = "";
      UI.toast(err.message || "Video upload failed", "error");
    }
  });

  // YouTube / Vimeo embed
  document.getElementById("insert-embed-btn").addEventListener("click", () => {
    const raw = prompt("Paste a YouTube or Vimeo link:", "https://www.youtube.com/watch?v=");
    if (!raw) return;
    if (!E.parseVideoEmbedUrl(raw)) {
      UI.toast("Please enter a valid YouTube or Vimeo URL.", "error");
      return;
    }
    const caption = prompt("Optional video caption:", "") || "";
    const snippet = caption ? `\n@[embed](${raw.trim()} "${caption}")\n` : `\n@[embed](${raw.trim()})\n`;
    insertAtCursor(snippet, "", "");
    UI.toast("Video embed inserted", "success");
  });

  // Cover Photo uploader
  const coverFileInput = document.getElementById("cover-file-input");
  const coverUploader = document.getElementById("cover-uploader");
  document.getElementById("upload-cover-btn").addEventListener("click", () => coverFileInput.click());
  coverUploader.addEventListener("click", () => coverFileInput.click());
  coverUploader.addEventListener("dragover", (e) => { e.preventDefault(); coverUploader.classList.add("drag-over"); });
  coverUploader.addEventListener("dragleave", () => coverUploader.classList.remove("drag-over"));
  coverUploader.addEventListener("drop", (e) => {
    e.preventDefault();
    coverUploader.classList.remove("drag-over");
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleCoverFile(file);
  });
  coverFileInput.addEventListener("change", () => {
    const file = coverFileInput.files && coverFileInput.files[0];
    coverFileInput.value = "";
    if (file) handleCoverFile(file);
  });

  async function handleCoverFile(file) {
    coverUploadStatus.textContent = "Uploading… 0%";
    try {
      const url = await uploadBlogMedia(file, "image", (pct) => {
        coverUploadStatus.textContent = `Uploading… ${pct}%`;
      });
      fCoverUrl.value = url;
      if (!fCoverAlt.value.trim()) {
        fCoverAlt.value = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
      }
      syncCoverPreview();
      updatePreview();
      coverUploadStatus.textContent = "Uploaded ✓";
      UI.toast("Cover photo uploaded", "success");
    } catch (err) {
      coverUploadStatus.textContent = "";
      UI.toast(err.message || "Cover upload failed", "error");
    }
  }

  removeCoverBtn.addEventListener("click", () => {
    fCoverUrl.value = "";
    syncCoverPreview();
    updatePreview();
  });

  // Editor split / write / preview toggle
  const editorSplit = document.getElementById("editor-split");
  document.querySelectorAll("[data-editor-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-editor-mode]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      editorSplit.className = "editor-split mode-" + btn.dataset.editorMode;
    });
  });

  /* ---------------- Save / Publish ---------------- */
  async function savePost(targetStatus) {
    if (state.saving) return;
    const title = fTitle.value.trim();
    const slug = E.slugify(fSlug.value.trim() || title);
    const excerpt = fExcerpt.value.trim();
    const content_md = fContent.value.trim();

    if (!title) { fTitle.focus(); UI.toast("Please enter an article title.", "error"); return; }
    if (!slug) { fSlug.focus(); UI.toast("Please enter a valid URL slug.", "error"); return; }
    if (!excerpt) { fExcerpt.focus(); UI.toast("Please enter a short summary/excerpt.", "error"); return; }
    if (!content_md) { fContent.focus(); UI.toast("Article body cannot be empty.", "error"); return; }

    fSlug.value = slug;
    const tags = fTags.value.split(",").map((t) => t.trim()).filter(Boolean);
    const read_time_min = Math.max(1, parseInt(fReadTime.value, 10) || E.estimateReadTime(content_md));
    const existing = state.posts.find((p) => p.id === fId.value);

    const payload = {
      user_id: user.id,
      title,
      slug,
      excerpt,
      category: fCategory.value || "Geoscience AI/ML",
      tags,
      cover_image_url: fCoverUrl.value.trim() || null,
      cover_image_alt: fCoverAlt.value.trim() || null,
      content_md,
      read_time_min,
      status: targetStatus,
      seo_title: fSeoTitle.value.trim() || null,
      seo_description: fSeoDesc.value.trim() || null,
      published_at: targetStatus === "published" ? (existing && existing.published_at ? existing.published_at : new Date().toISOString()) : (existing ? existing.published_at : null),
    };

    state.saving = true;
    saveDraftBtn.disabled = true;
    publishBtn.disabled = true;
    composerStatus.textContent = targetStatus === "published" ? "Publishing…" : "Saving draft…";

    try {
      let res;
      if (fId.value) {
        res = await window.sb.from("blog_posts").update(payload).eq("id", fId.value).select().single();
      } else {
        res = await window.sb.from("blog_posts").insert(payload).select().single();
      }
      if (res.error) throw res.error;
      fId.value = res.data.id;
      const idx = state.posts.findIndex((p) => p.id === res.data.id);
      if (idx >= 0) state.posts[idx] = res.data;
      else state.posts.unshift(res.data);

      composerStatus.textContent = targetStatus === "published"
        ? `Published live at /blog/post.html?slug=${res.data.slug}`
        : "Draft saved privately.";
      UI.toast(targetStatus === "published" ? "Article published live!" : "Draft saved", "success");
    } catch (err) {
      composerStatus.textContent = err.message || "Save failed.";
      UI.toast(err.message || "Could not save article", "error");
    } finally {
      state.saving = false;
      saveDraftBtn.disabled = false;
      publishBtn.disabled = false;
    }
  }

  /* ---------------- Static SEO HTML Exporter ---------------- */
  document.getElementById("export-html-btn").addEventListener("click", () => {
    const title = fTitle.value.trim() || "Untitled Article";
    const slug = E.slugify(fSlug.value.trim() || title) || "article";
    const excerpt = fExcerpt.value.trim() || title;
    const seoTitle = (fSeoTitle.value.trim() || title) + " | Md Ashraf Ali";
    const seoDesc = fSeoDesc.value.trim() || excerpt;
    const cat = fCategory.value || "Geoscience";
    const tags = fTags.value.split(",").map((t) => t.trim()).filter(Boolean);
    const cover = E.safeUrl(fCoverUrl.value, false);
    const coverAlt = fCoverAlt.value.trim() || title;
    const today = new Date().toISOString().slice(0, 10);
    const prettyDate = E.formatDate(today);
    const readMin = Math.max(1, parseInt(fReadTime.value, 10) || E.estimateReadTime(fContent.value));

    const { html, embeds } = E.compileMarkdown(fContent.value);
    let bodyHtml = html;
    embeds.forEach((emb, idx) => {
      bodyHtml = bodyHtml.replace(
        `<div class="blog-embed-slot" id="blog-embed-${idx}"></div>`,
        `<div class="blog-embed-frame"><iframe src="${E.escapeHtml(emb.src)}" title="${E.escapeHtml(emb.caption || "Embedded video")}" loading="lazy" allowfullscreen></iframe></div>`
      );
    });

    const pageUrl = `https://ash-geophysics.netlify.app/blog/${slug}.html`;
    const ogImg = cover || "https://ash-geophysics.netlify.app/assets/img/social-preview.png";
    const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${E.escapeHtml(seoTitle)}</title>
  <meta name="description" content="${E.escapeHtml(seoDesc)}">
  <meta name="author" content="Md Ashraf Ali">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <link rel="canonical" href="${pageUrl}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="Md Ashraf Ali — Applied Geophysicist">
  <meta property="og:url" content="${pageUrl}">
  <meta property="og:title" content="${E.escapeHtml(title)}">
  <meta property="og:description" content="${E.escapeHtml(seoDesc)}">
  <meta property="og:image" content="${E.escapeHtml(ogImg)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${E.escapeHtml(title)}">
  <meta name="twitter:description" content="${E.escapeHtml(seoDesc)}">
  <meta name="twitter:image" content="${E.escapeHtml(ogImg)}">
  <link rel="icon" href="/assets/favicon.ico" sizes="any">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Space+Grotesk:wght@500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/css/content.css">
  <script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: title,
    description: seoDesc,
    image: ogImg,
    datePublished: today,
    dateModified: today,
    author: { "@type": "Person", "@id": "https://ash-geophysics.netlify.app/#person", name: "Md Ashraf Ali" },
    mainEntityOfPage: pageUrl,
    keywords: tags.join(", "),
  })}</script>
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="doc-header">
    <div class="doc-header-inner">
      <a class="doc-brand" href="/">Md Ashraf <span>Ali</span></a>
      <nav class="doc-nav" aria-label="Site">
        <a href="/blog/">Writing</a>
        <a href="/demo/log-analysis-lab.html">Log Lab</a>
        <a href="/petrophysics_gui.html">PetroARX</a>
        <a href="/" class="home">← Portfolio</a>
      </nav>
    </div>
  </header>
  <main id="main">
    <div class="article-wrap">
      <div class="doc-hero">
        <p class="eyebrow">${E.escapeHtml(cat)}</p>
        <h1>${E.escapeHtml(title)}</h1>
        <p class="standfirst">${E.escapeHtml(excerpt)}</p>
        <div class="doc-meta">
          <span>${E.escapeHtml(prettyDate)}</span><span class="dot">·</span>
          <span>${readMin} min read</span>
          ${tags.map((t, i) => `<span class="tag${i % 2 === 1 ? " amber" : ""}">${E.escapeHtml(t)}</span>`).join("")}
        </div>
      </div>
      ${cover ? `<figure class="blog-cover"><img src="${E.escapeHtml(cover)}" alt="${E.escapeHtml(coverAlt)}" fetchpriority="high"></figure>` : ""}
      <article>${bodyHtml}</article>
    </div>
  </main>
  <footer class="doc-foot">
    <div class="doc-foot-inner">
      <small>© 2025–2026 Md Ashraf Ali · Applied Geophysicist, IIT (ISM) Dhanbad</small>
      <nav class="doc-foot-links" aria-label="Related">
        <a href="/">Portfolio</a>
        <a href="/blog/">All writing</a>
        <a href="mailto:ashraf.ism49@gmail.com">Contact</a>
      </nav>
    </div>
  </footer>
</body>
</html>`;

    const blob = new Blob([fullHtml], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    UI.toast(`Downloaded ${slug}.html`, "success");
  });

  /* ---------------- Event wiring ---------------- */
  document.getElementById("new-post-btn").addEventListener("click", () => openComposer(null));
  document.getElementById("back-to-list-btn").addEventListener("click", openListView);
  saveDraftBtn.addEventListener("click", () => savePost("draft"));
  form.addEventListener("submit", (e) => { e.preventDefault(); savePost("published"); });

  fTitle.addEventListener("input", () => {
    if (!state.slugTouched) fSlug.value = E.slugify(fTitle.value);
    schedulePreview();
  });
  fSlug.addEventListener("input", () => { state.slugTouched = true; schedulePreview(); });
  [fCategory, fExcerpt, fTags, fCoverAlt, fSeoTitle, fSeoDesc, fContent].forEach((el) =>
    el.addEventListener("input", schedulePreview)
  );
  fCoverUrl.addEventListener("input", () => { syncCoverPreview(); schedulePreview(); });

  document.querySelectorAll("[data-status-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.statusFilter = btn.dataset.statusFilter;
      document.querySelectorAll("[data-status-filter]").forEach((b) => {
        const active = b === btn;
        b.className = "btn btn-sm " + (active ? "btn-primary" : "btn-ghost");
        b.setAttribute("aria-pressed", String(active));
      });
      renderTable();
    });
  });

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value.trim();
    renderTable();
  });

  tbody.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-row-act]");
    if (!btn) return;
    const id = btn.closest("tr")?.dataset.id;
    const post = state.posts.find((p) => p.id === id);
    if (!post) return;

    const act = btn.dataset.rowAct;
    if (act === "edit") {
      openComposer(post);
    } else if (act === "toggle") {
      const nextStatus = post.status === "published" ? "draft" : "published";
      const { error } = await window.sb
        .from("blog_posts")
        .update({
          status: nextStatus,
          published_at: nextStatus === "published" ? (post.published_at || new Date().toISOString()) : post.published_at,
        })
        .eq("id", post.id);
      if (error) { UI.toast(error.message, "error"); return; }
      UI.toast(nextStatus === "published" ? "Post published live" : "Moved to drafts", "success");
      loadPosts();
    } else if (act === "delete") {
      const ok = await UI.confirmDialog({
        title: "Delete article?",
        body: `"${post.title}" will be permanently removed from your blog.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
      const { error } = await window.sb.from("blog_posts").delete().eq("id", post.id);
      if (error) { UI.toast(error.message, "error"); return; }
      UI.toast("Article deleted", "success");
      loadPosts();
    }
  });

  loadPosts();
})();
