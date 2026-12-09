import type { PatternType } from '@fse/funscript-core';

/**
 * Pattern type icons (Bootstrap Icons has no waveform set). 16×16, stroked with
 * `currentColor` so they follow button colours like the `bi` font icons.
 */
const PATHS: Record<PatternType, string> = {
  sine: 'M1 8 C3 1.5 5 1.5 6 4.5 S9 14.5 11 11.5 S13.5 2 15 6',
  rectangle: 'M1 12 L3 4 L7 4 L9 12 L15 12',
  sawtooth: 'M1 12 L6 3 L8 12 L13 3 L15 12',
  custom: 'M1 11 L3.5 5 L6 9 L8.5 3 L11 12 L13 7 L15 8',
};

const LABELS: Record<PatternType, string> = {
  sine: 'Sine / cosine',
  rectangle: 'Rectangle',
  sawtooth: 'Sawtooth',
  custom: 'Custom',
};

export function patternLabel(type: PatternType): string {
  return LABELS[type];
}

export function patternIcon(type: PatternType): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('fse-pattern-icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', PATHS[type]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  if (type === 'custom') {
    // dots mark the editable points
    for (const [cx, cy] of [[3.5, 5], [8.5, 3], [11, 12]]) {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', String(cx));
      c.setAttribute('cy', String(cy));
      c.setAttribute('r', '1.4');
      c.setAttribute('fill', 'currentColor');
      svg.append(c);
    }
  }
  return svg;
}
