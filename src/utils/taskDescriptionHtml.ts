const ALLOWED_TAGS = new Set(['B', 'STRONG', 'UL', 'OL', 'LI', 'P', 'BR', 'DIV']);

function unwrapElement(el: Element): void {
  const parent = el.parentNode;
  if (!parent) {
    el.remove();
    return;
  }
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
}

function styleIsBold(el: Element): boolean {
  const style = `${el.getAttribute('style') || ''} ${el.getAttribute('face') || ''}`;
  if (/font-weight\s*:\s*(bold|bolder|700|800|900)/i.test(style)) return true;
  const weight = (el.getAttribute('weight') || '').toLowerCase();
  return weight === 'bold' || weight === '700' || weight === '800' || weight === '900';
}

function wrapChildrenInBold(el: Element): void {
  const doc = el.ownerDocument;
  const bold = doc.createElement('b');
  while (el.firstChild) bold.appendChild(el.firstChild);
  el.appendChild(bold);
}

function scrub(node: Element): void {
  Array.from(node.childNodes).forEach((child) => {
    if (child.nodeType === Node.COMMENT_NODE) {
      child.parentNode?.removeChild(child);
      return;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return;
    const el = child as Element;
    if (!ALLOWED_TAGS.has(el.tagName)) {
      if (styleIsBold(el)) wrapChildrenInBold(el);
      unwrapElement(el);
      scrub(node);
      return;
    }
    Array.from(el.attributes).forEach((attr) => el.removeAttribute(attr.name));
    scrub(el);
  });
}

export function sanitizeTaskHtml(html: string): string {
  const raw = String(html || '');
  if (!raw.trim()) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${raw}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';
  scrub(root);
  return root.innerHTML.trim();
}

export function htmlToPlainText(html: string): string {
  const sanitized = sanitizeTaskHtml(html);
  if (!sanitized) {
    return String(html || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const holder = document.createElement('div');
  holder.innerHTML = sanitized;
  return (holder.textContent || '').replace(/\s+/g, ' ').trim();
}

function serializeInline(node: Node, whatsappBold: boolean): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/[ \t\r\n]+/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const tag = el.tagName;
  if (tag === 'BR') return '\n';
  if (tag === 'B' || tag === 'STRONG') {
    const inner = Array.from(el.childNodes)
      .map((child) => serializeInline(child, whatsappBold))
      .join('');
    if (!whatsappBold) return inner;
    const lead = inner.match(/^\s*/)?.[0] || '';
    const trail = inner.match(/\s*$/)?.[0] || '';
    const core = inner.trim();
    if (!core) return inner;
    // WhatsApp bold markers cannot span newlines cleanly; wrap each non-empty line.
    const wrapped = core
      .split('\n')
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return '';
        if (trimmed.startsWith('*') && trimmed.endsWith('*') && trimmed.length > 2) return trimmed;
        return `*${trimmed}*`;
      })
      .join('\n');
    return `${lead}${wrapped}${trail}`;
  }
  return Array.from(el.childNodes)
    .map((child) => serializeNode(child, whatsappBold))
    .join('');
}

function serializeNode(node: Node, whatsappBold: boolean): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/[ \t\r\n]+/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  const tag = el.tagName;

  if (tag === 'BR') return '\n';
  if (tag === 'B' || tag === 'STRONG') return serializeInline(el, whatsappBold);

  if (tag === 'UL' || tag === 'OL') {
    const items = Array.from(el.children).filter((child) => child.tagName === 'LI');
    if (!items.length) return '';
    const lines = items
      .map((li, idx) => {
        const content = Array.from(li.childNodes)
          .map((child) => serializeNode(child, whatsappBold))
          .join('')
          .replace(/\n+/g, ' ')
          .trim();
        if (!content) return '';
        const prefix = tag === 'OL' ? `${idx + 1}. ` : '• ';
        return `${prefix}${content}`;
      })
      .filter(Boolean);
    return lines.length ? `\n${lines.join('\n')}\n` : '';
  }

  if (tag === 'P' || tag === 'DIV' || tag === 'LI') {
    const content = Array.from(el.childNodes)
      .map((child) => serializeNode(child, whatsappBold))
      .join('')
      .trim();
    return content ? `\n${content}\n` : '\n';
  }

  return Array.from(el.childNodes)
    .map((child) => serializeNode(child, whatsappBold))
    .join('');
}

/**
 * Convert sanitized task description HTML into multi-line text while preserving
 * paragraphs, line breaks, bullet/numbered lists, and optional WhatsApp *bold*.
 */
export function htmlToStructuredText(
  html: string,
  opts?: { whatsappBold?: boolean },
): string {
  const raw = String(html || '');
  if (!raw.trim()) return '';
  if (typeof DOMParser === 'undefined' || typeof document === 'undefined') {
    return raw.replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim();
  }
  const sanitized = sanitizeTaskHtml(raw);
  if (!sanitized) return '';
  const holder = document.createElement('div');
  holder.innerHTML = sanitized;
  const whatsappBold = Boolean(opts?.whatsappBold);
  const out = Array.from(holder.childNodes)
    .map((child) => serializeNode(child, whatsappBold))
    .join('');
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isTaskDescriptionEmpty(html: string): boolean {
  return !htmlToPlainText(html);
}

export const TASK_DESC_HTML_CLASS =
  'task-desc-html [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_li]:my-0.5 [&_b]:font-bold [&_strong]:font-bold [&_p]:m-0 [&_p+p]:mt-1';
