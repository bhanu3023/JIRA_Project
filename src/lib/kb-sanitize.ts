/**
 * Allowlist HTML sanitizer for rendering KB article bodies in the browser.
 * The server already strips scripts on save (sanitizeKbHtml in kb-api.ts);
 * this is the second layer, applied right before dangerouslySetInnerHTML.
 * Anything not on the allowlist is unwrapped (its text kept) or dropped.
 */

const ALLOWED_TAGS = new Set([
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'sub', 'sup', 'mark', 'small',
  'p', 'div', 'span', 'br', 'hr', 'blockquote', 'pre', 'code',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'img', 'figure', 'figcaption',
]);
// Removed together with everything inside them.
const DROP_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base']);
const ALLOWED_ATTRS = new Set(['href', 'src', 'alt', 'title', 'class', 'style', 'colspan', 'rowspan', 'width', 'height', 'align', 'target', 'rel']);

function isSafeUrl(value: string, forImage: boolean): boolean {
  const v = value.trim().toLowerCase();
  if (v.startsWith('/') || v.startsWith('#') || v.startsWith('http://') || v.startsWith('https://')) return true;
  if (!forImage && v.startsWith('mailto:')) return true;
  if (forImage && /^data:image\/(png|jpe?g|gif|webp);/.test(v)) return true;
  return !/^[a-z][a-z0-9+.-]*:/.test(v); // relative URL with no scheme
}

export interface DisplayOptions {
  /** Ticket content: also allow <details>/<summary>, keep links' own target. */
  ticket?: boolean;
  /** Loading into the rich text editor: keep its own editing markup
   *  (contenteditable, the image "remove" control). */
  editor?: boolean;
}
// <video> is for videos uploaded into ticket descriptions/comments; its src
// goes through the same isSafeUrl check as images (no data:/javascript:).
const TICKET_TAGS = new Set(['details', 'summary', 'video']);
const VIDEO_ATTRS = new Set(['controls', 'preload', 'playsinline']);

function cleanNode(node: Element, opts: DisplayOptions) {
  for (const child of Array.from(node.children)) {
    const tag = child.tagName.toLowerCase();
    // The editor's hover-only "remove image" control isn't article content.
    // An editor "Uploading …" chip that got saved with a ticket/comment
    // (e.g. 'Uploading "Screen Recording.mp4" 6%…') is never real content.
    const isStuckUploadChip = child.hasAttribute('data-rte-upload')
      || (tag === 'span' && /^Uploading\s+(".*"|pasted image)(\s*\d{1,3}%)?\s*(…|\.\.\.)?$/.test((child.textContent || '').trim()));
    if (DROP_TAGS.has(tag) || isStuckUploadChip || (!opts.editor && child.hasAttribute('data-rte-img-remove'))) {
      child.remove();
      continue;
    }
    cleanNode(child, opts);
    if (!ALLOWED_TAGS.has(tag) && !(opts.ticket && TICKET_TAGS.has(tag))) {
      child.replaceWith(...Array.from(child.childNodes));
      continue;
    }
    for (const attr of Array.from(child.attributes)) {
      const name = attr.name.toLowerCase();
      const keep =
        name.startsWith('data-') ||
        (opts.editor && name === 'contenteditable' && /^(true|false)$/i.test(attr.value)) ||
        (tag === 'video' && VIDEO_ATTRS.has(name)) ||
        (ALLOWED_ATTRS.has(name) &&
          (name !== 'href' || isSafeUrl(attr.value, false)) &&
          (name !== 'src' || isSafeUrl(attr.value, tag !== 'video')) &&
          (name !== 'style' || !/url\s*\(|expression\s*\(|javascript:/i.test(attr.value)));
      if (!keep) child.removeAttribute(attr.name);
    }
    // Stored HTML must stay inside its own box: fixed/absolute/sticky
    // positioning (and z-index) would let a ticket or article lay a fake
    // overlay, e.g. a "sign in again" panel, over the rest of the page.
    const st = (child as HTMLElement).style;
    if (st && child.hasAttribute('style')) {
      const pos = st.getPropertyValue('position').trim().toLowerCase();
      if (pos && pos !== 'static' && pos !== 'relative') st.removeProperty('position');
      st.removeProperty('z-index');
      if (!child.getAttribute('style')?.trim()) child.removeAttribute('style');
    }
    if (tag === 'a') {
      if (!opts.ticket || child.getAttribute('target') === '_blank') {
        child.setAttribute('target', '_blank');
        child.setAttribute('rel', 'noopener noreferrer');
      } else {
        child.removeAttribute('target');
      }
    }
  }
}

export function sanitizeForDisplay(html: string, opts: DisplayOptions = {}): string {
  if (typeof window === 'undefined' || !html) return '';
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  // Comments can't run script, but drop them so nothing odd survives.
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.parentNode?.removeChild(c));
  cleanNode(doc.body, opts);
  return doc.body.innerHTML;
}
