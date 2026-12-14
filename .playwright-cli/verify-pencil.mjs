async (page) => {
  await page.getByRole('button', { name: 'Nuovo Quaderno' }).click();
  await page.waitForTimeout(300);
  const modal = page.locator('#newNotebookModal');
  await modal.waitFor({ state: 'visible', timeout: 5000 });
  await modal.getByRole('button', { name: /Crea|Conferma|Salva/i }).first().click();
  await page.waitForSelector('.page-wrapper', { state: 'visible', timeout: 8000 });
  await page.getByRole('button', { name: 'Matita' }).click();
  await page.waitForTimeout(300);

  const metrics = await page.evaluate(async () => {
    const wrapper = document.querySelector('.page-wrapper');
    const rect = wrapper.getBoundingClientRect();
    const compCanvas = document.getElementById('viewportCompositorCanvas');
    const ctx = compCanvas.getContext('2d');

    const strokeTimings = [];
    for (let s = 0; s < 14; s++) {
      const startX = rect.left + 120 + (s % 5) * 85;
      const startY = rect.top + 140 + Math.floor(s / 5) * 95;
      const pts = [];
      for (let i = 0; i <= 18; i++) {
        pts.push({
          x: startX + i * 11,
          y: startY + Math.sin(i * 0.45 + s) * 24,
          pressure: 0.25 + (i / 18) * 0.65
        });
      }

      const tDown0 = performance.now();
      wrapper.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: 100 + s, pointerType: 'pen',
        isPrimary: true, button: 0, buttons: 1, clientX: pts[0].x, clientY: pts[0].y, pressure: pts[0].pressure
      }));
      const downMs = performance.now() - tDown0;

      for (let i = 1; i < pts.length; i++) {
        wrapper.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId: 100 + s, pointerType: 'pen',
          isPrimary: true, button: 0, buttons: 1, clientX: pts[i].x, clientY: pts[i].y, pressure: pts[i].pressure
        }));
        if (i % 6 === 0) await new Promise((r) => requestAnimationFrame(r));
      }

      const last = pts[pts.length - 1];
      const tUp0 = performance.now();
      wrapper.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: 100 + s, pointerType: 'pen',
        isPrimary: true, button: 0, buttons: 0, clientX: last.x, clientY: last.y, pressure: 0
      }));
      const upMs = performance.now() - tUp0;
      strokeTimings.push({ s, downMs: Number(downMs.toFixed(2)), upMs: Number(upMs.toFixed(2)) });
      await new Promise((r) => setTimeout(r, 15));
    }

    await new Promise((r) => setTimeout(r, 450));
    const scaleX = compCanvas.width / window.innerWidth;
    const scaleY = compCanvas.height / window.innerHeight;
    const cx = Math.max(0, Math.floor((rect.left + 120) * scaleX));
    const cy = Math.max(0, Math.floor((rect.top + 120) * scaleY));
    const imgData = ctx.getImageData(cx, cy, 420, 320).data;
    let darkPixels = 0;
    for (let i = 0; i < imgData.length; i += 4) {
      if (imgData[i] < 220 || imgData[i + 1] < 220 || imgData[i + 2] < 220) darkPixels++;
    }
    const maxUpMs = Math.max(...strokeTimings.map((t) => t.upMs));
    const avgUpMs = Number((strokeTimings.reduce((a, b) => a + b.upMs, 0) / strokeTimings.length).toFixed(2));
    return {
      strokeCount: strokeTimings.length,
      maxUpMs,
      avgUpMs,
      darkPixels,
      strokeTimings
    };
  });
  console.log('PENCIL_METRICS_1X:', JSON.stringify(metrics));
  await page.screenshot({ path: '.playwright-cli/pencil-1x.png' });

  const zoomInBtn = page.getByRole('button', { name: 'Aumenta zoom' });
  await zoomInBtn.click();
  await zoomInBtn.click();
  await page.waitForTimeout(450);

  const metricsZoom = await page.evaluate(async () => {
    const wrapper = document.querySelector('.page-wrapper');
    const rect = wrapper.getBoundingClientRect();
    const timings = [];
    for (let s = 0; s < 6; s++) {
      const startX = Math.max(40, rect.left + 160 + (s % 3) * 110);
      const startY = Math.max(120, rect.top + 180 + Math.floor(s / 3) * 80);
      wrapper.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: 200 + s, pointerType: 'pen',
        isPrimary: true, button: 0, buttons: 1, clientX: startX, clientY: startY, pressure: 0.5
      }));
      for (let i = 1; i <= 14; i++) {
        wrapper.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId: 200 + s, pointerType: 'pen',
          isPrimary: true, button: 0, buttons: 1, clientX: startX + i * 12, clientY: startY + Math.cos(i * 0.4) * 20, pressure: 0.7
        }));
        if (i % 5 === 0) await new Promise((r) => requestAnimationFrame(r));
      }
      const tUp0 = performance.now();
      wrapper.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, pointerId: 200 + s, pointerType: 'pen',
        isPrimary: true, button: 0, buttons: 0, clientX: startX + 168, clientY: startY, pressure: 0
      }));
      timings.push(Number((performance.now() - tUp0).toFixed(2)));
      await new Promise((r) => setTimeout(r, 15));
    }
    await new Promise((r) => setTimeout(r, 500));
    return {
      zoomText: document.querySelector('[aria-label*="Ripristina zoom"]')?.textContent?.trim(),
      maxUpMs: Math.max(...timings),
      timings
    };
  });
  console.log('PENCIL_METRICS_ZOOM:', JSON.stringify(metricsZoom));
  await page.screenshot({ path: '.playwright-cli/pencil-zoom.png' });
}
