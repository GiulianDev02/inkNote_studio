import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_INK_PIPELINE_CONFIG,
  INK_PIPELINE_KEYS,
  RENDER_AFFECTING_PIPELINE_KEYS,
  getChangedRenderPipelineKeys,
  normalizeInkPipelineConfig,
  getInkPipelineConfig
} from './pipeline-config.js';
import { state } from '../../../shared/core/state.js';

describe('tools/filters/pipeline-config: flags & normalization', () => {
  it('enables core pipeline stages and low-latency prediction by default', () => {
    assert.equal(INK_PIPELINE_KEYS.length, 16);
    assert.equal(INK_PIPELINE_KEYS.includes('enableBaseMicroJitterFilter'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableLiveFoldbackGuard'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableDiagonalWobbleFilter'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableZoomOutPostSmoothing'), true);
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
      if (
        key === 'disableVisualFilters' ||
        key === 'enableDynamicEntryTaper' ||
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
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: undefined }).enablePrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: true }).enablePrediction, true);
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: 'yes' }).enablePrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enableHoverPrediction: undefined }).enableHoverPrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enableHoverPrediction: true }).enableHoverPrediction, true);
    assert.equal(normalizeInkPipelineConfig({ disableVisualFilters: 'yes' }).disableVisualFilters, false);
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: undefined }).useQuadCircleFill, true);
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: false }).useQuadCircleFill, false);
    assert.equal(normalizeInkPipelineConfig({ useQuadCircleFill: 'yes' }).useQuadCircleFill, true);
    assert.equal(normalizeInkPipelineConfig({ enableDynamicEntryTaper: true }).enableDynamicEntryTaper, true);
    assert.equal(normalizeInkPipelineConfig({ enableDynamicEntryTaper: 'yes' }).enableDynamicEntryTaper, false);
    assert.equal(normalized.enableCentroidMerge, true);
    assert.equal('unknownKey' in normalized, false);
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
      enableTiltSmoothing: false,
      enablePrediction: false,
      enableHoverPrediction: false,
      enablePostCompaction: false
    };
    assert.deepEqual(getChangedRenderPipelineKeys(base, liveOnly), []);

    const visualChanged = {
      ...base,
      enableDynamicEntryTaper: true,
      useQuadCircleFill: false
    };
    assert.deepEqual(
      getChangedRenderPipelineKeys(base, visualChanged).sort(),
      ['enableDynamicEntryTaper', 'useQuadCircleFill']
    );

    assert.deepEqual(
      getChangedRenderPipelineKeys(null, base),
      [...RENDER_AFFECTING_PIPELINE_KEYS]
    );
  });
});
