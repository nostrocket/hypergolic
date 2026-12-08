const pageSize = 4096;

// JSON has already escaped literal backslashes. Plain-text previews must escape them here.
export function signingReviewText(text: string, format: 'plain' | 'json' = 'plain'): string {
  const value = format === 'plain' ? text.replaceAll('\\', '\\\\') : text;
  return value.replace(/\p{Bidi_Control}/gu, unit =>
    '\\u' + unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
}

export function reviewTextPage(text: string, page: number, format: 'plain' | 'json' = 'plain') {
  const count = Math.max(1, Math.ceil(text.length / pageSize));
  const index = Math.max(0, Math.min(page, count - 1));
  function boundary(offset: number): number {
    if (offset >= text.length) return text.length;
    if (format === 'json' && text[offset] === '\\') {
      let start = offset;
      while (start > 0 && text[start - 1] === '\\') start--;
      return offset - (offset - start) % 2;
    }
    const unit = text.charCodeAt(offset);
    const previous = text.charCodeAt(offset - 1);
    return unit >= 0xdc00 && unit <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff ? offset - 1 : offset;
  }
  return {index, count, text: signingReviewText(text.slice(boundary(index * pageSize), boundary((index + 1) * pageSize)), format)};
}
