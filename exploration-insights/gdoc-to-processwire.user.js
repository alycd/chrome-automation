// ==UserScript==
// @name         Google Doc to ProcessWire
// @version      1.5
// @description  Copy a Google Doc, with its images, into a ProcessWire page's Body field. It never saves or publishes.
// @match        https://docs.google.com/document/d/*
// @match        http://localhost:8080/processwire/page/edit/*
// @match        https://explorationinsights.com/admin/page/edit/*
// @updateURL    https://raw.githubusercontent.com/alycd/chrome-automation/main/exploration-insights/gdoc-to-processwire.user.js
// @downloadURL  https://raw.githubusercontent.com/alycd/chrome-automation/main/exploration-insights/gdoc-to-processwire.user.js
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      docs.google.com
// @connect      googleusercontent.com
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  const KEY = 'gdoc_payload';
  // Field names differ between sites: the first one found on the page is used.
  const BODY_FIELDS = ['content__body', 'body'];
  const IMAGE_FIELDS = ['page_images', 'images'];
  const bodyId = () => BODY_FIELDS.map(f => 'Inputfield_' + f).find(id => document.getElementById(id));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function button(label, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:999999;padding:12px 18px;background:#f5b800;color:#000;border:0;border-radius:8px;font:600 14px sans-serif;cursor:pointer';
    b.onclick = async () => {
      b.disabled = true;
      try { await onClick(t => { b.textContent = t; }); }
      catch (e) { console.error(e); b.textContent = label; alert('Google Doc to ProcessWire: ' + e.message); }
      b.disabled = false;
    };
    document.body.appendChild(b);
  }

  /* ---------- Google Doc side ---------- */
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\u00a0/g, '&nbsp;');
  const unwrap = h => {
    const m = h.match(/^https?:\/\/www\.google\.com\/url\?q=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : h;
  };

  function convert(root) {
    const imgs = [];
    const inline = (el, heading) => {
      const runs = [];
      const walk = (n, href) => {
        if (n.nodeType === 3) {
          const s = getComputedStyle(n.parentElement);
          runs.push({ t: esc(n.textContent), href, b: !heading && +s.fontWeight >= 600, i: s.fontStyle === 'italic' });
        } else if (n.tagName === 'IMG') {
          imgs.push(n);
          runs.push({ t: '[Image ' + imgs.length + ']', href });
        } else if (n.tagName === 'BR') {
          runs.push({ t: '<br>', href });
        } else if (n.nodeType === 1) {
          const h = n.tagName === 'A' && n.getAttribute('href') ? unwrap(n.getAttribute('href')) : href;
          n.childNodes.forEach(c => walk(c, h));
        }
      };
      el.childNodes.forEach(c => walk(c, null));
      const merged = [];
      for (const r of runs) {
        const p = merged[merged.length - 1];
        if (p && p.href === r.href && !!p.b === !!r.b && !!p.i === !!r.i) p.t += r.t;
        else merged.push({ ...r });
      }
      let html = '', open = null, buf = '';
      const flush = () => {
        if (!buf) return;
        if (open) {
          const top = /back to top/i.test(buf.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' '));
          html += '<a href="' + (top ? '#' : esc(open)) + '">' + buf + '</a>';
        } else html += buf;
        buf = '';
      };
      for (const r of merged) {
        if (r.href !== open) { flush(); open = r.href; }
        let t = r.t;
        if (r.i) t = '<em>' + t + '</em>';
        if (r.b) t = '<strong>' + t + '</strong>';
        buf += t;
      }
      flush();
      return html;
    };
    const blank = h => !h.replace(/<br>|&nbsp;|<\/?(strong|em|a)[^>]*>|\s/g, '');
    const level = l => +((l.className.match(/lst-kix_\w+-(\d)/) || [])[1] || 0);
    const list = lists => {
      let html = '';
      const stack = [];
      const close = () => { html += '</li></' + stack.pop().tag + '>'; };
      for (const l of lists) {
        const d = level(l), tag = l.tagName.toLowerCase();
        for (const li of l.children) {
          while (stack.length && stack[stack.length - 1].d > d) close();
          const top = stack[stack.length - 1];
          if (top && top.d === d && top.tag === tag) html += '</li>';
          else {
            if (top && top.d === d) close();
            html += '<' + tag + '>';
            stack.push({ d, tag });
          }
          html += '<li>' + inline(li);
        }
      }
      while (stack.length) close();
      return html;
    };
    const blocks = parent => {
      let html = '';
      const k = [...parent.children];
      for (let i = 0; i < k.length; i++) {
        const e = k[i], tag = e.tagName;
        if (tag === 'UL' || tag === 'OL') {
          const group = [e];
          while (k[i + 1] && /^(UL|OL)$/.test(k[i + 1].tagName)) group.push(k[++i]);
          html += list(group);
        } else if (tag === 'TABLE') {
          html += '<table style="width: 100%;"><tbody>' + [...e.rows].map(r => '<tr>' + [...r.cells].map(c =>
            '<td' + (c.colSpan > 1 ? ' colspan="' + c.colSpan + '"' : '') + (c.rowSpan > 1 ? ' rowspan="' + c.rowSpan + '"' : '') +
            ' style="vertical-align: top;">' + blocks(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
        } else if (tag === 'HR') html += '<hr>';
        else if (/^(P|H[1-6])$/.test(tag)) {
          const head = tag !== 'P', h = inline(e, head);
          const t = tag === 'H1' ? 'h2' : /^H[4-6]$/.test(tag) ? 'h3' : tag.toLowerCase();
          if (!blank(h)) html += '<' + t + (head && e.id ? ' id="' + e.id + '"' : '') + '>' + h + '</' + t + '>';
        } else html += blocks(e);
      }
      return html;
    };
    return { html: blocks(root), imgs };
  }

  const getBlob = url => new Promise((resolve, reject) => GM_xmlhttpRequest({
    method: 'GET', url, responseType: 'blob', timeout: 60000,
    onload: r => r.status === 200 ? resolve(r.response) : reject(new Error('Image download failed: HTTP ' + r.status)),
    onerror: () => reject(new Error('Image download failed')),
    ontimeout: () => reject(new Error('Image download timed out'))
  }));
  const toDataURL = blob => new Promise(resolve => {
    const f = new FileReader();
    f.onload = () => resolve(f.result);
    f.readAsDataURL(blob);
  });

  async function grab(status) {
    const root = document.querySelector('.doc-content');
    if (!root) throw new Error('Could not find the document text.');
    status('Reading text…');
    const { html, imgs } = convert(root);
    const images = [];
    for (const [i, im] of imgs.entries()) {
      status('Image ' + (i + 1) + ' of ' + imgs.length + '…');
      const blob = await getBlob(im.src);
      if (!/^image\/(png|jpeg|gif)$/.test(blob.type)) throw new Error('Image ' + (i + 1) + ' has unsupported type ' + blob.type);
      images.push({ data: await toDataURL(blob), type: blob.type, w: im.naturalWidth, h: im.naturalHeight });
    }
    const title = document.title;
    const issue = (title.match(/No\.?\s*(\d+)/i) || [])[1] || String(Date.now());
    await GM_setValue(KEY, { title, issue, html, images });
    status('Copied ' + images.length + ' images ✓ Now open ProcessWire');
  }

  /* ---------- ProcessWire side ---------- */
  // Returns a common get/set wrapper for TinyMCE or CKEditor, or null if neither is running on the field.
  function findEditor(id) {
    const tiny = unsafeWindow.tinymce && unsafeWindow.tinymce.get(id);
    if (tiny && tiny.initialized !== false) return {
      get: () => tiny.getContent(),
      set: async html => { tiny.setContent(html); tiny.save(); tiny.setDirty(true); }
    };
    const ck = unsafeWindow.CKEDITOR && unsafeWindow.CKEDITOR.instances[id];
    if (ck && ck.status === 'ready') return {
      get: () => ck.getData(),
      set: html => new Promise(done => ck.setData(html, { callback: () => { ck.updateElement(); done(); } }))
    };
    return null;
  }

  // Editors can start late, only once the field is open and on screen.
  async function waitForEditor(id, status) {
    let ed = findEditor(id);
    if (ed) return ed;
    status('Opening the Body field…');
    const el = document.getElementById(id);
    const header = el.closest('.Inputfield.InputfieldStateCollapsed')?.querySelector('.InputfieldHeader');
    if (header) header.click();
    for (let i = 0; i < 20 && !ed; i++) {
      (el.closest('.Inputfield') || el).scrollIntoView({ block: 'center' });
      await sleep(500);
      ed = findEditor(id);
    }
    if (ed) return ed;
    throw new Error('No editor running on ' + id + ' (element: ' + el.tagName +
      ', TinyMCE: ' + (unsafeWindow.tinymce ? 'loaded' : 'no') + ', CKEditor: ' + (unsafeWindow.CKEDITOR ? 'loaded' : 'no') +
      '). Click inside the Body field, then try again.');
  }

  async function insert(status) {
    const p = await GM_getValue(KEY);
    if (!p) throw new Error('Nothing copied yet. Click "Grab doc" on the Google Doc first.');
    const ed = await waitForEditor(bodyId(), status);
    const wrap = IMAGE_FIELDS.map(f => document.getElementById('wrap_Inputfield_' + f)).find(Boolean);
    const input = wrap && wrap.querySelector('input[type=file]');
    if (p.images.length && !input) throw new Error('Images field not found.');
    const old = ed.get();
    if (!confirm('Insert "' + p.title + '" with ' + p.images.length + ' images?' +
      (old ? '\n\nThe Body already has content. OK will REPLACE it.' : ''))) return status('Insert doc');

    const name = new RegExp('/issue-' + p.issue + '-(\\d+)\\.(png|jpe?g|gif)$', 'i');
    const uploaded = () => {
      const map = {};
      if (wrap) wrap.querySelectorAll('img').forEach(img => {
        const path = new URL(img.dataset.original || img.src, location.href).pathname;
        const m = path.match(name);
        if (m) map[+m[1]] = path;
      });
      return map;
    };

    const have = uploaded();
    const max = +(wrap?.querySelector('[data-maxfilesize]')?.dataset.maxfilesize || Infinity);
    const dt = new DataTransfer();
    const big = [];
    p.images.forEach((im, i) => {
      if (have[i + 1]) return;
      const bytes = Uint8Array.from(atob(im.data.split(',')[1]), c => c.charCodeAt(0));
      if (bytes.length > max) return big.push(i + 1);
      const ext = im.type === 'image/png' ? 'png' : im.type === 'image/gif' ? 'gif' : 'jpg';
      dt.items.add(new File([bytes], 'issue-' + p.issue + '-' + String(i + 1).padStart(2, '0') + '.' + ext, { type: im.type }));
    });
    if (dt.files.length) {
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const want = p.images.length - big.length;
    let map = uploaded(), last = -1, stalled = 0;
    while (Object.keys(map).length < want) {
      const n = Object.keys(map).length;
      status('Uploading ' + n + ' of ' + want + '…');
      stalled = n === last ? stalled + 1 : 0;
      last = n;
      if (stalled > 60) throw new Error('Uploads stopped at ' + n + ' of ' + want + '. Body not changed. Click again to retry the missing ones.');
      await sleep(1000);
      map = uploaded();
    }

    const html = p.html.replace(/\[Image (\d+)\]/g, (marker, n) => {
      const im = p.images[n - 1];
      return map[n] ? '<img class="align_center" src="' + map[n] + '" alt="" width="800" height="' + Math.round(im.h * 800 / im.w) + '">' : marker;
    });
    await ed.set(html);

    const narrow = p.images.map((im, i) => im.w < 800 ? (i + 1) + ' (' + im.w + 'px)' : null).filter(Boolean);
    status('Inserted ✓ Review, then Save');
    alert('Inserted ' + Object.keys(map).length + ' of ' + p.images.length + ' images. Not saved yet.' +
      (big.length ? '\nToo large to upload, marker left in Body: ' + big.join(', ') : '') +
      (narrow.length ? '\nStretched to 800px: ' + narrow.join(', ') : ''));
  }

  if (location.hostname === 'docs.google.com') {
    if (location.pathname.endsWith('/mobilebasic')) button('Grab doc', grab);
    else button('Open for grabbing', () => { location.href = location.pathname.replace(/\/[^/]*$/, '/mobilebasic') + location.search; });
  } else if (bodyId()) {
    button('Insert doc', insert);
  }
})();
