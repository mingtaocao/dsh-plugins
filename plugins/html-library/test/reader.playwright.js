// Run on an authenticated library panel with a document open and a controls.html fixture
// titled Controls whose button changes its output from Idle to Clicked.
async page => {
  await page.locator('.dshl-reader-actions [popovertarget]').click();
  const more = page.locator('.dshl-reader-more:popover-open');
  await more.locator('.dshl-details summary').click();
  if (!await more.locator('.dshl-details-body').isVisible()) throw new Error('Document details did not open');
  await page.keyboard.press('Escape');
  await more.waitFor({ state: 'hidden' });
  const finder = page.locator('.dshl-find');
  const drag = page.locator('.dshl-split');
  const box = await drag.boundingBox();
  const nav = page.locator('.dshl-workspace > .dshl-nav');
  const before = await nav.boundingBox();
  await drag.hover({ position: { x: box.width / 2, y: 10 } });
  await page.mouse.down();
  await page.mouse.move(box.x + 85, box.y + 10, {steps: 10});
  await page.mouse.up();
  if ((await nav.boundingBox()).width <= before.width + 40) throw new Error('Drag did not resize the tree');
  await drag.press('Home');
  await page.waitForFunction(() => localStorage.getItem('dsh-html-library:nav-width') === '18');
  await page.locator('.dshl-navrow[title$="controls.html"]').click();
  await page.locator('.dshl-drawer').waitFor({ state: 'hidden' });
  const sandbox = mode => page.frameLocator('.dshl-reader:visible iframe[title="Controls"][sandbox="'+mode+'"]');
  await sandbox('allow-scripts').getByRole('button').click();
  const output = sandbox('allow-scripts').locator('output');
  if (await output.innerText() !== 'Clicked') throw new Error('Document control did not respond');

  await finder.click();
  if (!await nav.isVisible()) throw new Error('The pinned tree disappeared when searching');
  const search = page.locator('.dshl-search-input');
  await search.fill('Controls');
  await search.press('Escape');
  await page.locator('.dshl-drawer').waitFor({ state: 'hidden' });
  if (await output.innerText() !== 'Clicked') throw new Error('Opening the finder reset the document');
  await finder.click();
  if (await search.inputValue() !== 'Controls') throw new Error('The finder lost the search query');
  await search.fill('');
  await search.press('Escape');
};
