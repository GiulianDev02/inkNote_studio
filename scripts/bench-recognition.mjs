import { calibration, corpus, crossbarPairs } from './recognition/corpus.js';
import { baseline, measure } from './recognition/measure.js';

const cases = corpus();
const profile = calibration();
const report = { corpus: 'cad-synthetic-v1', node: process.version, platform: process.platform, arch: process.arch,
  rounds: 3, general: measure(cases, null), calibrated: measure(cases, profile),
  crossbar: crossbarPairs(cases).map(({ item, raised }) => ({
    label: item.label, orientation: item.orientation, zoom: item.zoom,
    original: baseline(item, profile), raised: baseline(raised, profile)
  })) };
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('CAD sintetico · una lettura per caso · tempi in ms per sequenza');
  for (const mode of ['general', 'calibrated']) {
    console.log(mode);
    console.table({ all: report[mode].all, ...report[mode].groups });
  }
  for (const key of ['original', 'raised']) {
    console.log('Barra del 7', key, '· letture esatte',
      report.crossbar.filter(r => r[key]?.text === r.label).length, '/', report.crossbar.length);
  }
}
