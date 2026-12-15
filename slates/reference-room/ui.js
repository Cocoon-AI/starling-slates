(() => {
    'use strict';
    const F = window.SlateFoundation, h = F.html, a = F.attrs, $ = id => document.getElementById(id), stage = $('stage');
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n)), uid = () => crypto.randomUUID(), clone = v => JSON.parse(JSON.stringify(v));
    const FILES = typeof slate.assets?.putFile === 'function' && typeof slate.assets?.usage === 'function', IMAGE_TYPES = /^image\/(png|jpeg|webp|gif|avif|bmp)$/;
    const preview = slate.readState().referencePreview;
    let selected = new Set(), mode = 'select', space = false, gesture = null, cropEdit = null, cropGesture = null, assets = new Map(), loadingAssets = new Set(), missing = new Set(), busy = false, toastTimer, viewTimer, assetBytes = 0, assetCount = 0, lastFocus = null;
    let cam = { x: 110, y: 85, z: 1, ...slate.readState().referenceCamera }, gridOn = slate.readState().referenceGrid !== false;
    if (![cam.x, cam.y, cam.z].every(Number.isFinite) || cam.z < .05 || cam.z > 8)
        cam = { x: 110, y: 85, z: 1 };
    const valid = v => !!v && typeof v.title === 'string' && Array.isArray(v.items) && v.items.length <= 2000 && v.items.every(i => typeof i.id === 'string' && ['image', 'note'].includes(i.type) && [i.x, i.y, i.w, i.h].every(Number.isFinite) && i.w >= 5 && i.h >= 5 && typeof i.label === 'string' && (i.type === 'note' || (typeof i.asset === 'string' && i.nw > 0 && i.nh > 0 && i.crop && [i.crop.x, i.crop.y, i.crop.w, i.crop.h].every(Number.isFinite) && i.crop.w > 0 && i.crop.h > 0)));
    let hasEdited = false, focusView = null, renderedZoom = null, sizingInput = null;
    const settings = { snap: false, gray: false, captions: true, gap: 28, importQuality: 'original', ...slate.readState().referenceSettings };
    settings.gap = clamp(Number(settings.gap) || 0, 0, 300);
    const initial = { title: 'Untitled board', items: [] };
    function makeStore() { return F.store({ key: 'referenceBoard', initial, validate: valid, onChange: (_v, message) => { render(); if (message)
            $('status').textContent = message; }, onConflict: () => { if (!hasEdited && !gesture && !busy) {
            queueMicrotask(loadLatest);
            return;
        } $('conflict').hidden = false; cancelGesture(); render(); } }); }
    let store = makeStore();
    function loadLatest() { if (busy)
        return toast('Wait for the current import to finish.'); cancelGesture(); if (cropEdit)
        cancelCrop(); if (focusView)
        exitFocus(); if (store.loadLatest && store.isLocked())
        store.loadLatest();
    else {
        store.destroy();
        store = makeStore();
    } hasEdited = false; $('conflict').hidden = true; selected.clear(); render(); toast('Loaded the latest saved board. Undo history has been reset.'); }
    function data() { return store.get(); }
    function items() { return data().items; }
    function chosen() { return items().filter(i => selected.has(i.id)); }
    function editable() { return chosen().filter(i => !i.locked); }
    function toast(message) { $('toast').textContent = message; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 4000); }
    function commit(fn, message, group) { if (store.isLocked()) {
        toast('Use Load latest board above to continue editing.');
        return false;
    } hasEdited = true; return store.commit(fn, message, group ? { group } : undefined); }
    const normalizedAngle = value => ((value % 360) + 360) % 360;
    function angle(i) { return Number.isFinite(i.angle) ? i.angle : 0; }
    function visual(i) { const r = angle(i) * Math.PI / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r)), w = i.w * c + i.h * s, h = i.w * s + i.h * c; return { x: i.x + (i.w - w) / 2, y: i.y + (i.h - h) / 2, w, h }; }
    function bounds(list) { if (!list.length)
        return null; list = list.map(visual); const x = Math.min(...list.map(i => i.x)), y = Math.min(...list.map(i => i.y)); return { x, y, w: Math.max(...list.map(i => i.x + i.w)) - x, h: Math.max(...list.map(i => i.y + i.h)) - y }; }
    function local(e) { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function world(p) { return { x: (p.x - cam.x) / cam.z, y: (p.y - cam.y) / cam.z }; }
    function center() { return world({ x: stage.clientWidth / 2, y: stage.clientHeight / 2 }); }
    function saveCamera() { clearTimeout(viewTimer); if (focusView)
        return; viewTimer = setTimeout(() => slate.writeState('referenceCamera', cam), 220); }
    function drawCamera() { $('world').style.transform = `translate(${cam.x}px,${cam.y}px)`; if (renderedZoom !== cam.z) {
        paintGeometry(gesture?.next || items(), false);
        renderedZoom = cam.z;
    } const step = 32 * cam.z * Math.pow(2, Math.max(0, Math.ceil(Math.log2(20 / (32 * cam.z))))); stage.style.backgroundSize = `${step}px ${step}px`; stage.style.backgroundPosition = `${cam.x}px ${cam.y}px`; $('zoom-value').textContent = Math.round(cam.z * 100) + '%'; stage.classList.toggle('no-grid', !gridOn); drawSelection(); saveCamera(); }
    function zoom(z, p = { x: stage.clientWidth / 2, y: stage.clientHeight / 2 }) { const w = world(p); cam.z = clamp(z, .05, 8); cam.x = p.x - w.x * cam.z; cam.y = p.y - w.y * cam.z; drawCamera(); }
    function fit(list = items()) { if (focusView)
        list = items().filter(i => i.id === focusView.id); const b = bounds(list); if (!b)
        return; const pad = 80; cam.z = clamp(Math.min((stage.clientWidth - pad * 2) / Math.max(b.w, 1), (stage.clientHeight - pad * 2) / Math.max(b.h + 26, 1)), .05, 4); cam.x = (stage.clientWidth - b.w * cam.z) / 2 - b.x * cam.z; cam.y = (stage.clientHeight - (b.h + 26) * cam.z) / 2 - b.y * cam.z; drawCamera(); }
    function drawSelection(list = items()) { drawGroups(list); const cs = list.filter(i => selected.has(i.id)), note = cs.length === 1 && cs[0].type === 'note' ? cs[0] : null, b = note || bounds(cs); $('selection-box').hidden = !b || !!focusView; if (!b)
        return; Object.assign($('selection-box').style, { left: cam.x + b.x * cam.z + 'px', top: cam.y + b.y * cam.z + 'px', width: b.w * cam.z + 'px', height: b.h * cam.z + 'px', transform: note ? 'rotate(' + angle(note) + 'deg)' : 'none' }); $('selection-size').textContent = gesture?.type === 'rotate' ? Math.round(gesture.displayAngle ?? 0) + '°' + (gesture.snapped ? ' · snapped' : '') : Math.round(b.w) + ' × ' + Math.round(b.h); $('selection-size').classList.toggle('angle-snap', !!gesture?.snapped); if (gesture?.type === 'rotate' && cs.length === 1) {
        const input = document.querySelector('[data-angle]');
        if (input)
            input.value = Math.round(normalizedAngle(angle(cs[0])) * 10) / 10;
        syncRotationPresets(angle(cs[0]));
    } for (const el of $('selection-box').querySelectorAll('.handle'))
        el.hidden = cs.some(i => i.locked) || store.isLocked() || (el.hasAttribute('data-side') && !note); $('rotate-handle').hidden = cs.some(i => i.locked) || store.isLocked(); }
    function lockIcon() { return h `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M12 14v3"/></svg>`; }
    function groupSets(list) { const groups = new Map(); for (const i of list)
        if (i.group) {
            if (!groups.has(i.group))
                groups.set(i.group, []);
            groups.get(i.group).push(i);
        } return groups; }
    function selectedGroup() { const cs = chosen(); return cs.length && cs[0].group && cs.every(i => i.group === cs[0].group) ? cs[0].group : null; }
    function drawGroups(list) { const groups = focusView ? [] : [...groupSets(list)]; F.render($('group-overlay'), h `${groups.map(([name, members]) => { const b = bounds(members), active = members.some(i => selected.has(i.id)), x = cam.x + b.x * cam.z - 12, y = cam.y + b.y * cam.z - 12; return h `<div class="group-frame ${active ? 'active' : ''}" data-group-name="${name}" style="left:${x}px;top:${y}px;width:${b.w * cam.z + 24}px;height:${b.h * cam.z + 42}px"></div>`; })}`); }
    function groupSummary() { const cs = chosen(); if (selectedGroup())
        return h `<p class="group-summary smalltext">${cs.every(i => i.locked) ? 'Grouped · locked.' : 'Grouped · Alt-click to select an individual item.'}</p>`; if (cs.length > 1)
        return h `<p class="selection-summary">${cs.some(i => i.group) ? 'Selection includes grouped items.' : 'Selected, not grouped.'}</p>`; return ''; }
    function uniqueGroupName(base, used = new Set(items().map(i => i.group).filter(Boolean))) { let name = base, n = 2; while (used.has(name))
        name = base + ' ' + n++; used.add(name); return name; }
    const noteFonts = { 'Instrument Sans': 'Instrument Sans, sans-serif', 'Instrument Serif': 'Instrument Serif, Georgia, serif', 'Geist Mono': 'Geist Mono, monospace', 'Fraunces': 'Fraunces, Georgia, serif', 'Space Grotesk': 'Space Grotesk, sans-serif', 'Patrick Hand': 'Patrick Hand, cursive' };
    function noteFormat(i) { return { font: Object.hasOwn(noteFonts, i.font) ? i.font : 'Instrument Sans', fontSize: Number.isFinite(i.fontSize) ? clamp(i.fontSize, 8, 240) : 22, align: ['left', 'center', 'right'].includes(i.align) ? i.align : 'left', valign: ['top', 'middle', 'bottom'].includes(i.valign) ? i.valign : 'top' }; }
    function noteStyle(i) { const n = noteFormat(i); return 'padding:' + 18 * cam.z + 'px ' + 20 * cam.z + 'px;font-family:' + noteFonts[n.font] + ';font-size:' + n.fontSize * cam.z + 'px;text-align:' + n.align + ';justify-content:' + ({ top: 'flex-start', middle: 'center', bottom: 'flex-end' }[n.valign]); }
    function noteControls(i, locked) { const n = noteFormat(i); return h `<section class="note-typography"><label class="field" for="font-${i.id}">Font</label><select class="entry" id="font-${i.id}" data-note-font ${a({ disabled: locked || i.locked })}>${Object.keys(noteFonts).map(font => h `<option value="${font}" ${a({ selected: n.font === font })}>${font}</option>`)}</select><label class="field" for="font-size-${i.id}">Font size</label><div class="font-size-control"><button class="btn outline" data-font-step="-2" aria-label="Decrease font size" ${a({ disabled: locked || i.locked })}>−</button><input class="entry" id="font-size-${i.id}" data-note-font-size type="number" min="8" max="240" step="1" value="${n.fontSize}" ${a({ disabled: locked || i.locked })}><button class="btn outline" data-font-step="2" aria-label="Increase font size" ${a({ disabled: locked || i.locked })}>+</button></div><p class="smalltext size-hint">Canvas pixels · scales with zoom</p><label class="field">Text alignment</label><div class="align-choices" role="group" aria-label="Horizontal text alignment">${['left', 'center', 'right'].map(align => h `<button data-note-align="${align}" aria-pressed="${n.align === align}" ${a({ disabled: locked || i.locked })}>${align[0].toUpperCase() + align.slice(1)}</button>`)}</div><label class="field">Vertical alignment</label><div class="align-choices" role="group" aria-label="Vertical text alignment">${['top', 'middle', 'bottom'].map(align => h `<button data-note-valign="${align}" aria-pressed="${n.valign === align}" ${a({ disabled: locked || i.locked })}>${align[0].toUpperCase() + align.slice(1)}</button>`)}</div></section>`; }
    function editNoteFormat(field, value) { const i = chosen()[0]; if (!i || i.type !== 'note' || i.locked)
        return; commit(v => { v.items.find(x => x.id === i.id)[field] = value; }, 'Changed note ' + field); }
    function paintItems(list = items()) {
        F.render($('world'), h `${list.map(i => h `<div id="item-${i.id}" class="item ${selected.has(i.id) ? 'selected' : ''} ${i.locked ? 'locked' : ''}" data-id="${i.id}" style="left:${i.x * cam.z}px;top:${i.y * cam.z}px;width:${i.w * cam.z}px;height:${i.h * cam.z}px;opacity:${i.opacity ?? 1};transform:rotate(${angle(i)}deg);visibility:${focusView && focusView.id !== i.id ? 'hidden' : 'visible'}">${i.type === 'image' ? h `<div class="picture" style="filter:grayscale(${settings.gray || i.gray ? 1 : 0})">${assets.get(i.asset) ? h `<img alt="${i.label}" src="${assets.get(i.asset)}" style="width:${100 / i.crop.w}%;height:${100 / i.crop.h}%;left:${-i.crop.x / i.crop.w * 100}%;top:${-i.crop.y / i.crop.h * 100}%;transform:scale(${i.flip ? -1 : 1},${i.flipY ? -1 : 1});transform-origin:${(i.crop.x + i.crop.w / 2) * 100}% ${(i.crop.y + i.crop.h / 2) * 100}%">` : h `<div class="missing">${missing.has(i.asset) ? 'Image unavailable · import it again' : 'Loading image…'}</div>`}</div>${i.label && settings.captions ? h `<div class="caption">${i.label}</div>` : ''}` : h `<div class="note" data-color="${i.color || 'sand'}" style="${noteStyle(i)}"><div class="note-text">${i.label || 'Note'}</div></div>`}${i.locked ? h `<span class="lock-mark" role="img" aria-label="Locked" title="Locked">${lockIcon()}</span>` : ''}</div>`)}`);
        drawSelection(list);
    }
    function paintGeometry(list, selection = true) { for (const i of list) {
        const el = $('item-' + i.id);
        if (el) {
            Object.assign(el.style, { left: i.x * cam.z + 'px', top: i.y * cam.z + 'px', width: i.w * cam.z + 'px', height: i.h * cam.z + 'px', transform: 'rotate(' + angle(i) + 'deg)' });
            if (i.type === 'note') {
                const note = el.querySelector('.note');
                if (note) {
                    note.style.fontSize = noteFormat(i).fontSize * cam.z + 'px';
                    note.style.padding = 18 * cam.z + 'px ' + 20 * cam.z + 'px';
                }
            }
        }
    } if (selection)
        drawSelection(list); }
    async function loadImages() { for (const i of items()) {
        if (i.type !== 'image' || assets.has(i.asset) || loadingAssets.has(i.asset) || missing.has(i.asset))
            continue;
        loadingAssets.add(i.asset);
        try {
            if (i.file && FILES && !preview?.assets?.[i.asset]) {
                const blob = await slate.assets.getFile(i.asset);
                if (blob && IMAGE_TYPES.test(blob.type))
                    assets.set(i.asset, URL.createObjectURL(blob));
                else
                    missing.add(i.asset);
            }
            else {
                const value = preview?.assets?.[i.asset] ?? await slate.assets.get(i.asset);
                if (value && /^data:image\/(png|jpeg|webp|gif|avif|bmp);base64,/.test(value))
                    assets.set(i.asset, value);
                else
                    missing.add(i.asset);
            }
        }
        catch {
            missing.add(i.asset);
        }
        finally {
            loadingAssets.delete(i.asset);
            if (!gesture)
                paintItems();
        }
    } }
    async function storage() { try {
        if (FILES) {
            const u = await slate.assets.usage();
            assetBytes = u.files.bytes + u.text.bytes;
            assetCount = u.files.count + u.text.count;
            $('storage').textContent = fmtBytes(assetBytes) + ' of ' + fmtBytes(u.limits.filesBytes);
            $('storage').title = assetCount + ' stored image' + (assetCount === 1 ? '' : 's') + ' · new imports: ' + compressionPresets[importQuality()].label;
            return;
        }
        const list = await slate.assets.list();
        assetBytes = list.reduce((s, i) => s + i.bytes, 0);
        assetCount = list.length;
        $('storage').textContent = (assetBytes / 1048576).toFixed(1) + ' / 16 MB';
    }
    catch {
        $('storage').textContent = 'Storage unavailable';
    } }
    function fmtBytes(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(b >= 10737418240 ? 0 : 1) + ' GB' : (b / 1048576).toFixed(1) + ' MB'; }
    function render() { const list = items(); if (focusView && !list.some(i => i.id === focusView.id))
        exitFocus(); selected = new Set([...selected].filter(id => list.some(i => i.id === id))); paintItems(list); $('empty').hidden = list.length > 0; $('board-title').value = data().title; $('undo').disabled = !store.canUndo(); $('redo').disabled = !store.canRedo(); $('crop').disabled = chosen().length !== 1 || chosen()[0]?.type !== 'image' || chosen()[0]?.locked || store.isLocked(); $('fit-selection').disabled = !selected.size; $('status').textContent = list.length + ' ' + (list.length === 1 ? 'item' : 'items') + (selected.size ? ' · ' + selected.size + ' selected' : ''); $('import').disabled = busy || store.isLocked(); $('paste').disabled = busy || store.isLocked(); if (!sizingInput)
        renderInspector(); renderSettings(); renderFocus(); void loadImages(); }
    function renderInspector() {
        const cs = chosen(), i = cs.length === 1 ? cs[0] : null, locked = store.isLocked();
        F.render($('inspector-content'), h `<div class="inspect-title"><h2>${cs.length ? cs.length === 1 ? (i.type === 'image' ? 'Image' : 'Note') : cs.length + ' selected' : 'Your board'}</h2><button class="icon" id="close-details" aria-label="Close details"><i data-cf-icon="x"></i></button></div>${groupSummary()}${cs.length ? h `${i ? h `<label class="field" for="label-${i.id}">${i.type === 'image' ? 'Label' : 'Note text'}</label>${i.type === 'note' ? h `<textarea class="entry" id="label-${i.id}" data-edit="label" data-item="${i.id}" maxlength="4000" ${a({ disabled: locked || i.locked })}>${i.label}</textarea>` : h `<input class="entry" id="label-${i.id}" data-edit="label" data-item="${i.id}" value="${i.label}" maxlength="180" ${a({ disabled: locked || i.locked })}>`}${i.type === 'note' ? h `${noteControls(i, locked)}<section class="inspect-section">${rotationControls(i, locked)}</section>` : imageControls(i, locked)}<label class="field" for="group-${i.id}">Group</label><input class="entry" id="group-${i.id}" data-edit="group" data-item="${i.id}" value="${i.group || ''}" placeholder="Optional group name" maxlength="80" ${a({ disabled: locked || i.locked })}>${i.type === 'image' ? h `<label class="field" for="memo-${i.id}">Reference notes</label><textarea class="entry" id="memo-${i.id}" data-edit="memo" data-item="${i.id}" placeholder="What makes this useful?" maxlength="4000" ${a({ disabled: locked || i.locked })}>${i.memo || ''}</textarea>` : h `<label class="field">Note color</label><div class="swatches">${['sand', 'sage', 'blue', 'rose'].map(c => h `<button class="swatch" data-color="${c}" aria-label="${c} note" aria-pressed="${(i.color || 'sand') === c}"></button>`)}</div>`}<div class="two"><div><label class="field" for="width-${i.id}">Width</label><input class="entry" id="width-${i.id}" type="number" min="10" max="20000" step="1" value="${Math.round(i.w)}" data-size="w" ${a({ disabled: locked || i.locked })}></div><div><label class="field" for="height-${i.id}">Height</label><input class="entry" id="height-${i.id}" type="number" min="10" max="20000" step="1" value="${Math.round(i.h)}" data-size="h" ${a({ disabled: locked || i.locked })}></div></div><label class="field" for="opacity-${i.id}">Opacity · ${Math.round((i.opacity ?? 1) * 100)}%</label><input id="opacity-${i.id}" type="range" min="10" max="100" step="1" value="${Math.round((i.opacity ?? 1) * 100)}" data-opacity style="width:100%;accent-color:#c9d7b3" ${a({ disabled: locked || i.locked })}>${i.type === 'image' ? h `<div class="inspect-buttons"><button class="btn outline" data-command="crop" ${a({ disabled: locked || i.locked })}>Crop</button><button class="btn outline" data-command="uncrop" ${a({ disabled: locked || i.locked })}>Reset crop</button><button class="btn outline" data-command="flip" ${a({ disabled: locked || i.locked })}>Flip horizontally</button></div><p class="smalltext" style="margin-top:9px">Stored image · ${i.nw} × ${i.nh} px</p>` : ''}` : h `<p class="smalltext">${cs.every(i => i.locked) ? 'Unlock this selection to move or scale it.' : selectedGroup() ? 'Drag any member to move the group. Use a corner to scale it together.' : 'These items move together while selected. Group them to keep them together.'}</p><div class="inspect-buttons"><button class="btn outline" data-command="group">Group</button><button class="btn outline" data-command="ungroup">Ungroup</button></div>`}<div class="inspect-section"><div class="inspect-buttons"><button class="btn outline" data-command="lock" ${a({ disabled: locked })}>${cs.every(x => x.locked) ? 'Unlock' : 'Lock'}</button><button class="btn outline" data-command="duplicate" ${a({ disabled: locked })}>Duplicate</button><button class="btn outline" data-command="front" ${a({ disabled: locked })}>To front</button><button class="btn outline" data-command="delete" ${a({ disabled: locked || cs.every(x => x.locked) })}>Remove</button></div></div>` : h `<p class="smalltext">Select an image to label it, reframe it, or leave a note. Shift-click or drag a box to select several.</p><div class="inspect-buttons"><button class="btn outline" data-command="add-note">Add note</button><button class="btn outline" data-command="pack">Pack all</button></div>`}<div class="inspect-section"><span class="eyebrow">On the canvas · ${items().length}</span><div id="layer-list">${items().slice().reverse().map(x => h `<button class="layer" data-layer="${x.id}" aria-pressed="${selected.has(x.id)}"><i data-cf-icon="${x.type === 'image' ? 'image' : 'file-text'}"></i><span>${x.label || 'Untitled image'}</span>${x.locked ? h `<small class="layer-lock" role="img" aria-label="Locked" title="Locked">${lockIcon()}</small>` : ''}</button>`)}</div></div>`);
    }
    function rotationControls(i, locked) { return h `<label class="field" for="angle-${i.id}">Rotation · degrees</label><div class="font-size-control"><button class="btn outline" data-command="rotate-left" aria-label="Rotate left 90 degrees" ${a({ disabled: locked || i.locked })}>↶</button><input class="entry" id="angle-${i.id}" type="number" step="1" value="${Math.round(normalizedAngle(angle(i)) * 10) / 10}" data-angle ${a({ disabled: locked || i.locked })}><button class="btn outline" data-command="rotate-right" aria-label="Rotate right 90 degrees" ${a({ disabled: locked || i.locked })}>↷</button></div><div class="rotation-presets" role="group" aria-label="Set rotation">${[0, 90, 180, 270].map(value => h `<button data-set-angle="${value}" title="${value === 0 ? 'Reset rotation to zero' : 'Set rotation to ' + value + ' degrees'}" aria-pressed="${Math.abs(normalizedAngle(angle(i)) - value) < .05}" ${a({ disabled: locked || i.locked })}>${value}°</button>`)}</div><p class="smalltext rotation-hint">Snaps near quarter-turns. Alt bypasses snapping.</p>`; }
    function syncRotationPresets(value) { for (const b of document.querySelectorAll('[data-set-angle]'))
        b.setAttribute('aria-pressed', String(Math.abs(normalizedAngle(value) - Number(b.dataset.setAngle)) < .05)); }
    function setRotation(value, input = null) { const i = chosen().length === 1 ? chosen()[0] : null; if (!i || i.locked || !Number.isFinite(value))
        return; const next = normalizedAngle(value); if (next === normalizedAngle(angle(i)))
        return; sizingInput = input; try {
        commit(v => { v.items.find(x => x.id === i.id).angle = next; }, 'Rotated ' + (i.type === 'note' ? 'text box' : 'image'), input ? i.id + ':angle' : undefined);
    }
    finally {
        sizingInput = null;
    } syncRotationPresets(next); }
    function imageControls(i, locked) { return h `<section class="inspect-section">${rotationControls(i, locked)}<div class="inspect-buttons"><button class="btn outline" data-command="flip-y" aria-pressed="${!!i.flipY}" ${a({ disabled: locked || i.locked })}>Flip vertically</button><button class="btn outline" data-command="gray" aria-pressed="${!!i.gray}" ${a({ disabled: locked || i.locked })}>Grayscale</button><button class="btn outline" data-command="reset-transform" ${a({ disabled: locked || i.locked })}>Reset transforms</button><button class="btn outline" data-command="focus">Focus image</button></div></section>`; }
    function renderSettings() { for (const key of ['snap', 'gray', 'captions'])
        $('setting-' + key).setAttribute('aria-pressed', String(settings[key])); $('arrange-gap').value = settings.gap; $('grid').setAttribute('aria-pressed', String(gridOn)); $('setting-snap').textContent = 'Snap to 32 px grid' + (settings.snap ? ' · On' : ''); }
    function enterFocus(id) { const i = items().find(i => i.id === id && i.type === 'image'); if (!i)
        return; cancelGesture(); if (!focusView) {
        clearTimeout(viewTimer);
        focusView = { id, cam: { ...cam }, selection: [...selected] };
    }
    else
        focusView.id = id; selected = new Set([id]); render(); fit([i]); stage.focus(); }
    function exitFocus() { if (!focusView)
        return; const previous = focusView; focusView = null; cam = previous.cam; selected = new Set(previous.selection); render(); drawCamera(); }
    function stepFocus(delta) { if (!focusView)
        return; const list = items().filter(i => i.type === 'image'), index = list.findIndex(i => i.id === focusView.id); if (list.length)
        enterFocus(list[(index + delta + list.length) % list.length].id); }
    function renderFocus() { $('app').classList.toggle('focusing', !!focusView); $('details-toggle').disabled = !!focusView; const bar = $('focus-bar'); bar.hidden = !focusView; if (!focusView)
        return; const list = items().filter(i => i.type === 'image'), index = list.findIndex(i => i.id === focusView.id); $('focus-label').textContent = (index + 1) + ' / ' + list.length + ' · ' + (list[index]?.label || 'Untitled image'); }
    function selectItem(id, { add = false, single = false } = {}) { const list = items(), i = list.find(x => x.id === id); if (!i)
        return; const ids = !single && i.group ? list.filter(x => x.group === i.group).map(x => x.id) : [id]; if (!add)
        selected.clear(); const remove = add && ids.every(x => selected.has(x)); for (const x of ids)
        remove ? selected.delete(x) : selected.add(x); render(); }
    function setMode(value) { mode = value; stage.classList.toggle('hand', mode === 'pan' || space); for (const b of document.querySelectorAll('[data-tool]'))
        b.setAttribute('aria-pressed', String(b.dataset.tool === mode)); }
    function togglePanel(force) { const on = force ?? !$('app').classList.contains('panel-open'); $('app').classList.toggle('panel-open', on); $('details-toggle').setAttribute('aria-pressed', String(on)); drawSelection(); }
    function cancelGesture() { if (gesture) {
        gesture = null;
        $('marquee').hidden = true;
        stage.classList.remove('grabbing');
        paintItems();
        renderInspector();
    } }
    function cancelCrop() { cropGesture = null; cropEdit = null; $('crop-modal').hidden = true; lastFocus?.focus(); }
    function addNote() { if (items().length >= 200)
        return toast('This board can hold up to 200 items.'); const p = center(), id = uid(); selected = new Set([id]); commit(v => v.items.push({ id, type: 'note', x: p.x - 140, y: p.y - 70, w: 280, h: 140, label: 'A thought to keep.', font: 'Instrument Sans', fontSize: 22, align: 'left', valign: 'top', color: 'sand', opacity: 1, locked: false, group: '' }), 'Added note'); togglePanel(true); setTimeout(() => document.querySelector('[data-edit="label"]')?.focus(), 0); }
    function replaceGeometry(changes, message) { const byId = new Map(changes.map(i => [i.id, i])); commit(v => { v.items = v.items.map(i => byId.get(i.id) || i); }, message); }
    function operate(command) {
        const list = items(), cs = chosen(), target = (cs.length ? cs : list).filter(i => !i.locked);
        if (command === 'focus')
            return enterFocus(cs[0]?.id);
        if (['rotate-left', 'rotate-right', 'flip-y', 'gray', 'reset-transform'].includes(command)) {
            if (!cs.length)
                return;
            commit(v => v.items.forEach(i => { if (!selected.has(i.id) || i.locked)
                return; if (command === 'rotate-left')
                i.angle = (angle(i) - 90) % 360; if (command === 'rotate-right')
                i.angle = (angle(i) + 90) % 360; if (command === 'flip-y' && i.type === 'image')
                i.flipY = !i.flipY; if (command === 'gray' && i.type === 'image')
                i.gray = !i.gray; if (command === 'reset-transform') {
                i.angle = 0;
                i.flip = false;
                i.flipY = false;
                i.gray = false;
                i.opacity = 1;
            } }), 'Changed image transforms');
            return;
        }
        if (command === 'add-note')
            return addNote();
        if (command === 'crop')
            return openCrop();
        if (!list.length)
            return;
        if (store.isLocked())
            return toast('Use Load latest board above to continue editing.');
        if (command === 'delete') {
            if (!editable().length)
                return;
            const ids = new Set(editable().map(i => i.id));
            commit(v => { v.items = v.items.filter(i => !ids.has(i.id)); }, 'Removed ' + ids.size + ' item(s)');
            toast('Removed. Undo brings it back.');
            return;
        }
        if (command === 'duplicate') {
            if (!cs.length)
                return;
            if (list.length + cs.length > 200)
                return toast('This board can hold up to 200 items.');
            const used = new Set(list.map(i => i.group).filter(Boolean)), names = new Map();
            for (const i of cs)
                if (i.group && !names.has(i.group))
                    names.set(i.group, uniqueGroupName(i.group + ' copy', used));
            const copies = cs.map(i => ({ ...i, id: uid(), x: i.x + 32, y: i.y + 32, locked: false, group: i.group ? names.get(i.group) : '' }));
            selected = new Set(copies.map(i => i.id));
            commit(v => v.items.push(...copies), 'Duplicated selection');
            return;
        }
        if (command === 'lock') {
            const unlock = cs.every(i => i.locked);
            commit(v => v.items.forEach(i => { if (selected.has(i.id))
                i.locked = !unlock; }), unlock ? 'Unlocked selection' : 'Locked selection');
            return;
        }
        if (command === 'group' || command === 'ungroup') {
            const unlocked = cs.filter(i => !i.locked);
            if (command === 'group') {
                if (unlocked.length < 2)
                    return toast('Select at least two unlocked items to group.');
                const existing = selectedGroup();
                if (existing && unlocked.length === cs.length && list.filter(i => i.group === existing).length === cs.length)
                    return toast('These items are already grouped.');
                const used = new Set(list.map(i => i.group).filter(Boolean));
                let n = 1;
                while (used.has('Group ' + n))
                    n++;
                const name = 'Group ' + n, ids = new Set(unlocked.map(i => i.id)), message = 'Grouped';
                if (commit(v => v.items.forEach(i => { if (ids.has(i.id))
                    i.group = name; }), message))
                    toast(message + '. Click any member to select the group.' + (unlocked.length < cs.length ? ' Locked items were left unchanged.' : ''));
            }
            else {
                const ids = new Set(unlocked.filter(i => i.group).map(i => i.id));
                if (!ids.size)
                    return toast(cs.some(i => i.group) ? 'Unlock the grouped items first.' : 'These items are already ungrouped.');
                const message = 'Ungrouped';
                if (commit(v => v.items.forEach(i => { if (ids.has(i.id))
                    i.group = ''; }), message))
                    toast(message + ' · they now move independently.' + (unlocked.length < cs.length ? ' Locked items remain grouped.' : ''));
            }
            return;
        }
        if (command === 'front' || command === 'back') {
            if (!cs.length)
                return;
            commit(v => { const a = v.items.filter(i => !selected.has(i.id)), b = v.items.filter(i => selected.has(i.id)); v.items = command === 'front' ? [...a, ...b] : [...b, ...a]; }, command === 'front' ? 'Brought to front' : 'Sent to back');
            return;
        }
        if (command === 'flip') {
            const i = cs[0];
            if (i?.type === 'image' && !i.locked)
                commit(v => { const x = v.items.find(x => x.id === i.id); x.flip = !x.flip; }, 'Flipped image');
            return;
        }
        if (command === 'uncrop') {
            const i = cs[0];
            if (i?.type === 'image' && !i.locked)
                applyCrop(i, { x: 0, y: 0, w: 1, h: 1 });
            return;
        }
        if (!target.length)
            return;
        const b = bounds(target), out = clone(target), gap = settings.gap;
        const place = (i, x, y) => { const r = visual(i); i.x += x - r.x; i.y += y - r.y; };
        if (['left', 'right', 'top', 'bottom', 'center-x', 'center-y'].includes(command))
            out.forEach(i => { const r = visual(i); place(i, command === 'left' ? b.x : command === 'right' ? b.x + b.w - r.w : command === 'center-x' ? b.x + (b.w - r.w) / 2 : r.x, command === 'top' ? b.y : command === 'bottom' ? b.y + b.h - r.h : command === 'center-y' ? b.y + (b.h - r.h) / 2 : r.y); });
        else if (['height', 'width', 'area', 'size'].includes(command)) {
            const metric = i => command === 'height' ? visual(i).h : command === 'width' ? visual(i).w : command === 'area' ? Math.sqrt(i.w * i.h) : Math.max(visual(i).w, visual(i).h), value = out.reduce((n, i) => n + metric(i), 0) / out.length;
            out.forEach(i => { const cx = i.x + i.w / 2, cy = i.y + i.h / 2, scale = value / metric(i); i.w *= scale; i.h *= scale; i.x = cx - i.w / 2; i.y = cy - i.h / 2; });
        }
        else if (command === 'stack')
            out.forEach(i => { const r = visual(i); place(i, b.x + (b.w - r.w) / 2, b.y + (b.h - r.h) / 2); });
        else if (command === 'distribute-x' || command === 'distribute-y') {
            if (out.length < 3)
                return toast('Select at least three items to distribute.');
            const axis = command === 'distribute-x' ? 'x' : 'y', size = axis === 'x' ? 'w' : 'h';
            out.sort((a, b) => visual(a)[axis] - visual(b)[axis]);
            const first = visual(out[0]), last = visual(out.at(-1)), space = (last[axis] + last[size] - first[axis] - out.reduce((n, i) => n + visual(i)[size], 0)) / (out.length - 1);
            let cursor = first[axis];
            out.forEach(i => { const r = visual(i); i[axis] += cursor - r[axis]; cursor += r[size] + space; });
        }
        else if (command === 'row' || command === 'column') {
            let cursor = command === 'row' ? b.x : b.y;
            out.forEach(i => { const r = visual(i); place(i, command === 'row' ? cursor : b.x, command === 'column' ? cursor : b.y); cursor += (command === 'row' ? r.w : r.h + 22) + gap; });
        }
        else if (command === 'pack' || command === 'name') {
            const maxW = Math.max(...out.map(i => visual(i).w), Math.sqrt(out.reduce((n, i) => { const r = visual(i); return n + (r.w + gap) * (r.h + gap + 22); }, 0) * 1.5));
            let x = 0, y = 0, rowH = 0;
            out.sort(command === 'name' ? (a, b) => a.label.localeCompare(b.label) : (a, b) => visual(b).h - visual(a).h).forEach(i => { const r = visual(i); if (x > 0 && x + r.w > maxW) {
                x = 0;
                y += rowH + gap + 22;
                rowH = 0;
            } place(i, b.x + x, b.y + y); x += r.w + gap; rowH = Math.max(rowH, r.h); });
        }
        else
            return;
        replaceGeometry(out, 'Arranged ' + out.length + ' item(s)');
        fit(selected.size ? chosen() : items());
    }
    // Pointer gestures use a temporary geometry snapshot; each completed drag is one undo step.
    stage.addEventListener('pointerdown', e => {
        if (e.button > 2 || e.target.closest('.toolrail,.viewbar,#empty,#progress'))
            return;
        const handle = e.target.closest('[data-corner]'), rotate = e.target.closest('#rotate-handle');
        if (e.target.closest('button') && !handle && !rotate)
            return;
        e.preventDefault();
        stage.focus({ preventScroll: true });
        const p = local(e), w = world(p);
        stage.setPointerCapture(e.pointerId);
        if (space || mode === 'pan' || e.button === 1 || e.button === 2) {
            gesture = { type: 'pan', start: p, cam: { ...cam } };
            stage.classList.add('grabbing');
            return;
        }
        if (focusView) {
            gesture = { type: 'pan', start: p, cam: { ...cam } };
            stage.classList.add('grabbing');
            return;
        }
        if (rotate) {
            if (!editable().length || chosen().some(i => i.locked) || store.isLocked())
                return;
            const b = bounds(chosen()), pivot = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
            gesture = { type: 'rotate', pivot, baseAngle: chosen().length === 1 ? angle(chosen()[0]) : 0, snapAngle: null, startAngle: Math.atan2(w.y - pivot.y, w.x - pivot.x), original: items(), ids: new Set(selected), changed: false };
            return;
        }
        if (handle) {
            if (!editable().length || chosen().some(i => i.locked) || store.isLocked())
                return;
            const note = chosen().length === 1 && chosen()[0].type === 'note' ? chosen()[0] : null;
            if (note) {
                gesture = { type: 'note-resize', start: w, corner: handle.dataset.corner, note: clone(note), original: items(), changed: false };
                return;
            }
            const b = bounds(chosen()), corner = handle.dataset.corner, anchor = { x: corner.includes('w') ? b.x + b.w : b.x, y: corner.includes('n') ? b.y + b.h : b.y };
            gesture = { type: 'resize', start: w, b, anchor, corner, original: items(), ids: new Set(selected), changed: false };
            return;
        }
        const node = e.target.closest('.item');
        if (node) {
            const id = node.dataset.id;
            if (e.shiftKey) {
                selectItem(id, { add: true, single: e.altKey });
                return;
            }
            if (!selected.has(id) || e.altKey)
                selectItem(id, { single: e.altKey });
            if (!editable().length || store.isLocked())
                return;
            gesture = { type: 'move', start: w, original: items(), ids: new Set(editable().map(i => i.id)), changed: false };
            return;
        }
        gesture = { type: 'marquee', start: p, base: e.shiftKey ? new Set(selected) : new Set() };
        if (!e.shiftKey)
            selected.clear();
        paintItems();
        $('marquee').hidden = false;
        Object.assign($('marquee').style, { left: p.x + 'px', top: p.y + 'px', width: '0px', height: '0px' });
    });
    stage.addEventListener('pointermove', e => {
        if (!gesture)
            return;
        const p = local(e), w = world(p), g = gesture;
        if (g.type === 'pan') {
            cam.x = g.cam.x + p.x - g.start.x;
            cam.y = g.cam.y + p.y - g.start.y;
            drawCamera();
            return;
        }
        if (g.type === 'marquee') {
            const r = { x: Math.min(g.start.x, p.x), y: Math.min(g.start.y, p.y), w: Math.abs(p.x - g.start.x), h: Math.abs(p.y - g.start.y) };
            Object.assign($('marquee').style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
            const a = world(r), b = world({ x: r.x + r.w, y: r.y + r.h });
            selected = new Set(g.base);
            for (const i of items()) {
                const r = visual(i);
                if (r.x + r.w >= a.x && r.x <= b.x && r.y + r.h >= a.y && r.y <= b.y)
                    selected.add(i.id);
            }
            paintItems();
            return;
        }
        if (g.type === 'rotate') {
            let delta = (Math.atan2(w.y - g.pivot.y, w.x - g.pivot.x) - g.startAngle) * 180 / Math.PI;
            let target = g.baseAngle + delta;
            g.snapped = false;
            if (e.altKey) {
                g.snapAngle = null;
            }
            else if (e.shiftKey) {
                target = Math.round(target / 15) * 15;
                g.snapped = true;
                g.snapAngle = null;
            }
            else {
                if (g.snapAngle !== null && Math.abs(target - g.snapAngle) > 7)
                    g.snapAngle = null;
                if (g.snapAngle === null) {
                    const nearest = Math.round(target / 90) * 90;
                    if (Math.abs(target - nearest) <= 4)
                        g.snapAngle = nearest;
                }
                if (g.snapAngle !== null) {
                    target = g.snapAngle;
                    g.snapped = true;
                }
            }
            delta = target - g.baseAngle;
            g.displayAngle = normalizedAngle(target);
            const r = delta * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
            g.changed = Math.abs(delta) > .1;
            g.next = g.original.map(i => { if (!g.ids.has(i.id))
                return i; const x = i.x + i.w / 2 - g.pivot.x, y = i.y + i.h / 2 - g.pivot.y; return { ...i, x: g.pivot.x + x * c - y * s - i.w / 2, y: g.pivot.y + x * s + y * c - i.h / 2, angle: normalizedAngle(angle(i) + delta) }; });
            paintGeometry(g.next);
            return;
        }
        if (g.type === 'move') {
            let dx = w.x - g.start.x, dy = w.y - g.start.y;
            if (settings.snap && !e.altKey) {
                const b = bounds(g.original.filter(i => g.ids.has(i.id)));
                dx = Math.round((b.x + dx) / 32) * 32 - b.x;
                dy = Math.round((b.y + dy) / 32) * 32 - b.y;
            }
            g.changed = Math.abs(dx) + Math.abs(dy) > .5;
            g.next = g.original.map(i => g.ids.has(i.id) ? { ...i, x: i.x + dx, y: i.y + dy } : i);
            paintGeometry(g.next);
            return;
        }
        if (g.type === 'note-resize') {
            const i = g.note, r = angle(i) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), dx = (w.x - g.start.x) * c + (w.y - g.start.y) * s, dy = -(w.x - g.start.x) * s + (w.y - g.start.y) * c, sx = g.corner.includes('e') ? 1 : g.corner.includes('w') ? -1 : 0, sy = g.corner.includes('s') ? 1 : g.corner.includes('n') ? -1 : 0;
            let width = clamp(i.w + sx * dx, 10, 20000), height = clamp(i.h + sy * dy, 10, 20000);
            if (e.shiftKey && sx && sy) {
                const scale = clamp(1 + (dx * sx * i.w + dy * sy * i.h) / (i.w * i.w + i.h * i.h), 10 / Math.min(i.w, i.h), 20000 / Math.max(i.w, i.h));
                width = i.w * scale;
                height = i.h * scale;
            }
            const cx = sx * (width - i.w) / 2, cy = sy * (height - i.h) / 2, next = { ...i, w: width, h: height, x: i.x + i.w / 2 + cx * c - cy * s - width / 2, y: i.y + i.h / 2 + cx * s + cy * c - height / 2 };
            g.changed = Math.abs(width - i.w) + Math.abs(height - i.h) > .01;
            g.next = g.original.map(x => x.id === i.id ? next : x);
            paintGeometry(g.next);
            for (const el of document.querySelectorAll('[data-size]'))
                el.value = Math.round(next[el.dataset.size]);
            return;
        }
        if (g.type === 'resize') {
            const vx = (g.corner.includes('w') ? -1 : 1) * g.b.w, vy = (g.corner.includes('n') ? -1 : 1) * g.b.h;
            const min = Math.max(...g.original.filter(i => g.ids.has(i.id)).map(i => 10 / Math.min(i.w, i.h)));
            const scale = clamp(((w.x - g.anchor.x) * vx + (w.y - g.anchor.y) * vy) / (vx * vx + vy * vy), Math.max(.02, min), 30);
            g.changed = Math.abs(scale - 1) > .001;
            g.next = g.original.map(i => g.ids.has(i.id) ? { ...i, x: g.anchor.x + (i.x - g.anchor.x) * scale, y: g.anchor.y + (i.y - g.anchor.y) * scale, w: i.w * scale, h: i.h * scale } : i);
            paintGeometry(g.next);
        }
    });
    stage.addEventListener('pointerup', e => { const g = gesture; if (!g)
        return; gesture = null; if (stage.hasPointerCapture(e.pointerId))
        stage.releasePointerCapture(e.pointerId); stage.classList.remove('grabbing'); $('marquee').hidden = true; if ((['move', 'resize', 'rotate', 'note-resize'].includes(g.type)) && g.changed && g.next)
        replaceGeometry(g.next, g.type === 'move' ? 'Moved selection' : g.type === 'rotate' ? 'Rotated selection' : g.type === 'note-resize' ? 'Resized text box' : 'Scaled selection');
    else
        render(); });
    stage.addEventListener('pointercancel', cancelGesture);
    stage.addEventListener('lostpointercapture', () => { if (gesture)
        cancelGesture(); });
    window.addEventListener('blur', () => { space = false; cancelGesture(); setMode(mode); });
    stage.addEventListener('wheel', e => { e.preventDefault(); if (gesture)
        return; zoom(cam.z * Math.exp(-clamp(e.deltaY, -150, 150) * .0025), local(e)); }, { passive: false });
    stage.addEventListener('dblclick', e => { if (e.target.closest('.toolrail,.viewbar,#empty'))
        return; const node = e.target.closest('.item'); if (focusView) {
        exitFocus();
        return;
    } if (node) {
        const i = items().find(i => i.id === node.dataset.id);
        if (i?.type === 'image')
            enterFocus(i.id);
        else {
            selectItem(node.dataset.id, { single: true });
            togglePanel(true);
            document.querySelector('[data-edit="label"]')?.focus();
        }
    }
    else
        fit(); });
    stage.addEventListener('contextmenu', e => e.preventDefault());
    // Images live in durable assets; state holds only geometry and references.
    async function decode(url) { return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('This image could not be decoded.')); img.src = url; }); }
    function readFile(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('Could not read ' + file.name)); reader.readAsDataURL(file); }); }
    async function optimize(url) { const img = await decode(url); if (img.naturalWidth * img.naturalHeight > 60000000)
        throw new Error('This image exceeds 60 megapixels. Resize it before importing.'); let scale = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight)), result = ''; const canvas = document.createElement('canvas'); for (let attempt = 0; attempt < 9; attempt++) {
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        result = canvas.toDataURL('image/webp', attempt < 3 ? .9 - attempt * .12 : .65);
        if (result.length <= 900 * 1024)
            return { url: result, width: canvas.width, height: canvas.height };
        scale *= .8;
    } throw new Error('Could not fit this image into storage.'); }
    async function importSources(sources, point = center()) { if (busy || store.isLocked())
        return; busy = true; $('progress').hidden = false; render(); const added = [], failures = []; await storage(); let x = point.x, y = point.y, rowH = 0; const startX = x; try {
        for (let n = 0; n < sources.length; n++) {
            $('progress').textContent = 'Adding image ' + (n + 1) + ' of ' + sources.length + '…';
            if (items().length + added.length >= 2000) {
                failures.push('The board holds at most 2000 items.');
                break;
            }
            const source = sources[n];
            try {
                const image = FILES ? await storeForImport(source) : await storeOptimized(source);
                const asset = image.asset, id = uid();
                assets.set(asset, image.url);
                let w = Math.min(image.width, 360), height = w * image.height / image.width;
                if (height > 450) {
                    w *= 450 / height;
                    height = 450;
                }
                if (Math.min(w, height) < 10) {
                    const minScale = 10 / Math.min(w, height);
                    w *= minScale;
                    height *= minScale;
                }
                if (x > startX && x + w > startX + 1000) {
                    x = startX;
                    y += rowH + 55;
                    rowH = 0;
                }
                added.push({ id, type: 'image', asset, nw: image.width, nh: image.height, x, y, w, h: height, crop: { x: 0, y: 0, w: 1, h: 1 }, label: (source.name || source.file?.name || 'Pasted reference').replace(/\.[a-z0-9]+$/i, ''), memo: '', group: '', opacity: 1, locked: false, flip: false, ...(image.file ? { file: true } : {}), ...(image.compression ? { compression: image.compression } : {}) });
                x += w + 28;
                rowH = Math.max(rowH, height);
            }
            catch (error) {
                failures.push((source.name || source.file?.name || 'Image') + ': ' + (error.message || error.code || error));
            }
        }
        if (added.length) {
            selected = new Set(added.map(i => i.id));
            const accepted = commit(v => v.items.push(...added), 'Added ' + added.length + ' image(s)');
            if (accepted)
                fit(chosen());
            else
                toast('Board changed during import. Reopen before adding images.');
        }
        if (failures.length) {
            $('status').textContent = failures.join(' · ');
            toast(failures[0] + (failures.length > 1 ? ' (' + failures.length + ' imports failed)' : ''));
        }
    }
    finally {
        busy = false;
        $('progress').hidden = true;
        render();
        if (failures.length)
            $('status').textContent = failures.join(' · ');
        await storage();
    } }
    async function pasteImage() { if (busy)
        return; try {
        const result = await slate.clipboardImage();
        if (!result) {
            toast('No image on the clipboard. Copy an image first.');
            return;
        }
        await importSources([{ url: result.dataUrl, name: 'Pasted reference' }]);
    }
    catch (e) {
        toast('Paste failed: ' + (e.message || e.code || e));
    } }
    // Slate API 25: originals in the file store, OS drops, packages.
    function dataUrlBlob(url) { const m = /^data:([^;,]+);base64,(.*)$/.exec(url || ''); if (!m)
        throw new Error('Not an image.'); const bin = atob(m[2]), bytes = new Uint8Array(bin.length); for (let n = 0; n < bin.length; n++)
        bytes[n] = bin.charCodeAt(n); return new Blob([bytes], { type: m[1] }); }
    async function storeOriginal(source) {
        const asset = 'image-' + uid();
        let blob, info;
        if (source.handle) {
            info = await slate.assets.importDropped(source.handle, asset);
            if (!IMAGE_TYPES.test(info.type)) {
                await slate.assets.removeFile(asset).catch(() => { });
                throw new Error('Not an image this board can show.');
            }
            blob = await slate.assets.getFile(asset);
            if (!blob)
                throw new Error('The stored image could not be read back.');
        }
        else {
            blob = source.file || dataUrlBlob(source.url);
            if (!IMAGE_TYPES.test(blob.type))
                throw new Error('Not an image this board can show.');
            info = await slate.assets.putFile(asset, blob);
        }
        const url = URL.createObjectURL(blob);
        let img;
        try {
            img = await decode(url);
        }
        catch (e) {
            URL.revokeObjectURL(url);
            await slate.assets.removeFile(asset).catch(() => { });
            throw e;
        }
        assetBytes += info.bytes;
        assetCount++;
        return { asset, url, width: img.naturalWidth, height: img.naturalHeight, file: true };
    }
    async function storeOptimized(source) { if (source.handle)
        throw new Error('Update Starling to drop files onto this board.'); if (source.file && source.file.size > 35 * 1048576)
        throw new Error('File exceeds 35 MB.'); const url = source.url || await readFile(source.file); const image = await optimize(url); if (assetBytes + image.url.length > 16 * 1048576 || assetCount >= 200)
        throw new Error('Image storage is full (16 MB / 200 assets).'); const asset = 'image-' + uid(); await slate.assets.put(asset, image.url); assetBytes += image.url.length; assetCount++; return { asset, url: image.url, width: image.width, height: image.height }; }
    function referenced(values) { const keep = new Set(); for (const v of values)
        for (const i of v?.items || [])
            if (i.type === 'image' && i.asset)
                keep.add(i.asset); return keep; }
    async function storedNames() { const have = new Map(); for (const a of await slate.assets.files())
        have.set(a.name.toLowerCase(), a.name); for (const a of await slate.assets.list())
        have.set(a.name.toLowerCase(), a.name); return have; }
    function keepMine() { if (!store.keepMine || !store.isLocked())
        return; cancelGesture(); store.keepMine(); hasEdited = true; $('conflict').hidden = true; render(); toast('Kept this version. The other change was replaced.'); }
    async function exportBoard() { $('view-menu').hidden = true; if (!FILES)
        return; try {
        const pending = slate.package.export;
        const have = await storedNames(), want = [...referenced([data()])], assets = want.filter(n => have.has(n.toLowerCase())).map(n => have.get(n.toLowerCase()));
        const r = await pending({ keys: ['referenceBoard', 'referenceSettings'], assets, fileName: data().title || 'Reference board' });
        if (r)
            toast('Exported ' + r.fileName + ' · ' + fmtBytes(r.bytes) + (assets.length < want.length ? ' · ' + (want.length - assets.length) + ' missing image(s) left out' : ''));
    }
    catch (e) {
        toast('Export failed: ' + (e.message || e.code || e));
    } }
    async function importBoard() {
        $('view-menu').hidden = true;
        if (!FILES)
            return;
        if (busy)
            return toast('Wait for the current import to finish.');
        if (store.isLocked())
            return toast('Use Load latest board above first.');
        let pkg;
        try {
            pkg = await slate.package.import();
        }
        catch (e) {
            return toast('Import failed: ' + (e.message || e.code || e));
        }
        if (!pkg)
            return;
        const rec = pkg.state?.referenceBoard, value = rec && rec.schema === 1 ? rec.value : null;
        if (!value || !valid(value)) {
            await pkg.discard();
            return toast('Import failed: the package holds no Reference Room board. Your board is unchanged.');
        }
        let have;
        try {
            have = await storedNames();
        }
        catch {
            have = new Map();
        }
        for (const a of pkg.assets)
            have.set(a.name.toLowerCase(), a.name);
        const lacking = [...referenced([value])].filter(n => !have.has(n.toLowerCase()));
        if (lacking.length) {
            await pkg.discard();
            return toast('Import failed: the package is missing ' + lacking.length + ' image(s). Your board is unchanged.');
        }
        busy = true;
        $('progress').hidden = false;
        $('progress').textContent = 'Importing board…';
        render();
        try {
            await pkg.accept();
        }
        catch (e) {
            return toast('Import failed: ' + (e.message || e.code || e) + ' Your board is unchanged.');
        }
        finally {
            busy = false;
            $('progress').hidden = true;
            render();
        }
        missing.clear();
        const ok = commit(v => { for (const k of Object.keys(v))
            delete v[k]; Object.assign(v, clone(value)); }, 'Imported board');
        if (!ok) {
            await storage();
            return toast('The images were added, but the board could not be replaced. Load the latest board and import again.');
        }
        const s = pkg.state.referenceSettings;
        if (s && typeof s === 'object' && !Array.isArray(s)) {
            Object.assign(settings, s);
            slate.writeState('referenceSettings', settings);
            if (typeof renderSettings === 'function')
                renderSettings();
        }
        selected.clear();
        render();
        fit();
        toast('Imported ' + value.items.length + ' item(s). Undo brings back your previous board.');
        await storage();
    }
    async function cleanupImages() { $('view-menu').hidden = true; if (!FILES)
        return; if (busy)
        return toast('Wait for the current import to finish.'); const keep = [...referenced(store.retained ? store.retained() : [data()])]; try {
        const r = await slate.assets.prune(keep);
        for (const n of r.removed) {
            const u = assets.get(n);
            if (u && u.startsWith('blob:'))
                URL.revokeObjectURL(u);
            assets.delete(n);
        }
        toast(r.removed.length ? 'Removed ' + r.removed.length + ' unused image(s) · freed ' + fmtBytes(r.freedBytes) : 'No unused images. Images still in Undo history are kept.');
    }
    catch (e) {
        toast('Cleanup failed: ' + (e.message || e.code || e));
    } await storage(); }
    function chooseFiles() { $('file-input').click(); }
    $('file-input').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; void importSources(files.map(file => ({ file }))); });
    // Files dropped from Explorer or Finder (slate API 25): the host gives this
    // board handles, not paths, and the point in its own pixels.
    if (FILES) {
        slate.on('fileDrag', d => { const on = !d.leave && !store.isLocked(); stage.classList.toggle('dropover', on); $('drop-tip').hidden = !on; });
        slate.on('fileDrop', d => { stage.classList.remove('dropover'); $('drop-tip').hidden = true; if (store.isLocked())
            return toast('Use Load latest board above before adding images.'); const files = d.files.filter(f => IMAGE_TYPES.test(f.type)), skipped = d.files.length - files.length; if (skipped)
            toast(skipped + ' dropped file' + (skipped === 1 ? ' is' : 's are') + ' not an image this board can show.'); const r = stage.getBoundingClientRect(); if (files.length)
            void importSources(files.map(f => ({ handle: f.handle, name: f.name })), world({ x: d.x - r.left, y: d.y - r.top })); });
    }
    // Browser drops are a progressive enhancement; Windows Starling owns native file drops.
    stage.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        stage.classList.add('dropover');
        $('drop-tip').hidden = false;
    } });
    stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) {
        stage.classList.remove('dropover');
        $('drop-tip').hidden = true;
    } });
    stage.addEventListener('drop', e => { e.preventDefault(); stage.classList.remove('dropover'); $('drop-tip').hidden = true; const files = [...(e.dataTransfer?.files || [])].filter(f => /^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(f.type)); if (files.length)
        void importSources(files.map(file => ({ file })), world(local(e)));
    else
        toast('Drop image files, or use Add images / Paste.'); });
    // Reversible crop coordinates refer to the complete stored image.
    function applyCrop(i, crop) { const sx = i.w / i.crop.w, sy = i.h / i.crop.h, dx = ((crop.x + crop.w / 2) - (i.crop.x + i.crop.w / 2)) * sx * (i.flip ? -1 : 1), dy = ((crop.y + crop.h / 2) - (i.crop.y + i.crop.h / 2)) * sy * (i.flipY ? -1 : 1), r = angle(i) * Math.PI / 180; commit(v => { const t = v.items.find(x => x.id === i.id); if (!t || t.locked)
        return; t.w = Math.max(5, crop.w * sx); t.h = Math.max(5, crop.h * sy); t.x = i.x + i.w / 2 + dx * Math.cos(r) - dy * Math.sin(r) - t.w / 2; t.y = i.y + i.h / 2 + dx * Math.sin(r) + dy * Math.cos(r) - t.h / 2; t.crop = crop; }, 'Reframed image'); }
    function openCrop() { const i = chosen()[0]; if (chosen().length !== 1 || i?.type !== 'image' || i.locked)
        return toast('Select one unlocked image to crop.'); if (!assets.has(i.asset))
        return toast('Wait for the image to load.'); lastFocus = document.activeElement; cropEdit = { item: clone(i), rect: clone(i.crop) }; $('crop-move').setAttribute('aria-pressed', 'false'); $('crop-ratio').value = '0'; $('crop-modal').hidden = false; $('crop-image').src = assets.get(i.asset); const w = Math.min(850, window.innerWidth - 82), height = Math.min(530, window.innerHeight - 240), scale = Math.min(w / i.nw, height / i.nh); Object.assign($('crop-area').style, { width: i.nw * scale + 'px', height: i.nh * scale + 'px' }); drawCrop(); $('crop-apply').focus(); }
    function drawCrop() { if (!cropEdit)
        return; const r = cropEdit.rect, area = $('crop-area'), w = area.clientWidth, height = area.clientHeight; Object.assign($('crop-window').style, { left: r.x * w + 'px', top: r.y * height + 'px', width: r.w * w + 'px', height: r.h * height + 'px', backgroundImage: `url("${assets.get(cropEdit.item.asset)}")`, backgroundSize: w + 'px ' + height + 'px', backgroundPosition: -r.x * w + 'px ' + (-r.y * height) + 'px' }); }
    $('crop-move').onclick = () => { $('crop-move').setAttribute('aria-pressed', String($('crop-move').getAttribute('aria-pressed') !== 'true')); };
    $('crop-area').addEventListener('wheel', e => { if (!cropEdit)
        return; e.preventDefault(); const r = cropEdit.rect, p = cropPoint(e), scale = clamp(Math.exp(clamp(e.deltaY, -120, 120) * .002), Math.max(.02 / r.w, .02 / r.h), Math.min(1 / r.w, 1 / r.h)), w = r.w * scale, h = r.h * scale, fx = clamp((p.x - r.x) / r.w, 0, 1), fy = clamp((p.y - r.y) / r.h, 0, 1); cropEdit.rect = { x: clamp(p.x - fx * w, 0, 1 - w), y: clamp(p.y - fy * h, 0, 1 - h), w, h }; drawCrop(); }, { passive: false });
    function cropPoint(e) { const r = $('crop-area').getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }; }
    $('crop-area').addEventListener('pointerdown', e => { if (!cropEdit || e.button !== 0)
        return; e.preventDefault(); $('crop-area').setPointerCapture(e.pointerId); const p = cropPoint(e), edge = e.target.closest('[data-edge]')?.dataset.edge, r = cropEdit.rect; cropGesture = { move: !edge && $('crop-move').getAttribute('aria-pressed') === 'true', rect: clone(r), start: edge ? { x: edge.includes('w') ? r.x + r.w : r.x, y: edge.includes('n') ? r.y + r.h : r.y } : p }; });
    $('crop-area').addEventListener('pointermove', e => { if (!cropGesture || !cropEdit)
        return; const p = cropPoint(e), s = cropGesture.start; if (cropGesture.move) {
        const r = cropGesture.rect;
        cropEdit.rect = { ...r, x: clamp(r.x + p.x - s.x, 0, 1 - r.w), y: clamp(r.y + p.y - s.y, 0, 1 - r.h) };
        drawCrop();
        return;
    } let dx = p.x - s.x, dy = p.y - s.y; const ratio = Number($('crop-ratio').value) * (cropEdit.item.nh / cropEdit.item.nw); if (ratio) {
        const aw = Math.abs(dx), ah = Math.abs(dy);
        let w = Math.max(aw, ah * ratio), height = w / ratio;
        const mx = dx < 0 ? s.x : 1 - s.x, my = dy < 0 ? s.y : 1 - s.y, factor = Math.min(1, mx / (w || 1), my / (height || 1));
        dx = (dx < 0 ? -1 : 1) * w * factor;
        dy = (dy < 0 ? -1 : 1) * height * factor;
    } if (Math.abs(dx) < .01 || Math.abs(dy) < .01)
        return; cropEdit.rect = { x: Math.min(s.x, s.x + dx), y: Math.min(s.y, s.y + dy), w: Math.abs(dx), h: Math.abs(dy) }; drawCrop(); });
    $('crop-area').addEventListener('pointerup', () => { cropGesture = null; });
    $('crop-area').addEventListener('pointercancel', () => { cropGesture = null; });
    $('crop-ratio').addEventListener('change', () => { if (!cropEdit)
        return; const ratio = Number($('crop-ratio').value); if (!ratio)
        return; const r = cropEdit.rect, n = ratio * cropEdit.item.nh / cropEdit.item.nw; let w = r.w, height = w / n; if (height > r.h) {
        height = r.h;
        w = height * n;
    } cropEdit.rect = { x: r.x + (r.w - w) / 2, y: r.y + (r.h - height) / 2, w, h: height }; drawCrop(); });
    $('crop-reset').onclick = () => { cropEdit.rect = { x: 0, y: 0, w: 1, h: 1 }; $('crop-ratio').value = '0'; drawCrop(); };
    $('crop-apply').onclick = () => { if (!cropEdit)
        return; applyCrop(cropEdit.item, cropEdit.rect); cancelCrop(); };
    function resizeFromInput(el) { const i = chosen().length === 1 ? chosen()[0] : null, n = el.valueAsNumber, field = el.dataset.size; if (!i || i.locked || !['w', 'h'].includes(field) || !Number.isFinite(n) || n < 10 || n > 20000 || n === i[field])
        return; const ratio = n / i[field]; sizingInput = el; try {
        commit(v => { const t = v.items.find(x => x.id === i.id); if (t.type === 'image') {
            t.w *= ratio;
            t.h *= ratio;
        }
        else
            t[field] = n; }, 'Resized item', i.id + ':size:' + field);
    }
    finally {
        sizingInput = null;
    } const current = chosen()[0]; if (current)
        for (const other of document.querySelectorAll('[data-size]'))
            if (other !== el)
                other.value = Math.round(current[other.dataset.size] * 100) / 100; }
    $('inspector').addEventListener('pointerup', e => { if (e.target.matches('[data-size],[data-angle]'))
        store.endGroup(); });
    // Optional image compression. Source files are immutable; only explicit cleanup deletes assets.
    const compressionPresets = { original: { label: 'Original', edge: Infinity, quality: 1 }, balanced: { label: 'Balanced', edge: 2560, quality: .85 }, small: { label: 'Small', edge: 1600, quality: .75 } };
    let compressionJob = null, compressionSerial = 0, storageBusy = false, reclaimPlan = null;
    function importQuality() { return Object.hasOwn(compressionPresets, settings.importQuality) ? settings.importQuality : 'original'; }
    function compressionBytes(n) { return n < 1048576 ? (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB' : fmtBytes(n); }
    async function preserveAnimation(blob) {
        if (blob.type === 'image/gif' || blob.type === 'image/avif')
            return true;
        if (blob.type === 'image/webp') {
            const bytes = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
            return String.fromCharCode(...bytes.slice(12, 16)) === 'VP8X' && !!(bytes[20] & 2);
        }
        if (blob.type === 'image/png') {
            let offset = 8;
            while (offset + 8 <= blob.size) {
                const bytes = new Uint8Array(await blob.slice(offset, offset + 8).arrayBuffer()), view = new DataView(bytes.buffer), size = view.getUint32(0), type = String.fromCharCode(...bytes.slice(4, 8));
                if (type === 'acTL')
                    return true;
                if (type === 'IDAT' || type === 'IEND')
                    return false;
                if (size > blob.size - offset - 12)
                    return true;
                offset += 12 + size;
            }
        }
        return false;
    }
    async function compressBlob(blob, preset) {
        if (!compressionPresets[preset] || preset === 'original' || await preserveAnimation(blob))
            return null;
        const url = URL.createObjectURL(blob);
        try {
            const img = await decode(url), nw = img.naturalWidth, nh = img.naturalHeight;
            if (nw * nh > 60000000)
                throw Error('Too large to compress here (over 60 megapixels).');
            const policy = compressionPresets[preset], scale = Math.min(1, policy.edge / Math.max(nw, nh)), canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(nw * scale));
            canvas.height = Math.max(1, Math.round(nh * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx)
                throw Error('Image encoder unavailable.');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const output = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', policy.quality));
            if (!output || output.type !== 'image/webp')
                throw Error('WebP encoding is unavailable.');
            if (output.size >= blob.size * .98)
                return null;
            return { blob: output, width: canvas.width, height: canvas.height, compression: { preset, sourceBytes: blob.size, sourceWidth: nw, sourceHeight: nh } };
        }
        finally {
            URL.revokeObjectURL(url);
        }
    }
    async function storeForImport(source) {
        const preset = importQuality();
        if (preset === 'original')
            return storeOriginal(source);
        const blob = source.handle ? await slate.drops.read(source.handle) : source.file || dataUrlBlob(source.url);
        if (!IMAGE_TYPES.test(blob.type))
            throw Error('Not an image this board can show.');
        const compressed = await compressBlob(blob, preset);
        if (!compressed)
            return storeOriginal({ file: blob });
        const asset = 'image-' + uid(), info = await slate.assets.putFile(asset, compressed.blob), url = URL.createObjectURL(compressed.blob);
        assetBytes += info.bytes;
        assetCount++;
        return { asset, url, width: compressed.width, height: compressed.height, file: true, compression: compressed.compression };
    }
    async function storedImageBlob(item) { const blob = item.file ? await slate.assets.getFile(item.asset) : dataUrlBlob(await slate.assets.get(item.asset)); if (!blob)
        throw Error('Stored image is missing.'); return blob; }
    function releaseCompressionUrls(job) { for (const url of job?.urls || [])
        URL.revokeObjectURL(url); if (job)
        job.urls = []; }
    function openStorage() { if (!FILES)
        return help(); if (busy || storageBusy)
        return toast('Wait for the current image operation to finish.'); $('view-menu').hidden = true; lastFocus = document.activeElement; $('storage-modal').hidden = false; $('import-quality').value = importQuality(); $('compression-quality').value = importQuality() === 'small' ? 'small' : 'balanced'; $('compression-result').hidden = true; $('compression-applied').hidden = true; $('reclaim-confirm').hidden = true; $('compression-apply').hidden = true; $('compression-progress').textContent = ''; compressionJob = null; reclaimPlan = null; $('import-quality').focus(); void refreshStorageTotal(); }
    async function refreshStorageTotal() { await storage(); $('storage-total').textContent = $('storage').textContent; }
    function closeStorage() { if (storageBusy)
        return toast('Finishing the current storage operation…'); if (compressionJob)
        compressionJob.cancelled = true; releaseCompressionUrls(compressionJob); compressionJob = null; $('storage-modal').hidden = true; lastFocus?.focus(); }
    function setStorageBusy(on) { storageBusy = on; busy = on; $('compression-analyze').disabled = on; $('compression-quality').disabled = on; $('compression-apply').disabled = on; $('reclaim-prepare').disabled = on; $('reclaim-remove').disabled = on; render(); }
    function boardSignature() { return JSON.stringify(data()); }
    async function analyzeCompression() {
        if (busy || storageBusy || store.isLocked())
            return toast('Finish the current edit or load the latest board first.');
        releaseCompressionUrls(compressionJob);
        const job = { id: ++compressionSerial, preset: $('compression-quality').value, baseline: boardSignature(), plans: [], skipped: 0, failures: [], before: 0, after: 0, index: 0, urls: [], cancelled: false };
        compressionJob = job;
        busy = true;
        $('compression-result').hidden = true;
        $('compression-applied').hidden = true;
        $('reclaim-confirm').hidden = true;
        $('compression-apply').hidden = true;
        $('compression-analyze').disabled = true;
        $('compression-quality').disabled = true;
        render();
        const sources = [...new Map(items().filter(i => i.type === 'image').map(i => [i.asset, i])).values()];
        try {
            const textSizes = new Map((await slate.assets.list()).map(i => [i.name, i.bytes]));
            for (let n = 0; n < sources.length; n++) {
                if (job.cancelled)
                    break;
                const i = sources[n];
                $('compression-progress').textContent = 'Checking image ' + (n + 1) + ' of ' + sources.length + '…';
                let countedBefore = 0;
                try {
                    const blob = await storedImageBlob(i), before = i.file ? blob.size : textSizes.get(i.asset) ?? blob.size;
                    job.before += before;
                    countedBefore = before;
                    if (i.compression?.preset === job.preset || (i.compression?.preset === 'small' && job.preset === 'balanced')) {
                        job.after += before;
                        job.skipped++;
                        continue;
                    }
                    const output = await compressBlob(blob, job.preset);
                    if (job.cancelled)
                        break;
                    if (!output) {
                        job.after += before;
                        job.skipped++;
                        continue;
                    }
                    job.after += output.blob.size;
                    job.plans.push({ item: clone(i), before, after: output.blob.size, width: output.width, height: output.height });
                }
                catch (e) {
                    job.after += countedBefore;
                    job.failures.push((i.label || 'Image') + ': ' + (e.message || e.code || e));
                }
            }
            if (job.cancelled)
                return;
            $('compression-progress').textContent = '';
            $('compression-result').hidden = false;
            $('compression-summary').textContent = job.plans.length ? compressionBytes(job.before) + ' → ' + compressionBytes(job.after) + ' · ' + compressionBytes(job.before - job.after) + ' smaller' : 'No smaller copies needed.';
            $('compression-details').textContent = job.plans.length + ' unique image' + (job.plans.length === 1 ? '' : 's') + ' can be compressed. ' + job.skipped + ' left unchanged.' + (job.failures.length ? ' ' + job.failures.length + ' could not be checked.' : '');
            $('compression-errors').textContent = job.failures.join('\n');
            $('compression-compare').hidden = !job.plans.length;
            $('compression-apply').hidden = !job.plans.length;
            $('compression-apply').disabled = !job.plans.length;
            if (job.plans.length)
                await showCompressionSample(0);
        }
        catch (e) {
            $('compression-progress').textContent = 'Could not check image storage: ' + (e.message || e.code || e);
        }
        finally {
            busy = false;
            $('compression-analyze').disabled = false;
            $('compression-quality').disabled = false;
            render();
        }
    }
    async function showCompressionSample(index) {
        const job = compressionJob;
        if (!job?.plans.length || job.cancelled)
            return;
        job.index = (index + job.plans.length) % job.plans.length;
        const sample = job.plans[job.index], token = ++compressionSerial;
        job.sampleToken = token;
        $('compression-sample-label').textContent = 'Loading comparison…';
        try {
            const original = await storedImageBlob(sample.item), compressed = await compressBlob(original, job.preset);
            if (compressionJob !== job || job.cancelled || job.sampleToken !== token)
                return;
            if (!compressed)
                throw Error('This image no longer needs compression.');
            releaseCompressionUrls(job);
            job.urls = [URL.createObjectURL(original), URL.createObjectURL(compressed.blob)];
            $('compression-before').src = job.urls[0];
            $('compression-after').src = job.urls[1];
            $('compression-sample-label').textContent = (job.index + 1) + ' / ' + job.plans.length + ' · ' + (sample.item.label || 'Untitled image');
            $('compression-before-label').textContent = 'Current · ' + compressionBytes(sample.before) + ' · ' + sample.item.nw + ' × ' + sample.item.nh;
            $('compression-after-label').textContent = compressionPresets[job.preset].label + ' · ' + compressionBytes(sample.after) + ' · ' + sample.width + ' × ' + sample.height;
        }
        catch (e) {
            if (compressionJob === job)
                $('compression-sample-label').textContent = 'Comparison unavailable: ' + (e.message || e.code || e);
        }
    }
    async function applyCompression() {
        const job = compressionJob;
        if (!job?.plans.length || busy || storageBusy)
            return;
        if (store.isLocked() || boardSignature() !== job.baseline)
            return toast('The board changed. Preview compression again before applying.');
        const created = [], replacements = new Map();
        let accepted = false;
        setStorageBusy(true);
        try {
            for (let n = 0; n < job.plans.length; n++) {
                $('compression-progress').textContent = 'Saving smaller copy ' + (n + 1) + ' of ' + job.plans.length + '…';
                const plan = job.plans[n], blob = await storedImageBlob(plan.item), output = await compressBlob(blob, job.preset);
                if (!output)
                    throw Error('An image changed. Preview compression again.');
                const asset = 'image-' + uid();
                await slate.assets.putFile(asset, output.blob);
                created.push(asset);
                assets.set(asset, URL.createObjectURL(output.blob));
                replacements.set(plan.item.asset, { asset, nw: output.width, nh: output.height, file: true, compression: output.compression });
            }
            if (store.isLocked() || boardSignature() !== job.baseline)
                throw Error('The board changed while compression was saving. Your board was left unchanged.');
            accepted = commit(v => { for (const i of v.items) {
                const replacement = replacements.get(i.asset);
                if (i.type === 'image' && replacement)
                    Object.assign(i, replacement);
            } }, 'Compressed image copies');
            if (!accepted)
                throw Error('Could not apply compressed copies.');
            $('compression-apply').hidden = true;
            $('compression-applied').hidden = false;
            $('compression-progress').textContent = 'Compressed copies applied. Layout, crops and labels are unchanged.';
            toast('Compressed images. Undo restores the originals.');
        }
        catch (e) {
            $('compression-progress').textContent = 'Compression could not finish: ' + (e.message || e.code || e);
        }
        finally {
            if (!accepted)
                for (const name of created) {
                    await slate.assets.removeFile(name).catch(() => { });
                    const url = assets.get(name);
                    if (url?.startsWith('blob:'))
                        URL.revokeObjectURL(url);
                    assets.delete(name);
                }
            setStorageBusy(false);
            await refreshStorageTotal();
        }
    }
    async function prepareReclaim() {
        if (busy || storageBusy || store.isLocked())
            return toast('Load the latest board before cleaning up.');
        try {
            const all = [...await slate.assets.files(), ...await slate.assets.list()], keep = referenced([data()]), unused = all.filter(i => !keep.has(i.name));
            reclaimPlan = { baseline: boardSignature(), keep: [...keep], count: unused.length, bytes: unused.reduce((n, i) => n + i.bytes, 0) };
            if (!unused.length) {
                $('reclaim-description').textContent = 'No unused images to remove.';
                $('reclaim-remove').hidden = true;
            }
            else {
                $('reclaim-description').textContent = 'Remove ' + unused.length + ' unused image' + (unused.length === 1 ? '' : 's') + ' and free ' + compressionBytes(reclaimPlan.bytes) + '? This includes originals kept for Undo. Undo and Redo history will be cleared. This cannot be undone.';
                $('reclaim-remove').hidden = false;
            }
            $('reclaim-confirm').hidden = false;
        }
        catch (e) {
            toast('Could not check unused images: ' + (e.message || e.code || e));
        }
    }
    async function removeUnusedOriginals() {
        const plan = reclaimPlan;
        if (!plan || !plan.count || busy || storageBusy)
            return;
        if (store.isLocked() || boardSignature() !== plan.baseline)
            return toast('The board changed. Check unused images again.');
        // Rebuild history only from the host's echoed current state, never an older save.
        if (JSON.stringify(slate.readState().referenceBoard?.value) !== plan.baseline)
            return toast('The board is still saving. Try again in a moment.');
        setStorageBusy(true);
        let started = false;
        try {
            started = true;
            const result = await slate.assets.prune(plan.keep);
            for (const name of result.removed) {
                const url = assets.get(name);
                if (url?.startsWith('blob:'))
                    URL.revokeObjectURL(url);
                assets.delete(name);
            }
            $('compression-progress').textContent = 'Freed ' + compressionBytes(result.freedBytes) + '. Unused originals removed; Undo history cleared.';
            $('reclaim-confirm').hidden = true;
            toast('Freed ' + compressionBytes(result.freedBytes) + ' of image storage.');
        }
        catch (e) {
            $('compression-progress').textContent = 'Cleanup failed: ' + (e.message || e.code || e);
        }
        finally {
            if (started) {
                store.destroy();
                store = makeStore();
                hasEdited = false;
            }
            setStorageBusy(false);
            await refreshStorageTotal();
            reclaimPlan = null;
        }
    }
    $('image-storage').onclick = openStorage;
    $('import-quality').onchange = e => { settings.importQuality = Object.hasOwn(compressionPresets, e.target.value) ? e.target.value : 'original'; slate.writeState('referenceSettings', settings); toast('New imports: ' + compressionPresets[importQuality()].label); };
    $('compression-analyze').onclick = analyzeCompression;
    $('compression-apply').onclick = applyCompression;
    $('compression-quality').onchange = () => { releaseCompressionUrls(compressionJob); compressionJob = null; $('compression-result').hidden = true; $('compression-apply').hidden = true; $('compression-progress').textContent = 'Preview this quality setting before applying.'; };
    $('compression-prev').onclick = () => showCompressionSample((compressionJob?.index || 0) - 1);
    $('compression-next').onclick = () => showCompressionSample((compressionJob?.index || 0) + 1);
    $('reclaim-prepare').onclick = prepareReclaim;
    $('reclaim-remove').onclick = removeUnusedOriginals;
    $('reclaim-cancel').onclick = () => { $('reclaim-confirm').hidden = true; reclaimPlan = null; };
    // Inspector edits commit in typing groups, so Undo restores a whole edit.
    $('inspector').addEventListener('input', e => { const el = e.target; if (el.dataset.size) {
        resizeFromInput(el);
        return;
    } if (el.hasAttribute('data-angle')) {
        setRotation(el.valueAsNumber, el);
        return;
    } if (el.dataset.edit) {
        const id = el.dataset.item, key = el.dataset.edit;
        commit(v => { const i = v.items.find(i => i.id === id); if (i && !i.locked)
            i[key] = el.value; }, 'Edited ' + key, id + ':' + key);
    }
    else if (el.hasAttribute('data-opacity')) {
        const i = chosen()[0];
        if (i && !i.locked)
            commit(v => { v.items.find(x => x.id === i.id).opacity = Number(el.value) / 100; }, 'Changed opacity', i.id + ':opacity');
    } });
    $('inspector').addEventListener('change', e => { const el = e.target; if (el.hasAttribute('data-angle')) {
        setRotation(el.valueAsNumber, el);
        const i = chosen()[0];
        if (i)
            el.value = Math.round(normalizedAngle(angle(i)) * 10) / 10;
        return;
    } if (el.hasAttribute('data-note-font')) {
        if (Object.hasOwn(noteFonts, el.value))
            editNoteFormat('font', el.value);
        return;
    } if (el.hasAttribute('data-note-font-size')) {
        const n = Number(el.value);
        if (Number.isFinite(n) && n >= 8 && n <= 240)
            editNoteFormat('fontSize', n);
        else
            renderInspector();
        return;
    } if (el.dataset.size) {
        resizeFromInput(el);
        const i = chosen()[0];
        if (i)
            el.value = Math.round(i[el.dataset.size] * 100) / 100;
    } });
    $('inspector').addEventListener('focusout', () => store.endGroup());
    $('board-title').addEventListener('input', e => commit(v => { v.title = e.target.value; }, 'Renamed board', 'board-title'));
    $('board-title').addEventListener('blur', () => store.endGroup());
    document.addEventListener('click', e => { const b = e.target.closest('button'); if (!b)
        return; if (b.hasAttribute('data-set-angle'))
        return setRotation(Number(b.dataset.setAngle)); if (b.dataset.noteAlign)
        return editNoteFormat('align', b.dataset.noteAlign); if (b.dataset.noteValign)
        return editNoteFormat('valign', b.dataset.noteValign); if (b.dataset.fontStep) {
        const i = chosen()[0];
        if (i)
            editNoteFormat('fontSize', clamp(noteFormat(i).fontSize + Number(b.dataset.fontStep), 8, 240));
        return;
    } if (b.dataset.setting) {
        settings[b.dataset.setting] = !settings[b.dataset.setting];
        slate.writeState('referenceSettings', settings);
        render();
        return;
    } if (b.dataset.tool)
        return setMode(b.dataset.tool); if (b.dataset.action) {
        operate(b.dataset.action);
        $('arrange-menu').hidden = true;
        $('arrange-toggle').setAttribute('aria-expanded', 'false');
        return;
    } if (b.dataset.command)
        return operate(b.dataset.command); if (b.dataset.layer) {
        selectItem(b.dataset.layer, { add: e.shiftKey, single: e.altKey });
        fit(chosen());
        return;
    } if (b.dataset.color) {
        commit(v => v.items.forEach(i => { if (selected.has(i.id) && !i.locked && i.type === 'note')
            i.color = b.dataset.color; }), 'Changed note color');
        return;
    } if (b.dataset.close) {
        if (b.dataset.close === 'storage-modal') {
            closeStorage();
            return;
        }
        if (b.dataset.close === 'crop-modal')
            cancelCrop();
        else {
            $(b.dataset.close).hidden = true;
            lastFocus?.focus();
        }
        return;
    } if (b.id === 'close-details')
        togglePanel(false); });
    $('load-latest').onclick = loadLatest;
    $('keep-mine').hidden = !store.keepMine;
    $('keep-mine').onclick = keepMine;
    $('focus-prev').onclick = () => stepFocus(-1);
    $('focus-next').onclick = () => stepFocus(1);
    $('focus-close').onclick = exitFocus;
    $('arrange-gap').onchange = e => { const n = Number(e.target.value); if (Number.isFinite(n)) {
        settings.gap = clamp(n, 0, 300);
        slate.writeState('referenceSettings', settings);
    } renderSettings(); };
    $('view-toggle').onclick = () => { $('view-menu').hidden = !$('view-menu').hidden; $('view-toggle').setAttribute('aria-expanded', String(!$('view-menu').hidden)); };
    document.addEventListener('pointerdown', e => { if (!e.target.closest('#view-menu,#view-toggle')) {
        $('view-menu').hidden = true;
        $('view-toggle').setAttribute('aria-expanded', 'false');
    } });
    $('import').onclick = chooseFiles;
    $('empty-import').onclick = chooseFiles;
    $('paste').onclick = pasteImage;
    $('empty-paste').onclick = pasteImage;
    $('note').onclick = addNote;
    $('add-note').onclick = addNote;
    $('undo').onclick = () => store.undo();
    $('redo').onclick = () => store.redo();
    $('crop').onclick = openCrop;
    $('fit').onclick = () => fit();
    $('fit-selection').onclick = () => fit(chosen());
    $('zoom-in').onclick = () => zoom(cam.z * 1.2);
    $('zoom-out').onclick = () => zoom(cam.z / 1.2);
    $('zoom-value').onclick = () => zoom(1);
    $('grid').onclick = () => { gridOn = !gridOn; $('grid').setAttribute('aria-pressed', String(gridOn)); slate.writeState('referenceGrid', gridOn); drawCamera(); };
    $('details-toggle').onclick = () => togglePanel();
    $('arrange-toggle').onclick = () => { $('arrange-menu').hidden = !$('arrange-menu').hidden; $('arrange-toggle').setAttribute('aria-expanded', String(!$('arrange-menu').hidden)); };
    function help() { lastFocus = document.activeElement; $('help-modal').hidden = false; $('help-modal').querySelector('[data-close]').focus(); }
    $('help-toggle').onclick = help;
    $('storage').onclick = openStorage;
    for (const el of document.querySelectorAll('.board-files'))
        el.hidden = !FILES;
    $('export-board').onclick = exportBoard;
    $('import-board').onclick = importBoard;
    $('cleanup-images').onclick = cleanupImages;
    document.addEventListener('pointerdown', e => { if (!e.target.closest('#arrange-menu,#arrange-toggle')) {
        $('arrange-menu').hidden = true;
        $('arrange-toggle').setAttribute('aria-expanded', 'false');
    } });
    document.addEventListener('keydown', e => { const typing = e.target.closest('input,textarea,select,[contenteditable="true"]'), modal = [...document.querySelectorAll('.modal')].find(x => !x.hidden); if (modal) {
        if (e.key === 'Escape') {
            e.preventDefault();
            if (modal.id === 'crop-modal')
                cancelCrop();
            else if (modal.id === 'storage-modal')
                closeStorage();
            else {
                modal.hidden = true;
                lastFocus?.focus();
            }
        }
        if (e.key === 'Tab') {
            const controls = [...modal.querySelectorAll('button:not(:disabled),select')].filter(x => !x.hidden), first = controls[0], last = controls.at(-1);
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            }
            else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }
        return;
    } if (typing)
        return; const key = e.key.toLowerCase(), cmd = e.ctrlKey || e.metaKey; if (focusView && ['escape', 'arrowleft', 'arrowright', 'enter'].includes(key)) {
        e.preventDefault();
        if (key === 'escape' || key === 'enter')
            exitFocus();
        else
            stepFocus(key === 'arrowleft' ? -1 : 1);
        return;
    } if (key === 'enter' && chosen().length === 1) {
        e.preventDefault();
        const i = chosen()[0];
        if (i.type === 'image')
            enterFocus(i.id);
        else {
            togglePanel(true);
            document.querySelector('[data-edit="label"]')?.focus();
        }
        return;
    } if (key === ' ') {
        e.preventDefault();
        space = true;
        setMode(mode);
        return;
    } if (key === 'escape') {
        cancelGesture();
        selected.clear();
        render();
        return;
    } if (cmd && key === 'a') {
        e.preventDefault();
        selected = new Set(items().map(i => i.id));
        render();
        return;
    } if (cmd && key === 'z') {
        e.preventDefault();
        cancelGesture();
        e.shiftKey ? store.redo() : store.undo();
        return;
    } if (cmd && key === 'y') {
        e.preventDefault();
        cancelGesture();
        store.redo();
        return;
    } if (cmd && key === 'd') {
        e.preventDefault();
        operate('duplicate');
        return;
    } if (cmd && key === 'g') {
        e.preventDefault();
        operate(e.shiftKey ? 'ungroup' : 'group');
        return;
    } if (cmd && key === 'v') {
        e.preventDefault();
        void pasteImage();
        return;
    } if (cmd && (key === 'i' || key === 'o')) {
        e.preventDefault();
        chooseFiles();
        return;
    } if (cmd)
        return; if (focusView)
        return; if (key === 'v')
        setMode('select');
    else if (key === 'h')
        setMode('pan');
    else if (key === 'c')
        openCrop();
    else if (key === 'n')
        addNote();
    else if (key === 'f') {
        e.preventDefault();
        fit(e.shiftKey ? chosen() : items());
    }
    else if (key === 'p')
        operate('pack');
    else if (key === 'delete' || key === 'backspace') {
        e.preventDefault();
        operate('delete');
    }
    else if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
        e.preventDefault();
        const delta = e.shiftKey ? 10 : 1;
        commit(v => v.items.forEach(i => { if (selected.has(i.id) && !i.locked) {
            i.x += key === 'arrowleft' ? -delta : key === 'arrowright' ? delta : 0;
            i.y += key === 'arrowup' ? -delta : key === 'arrowdown' ? delta : 0;
        } }), 'Nudged selection', 'nudge');
    }
    else if (key === '?')
        help(); });
    document.addEventListener('keyup', e => { if (e.key === ' ') {
        space = false;
        setMode(mode);
    } if (e.key.startsWith('Arrow'))
        store.endGroup(); });
    new ResizeObserver(() => { drawSelection(); if (cropEdit)
        drawCrop(); }).observe(stage);
    slate.on('visibility', () => { });
    slate.loadFonts(['Instrument Sans', 'Instrument Serif', 'Geist Mono', 'Fraunces', 'Space Grotesk', 'Patrick Hand']).catch(() => { });
    if (window.innerWidth > 1050)
        togglePanel(true);
    render();
    drawCamera();
    void storage();
})();
