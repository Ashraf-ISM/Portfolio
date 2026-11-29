/**
 * Shared Blog Engine — Markdown + Photo/Video/Embed compiler, Sanitizer API
 * wrapper (with dynamic DOMPurify fallback), and lightweight Supabase REST
 * reader for published posts (zero SDK overhead on public pages).
 */
(function (global) {
  "use strict";

  const PUBLIC_SUPABASE_URL = "https://yeahjajalcrilrwjknrt.supabase.co";
  const PUBLIC_SUPABASE_ANON = "sb_publishable_fJVkOz10DEYJMmRkCI1yMA_3jRIFZe1";

  function getConfig() {
    const cfg = global.ASHRAF_VAULT_CONFIG || {};
    return {
      url: (cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("YOUR-PROJECT-REF"))
        ? cfg.SUPABASE_URL
        : PUBLIC_SUPABASE_URL,
      anonKey: (cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("YOUR-PUBLIC"))
        ? cfg.SUPABASE_ANON_KEY
        : PUBLIC_SUPABASE_ANON,
    };
  }

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  function safeUrl(raw, allowMailto) {
    const val = String(raw || "").trim();
    if (!val) return "";
    if (val.startsWith("/") && !val.startsWith("//")) return val;
    try {
      const u = new URL(val);
      if (u.protocol === "https:" || u.protocol === "http:") return u.href;
      if (allowMailto && u.protocol === "mailto:") return u.href;
    } catch (_) {
      return "";
    }
    return "";
  }

  function parseVideoEmbedUrl(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      const host = u.hostname.replace(/^www\./, "").toLowerCase();
      if (host === "youtu.be") {
        const id = u.pathname.slice(1).split("/")[0];
        if (/^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
          return `https://www.youtube-nocookie.com/embed/${id}`;
        }
      }
      if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
        let id = u.searchParams.get("v");
        if (!id && u.pathname.startsWith("/embed/")) id = u.pathname.split("/")[2];
        if (!id && u.pathname.startsWith("/shorts/")) id = u.pathname.split("/")[2];
        if (id && /^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
          return `https://www.youtube-nocookie.com/embed/${id}`;
        }
      }
      if (host === "vimeo.com" || host === "player.vimeo.com") {
        const parts = u.pathname.split("/").filter(Boolean);
        const id = parts[parts.length - 1];
        if (id && /^\d{5,15}$/.test(id)) {
          return `https://player.vimeo.com/video/${id}`;
        }
      }
    } catch (_) {
      return "";
    }
    return "";
  }

  function slugify(text) {
    return String(text || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80);
  }

  function estimateReadTime(md) {
    const words = String(md || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#*_`>\[\]()!@-]/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    return Math.max(1, Math.round(words / 210));
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  }

  function renderInline(raw) {
    let text = escapeHtml(raw);
    // Inline code first so markers inside code aren't touched
    const codes = [];
    text = text.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codes.length;
      codes.push(`<code>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });
    // Inline images ![alt](url)
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, url) => {
      const clean = safeUrl(url, false);
      if (!clean) return alt;
      return `<img src="${escapeHtml(clean)}" alt="${alt}" loading="lazy" decoding="async">`;
    });
    // Links [label](url)
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const clean = safeUrl(url, true);
      if (!clean) return label;
      const isExt = /^https?:\/\//i.test(clean);
      const attrs = isExt ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${escapeHtml(clean)}"${attrs}>${label}</a>`;
    });
    // Bold, italic, strikethrough
    text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    text = text.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    text = text.replace(/_([^_]+)_/g, "<em>$1</em>");
    text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    // Restore inline code
    text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codes[Number(idx)] || "");
    return text;
  }

  /**
   * Compiles Markdown + rich media directives into clean HTML.
   * Collects validated YouTube/Vimeo embeds separately so iframes are mounted
   * via DOM APIs rather than untrusted HTML strings.
   */
  function compileMarkdown(md) {
    const embeds = [];
    const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Blank line
      if (!line.trim()) { i++; continue; }

      // Fenced code block
      const fence = line.match(/^```(\w*)\s*$/);
      if (fence) {
        const lang = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : "";
        const buf = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        out.push(`<pre><code${lang}>${escapeHtml(buf.join("\n"))}</code></pre>`);
        continue;
      }

      // Callout block: :::callout Title  or  :::warn Title
      const callout = line.match(/^:::(callout|warn)\s*(.*)$/i);
      if (callout) {
        const kind = callout[1].toLowerCase() === "warn" ? "callout warn" : "callout";
        const title = callout[2].trim();
        const buf = [];
        i++;
        while (i < lines.length && !/^:::\s*$/.test(lines[i])) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        const inner = buf.join("\n").trim().split(/\n{2,}/).map((p) => `<p>${renderInline(p.replace(/\n/g, " "))}</p>`).join("");
        out.push(`<div class="${kind}">${title ? `<div class="callout-title">${renderInline(title)}</div>` : ""}${inner}</div>`);
        continue;
      }

      // Uploaded video directive: @[video](url "caption")
      const vid = line.trim().match(/^@\[video\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
      if (vid) {
        const src = safeUrl(vid[1], false);
        const cap = vid[2] || "";
        if (src) {
          out.push(
            `<figure class="blog-media-figure">` +
            `<video controls playsinline preload="metadata" src="${escapeHtml(src)}"></video>` +
            (cap ? `<figcaption>${renderInline(cap)}</figcaption>` : "") +
            `</figure>`
          );
        }
        i++;
        continue;
      }

      // Embedded video directive: @[embed](youtube-or-vimeo-url "caption")
      const emb = line.trim().match(/^@\[embed\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
      if (emb) {
        const embedSrc = parseVideoEmbedUrl(emb[1]);
        const cap = emb[2] || "";
        if (embedSrc) {
          const idx = embeds.length;
          embeds.push({ src: embedSrc, caption: cap });
          out.push(`<figure class="blog-media-figure"><div class="blog-embed-slot" id="blog-embed-${idx}"></div>${cap ? `<figcaption>${renderInline(cap)}</figcaption>` : ""}</figure>`);
        }
        i++;
        continue;
      }

      // Standalone captioned image: ![alt](url "caption")
      const fig = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
      if (fig) {
        const alt = escapeHtml(fig[1]);
        const src = safeUrl(fig[2], false);
        const cap = fig[3] || "";
        if (src) {
          out.push(
            `<figure class="blog-media-figure">` +
            `<img src="${escapeHtml(src)}" alt="${alt}" loading="lazy" decoding="async">` +
            (cap ? `<figcaption>${renderInline(cap)}</figcaption>` : "") +
            `</figure>`
          );
        }
        i++;
        continue;
      }

      // Horizontal rule
      if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) {
        out.push("<hr>");
        i++;
        continue;
      }

      // Headings (# maps to h2 inside article to preserve single-h1 hierarchy)
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        const level = Math.min(4, Math.max(2, heading[1].length));
        out.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
        i++;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        out.push(`<blockquote><p>${renderInline(buf.join(" "))}</p></blockquote>`);
        continue;
      }

      // Markdown table
      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const splitRow = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const headers = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
        const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>`;
        out.push(`<div class="table-scroll"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*+]\s+/, ""))}</li>`);
          i++;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
          i++;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(?:```|:::|#{1,4}\s|>\s?|[-*+]\s|\d+\.\s|---|\*\*\*|___|@\[(?:video|embed)\]|!\[)/.test(lines[i].trim())
      ) {
        pLines.push(lines[i].trim());
        i++;
      }
      if (pLines.length) {
        out.push(`<p>${renderInline(pLines.join(" "))}</p>`);
      }
    }

    return { html: out.join("\n"), embeds };
  }

  let domPurifyPromise = null;
  function loadDOMPurify() {
    if (!domPurifyPromise) {
      domPurifyPromise = import("https://cdn.jsdelivr.net/npm/dompurify@3.2.4/dist/purify.es.mjs")
        .then((mod) => mod.default || mod)
        .catch(() => null);
    }
    return domPurifyPromise;
  }

  const ALLOWED_ELEMENTS = [
    "h2", "h3", "h4", "p", "br", "hr", "strong", "em", "del", "sub", "sup",
    "a", "ul", "ol", "li", "blockquote", "pre", "code", "div", "span",
    "table", "thead", "tbody", "tr", "th", "td",
    "figure", "figcaption", "img", "video", "source"
  ];
  const ALLOWED_ATTRS = [
    "class", "id", "href", "target", "rel", "src", "alt", "loading",
    "decoding", "controls", "playsinline", "preload", "poster", "type"
  ];

  async function renderMarkdownInto(container, md) {
    if (!container) return;
    const { html, embeds } = compileMarkdown(md);

    if ("setHTML" in Element.prototype) {
      container.setHTML(html, {
        sanitizer: {
          elements: ALLOWED_ELEMENTS,
          attributes: ALLOWED_ATTRS,
        },
      });
    } else {
      const DOMPurify = await loadDOMPurify();
      if (DOMPurify && typeof DOMPurify.sanitize === "function") {
        container.innerHTML = DOMPurify.sanitize(html, {
          ALLOWED_TAGS: [...ALLOWED_ELEMENTS, "#text"],
          ALLOWED_ATTR: ALLOWED_ATTRS,
          ALLOW_ARIA_ATTR: false,
          ALLOW_DATA_ATTR: false,
          KEEP_CONTENT: false,
        });
      } else {
        // Fallback: compileMarkdown already escapes every raw user character
        container.innerHTML = html;
      }
    }

    // Mount validated YouTube/Vimeo iframes via DOM nodes (never raw HTML strings)
    embeds.forEach((emb, idx) => {
      const slot = container.querySelector(`#blog-embed-${idx}`);
      if (!slot) return;
      const frameWrap = document.createElement("div");
      frameWrap.className = "blog-embed-frame";
      const iframe = document.createElement("iframe");
      iframe.src = emb.src;
      iframe.title = emb.caption || "Embedded video";
      iframe.loading = "lazy";
      iframe.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
      iframe.allowFullscreen = true;
      iframe.referrerPolicy = "strict-origin-when-cross-origin";
      frameWrap.appendChild(iframe);
      slot.replaceWith(frameWrap);
    });
  }

  async function fetchPublishedPosts(limit) {
    const { url, anonKey } = getConfig();
    if (!url || !anonKey) return [];
    const qs = new URLSearchParams({
      select: "id,title,slug,excerpt,category,tags,cover_image_url,cover_image_alt,read_time_min,featured,published_at,created_at",
      status: "eq.published",
      order: "published_at.desc.nullslast,created_at.desc",
    });
    if (limit) qs.set("limit", String(limit));
    try {
      const res = await fetch(`${url}/rest/v1/blog_posts?${qs.toString()}`, {
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          Accept: "application/json",
        },
      });
      if (!res.ok) return [];
      const rows = await res.json();
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  async function fetchPostBySlug(slug) {
    const { url, anonKey } = getConfig();
    if (!url || !anonKey || !slug) return null;
    const qs = new URLSearchParams({
      select: "*",
      slug: `eq.${slug}`,
      status: "eq.published",
      limit: "1",
    });
    try {
      const res = await fetch(`${url}/rest/v1/blog_posts?${qs.toString()}`, {
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          Accept: "application/json",
        },
      });
      if (!res.ok) return null;
      const rows = await res.json();
      return Array.isArray(rows) && rows.length ? rows[0] : null;
    } catch (_) {
      return null;
    }
  }

  global.BlogEngine = {
    escapeHtml,
    safeUrl,
    parseVideoEmbedUrl,
    slugify,
    estimateReadTime,
    formatDate,
    compileMarkdown,
    renderMarkdownInto,
    fetchPublishedPosts,
    fetchPostBySlug,
  };
})(window);
