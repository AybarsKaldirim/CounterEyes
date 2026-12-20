/* Yüz tespiti ayrı iş parçacığında: detectForVideo ana thread'i bloke etmesin.
   Klasik worker (MediaPipe wasm yükleyicisi importScripts kullanıyor; modül worker'da çalışmaz). */
'use strict';

// Bakış hesabı ve yüz kutusu için gereken noktalar (index.html IRIS ile aynı).
const NEED = [0, 1, 33, 133, 159, 145, 263, 362, 386, 374,
  468, 469, 470, 471, 472, 473, 474, 475, 476, 477];

let landmarker = null;
let lastTs = 0;

async function init() {
  const vision = await import('/vendor/mediapipe/vision_bundle.mjs');
  const fileset = await vision.FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: '/vendor/mediapipe/face_landmarker.task', delegate },
    runningMode: 'VIDEO',
    numFaces: 2,
    outputFaceBlendshapes: false,
    minFaceDetectionConfidence: 0.4,
    minTrackingConfidence: 0.4,
  });
  let delegate = 'GPU';
  try {
    landmarker = await vision.FaceLandmarker.createFromOptions(fileset, opts('GPU'));
  } catch (gpuErr) {
    delegate = 'CPU';
    landmarker = await vision.FaceLandmarker.createFromOptions(fileset, opts('CPU'));
  }
  return delegate;
}

function pack(lm) {
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of lm) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  const pts = new Float32Array(NEED.length * 2);
  NEED.forEach((i, k) => {
    const p = lm[i] || lm[0];
    pts[k * 2] = p.x;
    pts[k * 2 + 1] = p.y;
  });
  return { minX, maxX, minY, maxY, pts };
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      const delegate = await init();
      self.postMessage({ type: 'ready', delegate, need: NEED });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err && err.message || err).slice(0, 120) });
    }
    return;
  }
  if (m.type !== 'frame') return;
  const size = m.bitmap.width + 'x' + m.bitmap.height;
  let luma = null;
  if (m.probe) {
    // Tanı: kare gerçekten görüntü mü, siyah mı? (16x12 ortalama parlaklık)
    try {
      const c = new OffscreenCanvas(16, 12).getContext('2d', { willReadFrequently: true });
      c.drawImage(m.bitmap, 0, 0, 16, 12);
      const d = c.getImageData(0, 0, 16, 12).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      luma = Math.round(sum / (d.length / 4));
    } catch (_) {}
  }
  const t0 = performance.now();
  let faces = null, err = null;
  try {
    const ts = Math.max(lastTs + 1, Math.round(m.ts));
    lastTs = ts;
    const res = landmarker.detectForVideo(m.bitmap, ts);
    faces = (res && res.faceLandmarks || []).map(pack);
  } catch (ex) {
    err = String(ex && ex.message || ex).slice(0, 120);
  } finally {
    try { m.bitmap.close(); } catch (_) {}
  }
  self.postMessage({ type: 'result', id: m.id, ms: performance.now() - t0, faces, err, luma, size });
};
