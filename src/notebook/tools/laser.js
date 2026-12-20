/**
 * @module notebook/tools/laser
 *
 * Puntatore Laser effimero — scia luminosa rosso-corallo che svanisce in ~900ms.
 * Renderizza su un `<canvas id="laserOverlayCanvas">` dedicato sopra #viewport:
 *   - zero tratti salvati, zero history, zero redraw dei tile
 *   - loop `requestAnimationFrame` auto-terminante quando la scia si esaurisce
 *   - DPR limitato a 2 per restare fluidissimo su Surface Go 1 / tablet
 */

const TRAIL_LIFETIME_MS = 900;
const MIN_POINT_DIST_PX = 2.0;
const MAX_POINTS = 180;
const CORE_COLOR = '#fff1f2';
const LASER_COLOR = '#ff3b5c';
const LASER_RGB = '255, 59, 92';

let _canvas = null;
let _ctx = null;
let _rafId = null;
let _activePointerId = null;
let _isDown = false;
let _hoverPt = null; // { x, y } in coordinate locali #viewport
let _points = []; // [{ x, y, t }] in coordinate locali #viewport
let _cachedRect = null;
let _lastResizeW = 0;
let _lastResizeH = 0;
let _lastDpr = 0;

function _ensureCanvas() {
  if (typeof document === 'undefined') return null;
  if (_canvas && _canvas.isConnected) return _canvas;
  _canvas = document.getElementById('laserOverlayCanvas');
  _ctx = _canvas ? _canvas.getContext('2d') : null;
  _cachedRect = null;
  _lastResizeW = 0;
  _lastResizeH = 0;
  _lastDpr = 0;
  return _canvas;
}

function _syncCanvasSize() {
  const canvas = _ensureCanvas();
  if (!canvas || !_ctx) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  _cachedRect = rect;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (w !== _lastResizeW || h !== _lastResizeH || dpr !== _lastDpr) {
    _lastResizeW = w;
    _lastResizeH = h;
    _lastDpr = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    _ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return rect;
}

function _clientToLocal(clientX, clientY) {
  const rect = _cachedRect || _syncCanvasSize();
  if (!rect) return null;
  return {
    x: clientX - rect.left,
    y: clientY - rect.top
  };
}

function _scheduleFrame() {
  if (_rafId !== null || typeof requestAnimationFrame !== 'function') return;
  _rafId = requestAnimationFrame(_renderFrame);
}

function _renderFrame(now) {
  _rafId = null;
  const canvas = _ensureCanvas();
  if (!canvas || !_ctx) return;

  const rect = _syncCanvasSize();
  if (!rect) return;

  const w = rect.width;
  const h = rect.height;
  _ctx.clearRect(0, 0, w, h);

  // Prune expired points
  const cutoff = now - TRAIL_LIFETIME_MS;
  while (_points.length > 0 && _points[0].t < cutoff) {
    _points.shift();
  }

  // Draw tapered glowing trail
  const len = _points.length;
  if (len >= 2) {
    _ctx.save();
    _ctx.lineCap = 'round';
    _ctx.lineJoin = 'round';

    for (let i = 1; i < len; i++) {
      const p0 = _points[i - 1];
      const p1 = _points[i];
      const age = now - p1.t;
      const life = Math.max(0, Math.min(1, 1 - age / TRAIL_LIFETIME_MS));
      if (life <= 0.01) continue;

      const eased = life * life;
      // Outer soft coral glow
      _ctx.strokeStyle = `rgba(${LASER_RGB}, ${(eased * 0.34).toFixed(3)})`;
      _ctx.lineWidth = 2 + eased * 12;
      _ctx.beginPath();
      _ctx.moveTo(p0.x, p0.y);
      _ctx.lineTo(p1.x, p1.y);
      _ctx.stroke();

      // Inner crisp core
      _ctx.strokeStyle = `rgba(${LASER_RGB}, ${(eased * 0.92).toFixed(3)})`;
      _ctx.lineWidth = 1.2 + eased * 3.8;
      _ctx.beginPath();
      _ctx.moveTo(p0.x, p0.y);
      _ctx.lineTo(p1.x, p1.y);
      _ctx.stroke();

      // White-hot filament on fresh tip
      if (life > 0.55) {
        const hotAlpha = ((life - 0.55) / 0.45) * 0.85;
        _ctx.strokeStyle = `rgba(255, 241, 242, ${hotAlpha.toFixed(3)})`;
        _ctx.lineWidth = 0.8 + eased * 1.4;
        _ctx.beginPath();
        _ctx.moveTo(p0.x, p0.y);
        _ctx.lineTo(p1.x, p1.y);
        _ctx.stroke();
      }
    }
    _ctx.restore();
  }

  // Draw active dot (pressed head or subtle hover dot)
  const headPt = _isDown && len > 0 ? _points[len - 1] : _hoverPt;
  if (headPt) {
    _ctx.save();
    const outerR = _isDown ? 15 : 10;
    const grad = _ctx.createRadialGradient(headPt.x, headPt.y, 1, headPt.x, headPt.y, outerR);
    grad.addColorStop(0, `rgba(${LASER_RGB}, ${_isDown ? '0.92' : '0.68'})`);
    grad.addColorStop(0.45, `rgba(${LASER_RGB}, ${_isDown ? '0.38' : '0.24'})`);
    grad.addColorStop(1, `rgba(${LASER_RGB}, 0)`);
    _ctx.fillStyle = grad;
    _ctx.beginPath();
    _ctx.arc(headPt.x, headPt.y, outerR, 0, Math.PI * 2);
    _ctx.fill();

    _ctx.fillStyle = LASER_COLOR;
    _ctx.beginPath();
    _ctx.arc(headPt.x, headPt.y, _isDown ? 4.4 : 3.2, 0, Math.PI * 2);
    _ctx.fill();

    _ctx.fillStyle = CORE_COLOR;
    _ctx.beginPath();
    _ctx.arc(headPt.x, headPt.y, _isDown ? 2.0 : 1.4, 0, Math.PI * 2);
    _ctx.fill();
    _ctx.restore();
  }

  if (_points.length > 0 || _isDown) {
    _scheduleFrame();
  }
}

export function isLaserStrokeActive(pointerId = null) {
  if (!_isDown) return false;
  if (pointerId === null) return true;
  return _activePointerId === pointerId;
}

export function startLaserStroke(clientX, clientY, pointerId) {
  _syncCanvasSize();
  const pt = _clientToLocal(clientX, clientY);
  if (!pt) return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  _isDown = true;
  _activePointerId = pointerId;
  _hoverPt = pt;
  _points.push({ x: pt.x, y: pt.y, t: now });
  if (_points.length > MAX_POINTS) _points.shift();
  _scheduleFrame();
}

export function moveLaserStroke(clientX, clientY, pointerId) {
  const pt = _clientToLocal(clientX, clientY);
  if (!pt) return;
  _hoverPt = pt;

  if (!_isDown || (_activePointerId !== null && pointerId !== _activePointerId)) {
    _scheduleFrame();
    return;
  }

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const last = _points.length > 0 ? _points[_points.length - 1] : null;
  if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= MIN_POINT_DIST_PX) {
    _points.push({ x: pt.x, y: pt.y, t: now });
    if (_points.length > MAX_POINTS) _points.shift();
  } else {
    last.t = now;
  }
  _scheduleFrame();
}

export function endLaserStroke(pointerId = null) {
  if (pointerId !== null && _activePointerId !== null && pointerId !== _activePointerId) return;
  _isDown = false;
  _activePointerId = null;
  if (_points.length > 0 || _hoverPt) {
    _scheduleFrame();
  }
}

export function hideLaserHoverDot() {
  _hoverPt = null;
  if (!_isDown && _points.length === 0) {
    clearLaserOverlay();
  } else {
    _scheduleFrame();
  }
}

export function clearLaserOverlay() {
  _isDown = false;
  _activePointerId = null;
  _hoverPt = null;
  _points = [];
  _cachedRect = null;
  if (_rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(_rafId);
    _rafId = null;
  }
  const canvas = _ensureCanvas();
  if (canvas && _ctx && _lastResizeW > 0 && _lastResizeH > 0) {
    _ctx.clearRect(0, 0, _lastResizeW, _lastResizeH);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    _cachedRect = null;
  });
}
