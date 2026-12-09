/**
 * @module notebook/ink-engine/live-pipeline
 *
 * Facade di compatibilità per la pipeline live Stage 3 (`live-filter.js`).
 */

import { createLiveFilter } from './live-filter.js';

export function createLiveInkPipeline(opts = {}) {
  const filter = createLiveFilter(opts);
  return {
    ...filter,
    ingestFilteredSample: filter.ingestSample
  };
}

export { createLiveFilter };
