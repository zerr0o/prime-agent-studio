// No page scripts/JS bindings are exposed to the agent. CDP returns accessibility names and layout.
const interactive = new Set('link button textbox searchbox combobox listbox option checkbox radio switch slider spinbutton tab menuitem menuitemcheckbox menuitemradio treeitem colorwell disclosuretriangle'.split(' '));
const structural = new Set('banner navigation main complementary contentinfo region search form heading alert status dialog table row list'.split(' '));
const clean = (s, n = 180) => String(s ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, n);
export const viewport = Object.freeze({ w: 654, h: 686 });
export const stale = () => new Error('Element reference is stale or no longer available; take a new snapshot.');

const canFocus = n => interactive.has(n.role?.value?.toLowerCase()) || n.role?.value !== 'RootWebArea' && n.properties?.some(p => p.name === 'focusable' && p.value?.value);
function quadBox(quad) {
  const xs = quad.filter((_, n) => !(n % 2)), ys = quad.filter((_, n) => n % 2);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {x, y, w:Math.max(...xs) - x, h:Math.max(...ys) - y};
}

export async function inspectPage(t) {
  const generation = t.generation;
  const check = () => { if (generation !== t.generation || t.dead) throw stale(); };
  let nodes, layout, bounded = t.boundedGeneration === generation;
  const sample = async (method,params) => {
    try { return await t.send(method,params); } catch (e) { if (e.nativeCode !== 'limit') throw e; return null; }
  };
  if (!bounded) {
    let ax;
    [ax,layout] = await Promise.all([sample('Accessibility.getFullAXTree'),sample('DOMSnapshot.captureSnapshot',{computedStyles:[]})]);
    check(); nodes = ax?.nodes; bounded = !layout || !nodes;
    if (bounded) t.boundedGeneration = generation;
  }
  const boxes = new Map(), secrets = new Set();
  if (bounded) {
    // Large pages can exceed the private line limit before the normal output truncation.
    // Reuse a successful AX read. Otherwise shrink the read, without any injected script.
    for (const depth of [12,6,3,1]) {
      if (nodes) break;
      nodes = (await sample('Accessibility.getFullAXTree',{depth}))?.nodes; check();
    }
    if (!nodes) throw Object.assign(new Error('Accessibility tree exceeds the native browser limit.'),{nativeCode:'limit'});
    const candidates = nodes.filter(n => n.backendDOMNodeId && !n.ignored && canFocus(n)).slice(0,30);
    for (const n of candidates) {
      try {
        const {model} = await t.send('DOM.getBoxModel',{backendNodeId:n.backendDOMNodeId});
        boxes.set(n.backendDOMNodeId,quadBox(model.border));
      } catch (e) { if (e.nativeCode !== 'host' && e.nativeCode !== 'stale') throw e; }
      check();
    }
    t.parents = null; // No full DOM sample; do not reuse a prior parent map.
  } else {
    const {documents,strings} = layout, doc = documents[0];
    for (let i = 0; i < doc.layout.nodeIndex.length; i++) {
      const idx = doc.layout.nodeIndex[i], id = doc.nodes.backendNodeId[idx];
      const [x, y, w, h] = doc.layout.bounds[i];
      boxes.set(id, { x: x - (doc.scrollOffsetX || 0), y: y - (doc.scrollOffsetY || 0), w, h });
      const attrs = doc.nodes.attributes[idx] || [];
      for (let j = 0; j < attrs.length; j += 2)
        if (strings[attrs[j]] === 'type' && strings[attrs[j + 1]].toLowerCase() === 'password') secrets.add(id);
    }
    t.parents = new Map(doc.nodes.backendNodeId.map((id, i) => [id, doc.nodes.backendNodeId[doc.nodes.parentIndex[i]]]));
  }
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const refs = [], lines = [], stack = nodes.length ? [[nodes[0], 0, '']] : [];
  let length = 0;
  while (stack.length && lines.length < 280 && refs.length < 220 && length < 20000) {
    const [n, level, ancestorName] = stack.pop(), role = n.role?.value, id = n.backendDOMNodeId;
    const name = clean(n.name?.value), box = boxes.get(id);
    const actionable = box?.w > 0 && box?.h > 0 && canFocus(n);
    const freeText = role === 'StaticText' || role === 'image';
    const shown = !n.ignored && (actionable || structural.has(role) || (freeText && name.trim() && !ancestorName.includes(name.trim())));
    const value = bounded || secrets.has(id) ? '' : clean(n.value?.value);
    let childName = ancestorName;
    if (shown) {
      let line = `${'  '.repeat(Math.min(level, 5))}- ${role === 'StaticText' ? JSON.stringify(name) : `${role}${name ? ` ${JSON.stringify(name)}` : ''}`}`;
      if (name || value) childName = `${name} ${value}`;
      if (actionable) {
        let ref = t.ids.get(id);
        if (!ref) { ref = t.nextRef(); t.ids.set(id, ref); t.byRef.set(ref, id); }
        refs.push({ ref, role, name, ...(value ? { value } : {}), box });
        line += ` [${ref}]${value ? ` = ${JSON.stringify(value)}` : ''}`;
      }
      if (role === 'heading') line += ` (level ${n.properties?.find(p => p.name === 'level')?.value?.value || 1})`;
      for (const p of n.properties || []) {
        if (p.name === 'checked') line += p.value.value === 'mixed' ? ' [mixed]' : p.value.value === 'true' || p.value.value === true ? ' [checked]' : ' [unchecked]';
        if (p.name === 'disabled' && p.value.value === true) line += ' [disabled]';
        if (p.name === 'expanded') line += p.value.value ? ' [expanded]' : ' [collapsed]';
      }
      lines.push(line); length += line.length;
    }
    if (bounded && ['textbox','searchbox','combobox'].includes(role)) continue; // Children can mirror field values.
    for (const id of [...(n.childIds || [])].reverse()) if (byId.has(id)) stack.push([byId.get(id), level + Number(!!shown), childName]);
  }
  if (bounded) lines.push('… Large page: partial accessibility snapshot; input values omitted.');
  else if (stack.length) lines.push('… Snapshot truncated (page exceeds the element/text limit).');
  t.refs = refs;
  return { url: t.url, title: t.title, generation, text: lines.join('\n'), refs };
}

export async function element(t, ref) {
  const id = t.byRef.get(ref), generation = t.generation;
  if (!id) throw stale();
  let quad;
  try {
    await t.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: id });
    quad = (await t.send('DOM.getBoxModel', { backendNodeId: id })).model.border;
  } catch (error) {
    if (t.operationSignal?.aborted || error.nativeCode === 'timeout') throw error;
    throw stale();
  }
  if (generation !== t.generation) throw stale();
  return { id, ref, name:t.refs.find(r => r.ref === ref)?.name, box:quadBox(quad) };
}

// A hidden WebView2 can acknowledge mouse input without dispatching it. Use one
// semantic activation instead; never replay an uncertain coordinate click. This
// fixed function runs in a private isolated world, on the resolved node only.
function activateHidden(expectedHref) {
  if (!(this instanceof HTMLElement) || !this.isConnected || this.ownerDocument !== document ||
      this.matches(':disabled') || this.closest('[inert],[aria-disabled="true"]') ||
      (this.localName === 'a' && this.getAttribute('href') !== expectedHref)) return false;
  const rect = this.getBoundingClientRect();
  const left=Math.max(0,rect.left), right=Math.min(innerWidth,rect.right);
  const top=Math.max(0,rect.top), bottom=Math.min(innerHeight,rect.bottom);
  if (!(right>left && bottom>top)) return false;
  const hit = document.elementFromPoint((left+right)/2,(top+bottom)/2);
  if (!hit || !this.contains(hit)) return false;
  HTMLElement.prototype.click.call(this); return true;
}
export async function clickHidden(t,id,generation,expectedHref,stillHidden) {
  const objectGroup = 'studio-hidden-click';
  const {executionContextId} = await t.send('Page.createIsolatedWorld',{frameId:t.frame,worldName:objectGroup});
  try {
    const {object} = await t.send('DOM.resolveNode',{backendNodeId:id,executionContextId,objectGroup});
    if (!object?.objectId || t.dead || t.generation !== generation || t.control !== 'agent' || !stillHidden()) throw stale();
    const reply = await t.send('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:activateHidden.toString(),
      arguments:[{value:expectedHref}],returnByValue:true,userGesture:true});
    if (reply.result?.value !== true) throw new Error('Hidden browser element is covered, disabled or unavailable. Show the pane or take a new snapshot.');
  } finally { await t.send('Runtime.releaseObjectGroup',{objectGroup}).catch(()=>{}); }
}

export async function clickPoint(t, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= t.viewport.w || y >= t.viewport.h)
    throw new Error('Pointer is outside the page.');
  await t.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await t.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

export async function keypress(t, key) {
  const codes = { Tab: 9, Enter: 13, Escape: 27, Backspace: 8, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32 };
  if (key === 'Space') key = ' ';
  if (typeof key !== 'string' || (!Object.hasOwn(codes, key) && [...key].length !== 1)) throw new Error('Unsupported key.');
  const code = codes[key] || key.toUpperCase().charCodeAt(0);
  const args = { key, windowsVirtualKeyCode: code };
  const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
  await t.send('Input.dispatchKeyEvent', { type: 'keyDown', ...args, text });
  await t.send('Input.dispatchKeyEvent', { type: 'keyUp', ...args });
}
