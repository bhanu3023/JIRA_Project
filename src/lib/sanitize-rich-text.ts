import sanitizeHtml from 'sanitize-html';

// Same HTML cleaning rules as sanitizeRichText in jira-pg-api.ts (comments,
// descriptions), in a small module so routes outside that file -- inbound
// email in particular -- can use them without importing the whole API
// module. If you change the rules in one place, change them in the other.
// See jira-pg-api.ts for the long history of why each rule exists.

const RICH_TEXT_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'blockquote',
    'ul', 'ol', 'li', 'a', 'img', 'code', 'pre', 'span', 'div',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr',
    'details', 'summary', 'sub', 'sup', 'mark', 'video',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel', 'class', 'title', 'style', 'data-*'],
    img: ['src', 'alt', 'width', 'height', 'style', 'title', 'loading', 'data-*'],
    video: ['src', 'controls', 'preload', 'width', 'height', 'style', 'title', 'playsinline', 'data-*'],
    span: ['class', 'style', 'title', 'contenteditable', 'data-*'],
    div: ['class', 'style', 'contenteditable', 'data-*'],
    p: ['class', 'style', 'data-*'],
    blockquote: ['class', 'style', 'data-*'],
    ul: ['class', 'style', 'data-*'],
    ol: ['class', 'style', 'data-*'],
    li: ['class', 'style', 'data-*'],
    table: ['class', 'style', 'data-*'],
    thead: ['class', 'style', 'data-*'],
    tbody: ['class', 'style', 'data-*'],
    tr: ['class', 'style', 'data-*'],
    td: ['colspan', 'rowspan', 'class', 'style', 'data-*'],
    th: ['colspan', 'rowspan', 'class', 'style', 'data-*'],
    '*': ['class', 'data-*'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowVulnerableTags: false,
};

// A "<" that is not followed by a real HTML tag name is escaped first, so
// text like "< 5 days" or "<Please check>" is kept as text instead of being
// swallowed by the parser.
const KNOWN_HTML_TAG_NAMES = new Set([
  'a','abbr','acronym','address','applet','area','article','aside','audio',
  'b','base','basefont','bdi','bdo','big','blockquote','body','br','button',
  'canvas','caption','center','cite','code','col','colgroup',
  'data','datalist','dd','del','details','dfn','dialog','dir','div','dl','dt',
  'em','embed',
  'fieldset','figcaption','figure','font','footer','form','frame','frameset',
  'h1','h2','h3','h4','h5','h6','head','header','hgroup','hr','html',
  'i','iframe','img','input','ins',
  'kbd',
  'label','legend','li','link',
  'main','map','mark','marquee','menu','meta','meter',
  'nav','noframes','noscript',
  'object','ol','optgroup','option','output',
  'p','param','picture','pre','progress',
  'q',
  'rp','rt','ruby',
  's','samp','script','section','select','small','source','span','strike','strong','style','sub','summary','sup',
  'table','tbody','td','template','textarea','tfoot','th','thead','time','title','tr','track','tt',
  'u','ul',
  'var','video',
  'wbr',
]);

function escapeStrayAngleBrackets(html: string): string {
  return html.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)?/g, (match, slash: string, tagName?: string) => {
    if (tagName && KNOWN_HTML_TAG_NAMES.has(tagName.toLowerCase())) return match;
    return `&lt;${slash}${tagName || ''}`;
  });
}

// The editor's "Uploading …" chips must never be stored as ticket text.
const UPLOAD_PLACEHOLDER_RE = [
  /<span\b[^>]*\bdata-rte-upload=["'][^"']*["'][^>]*>[\s\S]*?<\/span>(?:&nbsp;| )?/gi,
  /<span\b[^>]*\bid=["']up-[a-z0-9]+["'][^>]*>[\s\S]*?<\/span>(?:&nbsp;| )?/gi,
  /<span\b[^>]*>\s*Uploading\s+(?:(?:&quot;|")[^<]*?(?:&quot;|")(?:\s*\d{1,3}%)?|pasted image)\s*(?:…|&hellip;|\.\.\.)?\s*<\/span>(?:&nbsp;| )?/gi,
];
function stripUploadPlaceholders(html: string): string {
  let out = html;
  for (const re of UPLOAD_PLACEHOLDER_RE) out = out.replace(re, '');
  return out;
}

export function sanitizeRichText(rawHtml: string | null | undefined): string {
  if (!rawHtml) return '';
  const html = stripUploadPlaceholders(rawHtml);
  if (!html.trim()) return '';
  const sanitized = sanitizeHtml(escapeStrayAngleBrackets(html), RICH_TEXT_SANITIZE_OPTIONS);
  // If cleaning ate all the real content, keep it as escaped plain text
  // rather than saving an empty body.
  const sanitizedText = sanitized.replace(/<[^>]*>/g, '').trim();
  const hasVisualContent = /<img\b/i.test(sanitized) || /<video\b/i.test(sanitized) || /<hr\b/i.test(sanitized);
  if (!sanitizedText && !hasVisualContent && html.trim()) {
    return html.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  return sanitized;
}

// For text that should be shown as text: every <, >, & and quote becomes an
// entity, so nothing in it can turn into markup.
export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
