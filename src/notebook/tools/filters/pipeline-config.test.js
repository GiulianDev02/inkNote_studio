import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_INK_PIPELINE_CONFIG,
  DEFAULT_WIDTH_SMOOTHING_STRENGTH,
  INK_PIPELINE_KEYS,
  INK_FILL_MODES,
  RENDER_AFFECTING_PIPELINE_KEYS,
  normalizeInkFillMode,
  resolveEffectiveInkFillMode,
  applyStrokeWidthSmoothing,
  applyStrokePressureSmoothing,
  getChangedRenderPipelineKeys,
  normalizeInkPipelineConfig,
  normalizeWidthSmoothingStrength,
  getInkPipelineConfig
} from './pipeline-config.js';
import { state } from '../../../shared/core/state.js';

describe('tools/filters/pipeline-config: flags & normalization', () => {
  it('keeps legacy corrections opt-in and prediction off', () => {
    assert.equal(INK_PIPELINE_KEYS.length, 23);
    assert.equal(INK_PIPELINE_KEYS.includes('enableBaseMicroJitterFilter'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableLiveFoldbackGuard'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableExtendedFoldbackGuard'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableDiagonalWobbleFilter'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableZoomOutPostSmoothing'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableWidthSmoothing'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableSpeedWidthModulation'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableDirectionalNib'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableLivePenTailRedraw'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('inkFillMode'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('useQuadCircleFill'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableDynamicEntryTaper'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('disableVisualFilters'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableLiveSpatialFilter'), false);
    assert.equal(INK_PIPELINE_KEYS.includes('enablePressureSmoothing'), false);
    assert.equal(INK_PIPELINE_KEYS.includes('enableSplineCurves'), false);
    assert.ok(
      INK_PIPELINE_KEYS.indexOf('enableBaseMicroJitterFilter') > INK_PIPELINE_KEYS.indexOf('enableCentroidMerge') &&
      INK_PIPELINE_KEYS.indexOf('enableBaseMicroJitterFilter') < INK_PIPELINE_KEYS.indexOf('enableLandingFix'),
      'enableBaseMicroJitterFilter sits between CentroidMerge and LandingFix'
    );
    for (const key of INK_PIPELINE_KEYS) {
      if (key === 'inkFillMode') {
        assert.equal(DEFAULT_INK_PIPELINE_CONFIG[key], 'quadCircle');
      } else if (
        key === 'useLegacyLiveFilters' ||
        key === 'disableVisualFilters' ||
        key === 'enableExtendedFoldbackGuard' ||
        key === 'enableDiagonalWobbleFilter' ||
        key === 'enableDynamicEntryTaper' ||
        key === 'enableLivePenTailRedraw' ||
        key === 'enablePrediction' ||
        key === 'enableHoverPrediction'
      ) {
        assert.equal(DEFAULT_INK_PIPELINE_CONFIG[key], false, `expected ${key} default false`);
      } else {
        assert.equal(DEFAULT_INK_PIPELINE_CONFIG[key], true, `expected ${key} default true`);
      }
    }
  });

  it('normalizes partial and invalid overrides safely', () => {
    const normalized = normalizeInkPipelineConfig({
      enableDedup: false,
      decoupleZoom: false,
      enablePrediction: false,
      enableHoverPrediction: false,
      enablePostCompaction: false,
      enablePostSmoothing: 0,
      disableVisualFilters: true,
      unknownKey: true
    });

    assert.equal(normalized.enableDedup, false);
    assert.equal(normalized.decoupleZoom, false);
    assert.equal(normalized.enablePrediction, false);
    assert.equal(normalized.enableHoverPrediction, false);
    assert.equal(normalized.enablePostCompaction, false);
    assert.equal(normalized.disableVisualFilters, true);
    // Strict !== false coercion keeps undefined/non-false values enabled; opt-in flags require === true
    assert.equal(normalized.enablePostSmoothing, true);
    assert.equal(normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: undefined }).enableDiagonalWobbleFilter, false);
    assert.equal(normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: true }).enableDiagonalWobbleFilter, true);
    assert.equal(normalizeInkPipelineConfig({ enableDiagonalWobbleFilter: 'yes' }).enableDiagonalWobbleFilter, false);
    assert.equal(normalizeInkPipelineConfig({ enableWidthSmoothing: undefined }).enableWidthSmoothing, true);
    assert.equal(normalizeInkPipelineConfig({ enableWidthSmoothing: false }).enableWidthSmoothing, false);
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: undefined }).enablePrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: true }).enablePrediction, true);
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: 'yes' }).enablePrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enableHoverPrediction: undefined }).enableHoverPrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enableHoverPrediction: true }).enableHoverPrediction, true);
    assert.equal(normalizeInkPipelineConfig({ disableVisualFilters: 'yes' }).disableVisualFilters, false);
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: undefined }).useQuadCircleFill, true);
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: false }).useQuadCircleFill, false);
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: false }).inkFillMode, 'continuous');
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: 'yes' }).useQuadCircleFill, true);
    assert.deepEqual(INK_FILL_MODES, ['continuous', 'quadCircle', 'hybrid']);
    assert.equal(normalizeInkFillMode('hybrid'), 'hybrid');
    assert.equal(normalizeInkFillMode(undefined, false), 'continuous');
    assert.equal(normalizeInkFillMode('invalid', true), 'quadCircle');
    assert.equal(normalizeInkPipelineConfig({ inkFillMode: 'hybrid' }).inkFillMode, 'hybrid');
    assert.equal(normalizeInkPipelineConfig({ inkFillMode: 'hybrid' }).useQuadCircleFill, false);
    assert.equal(resolveEffectiveInkFillMode({ inkFillMode: 'hybrid' }, { useQuadCircleFill: true }), 'hybrid');
    assert.equal(resolveEffectiveInkFillMode({ useQuadCircleFill: false }, { inkFillMode: 'hybrid' }), 'continuous');
    assert.equal(normalizeInkPipelineConfig({ enableDynamicEntryTaper: true }).enableDynamicEntryTaper, true);
    assert.equal(normalizeInkPipelineConfig({ enableDynamicEntryTaper: 'yes' }).enableDynamicEntryTaper, false);
    assert.equal(normalized.enableCentroidMerge, true);
    assert.equal('unknownKey' in normalized, false);
  });

  it('smooths internal stroke widths symmetrically while reproducing exact 35% default parity', () => {
    assert.equal(DEFAULT_WIDTH_SMOOTHING_STRENGTH, 35);
    assert.equal(normalizeWidthSmoothingStrength(undefined), 35);
    assert.equal(normalizeWidthSmoothingStrength(-10), 0);
    assert.equal(normalizeWidthSmoothingStrength(140), 100);

    const makeWidths = () => new Float32Array([2, 2, 1, 4, 1, 4, 1, 4, 2, 2]);
    const wOff = makeWidths();
    applyStrokeWidthSmoothing(wOff, 2, 6, 0, 0.28, false);
    assert.deepEqual(Array.from(wOff), Array.from(makeWidths()));

    const w35 = makeWidths();
    applyStrokeWidthSmoothing(w35, 2, 6, 35, 0.28, false);
    // index 2: prev=2, curr=1, next=4 -> 2*0.15 + 1*0.70 + 4*0.15 = 1.60
    assert.ok(Math.abs(w35[2] - 1.60) < 1e-5, `expected ~1.60 got ${w35[2]}`);
    assert.equal(w35[0], 2);
    assert.equal(w35[9], 2);

    const w100 = makeWidths();
    applyStrokeWidthSmoothing(w100, 2, 6, 100, 0.28, false);
    const swing35 = Math.abs(w35[3] - w35[4]);
    const swing100 = Math.abs(w100[3] - w100[4]);
    assert.ok(swing100 < swing35, 'strength 100% must flatten width oscillation more than 35%');
  });

  it('smooths internal pencil pressures symmetrically and clamps into [0.005, 1]', () => {
    const makePressures = () => new Float32Array([0.5, 0.5, 0.2, 0.8, 0.2, 0.8, 0.2, 0.8, 0.5, 0.5]);
    const pOff = makePressures();
    applyStrokePressureSmoothing(pOff, 2, 6, 0, false);
    assert.deepEqual(Array.from(pOff), Array.from(makePressures()));

    const p35 = makePressures();
    applyStrokePressureSmoothing(p35, 2, 6, 35, false);
    // index 2: 0.5*0.15 + 0.2*0.70 + 0.8*0.15 = 0.335
    assert.ok(Math.abs(p35[2] - 0.335) < 1e-5, `expected ~0.335 got ${p35[2]}`);
    assert.equal(p35[0], 0.5);
    assert.equal(p35[9], 0.5);

    const p100 = makePressures();
    applyStrokePressureSmoothing(p100, 2, 6, 100, false);
    assert.ok(Math.abs(p100[3] - p100[4]) < Math.abs(p35[3] - p35[4]));

    const pClamp = new Float32Array([0, 0, -1, 2, 0, 0]);
    applyStrokePressureSmoothing(pClamp, 2, 3, 35, false);
    for (let i = 2; i <= 3; i++) {
      assert.ok(pClamp[i] >= Math.fround(0.005) && pClamp[i] <= 1.0, `expected clamped pressure, got ${pClamp[i]}`);
    }
  });

  it('reads current state.settings.inkPipeline and merges overrides cleanly', () => {
    const prevSettings = state.settings;
    try {
      state.settings = {
        ...prevSettings,
        inkPipeline: normalizeInkPipelineConfig({
          enableLiveFoldbackGuard: false,
          enableTiltSmoothing: false,
          enableHoverPrediction: false,
          disableVisualFilters: true
        })
      };
      const cfg = getInkPipelineConfig({ enablePostSmoothing: false, enablePostCompaction: false });
      assert.equal(cfg.enableLiveFoldbackGuard, false);
      assert.equal(cfg.enableTiltSmoothing, false);
      assert.equal(cfg.enableHoverPrediction, false);
      assert.equal(cfg.disableVisualFilters, true);
      assert.equal(cfg.enablePostSmoothing, false);
      assert.equal(cfg.enablePostCompaction, false);
      assert.equal(cfg.enableDedup, true);

      const refA = getInkPipelineConfig();
      const refB = getInkPipelineConfig();
      assert.equal(refA, refB, 'returns cached reference when settings.inkPipeline is unchanged');
      assert.equal(Object.isFrozen(refA), true);

      state.settings = {
        ...prevSettings,
        inkPipeline: normalizeInkPipelineConfig({ enableDedup: false })
      };
      const refC = getInkPipelineConfig();
      assert.notEqual(refC, refA);
      assert.equal(refC.enableDedup, false);
    } finally {
      state.settings = prevSettings;
    }
  });

  it('distinguishes render-affecting pipeline keys from live-only/preview-only keys', () => {
    const base = { ...DEFAULT_INK_PIPELINE_CONFIG };
    const liveOnly = {
      ...base,
      enableDedup: false,
      enableCentroidMerge: false,
      enableBaseMicroJitterFilter: false,
      enableLandingFix: false,
      decoupleZoom: false,
      enableLiveFoldbackGuard: false,
      enableExtendedFoldbackGuard: true,
      enableTiltSmoothing: false,
      enablePrediction: false,
      enableHoverPrediction: false,
      enableLivePenTailRedraw: true,
      enablePostCompaction: false
    };
    assert.deepEqual(getChangedRenderPipelineKeys(base, liveOnly), []);

    const visualChanged = {
      ...base,
      enableDynamicEntryTaper: true,
      enableWidthSmoothing: false,
      enableSpeedWidthModulation: false,
      enableDirectionalNib: false,
      inkFillMode: 'hybrid',
      useQuadCircleFill: false
    };
    assert.deepEqual(
      getChangedRenderPipelineKeys(base, visualChanged).sort(),
      ['enableDirectionalNib', 'enableDynamicEntryTaper', 'enableSpeedWidthModulation', 'enableWidthSmoothing', 'inkFillMode', 'useQuadCircleFill']
    );

    assert.deepEqual(
      getChangedRenderPipelineKeys(null, base),
      [...RENDER_AFFECTING_PIPELINE_KEYS]
    );
  });
});
