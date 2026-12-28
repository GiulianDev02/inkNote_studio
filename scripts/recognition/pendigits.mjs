import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function loadDigits(folder, split) {
  const sha = { tra: 'a66225d68d7d68591e62944df1ad33b3f5aa608e2df2505844b41f5568a80da4',
    tes: 'ddb1c19e277a56c7ffe682cc024d6ab73696f9adcc1643ef9ed5aa753007e081' };
  const raw = readFileSync(join(folder, 'pendigits-orig.' + split), 'ascii').replaceAll('\r', '');
  if (createHash('sha256').update(raw).digest('hex') !== sha[split]) throw Error('Unexpected PenDigits file');
  return raw.split('.SEGMENT').slice(1).map(block => {
    const [, label, writer] = block.match(/\.COMMENT\s+(\d)\s+(\d+)/);
    const paths = block.split('.PEN_DOWN').slice(1).map(part =>
      part.split('.PEN_UP')[0].trim().split('\n').filter(Boolean).map(line => {
        const [x, y] = line.trim().split(/\s+/).map(Number);
        return { x, y: 500 - y };
      }));
    return { label, writer: Number(writer), paths };
  });
}
