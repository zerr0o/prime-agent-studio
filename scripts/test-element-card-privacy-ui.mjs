// Real DOM/AX/layout in an isolated Chromium world. Only native pixel transport is a stub.
import assert from 'node:assert/strict';
import {describePicked,nodeAtPoint} from '../lib/browser-pick.mjs';
import {launchStudioBrowser} from './fixtures/browser.mjs';
const browser = await launchStudioBrowser();
try {
  const context = await browser.newContext({viewport:{width:640,height:480},deviceScaleFactor:1.25});
  const page = await context.newPage(), cdp = await context.newCDPSession(page);
  async function pick(html, onCapture) {
    await page.setContent('<!doctype html><title>Fixture</title><style>*{box-sizing:border-box}body{margin:24px}#pick{width:160px;height:40px}</style>' + html);
    const {root} = await cdp.send('DOM.getDocument');
    const {nodeId} = await cdp.send('DOM.querySelector', {nodeId:root.nodeId,selector:'#pick'});
    const {node:{backendNodeId}} = await cdp.send('DOM.describeNode', {nodeId});
    const {frameTree:{frame:{id:frame}}} = await cdp.send('Page.getFrameTree');
    const {nodes} = await cdp.send('Accessibility.getPartialAXTree', {backendNodeId,fetchRelatives:false});
    const hit = {ref:'e1',role:nodes[0].role.value,name:nodes[0].name?.value || ''};
    let captures = 0;
    const tab = {
      frame, url:'https://fixture.invalid/item?CARD_PRIVATE_QUERY#CARD_PRIVATE_FRAGMENT',
      byRef:new Map([[hit.ref,backendNodeId]]), operationSignal:AbortSignal.timeout(10000),
      send:(method,params)=>cdp.send(method,params),
      async call(op,{crop}) {
        assert.equal(op,'capture'); assert.ok(crop); ++captures; await onCapture?.();
        return {cropped:true,data:'fixture-pixels'};
      },
    };
    if (html.includes('id="spacer"')) {
      await page.locator('#pick').scrollIntoViewIfNeeded();
      // Chromium dispatches queued scroll events before animation-frame callbacks.
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const {x,y,width,height} = await page.locator('#pick').boundingBox();
      assert.ok(await page.evaluate(()=>scrollY>1000));
      assert.equal(await nodeAtPoint(tab,x+width/2,y+height/2),backendNodeId,'CSS viewport hit after scrolling');
    }
    const result = await describePicked(tab,hit,()=>true,()=>true);
    assert.ok(!JSON.stringify(result).includes('CARD_PRIVATE_'), 'private canary reached the returned card');
    assert.equal(result.url,'https://fixture.invalid/item');
    return {text:result.card?.text||'', hasImage:!!result.card?.image, protected:result.card?.protected, captures};
  }
  const button = '<button id="pick">Inspect sample</button>';
  let r = await pick(button);
  assert.ok(r.hasImage && r.captures === 1, 'positive control must reach capture and return the image');
  assert.ok(r.text.includes('Inspect sample'), 'positive control must retain visible text');

  r = await pick('<div id="spacer" style="height:2400px"></div><a id="pick" href="#">Public link</a>');
  assert.ok(r.hasImage && r.text.includes('Public link'), 'scrolled link: crop and text survive');

  // Value-bearing controls must not reach either text serialization or pixel capture.
  for (const [label, html] of [
    ['password', '<input id="pick" type="password" aria-label="Passphrase" value="CARD_PRIVATE_PASSWORD">'],
    ['field descendant', '<div id="pick" role="button" tabindex="0">Order<select><option>CARD_PRIVATE_OPTION</option></select></div>'],
    ['overlapping sibling', button + '<input aria-label="Member code" value="CARD_PRIVATE_FIELD" style="position:absolute;left:160px;top:26px;width:42px">'],
  ]) {
    r = await pick(html);
    assert.equal(r.protected, true, label + ': expect a protected card');
    assert.equal(r.captures, 0, label + ': must not request pixels');
    assert.equal(r.hasImage, false, label + ': must not attach an image');
  }

  // AX may give this button an accessible name from hidden referenced text; it is not safe card text.
  r = await pick('<span id="label" hidden>CARD_PRIVATE_LABEL</span><button id="pick" aria-labelledby="label">Public label</button>');
  r = await pick('<button id="pick">Visible<span style="opacity:0">CARD_PRIVATE_ALPHA</span><span hidden>CARD_PRIVATE_HIDDEN</span></button>');
  r = await pick('<button id="pick">Visible<span style="position:relative;display:inline-block;overflow:hidden;width:8px;height:12px"><span style="position:absolute;left:24px;white-space:nowrap">CARD_PRIVATE_CLIPPED</span></span></button>');

  r = await pick('<button id="pick">/p?x=CARD_PRIVATE_URL</button>');
  assert.equal(r.captures, 0, 'query text in the crop must prevent pixel capture');
  assert.equal(r.hasImage, false);

  // Change the real document after the first safety check, while the capture promise is outstanding.
  r = await pick(button, () => page.locator('#pick').evaluate(node => {
    const field = document.createElement('input'); field.value = 'CARD_PRIVATE_CHANGED'; node.append(field);
  }));
  assert.equal(r.captures, 1, 'mutation happened during the capture');
  assert.equal(r.hasImage, false, 'discard capture if protected content entered its bounds');
  console.log('Element card privacy: clean control, protected elements, hidden names/text, clipping and capture mutation passed.');
} finally { await browser.close(); }
