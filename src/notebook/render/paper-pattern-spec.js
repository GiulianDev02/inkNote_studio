/**
 * @module notebook/render/paper-pattern-spec
 *
 * Specifica pura delle coordinate di righe, quadretti, punti a tutta pagina,
 * due margini verticali laterali di stampa A4 e palette predefinita del foglio
 * (Light & Dark stile OneNote), condivisa tra rendering canvas (`paper-background.js`),
 * miniature (`pages-sidebar.js`), controlli UI (`toolbar.js`) ed esportazione PDF (`export-pdf.js`).
 */

export const PAPER_SPACING_MULTIPLIERS = Object.freeze({
  tight: 0.78,
  normal: 1.0,
  wide: 1.3
});

export const VALID_PAPER_PATTERNS = Object.freeze([
  'ruled',
  'grid',
  'dots',
  'blank',
  'cornell',
  'isometric',
  'staff'
]);

export function normalizePatternSpacing(spacing) {
  return spacing === 'tight' || spacing === 'wide' ? spacing : 'normal';
}

export function getPatternSpacingMultiplier(spacing) {
  return PAPER_SPACING_MULTIPLIERS[normalizePatternSpacing(spacing)] || 1.0;
}

export const PAPER_PATTERN_DEFAULTS = {
  marginLeft: 47,
  marginRight: 47,
  ruledStartY: 60,
  ruledStepY: 32,
  gridStep: 25,
  dotsStartX: 20,
  dotsStepX: 20,
  dotsStartY: 20,
  dotsStepY: 24,
  dotRadius: 1.2,
  isometricStep: 32,
  staffLineGap: 9,
  staffGroupGap: 46,
  staffStartY: 72,
  lineWidth: 1,
  marginLineWidth: 0.9,
  accentLineWidth: 1.35
};

export const DEFAULT_PAPER_PALETTE = {
  light: {
    paper: '#ffffff',
    line: '#e4e4e7',
    dot: '#a1a1aa',
    margin: '#f5c2c7'
  },
  dark: {
    paper: '#23262C',
    line: '#374152',
    dot: '#536075',
    margin: '#7A424C'
  }
};

/**
 * Restituisce i colori predefiniti del foglio per il tema indicato.
 * In tema scuro adotta una palette nero-carbone stile OneNote con righe blu discrete.
 */
export function getDefaultPaperColors(isDark) {
  return isDark ? DEFAULT_PAPER_PALETTE.dark : DEFAULT_PAPER_PALETTE.light;
}

/**
 * Risolve i colori effettivi (carta, righe, punti, margini) combinando
 * eventuali override dell'utente (`paperColor`, `patternColor`) con i default del tema.
 */
export function resolvePaperColors({ isDark = false, paperColor = null, patternColor = null } = {}) {
  const defaults = getDefaultPaperColors(!!isDark);
  return {
    bgFill: paperColor || defaults.paper,
    lineColor: patternColor || defaults.line,
    dotColor: patternColor || defaults.dot,
    marginColor: defaults.margin
  };
}

/**
 * Restituisce le coordinate X delle due linee verticali dei margini di stampa A4.
 */
export function getPaperMarginBounds(pageWidth = 794, pageHeight = 1123) {
  const w = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 794;
  const h = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 1123;
  const left = Math.min(PAPER_PATTERN_DEFAULTS.marginLeft, Math.floor(w * 0.25));
  const right = Math.max(left + 1, w - Math.min(PAPER_PATTERN_DEFAULTS.marginRight, Math.floor(w * 0.25)));
  return { left, right, top: 0, bottom: h, width: right - left, height: h };
}

function _clipLineToRect(x1, y1, x2, y2, w, h) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, x1],
    [dx, w - x1],
    [-dy, y1],
    [dy, h - y1]
  ];
  for (let i = 0; i < 4; i++) {
    const p = checks[i][0];
    const q = checks[i][1];
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return {
    x1: x1 + t0 * dx,
    y1: y1 + t0 * dy,
    x2: x1 + t1 * dx,
    y2: y1 + t1 * dy
  };
}

/**
 * Genera le primitive geometriche nello spazio logico della pagina (`pageWidth x pageHeight`):
 * - `lines` / `dots`: pattern a tutta pagina (bordo-bordo) come nei fogli tradizionali
 * - `accentLines`: divisori strutturali (es. Cornell) sempre visibili con il template
 * - `marginLines`: solo due linee verticali laterali leggere per i margini di stampa A4 (`showMargins !== false`)
 */
export function buildPaperPatternPrimitives(
  patternName,
  pageWidth = 794,
  pageHeight = 1123,
  options = {}
) {
  const w = Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : 794;
  const h = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 1123;
  const includePattern = options.includePattern !== false;
  const showMargins = options.showMargins !== false;
  const spacing = normalizePatternSpacing(options.spacing);
  const mult = PAPER_SPACING_MULTIPLIERS[spacing];

  const bounds = getPaperMarginBounds(w, h);
  const { left, right } = bounds;
  const lines = [];
  const dots = [];
  const accentLines = [];
  const marginLines = showMargins && patternName !== 'cornell'
    ? [
        { x1: left, y1: 0, x2: left, y2: h },
        { x1: right, y1: 0, x2: right, y2: h }
      ]
    : [];

  const kind = VALID_PAPER_PATTERNS.includes(patternName) ? patternName : 'blank';

  if (!includePattern) {
    return {
      kind,
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines
    };
  }

  if (patternName === 'ruled') {
    const step = spacing === 'normal'
      ? PAPER_PATTERN_DEFAULTS.ruledStepY
      : Math.max(16, Math.round(PAPER_PATTERN_DEFAULTS.ruledStepY * mult));
    for (let y = PAPER_PATTERN_DEFAULTS.ruledStartY; y < h; y += step) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y });
    }
    return {
      kind: 'ruled',
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines
    };
  }

  if (patternName === 'grid') {
    const step = spacing === 'normal'
      ? PAPER_PATTERN_DEFAULTS.gridStep
      : Math.max(14, Math.round(PAPER_PATTERN_DEFAULTS.gridStep * mult));
    for (let x = 0; x < w; x += step) {
      lines.push({ x1: x, y1: 0, x2: x, y2: h });
    }
    for (let y = 0; y < h; y += step) {
      lines.push({ x1: 0, y1: y, x2: w, y2: y });
    }
    return {
      kind: 'grid',
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines
    };
  }

  if (patternName === 'dots') {
    const stepX = spacing === 'normal'
      ? PAPER_PATTERN_DEFAULTS.dotsStepX
      : Math.max(12, Math.round(PAPER_PATTERN_DEFAULTS.dotsStepX * mult));
    const stepY = spacing === 'normal'
      ? PAPER_PATTERN_DEFAULTS.dotsStepY
      : Math.max(12, Math.round(PAPER_PATTERN_DEFAULTS.dotsStepY * mult));
    for (let x = PAPER_PATTERN_DEFAULTS.dotsStartX; x < w; x += stepX) {
      for (let y = PAPER_PATTERN_DEFAULTS.dotsStartY; y < h; y += stepY) {
        dots.push({ x, y, r: PAPER_PATTERN_DEFAULTS.dotRadius });
      }
    }
    return {
      kind: 'dots',
      lineWidth: 0,
      accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: PAPER_PATTERN_DEFAULTS.dotRadius,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines
    };
  }

  if (patternName === 'cornell') {
    const step = spacing === 'normal'
      ? PAPER_PATTERN_DEFAULTS.ruledStepY
      : Math.max(16, Math.round(PAPER_PATTERN_DEFAULTS.ruledStepY * mult));
    const headerY = Math.min(108, Math.round(h * 0.115));
    const summaryY = h - Math.min(155, Math.round(h * 0.16));
    const cueX = Math.min(Math.round(w * 0.34), left + Math.min(200, Math.round(bounds.width * 0.235)));

    accentLines.push(
      { x1: 0, y1: headerY, x2: w, y2: headerY },
      { x1: cueX, y1: headerY, x2: cueX, y2: summaryY },
      { x1: 0, y1: summaryY, x2: w, y2: summaryY }
    );

    for (let y = headerY + step; y < summaryY - 6; y += step) {
      lines.push({ x1: cueX, y1: y, x2: w, y2: y });
    }

    return {
      kind: 'cornell',
      lineWidth: PAPER_PATTERN_DEFAULTS.lineWidth,
      accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines
    };
  }

  if (patternName === 'isometric') {
    const step = Math.max(16, Math.round(PAPER_PATTERN_DEFAULTS.isometricStep * mult));
    const dx = step * (Math.sqrt(3) / 2);
    const slope = 1 / Math.sqrt(3);
    const spanY = Math.ceil(w * slope);

    // Vertical grid lines
    for (let x = 0; x <= w + 0.5; x += dx) {
      lines.push({ x1: x, y1: 0, x2: x, y2: h });
    }
    // +30° diagonals
    for (let y0 = -spanY; y0 <= h + step; y0 += step) {
      const seg = _clipLineToRect(0, y0, w, y0 + w * slope, w, h);
      if (seg) lines.push(seg);
    }
    // -30° diagonals
    for (let y0 = 0; y0 <= h + spanY + step; y0 += step) {
      const seg = _clipLineToRect(0, y0, w, y0 - w * slope, w, h);
      if (seg) lines.push(seg);
    }

    return {
      kind: 'isometric',
      lineWidth: 0.85,
      accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines
    };
  }

  if (patternName === 'staff') {
    const gap = Math.max(6, Math.round(PAPER_PATTERN_DEFAULTS.staffLineGap * mult));
    const groupGap = Math.max(26, Math.round(PAPER_PATTERN_DEFAULTS.staffGroupGap * mult));
    const staffHeight = gap * 4;
    const pitch = staffHeight + groupGap;
    const xStart = showMargins ? left : Math.min(36, Math.floor(w * 0.06));
    const xEnd = showMargins ? right : Math.max(xStart + 10, w - Math.min(36, Math.floor(w * 0.06)));

    for (let y0 = PAPER_PATTERN_DEFAULTS.staffStartY; y0 + staffHeight <= h - 32; y0 += pitch) {
      for (let i = 0; i < 5; i++) {
        const y = y0 + i * gap;
        lines.push({ x1: xStart, y1: y, x2: xEnd, y2: y });
      }
      // Subtle vertical barlines at left/right ends of each staff
      accentLines.push(
        { x1: xStart, y1: y0, x2: xStart, y2: y0 + staffHeight },
        { x1: xEnd, y1: y0, x2: xEnd, y2: y0 + staffHeight }
      );
    }

    return {
      kind: 'staff',
      lineWidth: 0.95,
      accentLineWidth: 1.2,
      marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
      dotRadius: 0,
      bounds,
      lines,
      dots,
      accentLines,
      marginLines: []
    };
  }

  return {
    kind: 'blank',
    lineWidth: 0,
    accentLineWidth: PAPER_PATTERN_DEFAULTS.accentLineWidth,
    marginLineWidth: PAPER_PATTERN_DEFAULTS.marginLineWidth,
    dotRadius: 0,
    bounds,
    lines,
    dots,
    accentLines,
    marginLines
  };
}
