import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_INK_PIPELINE_CONFIG,
  INK_PIPELINE_KEYS,
  normalizeInkPipelineConfig,
  getInkPipelineConfig
} from './pipeline-config.js';
import { state } from '../../shared/core/state.js';

describe('ink-engine/pipeline-config: flags & normalization', () => {
  it('enables all 10 pipeline stages by default and preserves exact key list', () => {
    assert.equal(INK_PIPELINE_KEYS.length, 10);
    for (const key of INK_PIPELINE_KEYS) {
      assert.equal(DEFAULT_INK_PIPELINE_CONFIG[key], true, `expected ${key} default true`);
    }
  });

  it('normalizes partial and invalid overrides safely', () => {
    const normalized = normalizeInkPipelineConfig({
      enableDedup: false,
      decoupleZoom: false,
      enablePostSmoothing: 0,
      enablePrediction: undefined,
      unknownKey: true
    });

    assert.equal(normalized.enableDedup, false);
    assert.equal(normalized.decoupleZoom, false);
    // Strict !== false coercion keeps non-false values enabled
    assert.equal(normalized.enablePostSmoothing, true);
    assert.equal(normalized.enablePrediction, true);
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
          enableSplineCurves: false
        })
      };
      const cfg = getInkPipelineConfig({ enablePostSmoothing: false });
      assert.equal(cfg.enableLiveSpatialFilter, false);
      assert.equal(cfg.enableSplineCurves, false);
      assert.equal(cfg.enablePostSmoothing, false);
      assert.equal(cfg.enableDedup, true);
    } finally {
      state.settings = prevSettings;
    }
  });
});
