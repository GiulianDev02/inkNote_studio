import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_INK_PIPELINE_CONFIG,
  INK_PIPELINE_KEYS,
  normalizeInkPipelineConfig,
  getInkPipelineConfig
} from './pipeline-config.js';
import { state } from '../../../shared/core/state.js';

describe('tools/filters/pipeline-config: flags & normalization', () => {
  it('enables core pipeline stages by default while keeping prediction off by default', () => {
    assert.equal(INK_PIPELINE_KEYS.length, 15);
    assert.equal(INK_PIPELINE_KEYS.includes('enableBaseMicroJitterFilter'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableDiagonalWobbleFilter'), true);
    assert.equal(INK_PIPELINE_KEYS.includes('enableZoomOutPostSmoothing'), true);
    assert.ok(
      INK_PIPELINE_KEYS.indexOf('enableBaseMicroJitterFilter') > INK_PIPELINE_KEYS.indexOf('enableCentroidMerge') &&
      INK_PIPELINE_KEYS.indexOf('enableBaseMicroJitterFilter') < INK_PIPELINE_KEYS.indexOf('enableLandingFix'),
      'enableBaseMicroJitterFilter sits between CentroidMerge and LandingFix'
    );
    assert.equal(DEFAULT_INK_PIPELINE_CONFIG.enablePrediction, false, 'enablePrediction must default to false');
    for (const key of INK_PIPELINE_KEYS) {
      if (key === 'enablePrediction') continue;
      assert.equal(DEFAULT_INK_PIPELINE_CONFIG[key], true, `expected ${key} default true`);
    }
  });

  it('normalizes partial and invalid overrides safely', () => {
    const normalized = normalizeInkPipelineConfig({
      enableDedup: false,
      decoupleZoom: false,
      enableHoverPrediction: false,
      enablePostCompaction: false,
      enablePostSmoothing: 0,
      enablePrediction: undefined,
      unknownKey: true
    });

    assert.equal(normalized.enableDedup, false);
    assert.equal(normalized.decoupleZoom, false);
    assert.equal(normalized.enableHoverPrediction, false);
    assert.equal(normalized.enablePostCompaction, false);
    // Strict !== false coercion keeps non-false values enabled except opt-in enablePrediction
    assert.equal(normalized.enablePostSmoothing, true);
    assert.equal(normalized.enablePrediction, false);
    assert.equal(normalizeInkPipelineConfig({ enablePrediction: true }).enablePrediction, true);
    assert.equal(normalized.enableCentroidMerge, true);
    assert.equal('unknownKey' in normalized, false);
  });

  it('reads current state.settings.inkPipeline and merges overrides cleanly', () => {
    const prevSettings = state.settings;
    try {
      state.settings = {
        ...prevSettings,
        inkPipeline: normalizeInkPipelineConfig({
          enableLiveSpatialFilter: false,
          enableSplineCurves: false,
          enableHoverPrediction: false
        })
      };
      const cfg = getInkPipelineConfig({ enablePostSmoothing: false, enablePostCompaction: false });
      assert.equal(cfg.enableLiveSpatialFilter, false);
      assert.equal(cfg.enableSplineCurves, false);
      assert.equal(cfg.enableHoverPrediction, false);
      assert.equal(cfg.enablePostSmoothing, false);
      assert.equal(cfg.enablePostCompaction, false);
      assert.equal(cfg.enableDedup, true);
    } finally {
      state.settings = prevSettings;
    }
  });
});
