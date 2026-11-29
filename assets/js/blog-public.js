/**
 * Public Blog Feed Hydration — prepends newly published Supabase CMS posts
 * into the homepage #blog-cards-grid and /blog/ #blog-post-list while keeping
 * static SEO articles intact even if offline.
 */
(function () {
  "use strict";

  async function hydrateFeeds() {
    if (!window.BlogEngine) return;
    const homeGrid = document.getElementById("home-blog-grid");
    const listWrap = document.getElementById("blog-post-list");
    if (!homeGrid && !listWrap) return;

    const posts = await window.BlogEngine.fetchPublishedPosts(homeGrid ? 6 : 50);
    if (!posts.length) return;

    const { escapeHtml, safeUrl, formatDate } = window.BlogEngine;

    if (homeGrid) {
      const existingSlugs = new Set(
        Array.from(homeGrid.querySelectorAll("[data-post-slug]")).map((el) => el.dataset.postSlug)
      );
      const fresh = posts.filter((p) => !existingSlugs.has(p.slug));
      fresh.reverse().forEach((post) => {
        const col = document.createElement("div");
        col.className = "col-md-6 col-lg-4 mb-4";
        col.setAttribute("data-post-slug", post.slug);
        const imgSrc = safeUrl(post.cover_image_url, false);
        const dateTxt = formatDate(post.published_at || post.created_at);
        col.innerHTML = `
          <article class="blog-home-card h-100">
            ${imgSrc ? `<a href="/blog/post.html?slug=${encodeURIComponent(post.slug)}" class="blog-home-thumb"><img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(post.cover_image_alt || post.title)}" loading="lazy" decoding="async"></a>` : ""}
            <div class="blog-home-body">
              <div class="blog-home-meta">
                <span class="blog-cat-pill">${escapeHtml(post.category || "Geoscience")}</span>
                <span>${escapeHtml(dateTxt)}${post.read_time_min ? ` · ${post.read_time_min} min` : ""}</span>
              </div>
              <h3 class="blog-home-title"><a href="/blog/post.html?slug=${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a></h3>
              <p class="blog-home-excerpt">${escapeHtml(post.excerpt || "")}</p>
              <a href="/blog/post.html?slug=${encodeURIComponent(post.slug)}" class="blog-read-more">Read article →</a>
            </div>
          </article>`;
        homeGrid.prepend(col);
      });
    }

    if (listWrap) {
      const existingSlugs = new Set(
        Array.from(listWrap.querySelectorAll("[data-post-slug]")).map((el) => el.dataset.postSlug)
      );
      const fresh = posts.filter((p) => !existingSlugs.has(p.slug));
      fresh.reverse().forEach((post) => {
        const a = document.createElement("a");
        a.className = "post-item post-item--media";
        a.href = `/blog/post.html?slug=${encodeURIComponent(post.slug)}`;
        a.setAttribute("data-post-slug", post.slug);
        const imgSrc = safeUrl(post.cover_image_url, false);
        const dateTxt = formatDate(post.published_at || post.created_at);
        a.innerHTML = `
          <div class="post-item-content">
            <div class="doc-meta" style="margin:0 0 4px;">
              <span class="tag">${escapeHtml(post.category || "Geoscience")}</span>
              <span>${escapeHtml(dateTxt)}</span><span class="dot">·</span><span>${post.read_time_min || 5} min</span>
            </div>
            <h2>${escapeHtml(post.title)}</h2>
            <p>${escapeHtml(post.excerpt || "")}</p>
          </div>
          ${imgSrc ? `<div class="post-item-thumb"><img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(post.cover_image_alt || post.title)}" loading="lazy" decoding="async"></div>` : ""}`;
        listWrap.prepend(a);
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", hydrateFeeds);
  } else {
    hydrateFeeds();
  }
})();
