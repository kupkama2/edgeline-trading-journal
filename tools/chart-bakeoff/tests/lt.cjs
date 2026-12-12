const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1200, height: 700 }, deviceScaleFactor: 2 });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
  await p.goto('http://localhost:5199/lt.html'); await p.waitForTimeout(1500);
  await p.evaluate(() => localStorage.clear()); await p.reload(); await p.waitForTimeout(1500);
  const box = await p.locator('#chart').boundingBox();
  const X = (f) => box.x + box.width * f, Y = (f) => box.y + box.height * f;
  // Fib: click-click interactively
  await p.click('button[data-tool=FibRetracement]');
  await p.mouse.move(X(0.3), Y(0.2)); await p.mouse.down(); await p.mouse.up();
  await p.mouse.move(X(0.6), Y(0.7), { steps: 10 }); await p.mouse.down(); await p.mouse.up();
  await p.waitForTimeout(300);
  // Long/short
  await p.click('button[data-tool=LongShortPosition]');
  await p.mouse.move(X(0.7), Y(0.5)); await p.mouse.down(); await p.mouse.up();
  await p.mouse.move(X(0.8), Y(0.62), { steps: 10 }); await p.mouse.down(); await p.mouse.up();
  await p.waitForTimeout(300);
  // Order line, then drag it
  await p.click('button[data-tool="Order line"]'); await p.waitForTimeout(300);
  const y0 = await p.evaluate(() => { const t = JSON.parse(tools.getLineToolByID('order-entry'))[0] ?? JSON.parse(tools.getLineToolByID('order-entry')); return series.priceToCoordinate(t.points[0].price); });
  console.log('order y', y0);
  await p.mouse.move(X(0.5), box.y + y0); await p.waitForTimeout(100);
  await p.mouse.down(); await p.mouse.move(X(0.5), box.y + y0 + 60, { steps: 12 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.screenshot({ path: '/home/claude/shots/lt-1.png' });
  const n1 = await p.evaluate(() => JSON.parse(tools.exportLineTools()).length);
  // switch symbol and back, then reload
  await p.selectOption('#sym', 'xyz:XYZ100'); await p.waitForTimeout(800);
  const n2 = await p.evaluate(() => JSON.parse(tools.exportLineTools()).length);
  await p.selectOption('#sym', 'BTC'); await p.waitForTimeout(800);
  const n3 = await p.evaluate(() => JSON.parse(tools.exportLineTools()).length);
  await p.reload(); await p.waitForTimeout(1500);
  const n4 = await p.evaluate(() => JSON.parse(tools.exportLineTools()).length);
  const fib = await p.evaluate(() => JSON.parse(tools.exportLineTools()).find(t => t.toolType==='FibRetracement')?.options.levels.map(l=>l.coeff));
  await p.screenshot({ path: '/home/claude/shots/lt-2.png' });
  console.log(JSON.stringify({ n1, n2, n3, n4, fib, log: await p.evaluate(() => window.__log), errs }, null, 1));
  await b.close();
})();
