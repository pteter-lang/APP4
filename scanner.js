/* ===== 拍照扫描、图像增强与自动识别模块 ===== */

let activeStream = null;

export async function startCamera(videoEl) {
  stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前环境不支持直接预览摄像头，请点击「拍摄/选照片」直接调用手机相机！');
  }
  const constraints = {
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 960 }
    },
    audio: false
  };
  try {
    activeStream = await navigator.mediaDevices.getUserMedia(constraints);
    videoEl.srcObject = activeStream;
    await videoEl.play();
    return activeStream;
  } catch (err) {
    const msg = String(err?.message || err?.name || '');
    if (msg.toLowerCase().includes('permission') || err?.name === 'NotAllowedError') {
      throw new Error('没有相机权限！请在手机设置 → 应用 → 王智立错题APP → 权限中开启「相机」，或直接点击「拍摄/选照片」。');
    }
    throw new Error('打开摄像头失败，请点击「拍摄/选照片」直接拍照！');
  }
}

/* 原生 Capacitor 拍照（Android APK 内优先使用，避免 WebView permission denied） */
export function hasNativeCamera() {
  return Boolean(window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.Camera);
}

export async function takeNativePhoto() {
  const Camera = window.Capacitor.Plugins.Camera;
  try {
    const perms = await Camera.requestPermissions({ permissions: ['camera', 'photos'] });
    if (perms?.camera === 'denied') {
      throw new Error('相机权限被拒绝，请在手机设置中开启「相机」权限后再试～');
    }
  } catch {
    // 某些机型直接调用 getPhoto 会弹窗申请权限
  }
  const photo = await Camera.getPhoto({
    quality: 88,
    allowEditing: false,
    resultType: 'dataUrl',
    source: 'PROMPT',
    promptLabelHeader: '添加错题照片',
    promptLabelPhoto: '从相册选择',
    promptLabelPicture: '直接拍照',
    promptLabelCancel: '取消'
  });
  return photo?.dataUrl || null;
}

export function stopCamera() {
  if (activeStream) {
    activeStream.getTracks().forEach((t) => t.stop());
    activeStream = null;
  }
}

/* 从视频帧截取为图片 DataURL */
export function captureFromVideo(videoEl) {
  const canvas = document.createElement('canvas');
  canvas.width = videoEl.videoWidth || 960;
  canvas.height = videoEl.videoHeight || 720;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.9);
}

/* 读取本地上传的照片 */
export function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/* 试卷/错题扫描增强滤镜（提亮白底、增强黑字对比度） */
export function enhanceScanImage(dataUrl, mode = 'enhance') {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxW = 1100;
      const scale = img.width > maxW ? maxW / img.width : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      if (mode !== 'original') {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (mode === 'bw') {
            const gray = 0.299 * r + 0.587 * g + 0.114 * b;
            const v = gray > 158 ? 255 : gray < 95 ? 25 : Math.round((gray - 95) * 3.6);
            d[i] = d[i + 1] = d[i + 2] = Math.max(0, Math.min(255, v));
          } else {
            // enhance: 柔和白底锐化对比度，保留红笔批改痕迹
            d[i] = Math.min(255, Math.max(0, (r - 128) * 1.28 + 146));
            d[i + 1] = Math.min(255, Math.max(0, (g - 128) * 1.28 + 146));
            d[i + 2] = Math.min(255, Math.max(0, (b - 128) * 1.28 + 146));
          }
        }
        ctx.putImageData(imgData, 0, 0);
      }

      resolve(canvas.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/* 旋转图片 90 度 */
export function rotateImage90(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.height;
      canvas.height = img.width;
      const ctx = canvas.getContext('2d');
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      resolve(canvas.toDataURL('image/jpeg', 0.9));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/* 自动识别科目（仅保留数学和语文） */
export function detectSubject(text = '') {
  const t = text.toLowerCase();
  if (/[0-9]+\s*[\+\-\×\÷\=\/]|分数|方程|三角|面积|周长|应用题|几何|计算|竖式|小数/.test(t)) return '数学';
  if (/古诗|词语|作文|拼音|阅读理解|成语|句子|造句|默写|课文|生字|背诵/.test(t)) return '语文';
  return '数学';
}

/* 智能 OCR：若在线且可用则调用 Tesseract.js，否则快速降级提示手动补充 */
export async function runOCR(dataUrl, onProgress) {
  if (window.Tesseract && typeof window.Tesseract.recognize === 'function') {
    try {
      const res = await window.Tesseract.recognize(dataUrl, 'chi_sim+eng', {
        logger: (m) => {
          if (onProgress && m.status === 'recognizing text') {
            onProgress(`正在扫描识别文字… ${Math.round((m.progress || 0) * 100)}%`);
          }
        }
      });
      const text = (res?.data?.text || '').trim().replace(/\n{3,}/g, '\n\n');
      if (text) return { text, mode: 'tesseract' };
    } catch (err) {
      console.warn('OCR fallback:', err);
    }
  }
  return {
    text: '',
    mode: 'offline'
  };
}
