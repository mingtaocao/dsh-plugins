// Run with the task panel open in a disposable workspace populated with at least
// 12 pending top-level tasks (all may belong to a single project).
async page => {
  await page.setViewportSize({ width: 640, height: 410 });
  const panel = page.locator("[data-task-manager]");
  const content = panel.locator(".mtt-content");
  for (const [index, view] of ["list", "board", "matrix"].entries()) {
    await panel.locator(".mtt-views > button").nth(index).click();
    const group = content.locator(view === "list" ? ".mtt-card" : ".mtt-group").first();
    await group.waitFor();
    // Place the pointer on a card/column where nested overscroll used to trap the wheel.
    await group.scrollIntoViewIfNeeded();
    const box = await group.boundingBox();
    const area = await content.boundingBox();
    const before = await content.evaluate(el => el.scrollTop);
    await page.mouse.move(box.x + 20, Math.max(box.y, area.y) + 15);
    await page.mouse.wheel(0, 400);
    await page.waitForFunction(top => document.querySelector(".mtt-content").scrollTop > top, before);
    if (view === "board" && await content.evaluate(el => el.scrollWidth > el.clientWidth + 1))
      throw new Error("Narrow board requires horizontal scrolling");
  }
};
