// Offline experiment only. Fixed CNTK graph from microsoft/onnxruntime testdata.
// No ONNX parser or runtime in InkNote. Reject any other graph before reading.
import { createHash } from 'node:crypto';

export function loadMnist(bytes) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== '2f06e72de813a8635c9bc0397ac447a601bdbfa7df4bebc278723b958831c9bf') {
    throw Error('Expected the pinned 26,454 byte MNIST graph (see scripts/recognition/README.md)');
  }
  // Offsets of packed little-endian float_data fields in this exact protobuf.
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let allocated = 0;
  function floats(n, offset) {
    const a = new Float32Array(n);
    allocated += a.byteLength;
    if (offset !== undefined) for (let i = 0; i < n; i++) a[i] = data.getFloat32(offset + 4 * i, true);
    return a;
  }
  const image = floats(28 * 28);
  const hidden = floats(8 * 14 * 14), features = floats(256);
  const w1 = floats(200, 24463), b1 = floats(8, 25287);
  const w2 = floats(3200, 11634), b2 = floats(16, 25343);
  const dense = floats(2560, 1364), bias = floats(10, 25517), scores = floats(10);
  const padded = floats(8 * 18 * 18);
  // NCHW, Conv 5x5 SAME_UPPER, Add, ReLU and non-overlapping MaxPool.
  function layer(input, n, channels, weights, biases, pool, output) {
    const stride = n + 4, area = stride * stride;
    const outSize = Math.floor(n / pool);
    padded.fill(0);
    for (let c = 0; c < channels; c++) {
      for (let i = 0; i < n * n; i++) {
        padded[c * area + (2 + Math.floor(i / n)) * stride + 2 + i % n] = input[c * n * n + i];
      }
    }
    output.fill(0);
    for (let f = 0; f < biases.length; f++) {
      for (let y = 0; y < outSize * pool; y++) {
        for (let x = 0; x < outSize * pool; x++) {
          let sum = biases[f], k = f * channels * 25;
          for (let c = 0; c < channels; c++) {
            for (let row = 0; row < 5; row++) {
              const j = c * area + (y + row) * stride + x;
              sum += padded[j] * weights[k] + padded[j + 1] * weights[k + 1] +
                padded[j + 2] * weights[k + 2] + padded[j + 3] * weights[k + 3] + padded[j + 4] * weights[k + 4];
              k += 5;
            }
          }
          const dest = (f * outSize + Math.floor(y / pool)) * outSize + Math.floor(x / pool);
          if (sum > output[dest]) output[dest] = sum;
        }
      }
    }
  }
  function forward() {
    layer(image, 28, 1, w1, b1, 2, hidden);
    layer(hidden, 14, 8, w2, b2, 3, features);
    let best = 0;
    for (let d = 0; d < 10; d++) {
      let sum = bias[d];
      for (let i = 0; i < 256; i++) sum += features[i] * dense[i * 10 + d];
      scores[d] = sum;
      if (scores[d] > scores[best]) best = d;
    }
    return String(best);
  }
  function predict(strokes) {
    raster(strokes, image);
    return forward();
  }
  return { predict, forward, scores, image, allocated };
}

// Aspect-preserving, anti-aliased 20 px ink in a centered 28 px field.
// Separate pen strokes never get joined by a synthetic line.
function raster(strokes, image) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const { points } of strokes) for (const p of points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  const scale = 20 / Math.max(1e-6, right - left, bottom - top);
  image.fill(0);
  for (const { points } of strokes) {
    let a, b;
    for (const p of points) {
      const x = 13.5 + (p.x - (left + right) / 2) * scale;
      const y = 13.5 + (p.y - (top + bottom) / 2) * scale;
      const n = a === undefined ? 1 : Math.max(1, Math.ceil(2 * Math.hypot(x - a, y - b)));
      a ??= x;
      b ??= y;
      for (let t = 1; t <= n; t++) {
        const u = a + (x - a) * t / n, v = b + (y - b) * t / n;
        for (let j = Math.floor(v) - 1; j <= v + 2; j++) {
          for (let i = Math.floor(u) - 1; i <= u + 2; i++) {
            const dist = Math.sqrt((i - u) ** 2 + (j - v) ** 2);
            image[j * 28 + i] = Math.max(image[j * 28 + i], Math.min(1, 1.8 - dist));
          }
        }
      }
      a = x;
      b = y;
    }
  }
}
