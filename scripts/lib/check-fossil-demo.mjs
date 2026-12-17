// Expectations for the Harbor checkout in the saved design. No HTML or palettes are stored here.
import assert from "node:assert/strict";

export async function checkFossilColors(view, tokens) {
  const colors = await view.evaluate(() => {
    const body = getComputedStyle(document.body);
    const nav = getComputedStyle(document.querySelector("nav"));
    return [body.backgroundColor, body.color, nav.backgroundColor];
  });
  const rgb = hex => "rgb(" + hex.slice(1).match(/../g).map(n => parseInt(n, 16)).join(", ") + ")";
  assert.deepEqual(colors, ["--bg-window", "--text-primary", "--bg-surface"].map(k => rgb(tokens[k])));
}

export async function selectDiff(page) {
  assert.equal(await page.locator(".file").count(), 8);
  assert.equal(await page.locator(".rev").count(), 6);
  await page.click('[data-act="split"]');
  await page.click('[data-act="next"]');
  await verifyDiff(page);
}

export async function verifyDiff(page) {
  assert.equal(await page.textContent("article output"), "2 / 2");
  assert.equal(await page.textContent(".file[aria-pressed=true] .filename"), "FerrySchedule.cpp");
  assert.equal(await page.getAttribute('[data-act="split"]', "aria-pressed"), "true");
}

export async function exerciseView(page, capture) {
  const click = action => page.click(`[data-act="${action}"]`);
  await click("expand");
  await capture("split");
  await click("prev");
  assert.equal(await page.textContent("article output"), "1 / 2");
  await click("unified");
  await click("expand");
  for (let i = 0; i < 8; i++) {
    await page.click(`[data-file="${i}"]`);
    assert.equal(await page.locator("article .patch").count(), 1);
    assert.equal(await page.getAttribute(`[data-file="${i}"]`, "aria-pressed"), "true");
  }
  await click("close");
  await page.click('nav [data-rev="0"]');
  assert.equal(await page.textContent("h2"), "Look up the next departure");
  await click("search");
  await page.locator("nav input").pressSequentially("terminals");
  assert.equal(await page.locator(".file").count(), 1);
  await click("clear");
  await page.click('[data-fold="extra"]');
  assert.equal(await page.locator(".file").count(), 6);
}
