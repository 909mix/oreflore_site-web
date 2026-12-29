// Builds the /journal blog from Markdown files in posts/ into static HTML
// pages under public/journal/, and the crêperie menu from menu.md into
// public/creperie-menu/, plus public/404.html. Run with `npm run build:blog`.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import matter from 'gray-matter';
import { marked } from 'marked';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POSTS_DIR = path.join(ROOT, 'posts');
const POST_IMAGES_DIR = path.join(POSTS_DIR, 'images');
const PUBLIC_DIR = path.join(ROOT, 'public');
const JOURNAL_DIR = path.join(PUBLIC_DIR, 'journal');
const JOURNAL_IMAGES_DIR = path.join(PUBLIC_DIR, 'assets', 'journal');
const MENU_PATH = path.join(ROOT, 'menu.md');
const MENU_DIR = path.join(PUBLIC_DIR, 'creperie-menu');
const INDEX_HTML_PATH = path.join(PUBLIC_DIR, 'index.html');
const SITEMAP_PATH = path.join(PUBLIC_DIR, 'sitemap.xml');
const SITE_URL = 'https://oreflore.ca';

// Blog card photos are displayed at 600x338 (16:9); generate 2x for retina.
const CARD_IMAGE_WIDTH = 1200;
const CARD_IMAGE_HEIGHT = 675;
const OPTIMIZABLE_EXT = new Set(['.jpg', '.jpeg', '.png']);

// ---------- helpers ----------

const DIACRITICS_RE = new RegExp('[̀-ͯ]', 'g');

function slugify(str) {
  return str
    .toString()
    .normalize('NFD')
    .replace(DIACRITICS_RE, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function escapeHtml(str = '') {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toExcerpt(markdown, len = 160) {
  const text = markdown
    .replace(/^#+\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`>#-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > len ? `${text.slice(0, len).replace(/\s+\S*$/, '')}…` : text;
}

function formatDate(date) {
  return new Intl.DateTimeFormat('fr-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(date);
}

function toISODate(date) {
  return date.toISOString().slice(0, 10);
}

// Post content may link out (e.g. to Facebook/Instagram); match the rest of
// the site's external-link convention: open in a new tab, guard against
// tabnabbing via rel="noopener noreferrer".
const postRenderer = new marked.Renderer();
const baseLinkRenderer = postRenderer.link.bind(postRenderer);
postRenderer.link = function (token) {
  let html = baseLinkRenderer(token);
  if (/^https?:\/\//.test(token.href)) {
    html = html.replace('<a ', '<a target="_blank" rel="noopener noreferrer" ');
  }
  return html;
};

// Resizes a post's cover image to card display dimensions and converts it to
// WebP, writing the result into public/assets/journal/ (generated, gitignored).
// Source images live in posts/images/ (committed, but outside public/ so raw
// unoptimized originals never get deployed). Images already in WebP are
// copied through as-is (assumed pre-optimized).
async function optimizeBlogImage(imageFilename) {
  const ext = path.extname(imageFilename).toLowerCase();
  const sourceAbs = path.join(POST_IMAGES_DIR, imageFilename);
  if (!fs.existsSync(sourceAbs)) {
    throw new Error(`Post image not found: posts/images/${imageFilename}`);
  }

  const outputName = `${path.basename(imageFilename, ext)}.webp`;
  const outputAbs = path.join(JOURNAL_IMAGES_DIR, outputName);

  if (!OPTIMIZABLE_EXT.has(ext)) {
    fs.copyFileSync(sourceAbs, outputAbs);
  } else {
    await sharp(sourceAbs)
      .resize(CARD_IMAGE_WIDTH, CARD_IMAGE_HEIGHT, { fit: 'cover' })
      .webp({ quality: 80 })
      .toFile(outputAbs);
  }

  return `/assets/journal/${outputName}`;
}

// ---------- extract shared design from public/index.html ----------
// index.html is the source of truth for fonts/colors/header/footer; the
// blog template pulls from it at build time instead of duplicating markup.

function extractTemplateParts() {
  const source = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

  const styleMatch = source.match(/<style>([\s\S]*?)<\/style>/);
  const headerMatch = source.match(/<header>[\s\S]*?<\/header>/);
  const footerMatch = source.match(/<footer>[\s\S]*?<\/footer>/);

  if (!styleMatch || !headerMatch || !footerMatch) {
    throw new Error('Could not extract <style>, <header> or <footer> from public/index.html');
  }

  return {
    css: styleMatch[1],
    headerRaw: headerMatch[0],
    footer: footerMatch[0],
  };
}

// The temporary closure notice is optional: it comes and goes on the homepage,
// and every generated page shows it for as long as it is there. Its dismissal
// is stored per origin, so closing it on one page closes it on all of them.
// A partial match means the markup changed under these patterns: fail rather
// than silently publish pages without the notice.
function extractNotice() {
  const source = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

  const styleMatch = source.match(/<style id="avis-css">[\s\S]*?<\/style>/);
  const markupMatch = source.match(/<aside id="avis"[\s\S]*?<\/aside>\s*<script>[\s\S]*?<\/script>/);

  if (styleMatch && markupMatch) {
    return { style: `\n    ${styleMatch[0]}`, markup: `\n    ${markupMatch[0]}` };
  }
  if (/id="avis(-css)?"/.test(source)) {
    throw new Error('Closure notice in public/index.html is incomplete: expected the "avis-css" stylesheet, then the #avis element directly followed by its script');
  }
  return { style: '', markup: '' };
}

// Rewrites the homepage header for use on a subpage: in-page anchors need
// to point back at the homepage, and the Journal link gets marked active.
function renderHeader(headerRaw, { activeJournal = false } = {}) {
  let header = headerRaw
    .replace('<a href="#" class="nav-logo"', '<a href="/" class="nav-logo"')
    .replace('href="#histoire"', 'href="/#histoire"')
    .replace('href="#partenaires"', 'href="/#partenaires"')
    .replace('href="#activites"', 'href="/#activites"')
    .replace('href="#visitez"', 'href="/#visitez"')
    .replace('href="#contact"', 'href="/#contact"');

  if (activeJournal) {
    header = header.replace('<a href="/journal/">Journal</a>', '<a href="/journal/" class="active">Journal</a>');
  }

  return header;
}

const BLOG_CSS = `
      /* === JOURNAL (blog) === */
      .section-heading h1 { margin-bottom: 1rem; }
      .section-beige .section-heading h1,
      .section-cream .section-heading h1 { color: var(--brown); }
      .journal-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        gap: 2rem;
      }
      .journal-subtitle { font-style: italic; }
      .journal-card-link { display: block; color: inherit; text-decoration: none; }
      .journal-card {
        position: relative;
        padding: 0;
        overflow: hidden;
        transition: box-shadow 0.3s, transform 0.3s;
      }
      .journal-card-link:hover .journal-card {
        box-shadow: var(--shadow-lg);
        transform: translateY(-2px);
      }
      .journal-card-photo { aspect-ratio: 16 / 9; overflow: hidden; }
      .journal-card-photo img { width: 100%; height: 100%; object-fit: cover; }
      /* Card titles are h2 so the outline runs h1 -> h2 rather than skipping a
         level. These rules restore the h3 appearance they had before. */
      .journal-card h2 {
        font-family: 'Lora', serif;
        font-size: 1.25rem;
        line-height: 1.75rem;
        font-weight: 500;
        padding: 1.25rem 1.5rem 0;
        margin-bottom: 0;
      }
      .journal-card .journal-date { padding: 0 1.5rem; }
      .journal-card p:last-child { padding: 0 1.5rem 1.5rem; color: var(--text-mid); }
      .journal-empty { color: var(--text-mid); text-align: center; }
      .journal-date {
        color: var(--green-text);
        font-style: italic;
        font-size: 0.9rem;
        margin: 0.35rem 0 0.75rem;
      }
      @media (max-width: 767px) {
        .journal-grid { grid-template-columns: 1fr; }
      }

      /* === JOURNAL POST === */
      .post-back {
        display: inline-block;
        margin-bottom: 2rem;
        color: var(--green-text);
        text-decoration: none;
        font-size: 0.875rem;
        transition: color 0.3s;
      }
      .post-back:hover { color: var(--green-dark); }
      .post-header { margin-bottom: 2rem; }
      .post-header h1 { margin-bottom: 0.3rem; }
      .post-hero {
        max-width: 42rem;
        margin: 0 auto 2rem;
        border-radius: var(--radius);
        overflow: hidden;
        box-shadow: var(--shadow-lg);
      }
      .post-hero img { aspect-ratio: 16 / 9; object-fit: cover; }
      .post-content { max-width: 42rem; margin: 0 auto; }
      .post-content p {
        color: var(--text-mid);
        line-height: 1.7;
        margin-bottom: 1.25rem;
      }
      .post-content h2 {
        font-family: 'Lora', serif;
        font-size: 1.375rem;
        font-weight: 600;
        color: var(--brown);
        margin: 2rem 0 0.75rem;
      }
      .post-content ul {
        list-style: disc;
        padding-left: 1.25rem;
        margin-bottom: 1.25rem;
      }
      .post-content li { color: var(--text-mid); margin-bottom: 0.4rem; }
      .post-content blockquote {
        border-left: 3px solid var(--green);
        padding-left: 1rem;
        margin: 1.5rem 0;
        font-style: italic;
        color: var(--text-mid);
      }
      .post-content a {
        color: var(--green-text);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .post-content a:hover { color: var(--green-dark); }
      .post-content strong { color: var(--text); }
      .post-newsletter-cta {
        max-width: 42rem;
        margin: 3rem auto 0;
        padding-top: 2rem;
        border-top: 1px solid rgb(208,201,184);
        text-align: center;
      }
      .post-newsletter-cta p {
        color: var(--text-mid);
        margin-bottom: 1rem;
      }
`;

const SHARED_SCRIPT = `
    <script>
      const toggle = document.getElementById('nav-toggle');
      const links  = document.getElementById('nav-links');
      if (toggle && links) {
        toggle.addEventListener('click', () => {
          const isOpen = links.classList.toggle('open');
          toggle.setAttribute('aria-label', isOpen ? 'Fermer le menu' : 'Ouvrir le menu');
          toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        });
        links.querySelectorAll('a').forEach(a =>
          a.addEventListener('click', () => {
            links.classList.remove('open');
            toggle.setAttribute('aria-label', 'Ouvrir le menu');
            toggle.setAttribute('aria-expanded', 'false');
          })
        );
      }
      const header = document.querySelector('header');
      if (header) {
        window.addEventListener('scroll', () => {
          header.classList.toggle('scrolled', window.scrollY > 60);
        }, { passive: true });
        new ResizeObserver(() => {
          document.documentElement.style.setProperty('--header-h', header.offsetHeight + 'px');
        }).observe(header);
      }
    </script>
`;

function renderHead({ title, description, canonical, ogImage, ogType, jsonLd }) {
  return `    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png" />
    <link rel="canonical" href="${canonical}" />
    <link rel="sitemap" type="application/xml" href="/sitemap.xml" />
    <meta name="theme-color" content="#5f7a5f" />
    <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/lora-latin.woff2" crossorigin />
    <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/lora-latin-italic.woff2" crossorigin />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:type" content="${ogType}" />
    <meta property="og:site_name" content="Ferme Oréflore" />
    <meta name="description" content="${escapeHtml(description)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:image" content="${ogImage}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${ogImage}" />
    <title>${escapeHtml(title)}</title>
    ${jsonLd ? `<script type="application/ld+json">\n      ${JSON.stringify(jsonLd, null, 2)}\n    </script>` : ''}`;
}

function renderPage({ head, header, main, footer, css = BLOG_CSS }) {
  return `<!doctype html>
<html lang="fr-CA">
  <head>
${head}
    <style>${BASE_CSS}${css}</style>${NOTICE.style}
  </head>
  <body>
    <a href="#main-content" class="skip-link">Aller au contenu</a>${NOTICE.markup}
${header}
    <main id="main-content">
${main}
    </main>
${footer}
${SHARED_SCRIPT}
  </body>
</html>
`;
}

function renderIndexPage(posts, { headerRaw, footer }) {
  const canonical = `${SITE_URL}/journal/`;
  const head = renderHead({
    title: 'Journal | Ferme Oréflore',
    description: "Les dernières nouvelles de la ferme Oréflore : récolte, activités et vie à la ferme.",
    canonical,
    ogImage: `${SITE_URL}/assets/hero.webp`,
    ogType: 'website',
  });

  const cards = posts.length
    ? posts.map((post, i) => {
      // The newest card's image is the LCP element on /journal/, so it must not
      // be lazy-loaded — that deferral cost ~0.5s of LCP. Later cards are below
      // the fold and stay lazy.
      const loading = i === 0 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
      return `        <a class="journal-card-link" href="/journal/${post.slug}/">
          <article class="card journal-card">
${post.image ? `            <div class="journal-card-photo">
              <img src="${post.image}" alt="${escapeHtml(post.imageAlt)}" ${loading} decoding="async" width="600" height="338" />
            </div>\n` : ''}            <h2>${escapeHtml(post.title)}</h2>
            <p class="journal-date">${post.dateDisplay}</p>
            <p>${escapeHtml(post.excerpt)}</p>
          </article>
        </a>`;
    }).join('\n')
    : '        <p class="journal-empty">Aucun article pour le moment. Revenez bientôt !</p>';

  const main = `      <section class="section section-cream">
        <div class="container">
          <div class="section-heading">
            <h1>Journal</h1>
            <p class="journal-subtitle">Les dernières nouvelles de la Ferme Oréflore.</p>
          </div>
          <div class="journal-grid">
${cards}
          </div>
        </div>
      </section>`;

  return renderPage({ head, header: renderHeader(headerRaw, { activeJournal: true }), main, footer });
}

function renderPostPage(post, { headerRaw, footer }) {
  const canonical = `${SITE_URL}/journal/${post.slug}/`;
  const ogImage = post.image ? `${SITE_URL}${post.image}` : `${SITE_URL}/assets/hero.webp`;
  const head = renderHead({
    title: `${post.title} | Ferme Oréflore`,
    description: post.excerpt,
    canonical,
    ogImage,
    ogType: 'article',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: post.title,
      datePublished: post.dateISO,
      image: ogImage,
      description: post.excerpt,
      author: { '@type': 'Organization', name: 'Ferme Oréflore' },
      publisher: { '@type': 'Organization', name: 'Ferme Oréflore' },
      mainEntityOfPage: canonical,
    },
  });

  const main = `      <section class="section section-cream">
        <div class="container">
          <a class="post-back" href="/journal/">← Retour au journal</a>
          <div class="section-heading post-header">
            <h1>${escapeHtml(post.title)}</h1>
            <p class="journal-date">${post.dateDisplay}</p>
          </div>
${post.image ? `          <div class="post-hero">
            <img src="${post.image}" alt="${escapeHtml(post.imageAlt)}" loading="eager" fetchpriority="high" decoding="async" width="1200" height="675" />
          </div>\n` : ''}          <div class="post-content">
${post.html}
          </div>
          <div class="post-newsletter-cta">
            <p>Inscrivez-vous à l'infolettre pour recevoir de nos nouvelles.</p>
            <a href="/#contact" class="btn btn-green">S'inscrire à l'infolettre</a>
          </div>
        </div>
      </section>`;

  return renderPage({ head, header: renderHeader(headerRaw, { activeJournal: true }), main, footer });
}

// ---------- crêperie menu (/creperie-menu/) ----------

const MENU_CSS = `
      /* === MENU DE LA CRÊPERIE === */
      .menu-heading { margin-bottom: 2.5rem; }
      .menu-heading h1 { margin-bottom: 0.75rem; }
      /* --green-text on --beige: 5.27:1. */
      .menu-heading a {
        color: var(--green-text);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .menu-heading a:hover { color: var(--green-dark); }
      .menu-card {
        max-width: 38rem;
        margin: 0 auto;
        padding: 3rem 3rem 2.5rem;
      }
      .menu-list {
        display: flex;
        flex-direction: column;
        gap: 1.75rem;
      }
      .menu-item {
        display: grid;
        grid-template-columns: 1fr auto;
        column-gap: 1.5rem;
        align-items: center;
      }
      /* Item names are h2 so the outline runs h1 -> h2; they take Lora, not
         the Satisfy of section titles. */
      .menu-item h2 {
        grid-column: 1;
        grid-row: 1;
        font-family: 'Lora', serif;
        font-size: 1.25rem;
        line-height: 1.75rem;
        font-weight: 600;
        color: var(--text);
      }
      .menu-description {
        grid-column: 1;
        grid-row: 2;
        padding-left: 1.25rem;
        font-style: italic;
        color: var(--text-mid);
        line-height: 1.5;
      }
      .menu-price {
        grid-column: 2;
        grid-row: 1 / span 2;
        font-size: 1.125rem;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .menu-notes {
        margin-top: 2.5rem;
        text-align: center;
        font-style: italic;
        font-size: 0.9rem;
        line-height: 1.6;
        color: var(--text-mid);
      }
      .menu-illustration { width: 5rem; margin: 2rem auto 0; }
      @media (max-width: 767px) {
        .menu-card { padding: 2rem 1.5rem; }
        .menu-description { padding-left: 0.75rem; }
      }
`;

function formatPrice(price) {
  return new Intl.NumberFormat('fr-CA', {
    style: 'currency',
    currency: 'CAD',
    minimumFractionDigits: Number.isInteger(price) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(price);
}

function loadMenu() {
  const { data, content } = matter(fs.readFileSync(MENU_PATH, 'utf8'));
  if (!Array.isArray(data.items) || data.items.length === 0) {
    throw new Error('menu.md: frontmatter must include a non-empty "items" list');
  }
  const items = data.items.map((item, i) => {
    if (!item || !item.name || !item.description || typeof item.price !== 'number') {
      throw new Error(`menu.md: item ${i + 1} needs "name", "description" and a numeric "price"`);
    }
    return {
      name: String(item.name),
      description: String(item.description),
      price: formatPrice(item.price),
    };
  });
  return { items, notesHtml: marked.parse(content).trim() };
}

function renderMenuPage(menu, { headerRaw, footer }) {
  const canonical = `${SITE_URL}/creperie-menu/`;
  const head = renderHead({
    title: 'Menu de la crêperie | Ferme Oréflore',
    description: 'Le menu de la crêperie de la Ferme Oréflore, à Ripon : crêpes de sarrasin et de blé, ingrédients et prix.',
    canonical,
    ogImage: `${SITE_URL}/assets/hero.webp`,
    ogType: 'website',
  });

  const items = menu.items.map(item => `              <li class="menu-item">
                <h2>${escapeHtml(item.name)}</h2>
                <p class="menu-description">${escapeHtml(item.description)}</p>
                <p class="menu-price">${item.price}</p>
              </li>`).join('\n');

  const main = `      <section class="section section-beige">
        <div class="container">
          <div class="section-heading menu-heading">
            <h1>Menu de la crêperie</h1>
            <p><a href="/#visitez">Heures d'ouverture et directions</a></p>
          </div>
          <div class="card menu-card">
            <ul class="menu-list">
${items}
            </ul>
${menu.notesHtml ? `            <div class="menu-notes">
              ${menu.notesHtml.replace(/\n/g, '\n              ')}
            </div>\n` : ''}            <img class="menu-illustration" src="/assets/crepe-bleuets.webp" alt="" width="231" height="349" loading="lazy" decoding="async" />
          </div>
        </div>
      </section>`;

  return renderPage({ head, header: renderHeader(headerRaw), main, footer, css: MENU_CSS });
}

// ---------- 404 page ----------
// wrangler.toml sets not_found_handling = "404-page", so this file is served,
// with a 404 status, for any path that matches no asset. It can be served at
// any depth, so every link and asset in it must be root-absolute.

const NOT_FOUND_PATH = path.join(PUBLIC_DIR, '404.html');

const NOT_FOUND_CSS = `
      /* === PAGE INTROUVABLE (404) === */
      /* The page is short: let the section fill the screen so the footer
         sits at the bottom instead of leaving a bare strip below it. These
         body and main rules exist only in this page's stylesheet. */
      body { display: flex; flex-direction: column; }
      main { flex: 1; display: flex; flex-direction: column; }
      .notfound { flex: 1; }
      .notfound .container { text-align: center; }
      .notfound .section-heading { margin-bottom: 2.5rem; }
      .notfound .section-heading h1 { margin-bottom: 1rem; }
      .notfound-links {
        margin-top: 2rem;
        color: var(--text-mid);
        line-height: 1.6;
      }
      /* --green-text on --cream: 6.14:1. */
      .notfound-links a {
        color: var(--green-text);
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .notfound-links a:hover { color: var(--green-dark); }
`;

function renderNotFoundPage({ headerRaw, footer }) {
  // No canonical or Open Graph tags: this page has no URL of its own.
  const head = `    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png" />
    <meta name="theme-color" content="#5f7a5f" />
    <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/lora-latin.woff2" crossorigin />
    <link rel="preload" as="font" type="font/woff2" href="/assets/fonts/lora-latin-italic.woff2" crossorigin />
    <title>Page introuvable | Ferme Oréflore</title>`;

  const main = `      <section class="section section-cream notfound">
        <div class="container">
          <div class="section-heading">
            <h1>Page introuvable</h1>
            <p>Cette page n'existe pas ou a été déplacée.</p>
          </div>
          <a href="/" class="btn btn-green">Retour à l'accueil</a>
          <p class="notfound-links">Vous cherchiez peut-être le
          <a href="/creperie-menu/">menu de la crêperie</a>, nos
          <a href="/#visitez">heures d'ouverture</a> ou le
          <a href="/journal/">journal</a>?</p>
        </div>
      </section>`;

  return renderPage({ head, header: renderHeader(headerRaw), main, footer, css: NOT_FOUND_CSS });
}

function updateSitemap(posts) {
  const existing = fs.readFileSync(SITEMAP_PATH, 'utf8');
  const today = toISODate(new Date());
  const journalLastmod = posts.length ? posts[0].dateISO : today;

  const postEntries = posts.map(post =>
    `  <url>\n    <loc>${SITE_URL}/journal/${post.slug}/</loc>\n    <lastmod>${post.dateISO}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`
  ).join('\n');

  const entries = `  <url>\n    <loc>${SITE_URL}/journal/</loc>\n    <lastmod>${journalLastmod}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>${postEntries ? `\n${postEntries}` : ''}`;

  const block = `  <!-- BLOG:START (auto-generated by scripts/build-blog.js, do not edit by hand) -->\n${entries}\n  <!-- BLOG:END -->`;

  let updated;
  if (/[ \t]*<!-- BLOG:START[\s\S]*?<!-- BLOG:END -->/.test(existing)) {
    updated = existing.replace(/[ \t]*<!-- BLOG:START[\s\S]*?<!-- BLOG:END -->/, block);
  } else {
    updated = existing.replace('</urlset>', `${block}\n</urlset>`);
  }
  fs.writeFileSync(SITEMAP_PATH, updated);
}

function cleanStaleJournalDirs(currentSlugs) {
  if (!fs.existsSync(JOURNAL_DIR)) return;
  for (const entry of fs.readdirSync(JOURNAL_DIR, { withFileTypes: true })) {
    if (entry.isDirectory() && !currentSlugs.has(entry.name)) {
      fs.rmSync(path.join(JOURNAL_DIR, entry.name), { recursive: true, force: true });
    }
  }
}

// ---------- build ----------

// The homepage's own <style>/<head> is unaffected — BASE_CSS is only used
// to compose the blog pages, kept as a module-level var set below.
let BASE_CSS = '';
// Closure notice shared by every generated page, set the same way.
let NOTICE = { style: '', markup: '' };

async function build() {
  const { css, headerRaw, footer } = extractTemplateParts();
  BASE_CSS = css;
  NOTICE = extractNotice();

  fs.mkdirSync(JOURNAL_DIR, { recursive: true });
  fs.mkdirSync(JOURNAL_IMAGES_DIR, { recursive: true });

  const files = fs.existsSync(POSTS_DIR)
    ? fs.readdirSync(POSTS_DIR).filter(f => f.endsWith('.md'))
    : [];

  const posts = await Promise.all(files.map(async file => {
    const raw = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
    const { data, content } = matter(raw);

    if (!data.title || !data.date) {
      throw new Error(`posts/${file}: frontmatter must include "title" and "date"`);
    }
    if (data.image && !data.alt) {
      throw new Error(`posts/${file}: "image" is set but "alt" is missing — add descriptive alt text.`);
    }

    const date = data.date instanceof Date ? data.date : new Date(data.date);
    const slug = data.slug ? slugify(data.slug) : slugify(String(data.title));

    return {
      slug,
      title: String(data.title),
      image: data.image ? await optimizeBlogImage(data.image) : null,
      imageAlt: data.image ? String(data.alt) : '',
      date,
      dateISO: toISODate(date),
      dateDisplay: formatDate(date),
      excerpt: data.excerpt || data.description || toExcerpt(content),
      html: marked.parse(content, { renderer: postRenderer }),
    };
  }));
  posts.sort((a, b) => b.date - a.date);

  cleanStaleJournalDirs(new Set(posts.map(post => post.slug)));

  fs.writeFileSync(path.join(JOURNAL_DIR, 'index.html'), renderIndexPage(posts, { headerRaw, footer }));

  for (const post of posts) {
    const postDir = path.join(JOURNAL_DIR, post.slug);
    fs.mkdirSync(postDir, { recursive: true });
    fs.writeFileSync(path.join(postDir, 'index.html'), renderPostPage(post, { headerRaw, footer }));
  }

  updateSitemap(posts);

  const menu = loadMenu();
  fs.mkdirSync(MENU_DIR, { recursive: true });
  fs.writeFileSync(path.join(MENU_DIR, 'index.html'), renderMenuPage(menu, { headerRaw, footer }));

  fs.writeFileSync(NOT_FOUND_PATH, renderNotFoundPage({ headerRaw, footer }));

  console.log(`Built ${posts.length} journal post(s):`);
  for (const post of posts) console.log(`  - ${post.title}  (${post.dateISO})`);
  console.log(`Built the menu: ${menu.items.length} item(s)`);
  console.log('Built the 404 page');
  console.log(NOTICE.markup ? 'Closure notice: copied to every page' : 'Closure notice: none');
}

await build();
