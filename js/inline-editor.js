/**
 * @file
 * Inline editor for Code Block fields.
 *
 * Behaviour summary:
 *  - A floating "Edit mode" toolbar is injected on every page where at least
 *    one .cbf-host--inline-enabled element is present and the user has the
 *    "use code block field inline editor" permission.
 *  - Clicking "Edit mode" toggles edit mode for every code block on the page.
 *  - In edit mode the toolbar exposes: "Save changes", "Cancel", and
 *    "Add block" (links to the host entity edit form).
 *  - Inside each shadow root:
 *      * Every text-bearing element (h1-h6, p, span, a, li, td, figcaption,
 *        blockquote, strong, em, b, i, label, small) becomes contenteditable.
 *      * <img data-cbf-asset="KEY"> get an overlay "Replace" button; clicking
 *        it opens the Drupal modal image picker.
 *      * <a> elements get a small "Edit link" pencil icon that opens the
 *        link picker modal.
 *  - Dirty tracking: any element marked contenteditable that receives input
 *    marks its host block as dirty. The Save button is disabled unless at
 *    least one block is dirty.
 *  - Saving collects the (potentially modified) HTML of every dirty block
 *    and POSTs it to /admin/code-block-field/inline-save.
 */
(function (Drupal, once) {
  'use strict';

  const TEXT_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, span, a, li, td, th, figcaption, blockquote, strong, em, b, i, u, s, label, small, div';
  // Elements that should never be made editable on their own (their children
  // are edited individually).
  const SKIP_TEXT_SELECTOR = 'html, head, body, script, style, iframe, video, audio, canvas, svg';

  const state = {
    active: false,
    dirty: new Set(),
  };

  function getInstanceId(host) {
    return host.getAttribute('data-cbf-instance');
  }

  function getRegistryEntry(host) {
    return window.codeBlockFieldRegistry[getInstanceId(host)];
  }

  // Reads the colour palette from drupalSettings (populated by the field
  // formatter) and writes it as CSS custom properties on the toolbar element
  // and on <body> so that all CB rules can pick them up.
  function applyColors() {
    const colors = (drupalSettings && drupalSettings.code_block_field && drupalSettings.code_block_field.colors) || {};
    const toolbar = document.querySelector('.cbf-inline-toolbar');
    const map = {
      '--cbf-toolbar-bg': colors.toolbar_bg,
      '--cbf-toolbar-accent': colors.toolbar_accent,
      '--cbf-edit-outline': colors.edit_outline,
      '--cbf-dirty-outline': colors.dirty_outline,
      '--cbf-focus-outline': colors.focus_outline,
    };
    Object.keys(map).forEach(function (key) {
      if (!map[key]) {
        return;
      }
      if (toolbar) {
        toolbar.style.setProperty(key, map[key]);
      }
      document.body.style.setProperty(key, map[key]);
    });
  }

  function buildToolbar() {
    if (document.querySelector('.cbf-inline-toolbar')) {
      return;
    }
    const toolbar = document.createElement('div');
    toolbar.className = 'cbf-inline-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.innerHTML = `
      <div class="cbf-inline-toolbar__brand">
        <span class="cbf-inline-toolbar__dot"></span>
        Code Block
      </div>
      <button type="button" class="cbf-inline-toolbar__btn cbf-inline-toolbar__btn--primary cbf-js-toggle" aria-pressed="false">
        ${Drupal.t('Режим редактирования')}
      </button>
      <button type="button" class="cbf-inline-toolbar__btn cbf-js-save" disabled>
        ${Drupal.t('Сохранить')}
      </button>
      <button type="button" class="cbf-inline-toolbar__btn cbf-js-cancel" disabled>
        ${Drupal.t('Отмена')}
      </button>
      <span class="cbf-inline-toolbar__hint"></span>
    `;
    document.body.appendChild(toolbar);

    toolbar.querySelector('.cbf-js-toggle').addEventListener('click', onToggle);
    toolbar.querySelector('.cbf-js-save').addEventListener('click', onSave);
    toolbar.querySelector('.cbf-js-cancel').addEventListener('click', onCancel);

    applyColors();
  }

  function setHint(text) {
    const el = document.querySelector('.cbf-inline-toolbar__hint');
    if (el) {
      el.textContent = text || '';
    }
  }

  function updateSaveButton() {
    const btn = document.querySelector('.cbf-js-save');
    if (btn) {
      btn.disabled = state.dirty.size === 0;
    }
  }

  function onToggle() {
    state.active = !state.active;
    const toggleBtn = document.querySelector('.cbf-js-toggle');
    const cancelBtn = document.querySelector('.cbf-js-cancel');
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', String(state.active));
      toggleBtn.classList.toggle('is-active', state.active);
    }
    if (cancelBtn) {
      cancelBtn.disabled = !state.active;
    }
    document.body.classList.toggle('cbf-inline-editing', state.active);

    document.querySelectorAll('.cbf-host--inline-enabled.cbf-host--mounted').forEach(function (host) {
      if (state.active) {
        enableEditing(host);
      } else {
        disableEditing(host);
      }
    });

    setHint(state.active ? Drupal.t('Режим редактирования. Кликните по тексту для правки, по картинке — для замены. Enter в списке — новый пункт.') : '');
    updateSaveButton();
  }

  function onCancel() {
    if (state.dirty.size > 0) {
      if (!window.confirm(Drupal.t('Сбросить несохранённые изменения?'))) {
        return;
      }
    }
    state.dirty.clear();
    onToggle(); // turn edit mode off
    window.location.reload();
  }

  // CSS rules injected into each shadow root when editing is enabled.
  const SHADOW_EDIT_STYLES = `
    .cbf-editable {
      outline: 1px dashed transparent;
      outline-offset: 2px;
      transition: outline-color 0.15s ease, background-color 0.15s ease;
      cursor: text;
    }
    .cbf-editable:hover {
      outline-color: rgba(255, 138, 61, 0.55);
      background-color: rgba(255, 138, 61, 0.06);
    }
    .cbf-editable:focus {
      outline: 2px solid #0071eb;
      background-color: rgba(0, 113, 235, 0.06);
    }
    .cbf-target-highlight {
      outline: 2px solid #ff8a3d !important;
      outline-offset: 2px !important;
      background-color: rgba(255, 138, 61, 0.14) !important;
      box-shadow: 0 0 0 4px rgba(255, 138, 61, 0.22) !important;
    }
    .cbf-editable-image {
      cursor: pointer !important;
      position: relative;
      outline: 2px dashed rgba(255, 138, 61, 0.55);
      outline-offset: 2px;
      transition: outline-color 0.15s ease, opacity 0.15s ease;
    }
    .cbf-editable-image:hover {
      outline-color: #ff8a3d;
      opacity: 0.85;
    }
    .cbf-editable-image::after {
      content: "${'\\270E'} Replace";
      position: absolute;
      top: 4px;
      left: 4px;
      background: rgba(15, 17, 32, 0.9);
      color: #fff;
      font: 11px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 2px 6px;
      border-radius: 4px;
      pointer-events: none;
    }
    .cbf-editable-link {
      position: relative;
      cursor: pointer;
    }
    .cbf-link-handle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      margin-left: 4px;
      background: #ff8a3d;
      color: #fff;
      border-radius: 50%;
      font-size: 11px;
      line-height: 1;
      vertical-align: middle;
      cursor: pointer;
      opacity: 0.85;
      transition: opacity 0.15s ease, transform 0.15s ease;
    }
    .cbf-link-handle:hover {
      opacity: 1;
      transform: scale(1.1);
    }

    /* ===== WYSIWYG floating toolbar (inside shadow DOM, attached to body) ===== */
    /* The toolbar is created in the light DOM (so it can be positioned relative
       to the viewport) but visually appears above the selection. See
       showFormatToolbar() in inline-editor.js. */

    /* Image resize handles */
    .cbf-img-resizing {
      outline: 2px solid var(--cbf-edit-outline, #ff8a3d) !important;
      position: relative;
    }
    .cbf-img-resize-handle {
      position: absolute;
      width: 12px;
      height: 12px;
      background: var(--cbf-edit-outline, #ff8a3d);
      border: 2px solid #fff;
      border-radius: 50%;
      cursor: nwse-resize;
      z-index: 10;
      box-shadow: 0 1px 3px rgba(0,0,0,0.4);
    }
    .cbf-img-resize-handle--br {
      right: -6px;
      bottom: -6px;
      cursor: nwse-resize;
    }
    .cbf-img-resize-handle--bl {
      left: -6px;
      bottom: -6px;
      cursor: nesw-resize;
    }

    /* Context menu for images */
    .cbf-img-context-menu {
      position: absolute;
      background: #1e1e2e;
      color: #fff;
      border-radius: 6px;
      box-shadow: 0 6px 18px rgba(0,0,0,0.35);
      padding: 4px;
      z-index: 99998;
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      min-width: 180px;
    }
    .cbf-img-context-menu__item {
      display: block;
      width: 100%;
      padding: 6px 12px;
      background: transparent;
      color: #fff;
      border: none;
      cursor: pointer;
      border-radius: 4px;
      text-align: left;
    }
    .cbf-img-context-menu__item:hover {
      background: rgba(255,255,255,0.12);
    }
    .cbf-img-context-menu__item--danger {
      color: #ff6b6b;
    }
    .cbf-img-context-menu__sep {
      height: 1px;
      background: rgba(255,255,255,0.12);
      margin: 4px 0;
    }

    /* Alt-edit popup */
    .cbf-alt-editor {
      position: absolute;
      background: #fff;
      border: 1px solid #ccc;
      border-radius: 6px;
      padding: 8px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      z-index: 99998;
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      max-width: 320px;
    }
    .cbf-alt-editor__input {
      display: block;
      width: 100%;
      padding: 4px 8px;
      border: 1px solid #ccc;
      border-radius: 4px;
      font-size: 13px;
      margin-bottom: 6px;
      box-sizing: border-box;
    }
    .cbf-alt-editor__btn {
      padding: 4px 10px;
      background: var(--cbf-edit-outline, #ff8a3d);
      color: #fff;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: 12px;
    }

    /* "Insert image" button */
    .cbf-insert-img-btn {
      position: absolute;
      top: 4px;
      right: 4px;
      background: var(--cbf-edit-outline, #ff8a3d);
      color: #fff;
      border: none;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      cursor: pointer;
      font-size: 18px;
      line-height: 1;
      box-shadow: 0 2px 6px rgba(0,0,0,0.25);
      z-index: 5;
    }
    .cbf-insert-img-btn:hover {
      transform: scale(1.1);
    }

    /* Background-image editing indicator */
    .cbf-editable-bg-image {
      cursor: pointer !important;
      outline: 2px dashed rgba(255, 138, 61, 0.55);
      outline-offset: 2px;
      transition: outline-color 0.15s ease;
    }
    .cbf-editable-bg-image:hover {
      outline-color: #ff8a3d;
    }
    .cbf-editable-bg-image::after {
      content: "✎ BG";
      position: absolute;
      top: 2px;
      right: 2px;
      background: var(--cbf-edit-outline, #ff8a3d);
      color: #fff;
      font: 10px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 1px 5px;
      border-radius: 3px;
      pointer-events: none;
      z-index: 10;
    }
  `;

  function injectShadowStyles(root) {
    let style = root.querySelector('style.cbf-inline-edit-styles');
    if (!style) {
      style = document.createElement('style');
      style.className = 'cbf-inline-edit-styles';
      root.appendChild(style);
    }
    style.textContent = SHADOW_EDIT_STYLES;
  }

  function removeShadowStyles(root) {
    const style = root.querySelector('style.cbf-inline-edit-styles');
    if (style) {
      style.parentNode.removeChild(style);
    }
  }

  function enableEditing(host) {
    const entry = getRegistryEntry(host);
    if (!entry || !entry.shadowRoot) {
      return;
    }
    const root = entry.shadowRoot;
    host.classList.add('cbf-host--editing');
    injectShadowStyles(root);

    // Each section is wrapped in try-catch so that a failure in one
    // section (e.g. images) does NOT prevent the next section (e.g.
    // links) from running. This was the root cause of the "need to
    // click Edit Mode twice" bug — an exception in one section
    // silently aborted the entire enableEditing function.

    // 1. Text elements → contenteditable.
    try {
      root.querySelectorAll(TEXT_SELECTOR).forEach(function (el) {
        if (el.matches(SKIP_TEXT_SELECTOR)) {
          return;
        }
        const hasText = Array.from(el.childNodes).some(function (n) {
          return n.nodeType === Node.TEXT_NODE && n.textContent.trim() !== '';
        });
        // Empty <li> items are still made editable so the user can click
        // into a blank bullet and type (Enter inside an <li> adds a new
        // item, see onEditableKeydown).
        if (!hasText && el.tagName !== 'A' && el.tagName !== 'LI') {
          return;
        }
        attachTextHandlers(el, host);
      });
    } catch (e) { console.error('CBF enableEditing text:', e); }

    // 2. Selection listener.
    try {
      document.addEventListener('selectionchange', onSelectionChangeGlobal);
    } catch (e) { console.error('CBF enableEditing selection:', e); }

    // 3. Images — ALL images get editing handlers.
    try {
      root.querySelectorAll('img').forEach(function (img) {
        if (img.dataset.cbfOverlayAttached) {
          return;
        }
        img.dataset.cbfOverlayAttached = '1';
        img.classList.add('cbf-editable-image');
        var hasAsset = img.hasAttribute('data-cbf-asset');
        attachImageEditing(host, img, hasAsset ? {} : { noReplace: true });
      });
    } catch (e) { console.error('CBF enableEditing images:', e); }

    // 4. Background-image elements.
    try {
      root.querySelectorAll('[style*="background-image"], [style*="background:"]').forEach(function (el) {
        if (el.dataset.cbfBgImageAttached) {
          return;
        }
        var style = el.getAttribute('style') || '';
        if (style.indexOf('url(') === -1) {
          return;
        }
        el.dataset.cbfBgImageAttached = '1';
        el.classList.add('cbf-editable-bg-image');
        el.addEventListener('click', function (e) {
          if (!state.active) { return; }
          if (e.target !== el) { return; }
          e.preventDefault();
          e.stopPropagation();
          openBackgroundImagePicker(host, el);
        });
      });
    } catch (e) { console.error('CBF enableEditing bg-image:', e); }

    // 5. Links — pencil handles + dblclick.
    try {
      root.querySelectorAll('a').forEach(function (a) {
        if (a.dataset.cbfLinkHandleAttached) {
          return;
        }
        a.dataset.cbfLinkHandleAttached = '1';
        a.classList.add('cbf-editable-link');
        a.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
        });
        a.addEventListener('dblclick', function (e) {
          e.preventDefault();
          e.stopPropagation();
          openLinkPicker(host, a);
        });
        const handle = document.createElement('span');
        handle.className = 'cbf-link-handle';
        handle.setAttribute('contenteditable', 'false');
        handle.title = Drupal.t('Редактировать ссылку');
        handle.textContent = '✎';
        handle.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          openLinkPicker(host, a);
        });
        try {
          a.appendChild(handle);
        } catch (err) {
          // Some <a> elements might not allow children (e.g. inside SVG).
        }
      });
    } catch (e) { console.error('CBF enableEditing links:', e); }

    // 6. "Insert image" button.
    try {
      if (!host.querySelector('.cbf-insert-img-btn')) {
        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'cbf-insert-img-btn';
        insertBtn.title = Drupal.t('Вставить изображение');
        insertBtn.textContent = '+';
        insertBtn.setAttribute('contenteditable', 'false');
        insertBtn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          insertNewImage(host);
        });
        host.appendChild(insertBtn);
      }
    } catch (e) { console.error('CBF enableEditing insert-btn:', e); }

    // 6b. Per-block actions (⋮ menu: copy code / clone / delete). The
    // container lives in the HOST light DOM (like the insert-image button),
    // so it never leaks into the saved block HTML.
    try {
      injectBlockActions(host);
    } catch (e) { console.error('CBF enableEditing block-actions:', e); }

    // 7. DELAYED RE-SCAN — re-run image/link/bg-image attachment after
    // 200ms. This catches elements that weren't in the Shadow DOM on
    // the first pass (e.g. if the block's JS dynamically injected
    // content, or if there was a rendering delay). The re-scan only
    // processes elements that haven't been attached yet (gated by
    // the dataset flags), so it's safe to call multiple times.
    setTimeout(function () {
      if (!state.active || !entry.shadowRoot) {
        return;
      }
      var r = entry.shadowRoot;
      try {
        r.querySelectorAll('img:not([data-cbf-overlay-attached])').forEach(function (img) {
          img.dataset.cbfOverlayAttached = '1';
          img.classList.add('cbf-editable-image');
          var hasAsset = img.hasAttribute('data-cbf-asset');
          attachImageEditing(host, img, hasAsset ? {} : { noReplace: true });
        });
      } catch (e) { /* ignore */ }
      try {
        r.querySelectorAll('a:not([data-cbf-link-handle-attached])').forEach(function (a) {
          a.dataset.cbfLinkHandleAttached = '1';
          a.classList.add('cbf-editable-link');
          a.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); });
          a.addEventListener('dblclick', function (e) { e.preventDefault(); e.stopPropagation(); openLinkPicker(host, a); });
          var handle = document.createElement('span');
          handle.className = 'cbf-link-handle';
          handle.setAttribute('contenteditable', 'false');
          handle.title = Drupal.t('Редактировать ссылку');
          handle.textContent = '✎';
          handle.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openLinkPicker(host, a); });
          try { a.appendChild(handle); } catch (err) {}
        });
      } catch (e) { /* ignore */ }
      try {
        r.querySelectorAll('[style*="background-image"]:not([data-cbf-bg-image-attached]), [style*="background:"]:not([data-cbf-bg-image-attached])').forEach(function (el) {
          var style = el.getAttribute('style') || '';
          if (style.indexOf('url(') === -1) { return; }
          el.dataset.cbfBgImageAttached = '1';
          el.classList.add('cbf-editable-bg-image');
          el.addEventListener('click', function (e) {
            if (!state.active || e.target !== el) { return; }
            e.preventDefault(); e.stopPropagation();
            openBackgroundImagePicker(host, el);
          });
        });
      } catch (e) { /* ignore */ }
    }, 200);

    setHint(Drupal.t('Редактируется «%s».', { '%s': getInstanceId(host) }));
  }

  function disableEditing(host) {
    const entry = getRegistryEntry(host);
    if (!entry || !entry.shadowRoot) {
      return;
    }
    const root = entry.shadowRoot;
    host.classList.remove('cbf-host--editing');
    removeShadowStyles(root);

    root.querySelectorAll('[contenteditable="true"]').forEach(function (el) {
      el.removeAttribute('contenteditable');
      el.removeAttribute('spellcheck');
      el.classList.remove('cbf-editable');
      delete el.dataset.cbfTextAttached;
    });

    // Remove link handles AND reset the attachment flag so links get
    // re-attached on the next enableEditing call.
    root.querySelectorAll('a[data-cbf-link-handle-attached]').forEach(function (a) {
      delete a.dataset.cbfLinkHandleAttached;
      a.classList.remove('cbf-editable-link');
    });
    root.querySelectorAll('.cbf-link-handle').forEach(function (h) {
      h.parentNode && h.parentNode.removeChild(h);
    });
    // Remove image overlay classes (the click handlers stay, but are gated
    // by state.active inside openImagePicker).
    root.querySelectorAll('img[data-cbf-overlay-attached]').forEach(function (img) {
      delete img.dataset.cbfOverlayAttached;
      img.classList.remove('cbf-editable-image');
      img.classList.remove('cbf-img-resizing');
    });
    // Remove background-image editing classes.
    root.querySelectorAll('[data-cbf-bg-image-attached]').forEach(function (el) {
      delete el.dataset.cbfBgImageAttached;
      el.classList.remove('cbf-editable-bg-image');
    });
    // Remove image resize handles.
    root.querySelectorAll('.cbf-img-resize-handle').forEach(function (h) {
      h.parentNode && h.parentNode.removeChild(h);
    });
    // Remove insert-image button.
    host.querySelectorAll('.cbf-insert-img-btn').forEach(function (b) {
      b.parentNode && b.parentNode.removeChild(b);
    });
    // Remove per-block actions menu (⋮) and its shadow styles.
    root.querySelectorAll('.cbf-block-actions').forEach(function (w) {
      w.parentNode && w.parentNode.removeChild(w);
    });
    root.querySelectorAll('style.cbf-block-actions-styles').forEach(function (s) {
      s.parentNode && s.parentNode.removeChild(s);
    });
    // Hide any open context menus / alt editors / format toolbar.
    closeAllPopups();
    closeElementMenu();
    hideElementQuickBtn();
  }

  function attachTextHandlers(el, host) {
    if (el.dataset.cbfTextAttached) {
      return;
    }
    el.dataset.cbfTextAttached = '1';
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('spellcheck', 'false');
    el.classList.add('cbf-editable');
    el.addEventListener('input', onEditableInput.bind(null, host));
    el.addEventListener('focus', onEditableFocus.bind(null, host));
    el.addEventListener('blur', onEditableBlur);
    el.addEventListener('mouseup', onEditableSelectionChange.bind(null, host));
    el.addEventListener('keyup', onEditableSelectionChange.bind(null, host));
    el.addEventListener('keydown', onEditableKeydown.bind(null, host));
  }

  // Inside a list item, Enter adds a new <li> after the current one
  // (Shift+Enter keeps the default <br> line break). The shadow-DOM +
  // nested-contenteditable combination makes the browser default
  // unreliable here, so this is handled explicitly.
  function onEditableKeydown(host, e) {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    const entry = getRegistryEntry(host);
    const root = entry && entry.shadowRoot;
    if (!root) {
      return;
    }
    const sel = root.getSelection ? root.getSelection() : window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      return;
    }
    let node = sel.getRangeAt(0).startContainer;
    if (node && node.nodeType === Node.TEXT_NODE) {
      node = node.parentNode;
    }
    const li = node && node.closest ? node.closest('li') : null;
    if (!li || li.getRootNode() !== root) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const newLi = document.createElement('li');
    try {
      const range = sel.getRangeAt(0);
      // Move everything after the caret within this <li> into the new one
      // (splitting the item when Enter is pressed mid-text).
      const after = document.createRange();
      after.setStart(range.startContainer, range.startOffset);
      after.setEnd(li, li.childNodes.length);
      const frag = after.extractContents();
      newLi.appendChild(frag);
    } catch (err) {
      // Fallback: plain empty item.
    }
    if (!newLi.hasChildNodes()) {
      newLi.appendChild(document.createElement('br'));
    }
    // Keep a caret placeholder in the old item if it became empty.
    if (!li.hasChildNodes()) {
      li.appendChild(document.createElement('br'));
    }
    li.parentNode.insertBefore(newLi, li.nextSibling);
    attachTextHandlers(newLi, host);
    markDirty(host);
    try {
      const caret = document.createRange();
      caret.setStart(newLi, 0);
      caret.collapse(true);
      sel.removeAllRanges();
      sel.addRange(caret);
      if (typeof newLi.focus === 'function') {
        newLi.focus({ preventScroll: true });
      }
    } catch (err) {
      // Caret placement is best-effort; the item itself is already added.
    }
  }

  function onEditableInput(host, e) {
    const instanceId = getInstanceId(host);
    state.dirty.add(instanceId);
    host.classList.add('cbf-host--dirty');
    updateSaveButton();
  }

  function onEditableFocus(host, e) {
    host.classList.add('cbf-host--focused');
    if (e && e.currentTarget) {
      showElementQuickBtn(host, e.currentTarget);
    }
  }

  function onEditableBlur() {
    document.querySelectorAll('.cbf-host--focused').forEach(function (h) {
      h.classList.remove('cbf-host--focused');
    });
    // Delay hiding the format toolbar so that clicking a button on it
    // does not lose the selection first.
    setTimeout(function () {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        // Don't hide if focus moved to the toolbar itself.
        if (!formatToolbar || !formatToolbar.contains(document.activeElement)) {
          hideFormatToolbar();
        }
      }
    }, 200);
  }

  function onEditableSelectionChange(host) {
    if (!state.active) {
      return;
    }
    // Use a small timeout so the browser has time to update the selection
    // after the mouseup/keyup event.
    setTimeout(function () {
      showFormatToolbar(host);
    }, 10);
  }

  function onSelectionChangeGlobal() {
    if (!state.active) {
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      // Selection collapsed — hide the toolbar unless focus is on it.
      if (!formatToolbar || !formatToolbar.contains(document.activeElement)) {
        hideFormatToolbar();
      }
      return;
    }
    // Determine which host the selection belongs to by checking ancestors.
    let node = sel.anchorNode;
    if (node && node.nodeType === Node.TEXT_NODE) {
      node = node.parentNode;
    }
    while (node && node.nodeType === Node.ELEMENT_NODE) {
      if (node.host && node.host.classList && node.host.classList.contains('cbf-host')) {
        // node is a shadow root; show toolbar for its host.
        showFormatToolbar(node.host);
        return;
      }
      if (node.classList && node.classList.contains('cbf-host')) {
        showFormatToolbar(node);
        return;
      }
      node = node.parentNode;
    }
    // Selection not inside a code block — hide the toolbar.
    hideFormatToolbar();
  }

  // Close popups on outside click.
  document.addEventListener('mousedown', function (e) {
    if (!state.active) {
      return;
    }
    if (e.target.closest && (e.target.closest('.cbf-img-context-menu') || e.target.closest('.cbf-alt-editor') || e.target.closest('.cbf-format-toolbar'))) {
      return;
    }
    closeAllPopups();
  });

  // Reposition resize handles on window scroll/resize.
  window.addEventListener('scroll', function () {
    if (!state.active) {
      return;
    }
    document.querySelectorAll('.cbf-img-resize-handle').forEach(function (h) {
      // Find the img this handle belongs to — it was appended as a sibling.
      const img = h.previousElementSibling && h.previousElementSibling.tagName === 'IMG'
        ? h.previousElementSibling
        : (h.nextElementSibling && h.nextElementSibling.tagName === 'IMG' ? h.nextElementSibling : null);
      if (img) {
        const corner = h.classList.contains('cbf-img-resize-handle--br') ? 'br' : 'bl';
        positionImageHandle(h, img, corner);
      }
    });
  }, { passive: true });

  // -- WYSIWYG floating toolbar ---------------------------------------------

  /**
   * Floating format toolbar shown above the current selection inside an
   * editable element. Lives in the light DOM (so it can be positioned
   * relative to the viewport) but its buttons act on the selection inside
   * the shadow root.
   */
  let formatToolbar = null;
  let currentEditHost = null;        // the .cbf-host that owns the current selection
  let currentEditRoot = null;        // the shadow root of that host
  let savedRange = null;             // saved Range from the selection, used to
                                     // restore the selection before applying
                                     // a format command (otherwise the
                                     // toolbar button click collapses it)

  function buildFormatToolbar() {
    if (formatToolbar) {
      return;
    }
    formatToolbar = document.createElement('div');
    formatToolbar.className = 'cbf-format-toolbar';
    formatToolbar.setAttribute('role', 'toolbar');
    formatToolbar.setAttribute('contenteditable', 'false');
    formatToolbar.style.display = 'none';
    formatToolbar.innerHTML = `
      <button type="button" data-cmd="bold" title="${Drupal.t('Жирный')}" aria-label="${Drupal.t('Жирный')}"><b>B</b></button>
      <button type="button" data-cmd="italic" title="${Drupal.t('Курсив')}" aria-label="${Drupal.t('Курсив')}"><i>I</i></button>
      <button type="button" data-cmd="underline" title="${Drupal.t('Подчёркнутый')}" aria-label="${Drupal.t('Подчёркнутый')}"><u>U</u></button>
      <button type="button" data-cmd="strikeThrough" title="${Drupal.t('Зачёркнутый')}" aria-label="${Drupal.t('Зачёркнутый')}"><s>S</s></button>
      <span class="cbf-format-toolbar__sep"></span>
      <button type="button" data-block="h2" title="H2"><b>H2</b></button>
      <button type="button" data-block="h3" title="H3"><b>H3</b></button>
      <button type="button" data-block="h4" title="H4"><b>H4</b></button>
      <button type="button" data-block="p" title="${Drupal.t('Абзац')}">¶</button>
      <span class="cbf-format-toolbar__sep"></span>
      <button type="button" data-cmd="justifyLeft" title="${Drupal.t('По левому краю')}">⬅</button>
      <button type="button" data-cmd="justifyCenter" title="${Drupal.t('По центру')}">⬌</button>
      <button type="button" data-cmd="justifyRight" title="${Drupal.t('По правому краю')}">➡</button>
      <button type="button" data-cmd="justifyFull" title="${Drupal.t('По ширине')}">☰</button>
      <span class="cbf-format-toolbar__sep"></span>
      <button type="button" data-cmd="insertUnorderedList" title="${Drupal.t('Маркированный список')}">•</button>
      <button type="button" data-cmd="insertOrderedList" title="${Drupal.t('Нумерованный список')}">1.</button>
      <span class="cbf-format-toolbar__sep"></span>
      <label class="cbf-format-toolbar__color" title="${Drupal.t('Цвет текста')}">
        <span class="cbf-format-toolbar__color-icon">A</span>
        <input type="color" data-cmd="foreColor" value="#000000">
      </label>
      <span class="cbf-format-toolbar__sep"></span>
      <button type="button" data-cmd="createLink" title="${Drupal.t('Ссылка')}">🔗</button>
      <button type="button" data-cmd="removeFormat" title="${Drupal.t('Очистить форматирование')}">⌫</button>
    `;
    document.body.appendChild(formatToolbar);

    formatToolbar.addEventListener('mousedown', function (e) {
      // Prevent the selection from collapsing when the user clicks a button.
      if (e.target.tagName !== 'INPUT' || e.target.type !== 'color') {
        e.preventDefault();
      }
    });

    formatToolbar.querySelectorAll('button[data-cmd]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        const cmd = btn.getAttribute('data-cmd');
        // eslint-disable-next-line no-console
        console.log('Code Block Field: format button clicked', {
          cmd: cmd,
          hasSavedRange: !!savedRange,
          savedRangeCollapsed: savedRange ? savedRange.collapsed : null,
        });
        runFormatCommand(cmd, btn);
      });
    });

    formatToolbar.querySelectorAll('button[data-block]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        const tag = btn.getAttribute('data-block');
        runBlockCommand(tag);
      });
    });

    const colorInput = formatToolbar.querySelector('input[data-cmd="foreColor"]');
    if (colorInput) {
      colorInput.addEventListener('input', function (e) {
        runFormatCommand('foreColor', null, e.target.value);
      });
    }
  }

  function showFormatToolbar(host) {
    buildFormatToolbar();
    currentEditHost = host;
    const entry = getRegistryEntry(host);
    currentEditRoot = entry ? entry.shadowRoot : null;
    if (!currentEditRoot) {
      return;
    }
    const sel = currentEditRoot.getSelection ? currentEditRoot.getSelection() : window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideFormatToolbar();
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      hideFormatToolbar();
      return;
    }
    // Save the range so we can restore the selection when the user
    // clicks a toolbar button (the click would otherwise move focus
    // to the button and collapse the selection inside the shadow root).
    savedRange = range.cloneRange();
    formatToolbar.style.display = 'flex';
    const toolbarRect = formatToolbar.getBoundingClientRect();
    let top = rect.top - toolbarRect.height - 6;
    let left = rect.left + (rect.width / 2) - (toolbarRect.width / 2);
    if (top < 4) {
      top = rect.bottom + 6;
    }
    if (left < 4) {
      left = 4;
    }
    if (left + toolbarRect.width > window.innerWidth - 4) {
      left = window.innerWidth - toolbarRect.width - 4;
    }
    formatToolbar.style.top = top + 'px';
    formatToolbar.style.left = left + 'px';
    updateToolbarState();
  }

  function hideFormatToolbar() {
    if (formatToolbar) {
      formatToolbar.style.display = 'none';
    }
    currentEditHost = null;
    currentEditRoot = null;
    savedRange = null;
  }

  /**
   * Applies a text colour to the saved selection range.
   *
   * Works purely on savedRange (DOM Range ops) instead of
   * window.getSelection(): when the native colour picker dialog is open
   * (notably Firefox's own palette), focus leaves the shadow-root editable
   * and the live Selection is gone or unusable — but the saved Range still
   * references live nodes, so colour can be applied repeatedly.
   *
   * If the range already sits inside a colour <span> that it fully covers,
   * the span's colour is overwritten instead of nesting spans endlessly.
   * After applying, savedRange is refreshed to the coloured content so the
   * next pick (green → blue) keeps working without reselecting.
   */
  function applyForeColor(value) {
    if (!savedRange || !currentEditRoot) {
      return;
    }
    let range;
    try {
      range = savedRange.cloneRange();
    } catch (e) {
      return;
    }
    if (range.collapsed) {
      return;
    }
    const covers = function (node) {
      try {
        const r = document.createRange();
        r.selectNodeContents(node);
        return range.compareBoundaryPoints(Range.START_TO_START, r) <= 0
          && range.compareBoundaryPoints(Range.END_TO_END, r) >= 0;
      } catch (e) {
        return false;
      }
    };
    // Reuse the nearest enclosing colour span fully covered by the range.
    let container = range.commonAncestorContainer;
    if (container && container.nodeType === Node.TEXT_NODE) {
      container = container.parentNode;
    }
    let node = (container && container.nodeType === Node.ELEMENT_NODE) ? container : null;
    let recoloured = null;
    while (node && node !== currentEditRoot && node.getRootNode() === currentEditRoot) {
      if (node.tagName === 'SPAN' && node.style && node.style.color && covers(node)) {
        node.style.color = value;
        recoloured = node;
        break;
      }
      node = node.parentNode;
    }
    if (recoloured) {
      try {
        const fresh = document.createRange();
        fresh.selectNodeContents(recoloured);
        savedRange = fresh;
      } catch (e) { /* keep the old saved range */ }
      markDirty(currentEditHost);
      updateToolbarState();
      return;
    }
    // Otherwise wrap the range contents in a fresh colour span.
    let wrapper = null;
    try {
      wrapper = document.createElement('span');
      wrapper.style.color = value;
      range.surroundContents(wrapper);
    } catch (e) {
      try {
        const fragment = range.extractContents();
        wrapper = document.createElement('span');
        wrapper.style.color = value;
        wrapper.appendChild(fragment);
        range.insertNode(wrapper);
      } catch (e2) {
        // eslint-disable-next-line no-console
        console.warn('foreColor failed:', e2);
        return;
      }
    }
    if (wrapper) {
      try {
        const fresh = document.createRange();
        fresh.selectNodeContents(wrapper);
        savedRange = fresh;
      } catch (e) { /* keep the old saved range */ }
    }
    markDirty(currentEditHost);
    updateToolbarState();
  }

  /**
   * Restores the saved selection range inside the shadow root. This is
   * called before every format command because clicking a toolbar button
   * moves focus to the button and collapses the selection inside the
   * shadow root.
   *
   * Returns true if the selection was restored successfully.
   */
  function restoreSelection() {
    if (!savedRange || !currentEditRoot) {
      return false;
    }
    const sel = window.getSelection();
    if (!sel) {
      return false;
    }
    sel.removeAllRanges();
    try {
      sel.addRange(savedRange);
      return true;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('Code Block Field: failed to restore selection:', e);
      return false;
    }
  }

  function updateToolbarState() {
    if (!formatToolbar || !currentEditRoot) {
      return;
    }
    // queryCommandState does not work reliably inside Shadow DOM, so we
    // check the actual DOM ancestors of the current selection.
    const sel = window.getSelection();
    let node = (sel && sel.rangeCount > 0) ? sel.getRangeAt(0).commonAncestorContainer : null;
    if (node && node.nodeType === Node.TEXT_NODE) {
      node = node.parentNode;
    }

    const tagMap = {
      bold: ['strong', 'b'],
      italic: ['em', 'i'],
      underline: ['u'],
      strikeThrough: ['s', 'strike'],
    };

    Object.keys(tagMap).forEach(function (cmd) {
      const btn = formatToolbar.querySelector('button[data-cmd="' + cmd + '"]');
      if (!btn) {
        return;
      }
      let active = false;
      let walker = node;
      while (walker && walker !== currentEditRoot) {
        if (walker.nodeType === Node.ELEMENT_NODE) {
          if (tagMap[cmd].indexOf(walker.tagName.toLowerCase()) !== -1) {
            active = true;
            break;
          }
        }
        walker = walker.parentNode;
      }
      btn.classList.toggle('is-active', active);
    });
  }

  /**
   * Maps inline format commands to their HTML tag.
   */
  const INLINE_FORMAT_TAGS = {
    bold: 'strong',
    italic: 'em',
    underline: 'u',
    strikeThrough: 's',
  };

  /**
   * Wraps the current selection in the given tag. Uses Range.surroundContents
   * when possible (single-range, fully-contained selection); falls back to
   * extractContents + wrap + insertNode when the selection crosses element
   * boundaries (surroundContents throws on partial selections).
   *
   * Works inside Shadow DOM (unlike document.execCommand which is
   * unreliable there).
   */
  function wrapSelectionWithTag(tagName) {
    if (!currentEditRoot) {
      return false;
    }
    // Restore the saved selection — the toolbar button click may have
    // collapsed it.
    restoreSelection();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      // eslint-disable-next-line no-console
      console.warn('Code Block Field: wrapSelectionWithTag(' + tagName + ') — no selection');
      return false;
    }
    const range = sel.getRangeAt(0);

    // If the selection is already entirely inside a tag of the same name,
    // toggle it off (unwrap).
    let container = range.commonAncestorContainer;
    if (container.nodeType === Node.TEXT_NODE) {
      container = container.parentNode;
    }
    if (container && container.closest) {
      const existing = container.closest(tagName);
      if (existing && existing.getRootNode() === currentEditRoot) {
        // Unwrap: replace the wrapper with its children.
        const parent = existing.parentNode;
        while (existing.firstChild) {
          parent.insertBefore(existing.firstChild, existing);
        }
        parent.removeChild(existing);
        // eslint-disable-next-line no-console
        console.log('Code Block Field: unwrapped <' + tagName + '>');
        return true;
      }
    }

    // Try surroundContents first — works for clean, single-element selections.
    try {
      const wrapper = document.createElement(tagName);
      range.surroundContents(wrapper);
      // eslint-disable-next-line no-console
      console.log('Code Block Field: wrapped selection in <' + tagName + '> via surroundContents');
      return true;
    } catch (e) {
      // surroundContents throws if the selection crosses element boundaries
      // (e.g. user selected text spanning two <p> tags). Fall back to
      // extractContents + wrap + insertNode.
    }

    // Fallback: extract the selection, wrap each text node in the tag,
    // and re-insert.
    try {
      const fragment = range.extractContents();
      const wrapper = document.createElement(tagName);
      wrapper.appendChild(fragment);
      range.insertNode(wrapper);
      // eslint-disable-next-line no-console
      console.log('Code Block Field: wrapped selection in <' + tagName + '> via extractContents fallback');
      return true;
    } catch (e2) {
      // eslint-disable-next-line no-console
      console.warn('wrapSelectionWithTag(' + tagName + ') failed:', e2);
      return false;
    }
  }

  /**
   * Removes inline formatting (bold/italic/underline/strike) from the
   * current selection by unwrapping the relevant tags.
   */
  function clearInlineFormat() {
    if (!currentEditRoot) {
      return;
    }
    restoreSelection();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      return;
    }
    const range = sel.getRangeAt(0);

    // Find all formatting tags that intersect the selection.
    const tagsToRemove = ['strong', 'em', 'u', 's', 'b', 'i', 'span'];
    let container = range.commonAncestorContainer;
    if (container.nodeType === Node.TEXT_NODE) {
      container = container.parentNode;
    }
    if (!container || !container.querySelectorAll) {
      return;
    }

    tagsToRemove.forEach(function (tag) {
      container.querySelectorAll(tag).forEach(function (el) {
        // Only unwrap if the element is within the selection range.
        const elRange = document.createRange();
        elRange.selectNodeContents(el);
        if (range.intersectsNode(el)) {
          const parent = el.parentNode;
          while (el.firstChild) {
            parent.insertBefore(el.firstChild, el);
          }
          parent.removeChild(el);
        }
      });
    });
  }

  /**
   * Applies an inline format (bold/italic/underline/strikethrough) to the
   * current selection. Uses surroundContents-based wrapping instead of
   * document.execCommand (which is unreliable inside Shadow DOM).
   */
  function runFormatCommand(cmd, btn, value) {
    if (!currentEditRoot) {
      return;
    }
    // Restore the saved selection — the toolbar button click may have
    // collapsed it. This is essential for all format commands to work.
    restoreSelection();

    // For createLink, use the existing link picker modal.
    if (cmd === 'createLink') {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        return;
      }
      const range = sel.getRangeAt(0);
      // Find an existing <a> in the selection to edit, or create one.
      let a = null;
      let node = range.commonAncestorContainer;
      if (node.nodeType === Node.TEXT_NODE) {
        node = node.parentNode;
      }
      if (node && node.closest) {
        a = node.closest('a');
      }
      if (!a) {
        // Wrap selection in a temporary <a> so the picker can edit it.
        a = document.createElement('a');
        a.href = '#';
        try {
          range.surroundContents(a);
        } catch (err) {
          // Selection crosses boundaries — fall back to extractContents.
          try {
            const fragment = range.extractContents();
            a.appendChild(fragment);
            range.insertNode(a);
          } catch (err2) {
            return;
          }
        }
      }
      if (currentEditHost && a) {
        openLinkPicker(currentEditHost, a);
      }
      markDirty(currentEditHost);
      hideFormatToolbar();
      return;
    }

    // For removeFormat, unwrap all formatting tags.
    if (cmd === 'removeFormat') {
      clearInlineFormat();
      markDirty(currentEditHost);
      updateToolbarState();
      return;
    }

    // For foreColor, colour the saved range directly (see applyForeColor).
    if (cmd === 'foreColor' && value) {
      applyForeColor(value);
      return;
    }

    // Inline formats: bold/italic/underline/strikeThrough.
    if (INLINE_FORMAT_TAGS[cmd]) {
      wrapSelectionWithTag(INLINE_FORMAT_TAGS[cmd]);
      markDirty(currentEditHost);
      updateToolbarState();
      return;
    }

    // Alignment and lists: these are block-level and execCommand actually
    // works for them in most browsers because they operate on the block
    // ancestor, not the inline selection. Try execCommand as a fallback.
    try {
      document.execCommand(cmd, false, value || null);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('execCommand ' + cmd + ' failed:', e);
    }
    markDirty(currentEditHost);
    updateToolbarState();
  }

  /**
   * Converts the current block-level element of the selection to the given
   * tag (h2/h3/h4/p). Uses direct DOM manipulation instead of
   * document.execCommand('formatBlock') which is unreliable inside Shadow
   * DOM.
   */
  function runBlockCommand(tag) {
    if (!currentEditRoot) {
      return;
    }
    restoreSelection();
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) {
      return;
    }
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) {
      node = node.parentNode;
    }
    if (!node) {
      return;
    }
    // Walk up to find the nearest block-level ancestor inside the shadow root.
    const blockTags = ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'DIV', 'LI', 'BLOCKQUOTE'];
    let block = node;
    while (block && block !== currentEditRoot) {
      if (block.nodeType === Node.ELEMENT_NODE && blockTags.indexOf(block.tagName) !== -1) {
        break;
      }
      block = block.parentNode;
    }
    if (!block || block === currentEditRoot) {
      // No block ancestor — fall back to execCommand.
      try {
        document.execCommand('formatBlock', false, '<' + tag + '>');
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn('formatBlock fallback failed:', e);
      }
      markDirty(currentEditHost);
      updateToolbarState();
      return;
    }

    // If the block is already the target tag, do nothing.
    if (block.tagName.toLowerCase() === tag.toLowerCase()) {
      return;
    }

    // Replace the block element with a new one of the target tag.
    const newBlock = document.createElement(tag);
    // Move all children.
    while (block.firstChild) {
      newBlock.appendChild(block.firstChild);
    }
    // Preserve attributes (class, style, id, data-*, etc.) except edit flags.
    Array.from(block.attributes).forEach(function (attr) {
      if (attr.name === 'contenteditable' || attr.name === 'spellcheck' || attr.name === 'data-cbf-text-attached') {
        return;
      }
      newBlock.setAttribute(attr.name, attr.value);
    });
    block.parentNode.replaceChild(newBlock, block);

    // Re-attach edit-mode handlers so the new element stays immediately editable.
    attachTextHandlers(newBlock, currentEditHost);
    if (activeQuickTarget && activeQuickTarget.el === block) {
      showElementQuickBtn(currentEditHost, newBlock);
    }
    if (highlightedTarget === block) {
      setHighlightTarget(newBlock);
    }

    // Keep focus and selection inside the new element so consecutive
    // heading/block switches work without re-clicking or saving.
    try {
      newBlock.focus({ preventScroll: true });
      const fresh = document.createRange();
      fresh.selectNodeContents(newBlock);
      sel.removeAllRanges();
      sel.addRange(fresh);
      savedRange = fresh;
    } catch (e) { /* ignore selection fallback */ }

    markDirty(currentEditHost);
    updateToolbarState();
  }

  function markDirty(host) {
    if (!host) {
      return;
    }
    const instanceId = getInstanceId(host);
    state.dirty.add(instanceId);
    host.classList.add('cbf-host--dirty');
    updateSaveButton();
  }

  // -- Image editing helpers (resize / context menu / alt / insert) --------

  function attachImageEditing(host, img, opts) {
    opts = opts || {};
    // eslint-disable-next-line no-console
    console.log('Code Block Field: attachImageEditing', {
      src: (img.getAttribute('src') || '').substring(0, 80),
      hasAsset: img.hasAttribute('data-cbf-asset'),
      noReplace: opts.noReplace || false,
    });
    img.addEventListener('click', function (e) {
      if (!state.active) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      // eslint-disable-next-line no-console
      console.log('Code Block Field: image clicked');
      // Single click selects the image and shows resize handles.
      selectImage(host, img);
    });

    img.addEventListener('contextmenu', function (e) {
      if (!state.active) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      showImageContextMenu(host, img, e, opts);
    });

    img.addEventListener('dblclick', function (e) {
      if (!state.active) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      // Double-click on the image itself = replace (if asset) or edit alt.
      if (opts.noReplace) {
        editImageAltOnTheSpot(host, img);
      } else {
        openImagePicker(host, img);
      }
    });
  }

  function selectImage(host, img) {
    const entry = getRegistryEntry(host);
    if (!entry || !entry.shadowRoot) {
      return;
    }
    // Deselect previous.
    entry.shadowRoot.querySelectorAll('.cbf-img-resizing').forEach(function (el) {
      el.classList.remove('cbf-img-resizing');
      el.querySelectorAll('.cbf-img-resize-handle').forEach(function (h) {
        h.parentNode && h.parentNode.removeChild(h);
      });
    });
    img.classList.add('cbf-img-resizing');
    // Add bottom-right and bottom-left resize handles.
    ['br', 'bl'].forEach(function (corner) {
      const handle = document.createElement('div');
      handle.className = 'cbf-img-resize-handle cbf-img-resize-handle--' + corner;
      handle.setAttribute('contenteditable', 'false');
      img.appendChild ? null : null;
      // Insert as sibling of img if img cannot have children (e.g. <img>).
      if (img.parentNode) {
        img.parentNode.appendChild(handle);
        // Position the handle relative to the image using a wrapper trick:
        // we can't wrap <img> in another element easily, so position the
        // handle absolutely based on img.getBoundingClientRect().
        positionImageHandle(handle, img, corner);
      }
      setupImageResize(handle, img, corner, host);
    });
  }

  function positionImageHandle(handle, img, corner) {
    const rect = img.getBoundingClientRect();
    const root = handle.ownerDocument;
    // The handle lives in the shadow root; we use fixed positioning based
    // on the viewport-relative rect of the image.
    handle.style.position = 'fixed';
    handle.style.top = (corner === 'br' ? rect.bottom - 6 : rect.bottom - 6) + 'px';
    if (corner === 'br') {
      handle.style.left = '';
      handle.style.right = (window.innerWidth - rect.right - 6) + 'px';
    } else {
      handle.style.left = (rect.left - 6) + 'px';
      handle.style.right = '';
    }
  }

  function setupImageResize(handle, img, corner, host) {
    let startX = 0;
    let startY = 0;
    let startWidth = 0;
    let startHeight = 0;
    let dragging = false;

    handle.addEventListener('mousedown', function (e) {
      if (!state.active) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startWidth = img.offsetWidth;
      startHeight = img.offsetHeight;
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    function onMove(e) {
      if (!dragging) {
        return;
      }
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      // Use the larger delta to keep aspect ratio roughly intact.
      let newWidth = startWidth;
      if (corner === 'br') {
        newWidth = Math.max(40, startWidth + dx);
      } else {
        newWidth = Math.max(40, startWidth - dx);
      }
      const ratio = startHeight / startWidth;
      img.style.width = newWidth + 'px';
      img.style.height = Math.round(newWidth * ratio) + 'px';
      // Re-position the handle.
      positionImageHandle(handle, img, corner);
    }

    function onUp() {
      dragging = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      markDirty(host);
    }
  }

  function showImageContextMenu(host, img, e, opts) {
    closeAllPopups();
    const menu = document.createElement('div');
    menu.className = 'cbf-img-context-menu';
    menu.setAttribute('contenteditable', 'false');
    const items = [];
    if (!opts || !opts.noReplace) {
      items.push({ label: Drupal.t('Заменить изображение'), action: function () { openImagePicker(host, img); } });
      items.push({ label: Drupal.t('Загрузить по URL…'), action: function () { uploadFromUrl(host, img); } });
    }
    items.push({ label: Drupal.t('Скопировать код изображения'), action: function () {
      copyTextToClipboard(cleanElementForOutput(img).outerHTML).then(function () {
        setHint(Drupal.t('Код изображения скопирован.'));
      }).catch(function () {
        window.alert(Drupal.t('Не удалось скопировать код в буфер обмена.'));
      });
    } });
    items.push({ label: Drupal.t('Клонировать изображение'), action: function () {
      const dup = cleanElementForOutput(img);
      img.insertAdjacentElement('afterend', dup);
      markDirty(host);
      setHint(Drupal.t('Изображение склонировано — не забудьте «Сохранить».'));
    } });
    items.push({ label: Drupal.t('Редактировать alt-текст'), action: function () { editImageAltOnTheSpot(host, img); } });
    items.push({ sep: true });
    // Код карточки/контейнера, в которой лежит картинка: ближайший
    // осмысленный предок (с собственным классом и текстом).
    const entry = getRegistryEntry(host);
    const contentDiv = entry && entry.shadowRoot
      ? entry.shadowRoot.querySelector('.cbf-shadow-content')
      : null;
    const container = contentDiv ? nearestContentWrapper(img, contentDiv) : null;
    if (container) {
      const containerLabel = elementMenuLabel(container);
      items.push({ label: Drupal.t('Скопировать код контейнера @tag', { '@tag': containerLabel }), highlightTarget: container, action: function () {
        copyTextToClipboard(cleanElementForOutput(container).outerHTML).then(function () {
          setHint(Drupal.t('Код контейнера скопирован.'));
        }).catch(function () {
          window.alert(Drupal.t('Не удалось скопировать код в буфер обмена.'));
        });
      } });
      items.push({ label: Drupal.t('Клонировать контейнер @tag', { '@tag': containerLabel }), highlightTarget: container, action: function () {
        const dup = cleanElementForOutput(container);
        container.insertAdjacentElement('afterend', dup);
        markDirty(host);
        setHint(Drupal.t('Контейнер склонирован — не забудьте «Сохранить».'));
      } });
      items.push({ sep: true });
    }
    items.push({ label: Drupal.t('Сбросить размер'), action: function () {
      img.style.width = '';
      img.style.height = '';
      markDirty(host);
    } });
    items.push({ sep: true });
    items.push({ label: Drupal.t('Удалить изображение'), danger: true, action: function () {
      img.parentNode && img.parentNode.removeChild(img);
      markDirty(host);
    } });

    setHighlightTarget(img);

    items.forEach(function (item) {
      if (item.sep) {
        const sep = document.createElement('div');
        sep.className = 'cbf-img-context-menu__sep';
        menu.appendChild(sep);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cbf-img-context-menu__item' + (item.danger ? ' cbf-img-context-menu__item--danger' : '');
      btn.textContent = item.label;
      btn.addEventListener('mouseenter', function () {
        setHighlightTarget(item.highlightTarget || img);
      });
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        closeAllPopups();
        item.action();
      });
      menu.appendChild(btn);
    });

    document.body.appendChild(menu);
    menu.style.position = 'fixed';
    menu.style.top = e.clientY + 'px';
    menu.style.left = e.clientX + 'px';
    // Adjust if overflowing.
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth - 4) {
      menu.style.left = (window.innerWidth - rect.width - 4) + 'px';
    }
    if (rect.bottom > window.innerHeight - 4) {
      menu.style.top = (window.innerHeight - rect.height - 4) + 'px';
    }
  }

  function editImageAltOnTheSpot(host, img) {
    closeAllPopups();
    const popup = document.createElement('div');
    popup.className = 'cbf-alt-editor';
    popup.setAttribute('contenteditable', 'false');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cbf-alt-editor__input';
    input.value = img.getAttribute('alt') || '';
    input.placeholder = Drupal.t('Alt-текст (для доступности)');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cbf-alt-editor__btn';
    btn.textContent = Drupal.t('Сохранить');
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      img.setAttribute('alt', input.value);
      closeAllPopups();
      markDirty(host);
    });
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        btn.click();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeAllPopups();
      }
    });
    popup.appendChild(input);
    popup.appendChild(btn);
    document.body.appendChild(popup);
    const rect = img.getBoundingClientRect();
    popup.style.position = 'fixed';
    popup.style.top = (rect.bottom + 6) + 'px';
    popup.style.left = Math.max(4, rect.left) + 'px';
    input.focus();
    input.select();
  }

  function uploadFromUrl(host, img) {
    closeAllPopups();
    const url = window.prompt(Drupal.t('URL изображения (https://…)'), img.getAttribute('src') || '');
    if (!url) {
      return;
    }
    img.setAttribute('src', url);
    // If the image is a managed asset, switching to an external URL would
    // break the file usage — clear the data-cbf-asset attribute so the
    // save controller treats it as an external image.
    if (img.hasAttribute('data-cbf-asset')) {
      img.removeAttribute('data-cbf-asset');
    }
    markDirty(host);
  }

  function insertNewImage(host) {
    if (!state.active) {
      return;
    }
    const entry = getRegistryEntry(host);
    if (!entry || !entry.shadowRoot) {
      return;
    }
    const root = entry.shadowRoot;
    // Generate a unique asset key.
    const key = 'asset-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    // Find a sensible insertion point: the currently-focused element, or
    // the first editable text element, or just append to the wrapper.
    let target = root.querySelector('.cbf-shadow-content');
    const sel = root.getSelection ? root.getSelection() : window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      const img = document.createElement('img');
      img.setAttribute('data-cbf-asset', key);
      img.setAttribute('src', '/core/misc/placeholder.svg');
      img.setAttribute('alt', '');
      img.style.maxWidth = '100%';
      range.insertNode(img);
      // Immediately open the picker so the user can upload a real file.
      selectImage(host, img);
      setTimeout(function () { openImagePicker(host, img); }, 100);
      markDirty(host);
      return;
    }
    // No selection — append at the end of the content wrapper.
    const img = document.createElement('img');
    img.setAttribute('data-cbf-asset', key);
    img.setAttribute('src', '/core/misc/placeholder.svg');
    img.setAttribute('alt', '');
    img.style.maxWidth = '100%';
    img.style.display = 'block';
    img.style.margin = '1em auto';
    target.appendChild(img);
    selectImage(host, img);
    setTimeout(function () { openImagePicker(host, img); }, 100);
    markDirty(host);
  }

  function closeAllPopups() {
    document.querySelectorAll('.cbf-img-context-menu, .cbf-alt-editor').forEach(function (el) {
      el.parentNode && el.parentNode.removeChild(el);
    });
    clearHighlightTarget();
    hideFormatToolbar();
  }

  // -- Image picker -----------------------------------------------------------

  function openImagePicker(host, img) {
    if (!state.active) {
      return;
    }
    var assetKey = img.getAttribute('data-cbf-asset');
    if (!assetKey) {
      return;
    }

    var endpoints = (drupalSettings && drupalSettings.code_block_field && drupalSettings.code_block_field.endpoints) || {};
    var entityType = host.getAttribute('data-cbf-entity-type');
    var entityId = host.getAttribute('data-cbf-entity-id');
    var currentSrc = img.getAttribute('src') || '';
    var currentAlt = img.getAttribute('alt') || '';

    // Build a custom modal — NO Drupal AJAX, NO managed_file, just
    // pure HTML/CSS/JS. The file is uploaded immediately when selected,
    // preview is shown, and "Apply" confirms the change.
    var overlay = document.createElement('div');
    overlay.className = 'cbf-image-modal-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;';

    var modal = document.createElement('div');
    modal.style.cssText = 'background:#fff;border-radius:12px;padding:24px;max-width:500px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.3);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';

    var uploadedFile = { fid: 0, url: '', alt: '' };

    modal.innerHTML = ''
      + '<h3 style="margin:0 0 16px;font-size:20px;color:#1e1e2e;">Заменить изображение</h3>'
      + '<div id="cbf-img-preview" style="margin-bottom:16px;text-align:center;min-height:100px;display:flex;align-items:center;justify-content:center;background:#f5f5f5;border-radius:8px;padding:12px;">'
      + (currentSrc ? '<img src="' + currentSrc + '" style="max-width:200px;max-height:200px;border-radius:8px;" />' : '<span style="color:#999;">Нет изображения</span>')
      + '</div>'
      + '<div style="margin-bottom:16px;">'
      + '  <label style="display:block;font-weight:600;margin-bottom:6px;font-size:14px;">Выберите новый файл:</label>'
      + '  <input type="file" accept="image/*" id="cbf-img-file" style="width:100%;padding:8px;border:2px dashed #ddd;border-radius:8px;font-size:14px;" />'
      + '  <div id="cbf-img-upload-status" style="margin-top:8px;font-size:13px;color:#666;"></div>'
      + '</div>'
      + '<div style="margin-bottom:20px;">'
      + '  <label style="display:block;font-weight:600;margin-bottom:6px;font-size:14px;">Alt-текст:</label>'
      + '  <input type="text" id="cbf-img-alt" value="' + currentAlt.replace(/"/g, '&quot;') + '" style="width:100%;padding:8px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;box-sizing:border-box;" placeholder="Описание для скринридеров" />'
      + '</div>'
      + '<div style="display:flex;gap:12px;justify-content:flex-end;">'
      + '  <button type="button" id="cbf-img-cancel" style="padding:10px 20px;border:1px solid #ddd;background:#fff;border-radius:8px;cursor:pointer;font-size:14px;">Отмена</button>'
      + '  <button type="button" id="cbf-img-apply" style="padding:10px 28px;background:#ff8a3d;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;">Применить</button>'
      + '</div>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    var fileInput = modal.querySelector('#cbf-img-file');
    var statusDiv = modal.querySelector('#cbf-img-upload-status');
    var previewDiv = modal.querySelector('#cbf-img-preview');
    var altInput = modal.querySelector('#cbf-img-alt');
    var applyBtn = modal.querySelector('#cbf-img-apply');
    var cancelBtn = modal.querySelector('#cbf-img-cancel');

    // File upload — immediately when file is selected.
    fileInput.addEventListener('change', function () {
      var selectedFile = fileInput.files[0];
      if (!selectedFile) {
        return;
      }

      statusDiv.textContent = 'Загрузка...';
      statusDiv.style.color = '#666';
      applyBtn.disabled = true;

      // Show local preview immediately.
      var reader = new FileReader();
      reader.onload = function (e) {
        previewDiv.innerHTML = '<img src="' + e.target.result + '" style="max-width:200px;max-height:200px;border-radius:8px;" />';
      };
      reader.readAsDataURL(selectedFile);

      // Upload via fetch to the existing endpoint.
      var formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('entity_type', entityType);
      formData.append('entity_id', entityId);
      formData.append('key', assetKey);
      formData.append('alt', altInput.value);

      var uploadUrl = withCsrfToken(endpoints.upload);
      if (!uploadUrl) {
        statusDiv.textContent = 'Ошибка: endpoint загрузки не настроен';
        statusDiv.style.color = 'red';
        return;
      }

      // Use XMLHttpRequest instead of fetch — some servers (Lighttpd,
      // older Apache) require Content-Length header on POST requests
      // and return HTTP 411 "Length Required" when it's missing.
      // fetch() with FormData doesn't always set Content-Length on
      // all browsers/servers, but XHR does.
      var xhr = new XMLHttpRequest();
      xhr.open('POST', uploadUrl, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-CSRF-Token', drupalSettings.code_block_field.csrf_token);
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) {
          return;
        }
        var status = xhr.status;
        var responseText = xhr.responseText || '';
        var data;
        try {
          data = JSON.parse(responseText);
        } catch (e) {
          statusDiv.textContent = 'Ошибка сервера (HTTP ' + status + '): ' + responseText.substring(0, 200);
          statusDiv.style.color = 'red';
          applyBtn.disabled = true;
          // eslint-disable-next-line no-console
          console.error('Code Block Field: upload response not JSON', { status: status, response: responseText.substring(0, 500) });
          return;
        }
        if (status >= 200 && status < 300 && data.success) {
          uploadedFile.fid = data.fid;
          uploadedFile.url = data.url;
          uploadedFile.alt = altInput.value;
          statusDiv.textContent = '✓ Загружено: ' + (data.filename || '');
          statusDiv.style.color = '#28a745';
          applyBtn.disabled = false;
          previewDiv.innerHTML = '<img src="' + data.url + '" style="max-width:200px;max-height:200px;border-radius:8px;" />';
        } else {
          statusDiv.textContent = 'Ошибка: ' + (data.error || 'HTTP ' + status);
          statusDiv.style.color = 'red';
          applyBtn.disabled = true;
          // eslint-disable-next-line no-console
          console.error('Code Block Field: upload failed', { status: status, data: data });
        }
      };
      xhr.onerror = function () {
        statusDiv.textContent = 'Ошибка сети при загрузке файла';
        statusDiv.style.color = 'red';
        applyBtn.disabled = true;
      };
      xhr.send(formData);
    });

    // Apply button — update the image in the DOM.
    applyBtn.addEventListener('click', function () {
      var newUrl = uploadedFile.url || currentSrc;
      var newAlt = altInput.value;
      var newFid = uploadedFile.fid || 0;

      if (newUrl) {
        img.setAttribute('src', newUrl);
      }
      if (newAlt) {
        img.setAttribute('alt', newAlt);
      }

      // Update the registry entry.
      var instanceId = getInstanceId(host);
      var entry = window.codeBlockFieldRegistry[instanceId];
      if (entry) {
        entry.payload.assets = entry.payload.assets || {};
        entry.payload.assets[assetKey] = { fid: newFid, alt: newAlt, src: newUrl };
      }

      state.dirty.add(instanceId);
      host.classList.add('cbf-host--dirty');
      updateSaveButton();

      document.body.removeChild(overlay);
    });

    // Cancel button.
    cancelBtn.addEventListener('click', function () {
      document.body.removeChild(overlay);
    });

    // Click outside to close.
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        document.body.removeChild(overlay);
      }
    });
  }

  // -- Background-image picker -------------------------------------------------

  /**
   * Opens a simple prompt to replace the background-image URL of an
   * element. The user can either paste a new URL or upload a file
   * through the standard image picker (which returns a URL).
   *
   * For simplicity, this uses window.prompt() for the URL input.
   * A future version could open the Drupal modal file picker.
   */
  function openBackgroundImagePicker(host, el) {
    if (!state.active) {
      return;
    }
    // Extract current background-image URL from the style attribute.
    var style = el.getAttribute('style') || '';
    var currentUrl = '';
    var bgMatch = style.match(/background-image:\s*url\((['"]?)([^'")]+)\1\)/i);
    if (!bgMatch) {
      bgMatch = style.match(/background:\s*[^;]*url\((['"]?)([^'")]+)\1\)/i);
    }
    if (bgMatch) {
      currentUrl = bgMatch[2];
    }

    // Ask the user for the new URL.
    var newUrl = window.prompt(Drupal.t('URL фонового изображения (вставьте ссылку или загрузите файл через медиа-библиотеку Drupal и вставьте URL):'), currentUrl);
    if (!newUrl || newUrl === currentUrl) {
      return;
    }

    // Replace the URL in the style attribute.
    if (bgMatch) {
      var quote = bgMatch[1] || '';
      var oldFull = bgMatch[0];
      var newFull = oldFull.replace(currentUrl, newUrl);
      style = style.replace(oldFull, newFull);
      el.setAttribute('style', style);
    }
    else {
      // No existing background-image — add one.
      el.style.backgroundImage = 'url(' + newUrl + ')';
    }

    markDirty(host);
  }

  // -- Link picker ------------------------------------------------------------

  function openLinkPicker(host, a) {
    if (!state.active) {
      return;
    }
    closeAllPopups();
    const currentHref = a.getAttribute('href') || '';
    // Visible text without the pencil handle.
    let currentText = '';
    a.childNodes.forEach(function (n) {
      if (n.nodeType === Node.TEXT_NODE) {
        currentText += n.textContent;
      } else if (n.nodeType === Node.ELEMENT_NODE && !n.classList.contains('cbf-link-handle')) {
        currentText += n.textContent || '';
      }
    });
    currentText = currentText.trim();
    const currentTarget = a.getAttribute('target') === '_blank';
    const currentRel = a.getAttribute('rel') || '';

    const esc = function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); };

    const overlay = document.createElement('div');
    overlay.className = 'cbf-link-modal-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);z-index:99999;display:flex;align-items:center;justify-content:center;';

    const modal = document.createElement('div');
    modal.style.cssText = 'background:#fff;border-radius:12px;padding:24px;max-width:500px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.3);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
    modal.innerHTML = ''
      + '<h3 style="margin:0 0 16px;font-size:20px;color:#1e1e2e;">' + Drupal.t('Редактировать ссылку') + '</h3>'
      + '<div style="margin-bottom:14px;">'
      + '  <label style="display:block;font-weight:600;margin-bottom:6px;font-size:14px;">URL</label>'
      + '  <input type="text" id="cbf-link-href" value="' + esc(currentHref) + '" placeholder="https://example.com ' + Drupal.t('или') + ' /about" style="width:100%;padding:8px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;box-sizing:border-box;" />'
      + '</div>'
      + '<div style="margin-bottom:14px;">'
      + '  <label style="display:block;font-weight:600;margin-bottom:6px;font-size:14px;">' + Drupal.t('Текст ссылки') + '</label>'
      + '  <input type="text" id="cbf-link-text" value="' + esc(currentText) + '" placeholder="' + Drupal.t('Оставьте пустым, чтобы сохранить текущий') + '" style="width:100%;padding:8px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;box-sizing:border-box;" />'
      + '</div>'
      + '<label style="display:flex;align-items:center;gap:8px;margin-bottom:14px;font-size:14px;cursor:pointer;">'
      + '  <input type="checkbox" id="cbf-link-target"' + (currentTarget ? ' checked' : '') + ' /> ' + Drupal.t('Открывать в новой вкладке')
      + '</label>'
      + '<div style="margin-bottom:20px;">'
      + '  <label style="display:block;font-weight:600;margin-bottom:6px;font-size:14px;">rel</label>'
      + '  <input type="text" id="cbf-link-rel" value="' + esc(currentRel) + '" placeholder="noopener, nofollow" style="width:100%;padding:8px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;box-sizing:border-box;" />'
      + '</div>'
      + '<div style="display:flex;gap:12px;justify-content:space-between;align-items:center;">'
      + '  <button type="button" id="cbf-link-unlink" style="padding:10px 12px;border:none;background:transparent;color:#c00;border-radius:8px;cursor:pointer;font-size:13px;">' + Drupal.t('Убрать ссылку, оставить текст') + '</button>'
      + '  <div style="display:flex;gap:12px;">'
      + '    <button type="button" id="cbf-link-cancel" style="padding:10px 20px;border:1px solid #ddd;background:#fff;border-radius:8px;cursor:pointer;font-size:14px;">' + Drupal.t('Отмена') + '</button>'
      + '    <button type="button" id="cbf-link-apply" style="padding:10px 28px;background:#ff8a3d;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;">' + Drupal.t('Сохранить ссылку') + '</button>'
      + '  </div>'
      + '</div>';

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const hrefInput = modal.querySelector('#cbf-link-href');
    const textInput = modal.querySelector('#cbf-link-text');
    const targetInput = modal.querySelector('#cbf-link-target');
    const relInput = modal.querySelector('#cbf-link-rel');

    const close = function () {
      if (overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
      }
      document.removeEventListener('keydown', onKey);
    };
    const onKey = function (e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
        e.preventDefault();
        apply();
      }
    };
    document.addEventListener('keydown', onKey);

    const setLinkText = function (link, text) {
      const handle = link.querySelector(':scope > .cbf-link-handle');
      Array.from(link.childNodes).forEach(function (n) {
        if (n !== handle) {
          link.removeChild(n);
        }
      });
      link.insertBefore(document.createTextNode(text), handle || null);
    };

    const apply = function () {
      const href = hrefInput.value.trim();
      const text = textInput.value;
      if (href) {
        a.setAttribute('href', href);
      }
      if (text !== '' && text !== currentText) {
        setLinkText(a, text);
      }
      if (targetInput.checked) {
        a.setAttribute('target', '_blank');
        // Keep rel sane when opening in a new tab.
        const relVal = relInput.value.trim();
        if (!relVal && !a.getAttribute('rel')) {
          a.setAttribute('rel', 'noopener');
        } else if (relVal) {
          a.setAttribute('rel', relVal);
        }
      } else {
        a.removeAttribute('target');
        const relVal = relInput.value.trim();
        if (relVal) {
          a.setAttribute('rel', relVal);
        } else {
          a.removeAttribute('rel');
        }
      }
      markDirty(host);
      close();
    };

    modal.querySelector('#cbf-link-apply').addEventListener('click', function (e) {
      e.preventDefault();
      apply();
    });
    modal.querySelector('#cbf-link-cancel').addEventListener('click', function (e) {
      e.preventDefault();
      close();
    });
    modal.querySelector('#cbf-link-unlink').addEventListener('click', function (e) {
      e.preventDefault();
      // Unwrap the link, keep its text.
      const parent = a.parentNode;
      if (parent) {
        const text = textInput.value !== '' ? textInput.value : currentText;
        parent.insertBefore(document.createTextNode(text), a);
        parent.removeChild(a);
        markDirty(host);
      }
      close();
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        close();
      }
    });
    hrefInput.focus();
    hrefInput.select();
  }

  // -- Save -------------------------------------------------------------------

  // Appends the CSRF token as ?token= query param. Routes with
  // `options: _csrf_token: TRUE` are validated by CsrfAccessCheck from the
  // query string; the X-CSRF-Token header alone is not enough on all
  // Drupal versions. We send both (query + header) for compatibility.
  function withCsrfToken(url, tokenOverride) {
    const token = tokenOverride || (drupalSettings && drupalSettings.code_block_field && drupalSettings.code_block_field.csrf_token);
    if (!token || !url || url.indexOf('token=') !== -1) {
      return url;
    }
    return url + (url.indexOf('?') === -1 ? '?' : '&') + 'token=' + encodeURIComponent(token);
  }

  function collectPayload(host) {
    const entry = getRegistryEntry(host);
    if (!entry || !entry.shadowRoot) {
      return null;
    }
    const root = entry.shadowRoot;
    // The first child is the <style> element; the second is the wrapper div.
    const contentDiv = root.querySelector('.cbf-shadow-content');
    if (!contentDiv) {
      return null;
    }
    // Strip edit-only decorations from the cloned HTML.
    const clone = contentDiv.cloneNode(true);
    clone.querySelectorAll('.cbf-link-handle').forEach(function (h) { h.parentNode && h.parentNode.removeChild(h); });
    clone.querySelectorAll('[contenteditable]').forEach(function (el) {
      el.removeAttribute('contenteditable');
      el.removeAttribute('spellcheck');
      el.classList.remove('cbf-editable');
    });
    clone.querySelectorAll('.cbf-editable-image').forEach(function (el) {
      el.classList.remove('cbf-editable-image');
    });
    clone.querySelectorAll('.cbf-editable-link').forEach(function (el) {
      el.classList.remove('cbf-editable-link');
    });
    // Remove background-image editing class.
    clone.querySelectorAll('.cbf-editable-bg-image').forEach(function (el) {
      el.classList.remove('cbf-editable-bg-image');
    });
    // CRITICAL: Remove ALL data-cbf-* attributes that the inline editor
    // added during enableEditing(). These are internal flags
    // (data-cbf-overlay-attached, data-cbf-link-handle-attached,
    // data-cbf-bg-image-attached) that MUST NOT be saved to the database
    // — if they are saved, the next enableEditing() call sees them and
    // skips re-attaching handlers, making images/links uneditable.
    clone.querySelectorAll('[data-cbf-overlay-attached]').forEach(function (el) {
      el.removeAttribute('data-cbf-overlay-attached');
    });
    clone.querySelectorAll('[data-cbf-link-handle-attached]').forEach(function (el) {
      el.removeAttribute('data-cbf-link-handle-attached');
    });
    clone.querySelectorAll('[data-cbf-bg-image-attached]').forEach(function (el) {
      el.removeAttribute('data-cbf-bg-image-attached');
    });
    // Legacy internal attr from the old Drupal-modal link picker — must not
    // be saved to the database.
    clone.querySelectorAll('[data-cbf-link-id]').forEach(function (el) {
      el.removeAttribute('data-cbf-link-id');
    });
    // Remove resize handles (they are siblings of the img, not children).
    clone.querySelectorAll('.cbf-img-resize-handle').forEach(function (h) {
      h.parentNode && h.parentNode.removeChild(h);
    });
    clone.querySelectorAll('.cbf-img-resizing').forEach(function (el) {
      el.classList.remove('cbf-img-resizing');
    });
    // Strip inline width/height styles added by resize handles ONLY if the
    // image still has natural dimensions. We keep the style if it was set
    // originally by the author — there is no reliable way to tell the
    // difference, so we keep the resized size (which is what the user
    // intended).
    // NOTE: this means resize persists in the saved HTML, which is the
    // desired behaviour.

    // Remove empty elements left by contenteditable (e.g. deleting the text
    // of an <li> leaves <li class=""><br></li>). An element is "empty" when
    // it has no text, no media children (img/svg/video/audio/iframe/input/
    // button) and no linked image — such nodes render as stray blank list
    // items / paragraphs, so drop them. Runs bottom-up so nested empties
    // collapse. Table cells are skipped (empty <td> is legitimate).
    const isEmptyEl = function (el) {
      if (el.querySelector('img, svg, video, audio, iframe, input, button, object, embed, picture, a[href] img')) {
        return false;
      }
      const text = (el.textContent || '').replace(/ /g, ' ').trim();
      if (text !== '') {
        return false;
      }
      // <br> placeholders don't count as content.
      const meaningful = Array.from(el.childNodes).some(function (n) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          const tag = n.tagName.toLowerCase();
          if (tag === 'br') {
            return false;
          }
          // An <a> with href but without text still navigates nowhere
          // useful inside edited prose — treat as empty unless it wraps
          // media (checked above).
          return true;
        }
        return false;
      });
      return !meaningful;
    };
    const hasHook = function (el) {
      if (el.hasAttribute('id') || el.hasAttribute('name')) {
        return true;
      }
      const cls = (el.getAttribute('class') || '').trim();
      // Structural hooks (grid, spacers, icons) are kept even when empty.
      if (cls !== '' && !/^cbf-(editable|edit)/.test(cls)) {
        return true;
      }
      return false;
    };
    const emptySel = 'li, p, span, h1, h2, h3, h4, h5, h6, a, strong, em, b, i, u, s, small, label, figcaption, blockquote, div';
    let removedEmpty = true;
    let guard = 0;
    while (removedEmpty && guard < 10) {
      removedEmpty = false;
      guard++;
      const candidates = Array.from(clone.querySelectorAll(emptySel)).reverse();
      candidates.forEach(function (el) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'div' && el.classList.contains('cbf-shadow-content')) {
          return;
        }
        if ((tag === 'div' || tag === 'span' || tag === 'blockquote') && hasHook(el)) {
          return;
        }
        // Never drop the last structural wrapper of a list itself here —
        // only its items.
        if (isEmptyEl(el)) {
          if (el.parentNode) {
            el.parentNode.removeChild(el);
            removedEmpty = true;
          }
        }
      });
    }
    // Tidy up attributes left behind: class="" / style="".
    clone.querySelectorAll('[class]').forEach(function (el) {
      if ((el.getAttribute('class') || '').trim() === '') {
        el.removeAttribute('class');
      }
    });
    clone.querySelectorAll('[style]').forEach(function (el) {
      if ((el.getAttribute('style') || '').trim() === '') {
        el.removeAttribute('style');
      }
    });

    const html = clone.innerHTML;
    // Build assets map from <img data-cbf-asset="key">.
    const assets = {};
    clone.querySelectorAll('img[data-cbf-asset]').forEach(function (img) {
      const key = img.getAttribute('data-cbf-asset');
      const fid = (entry.payload.assets && entry.payload.assets[key] && entry.payload.assets[key].fid) ? entry.payload.assets[key].fid : 0;
      assets[key] = {
        fid: fid,
        alt: img.getAttribute('alt') || '',
        src: img.getAttribute('src') || '',
      };
    });
    return {
      html: html,
      css: entry.payload.css || '',
      js: entry.payload.js || '',
      assets: assets,
    };
  }

  function onSave() {
    if (state.dirty.size === 0) {
      return;
    }
    const endpoints = (drupalSettings && drupalSettings.code_block_field && drupalSettings.code_block_field.endpoints) || {};
    if (!endpoints.save) {
      // eslint-disable-next-line no-console
      console.error('Code Block Field: save endpoint not configured.');
      return;
    }
    const saveBtn = document.querySelector('.cbf-js-save');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = Drupal.t('Сохранение…');
    }

    const saves = [];
    // Group dirty blocks by (entity_type, entity_id, field_name) so we can
    // batch-save multiple deltas of the same field in a single request.
    const groups = new Map();
    state.dirty.forEach(function (instanceId) {
      const host = document.querySelector('[data-cbf-instance="' + instanceId + '"]');
      if (!host) {
        return;
      }
      const key = host.getAttribute('data-cbf-entity-type') + ':' + host.getAttribute('data-cbf-entity-id') + ':' + host.getAttribute('data-cbf-field-name') + ':' + host.getAttribute('data-cbf-langcode');
      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key).push(host);
    });

    groups.forEach(function (hosts) {
      hosts.forEach(function (host) {
        const data = collectPayload(host);
        if (!data) {
          return;
        }
        const payload = {
          entity_type: host.getAttribute('data-cbf-entity-type'),
          entity_id: parseInt(host.getAttribute('data-cbf-entity-id'), 10),
          field_name: host.getAttribute('data-cbf-field-name'),
          delta: parseInt(host.getAttribute('data-cbf-delta'), 10),
          langcode: host.getAttribute('data-cbf-langcode'),
          html: data.html,
          css: data.css,
          js: data.js,
          assets: data.assets,
        };
        saves.push(fetch(withCsrfToken(endpoints.save), {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': drupalSettings.code_block_field.csrf_token,
          },
          body: JSON.stringify(payload),
        }).then(function (r) {
          // Handle non-JSON responses (e.g., HTML error pages from
          // access-denied or server errors).
          return r.text().then(function (text) {
            let json;
            try {
              json = JSON.parse(text);
            } catch (e) {
              json = { error: 'Server returned non-JSON response (HTTP ' + r.status + '): ' + text.substring(0, 500) };
            }
            return { host: host, response: json, ok: r.ok, status: r.status };
          });
        }));
      });
    });

    Promise.all(saves).then(function (results) {
      const failed = results.filter(function (r) { return !r.ok || (r.response && r.response.error); });
      // Log each save result to the console for debugging.
      results.forEach(function (r) {
        if (r.ok && !r.response.error) {
          // eslint-disable-next-line no-console
          console.log('Code Block Field: saved', {
            entity_type: r.host.getAttribute('data-cbf-entity-type'),
            entity_id: r.host.getAttribute('data-cbf-entity-id'),
            field: r.host.getAttribute('data-cbf-field-name'),
            delta: r.host.getAttribute('data-cbf-delta'),
            response: r.response,
          });
        } else {
          // eslint-disable-next-line no-console
          console.error('Code Block Field: save failed', {
            status: r.status,
            response: r.response,
            host: r.host,
          });
        }
      });
      results.forEach(function (r) {
        r.host.classList.remove('cbf-host--dirty');
      });
      state.dirty.clear();
      if (saveBtn) {
        saveBtn.textContent = Drupal.t('Сохранить');
        saveBtn.disabled = true;
      }
      if (failed.length) {
        // eslint-disable-next-line no-console
        console.error('Code Block Field: save failed for some blocks', failed);
        const errorMsg = failed[0].response && failed[0].response.error
          ? failed[0].response.error
          : Drupal.t('HTTP @status', { '@status': failed[0].status });
        window.alert(Drupal.t('Не удалось сохранить блоки: @error', { '@error': errorMsg }));
      } else {
        setHint(Drupal.t('Все изменения сохранены.'));
        setTimeout(function () { setHint(''); }, 3000);
      }
    }).catch(function (err) {
      // eslint-disable-next-line no-console
      console.error('Code Block Field: save error', err);
      if (saveBtn) {
        saveBtn.textContent = Drupal.t('Сохранить');
        saveBtn.disabled = false;
      }
      window.alert(Drupal.t('Сохранение не удалось: @error', { '@error': err.message || err }));
    });
  }

  // -- Per-block actions (⋮ menu: copy code / clone / delete) -----------------

  // Styles for the actions UI. They must be injected INTO the shadow root —
  // an external stylesheet cannot reach inside, and the host's light DOM
  // children do not render at all (a host always renders its shadow tree).
  // The container is appended to the shadow root but OUTSIDE the
  // .cbf-shadow-content element, so it never leaks into the saved HTML
  // (collectPayload serialises .cbf-shadow-content only).
  const BLOCK_ACTIONS_CSS = [
    '.cbf-block-actions { position: absolute; top: 30px; right: 4px; z-index: 6; }',
    '.cbf-block-actions__toggle { appearance: none; border: 1px solid rgba(255,255,255,.25);',
    '  background: rgba(15,17,32,.85); color: #fff; font-size: 15px; line-height: 1;',
    '  width: 26px; height: 26px; padding: 0; border-radius: 6px; cursor: pointer; }',
    '.cbf-block-actions__toggle:hover, .cbf-block-actions__toggle:focus { background: rgba(15,17,32,.98); }',
    '.cbf-block-actions__menu { position: absolute; right: 0; top: calc(100% + 4px);',
    '  min-width: 185px; padding: .3em 0; background: #fff; border: 1px solid #c9ccd1;',
    '  border-radius: 8px; box-shadow: 0 5px 16px rgba(0,0,0,.22); z-index: 7; }',
    '.cbf-block-actions__item { display: block; width: 100%; appearance: none;',
    '  background: transparent; border: none; box-shadow: none; margin: 0; padding: .45em 1em;',
    '  text-align: left; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;',
    '  color: #1d1d1d; cursor: pointer; }',
    '.cbf-block-actions__item:hover, .cbf-block-actions__item:focus { background: #eef3f9; }',
    '.cbf-block-actions__item--danger:hover, .cbf-block-actions__item--danger:focus {',
    '  background: #fdeaea; color: #a11212; }',
    '.cbf-block-actions__item--copied { color: #0a7d32; font-weight: bold; }',
  ].join('\n');

  /**
   * Injects the ⋮ actions button + dropdown into the block's SHADOW ROOT
   * (outside .cbf-shadow-content). «Скопировать код» works purely
   * client-side and is always offered; «Клонировать»/«Удалить» need the
   * action endpoint (configured since 1.6.0 — absent when the backend PHP
   * is older, e.g. stale opcache) and unlimited cardinality.
   */
  function injectBlockActions(host) {
    const entry = getRegistryEntry(host);
    if (!entry || !entry.shadowRoot) {
      return;
    }
    const root = entry.shadowRoot;
    if (root.querySelector('.cbf-block-actions')) {
      return;
    }
    const settings = (drupalSettings && drupalSettings.code_block_field) || {};
    const endpoints = settings.endpoints || {};
    const canAct = !!endpoints.action && !!host.getAttribute('data-cbf-entity-type');
    const canMutate = canAct && host.getAttribute('data-cbf-multiple') === '1';

    const wrap = document.createElement('div');
    wrap.className = 'cbf-block-actions';
    wrap.setAttribute('contenteditable', 'false');

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'cbf-block-actions__toggle';
    toggle.title = Drupal.t('Действия с блоком');
    toggle.setAttribute('aria-haspopup', 'true');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '⋮';

    const menu = document.createElement('div');
    menu.className = 'cbf-block-actions__menu';
    menu.hidden = true;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cbf-block-actions__item';
    copyBtn.textContent = Drupal.t('Скопировать код');
    copyBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      copyBlockCode(host, copyBtn);
    });

    const cloneBtn = document.createElement('button');
    cloneBtn.type = 'button';
    cloneBtn.className = 'cbf-block-actions__item';
    cloneBtn.textContent = Drupal.t('Клонировать');
    cloneBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      runBlockAction(host, 'clone');
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'cbf-block-actions__item cbf-block-actions__item--danger';
    deleteBtn.textContent = Drupal.t('Удалить');
    deleteBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      runBlockAction(host, 'delete');
    });

    menu.appendChild(copyBtn);
    // Clone / delete need the action endpoint and only make sense for
    // fields with unlimited cardinality (the backend refuses them for
    // single-value fields).
    if (canMutate) {
      menu.appendChild(cloneBtn);
      menu.appendChild(deleteBtn);
    }

    toggle.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = menu.hidden;
      closeBlockMenus();
      if (willOpen) {
        menu.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
      }
    });

    wrap.appendChild(toggle);
    wrap.appendChild(menu);

    if (!root.querySelector('style.cbf-block-actions-styles')) {
      const style = document.createElement('style');
      style.className = 'cbf-block-actions-styles';
      style.textContent = BLOCK_ACTIONS_CSS;
      root.appendChild(style);
    }
    root.appendChild(wrap);
  }

  /** Closes every open per-block actions dropdown (menus live in shadows). */
  function closeBlockMenus() {
    document.querySelectorAll('.cbf-host--inline-enabled.cbf-host--mounted').forEach(function (host) {
      const entry = window.codeBlockFieldRegistry && window.codeBlockFieldRegistry[host.getAttribute('data-cbf-instance')];
      const root = entry && entry.shadowRoot;
      if (!root) {
        return;
      }
      root.querySelectorAll('.cbf-block-actions__menu:not([hidden])').forEach(function (m) {
        m.hidden = true;
      });
      root.querySelectorAll('.cbf-block-actions__toggle[aria-expanded="true"]').forEach(function (t) {
        t.setAttribute('aria-expanded', 'false');
      });
    });
  }

  /** Copies text to the clipboard with an execCommand fallback. */
  function copyTextToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(helper);
      if (ok) {
        resolve();
      } else {
        reject(new Error('execCommand copy failed'));
      }
    });
  }

  /**
   * «Скопировать код»: HTML of the block as it looks right now (including
   * unsaved edits), plus CSS/JS sections when non-empty. Keeps the menu
   * open for a moment to show the «Скопировано ✓» feedback.
   */
  function copyBlockCode(host, itemBtn) {
    const data = collectPayload(host);
    if (!data) {
      window.alert(Drupal.t('Не удалось собрать код блока.'));
      return;
    }
    const parts = [data.html || ''];
    if ((data.css || '').trim()) {
      parts.push('<!-- CSS -->\n' + data.css);
    }
    if ((data.js || '').trim()) {
      parts.push('<!-- JS -->\n' + data.js);
    }
    copyTextToClipboard(parts.join('\n\n')).then(function () {
      const original = itemBtn.textContent;
      itemBtn.textContent = Drupal.t('Скопировано ✓');
      itemBtn.classList.add('cbf-block-actions__item--copied');
      setTimeout(function () {
        itemBtn.textContent = original;
        itemBtn.classList.remove('cbf-block-actions__item--copied');
        closeBlockMenus();
      }, 1200);
    }).catch(function () {
      window.alert(Drupal.t('Не удалось скопировать код в буфер обмена.'));
    });
  }

  /**
   * «Клонировать» / «Удалить»: POSTs the delta action to the backend and
   * reloads the page so the server re-renders the blocks with fresh
   * numbering. Unsaved edits anywhere on the page would be lost on the
   * reload, hence the extra warning.
   */
  function runBlockAction(host, action) {
    const settings = (drupalSettings && drupalSettings.code_block_field) || {};
    const endpoints = settings.endpoints || {};
    if (!endpoints.action) {
      console.error('Code Block Field: action endpoint not configured.');
      return;
    }

    let message;
    if (action === 'delete') {
      message = Drupal.t('Удалить этот блок? Изменение сохранится в ноду сразу.');
    } else {
      message = Drupal.t('Клонировать этот блок? Изменение сохранится в ноду сразу.');
    }
    if (state.dirty.size > 0) {
      message = Drupal.t('На странице есть несохранённые правки — обновление страницы их потеряет.') + '\n\n' + message;
    }
    if (!window.confirm(message)) {
      return;
    }

    setHint(Drupal.t('Применяем…'));

    const payload = {
      entity_type: host.getAttribute('data-cbf-entity-type'),
      entity_id: parseInt(host.getAttribute('data-cbf-entity-id'), 10),
      field_name: host.getAttribute('data-cbf-field-name'),
      delta: parseInt(host.getAttribute('data-cbf-delta'), 10),
      langcode: host.getAttribute('data-cbf-langcode'),
      action: action,
    };
    const token = settings.csrf_token_action || '';
    fetch(withCsrfToken(endpoints.action, token), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
      },
      body: JSON.stringify(payload),
    }).then(function (r) {
      return r.text().then(function (text) {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch (e) {
          json = null;
        }
        return { ok: r.ok, status: r.status, json: json };
      });
    }).then(function (res) {
      if (res.ok && res.json && res.json.success) {
        location.reload();
        return;
      }
      const rawError = (res.json && res.json.error) ? res.json.error : 'HTTP ' + res.status;
      // Человекопонятная подсказка для самого частого случая: поле с
      // одиночной кратностью не принимает новые дельты.
      const error = rawError.indexOf('does not allow adding or removing') !== -1
        ? Drupal.t('У поля одиночная кратность — добавлять и убирать блоки можно только у полей с «Неограниченно» в настройках хранения поля.')
        : rawError;
      setHint('');
      window.alert(Drupal.t('Не удалось выполнить действие: @error', { '@error': error }));
    }).catch(function (err) {
      setHint('');
      window.alert(Drupal.t('Не удалось выполнить действие: @error', { '@error': err.message || err }));
    });
  }

  // -- Per-element actions (right-click inside a block) -----------------------

  // Elements the right-click menu considers "meaningful": the menu walks up
  // from the exact target to the nearest match, so a right-click on text
  // inside an <li> offers the <li>, on a card text — the card <div>.
  const ELEMENT_PICK_SELECTOR = 'li, dt, dd, tr, td, th, thead, tbody, tfoot, table, '
    + 'p, h1, h2, h3, h4, h5, h6, blockquote, figure, figcaption, img, '
    + 'ul, ol, dl, section, article, aside, nav, header, footer, form, div';

  /**
   * Deep-clones an element and strips every edit-mode decoration
   * (contenteditable attributes, link/image handles, helper classes), so
   * the result is clean HTML ready for output or for re-insertion.
   */
  function cleanElementForOutput(el) {
    const clone = el.cloneNode(true);
    if (clone.nodeType !== 1) {
      return clone;
    }
    clone.removeAttribute('contenteditable');
    clone.removeAttribute('spellcheck');
    clone.classList.remove('cbf-editable', 'cbf-target-highlight');
    clone.querySelectorAll('[contenteditable]').forEach(function (n) {
      n.removeAttribute('contenteditable');
      n.removeAttribute('spellcheck');
    });
    clone.querySelectorAll('.cbf-link-handle, .cbf-img-resize-handle').forEach(function (n) {
      n.parentNode && n.parentNode.removeChild(n);
    });
    clone.querySelectorAll('.cbf-editable, .cbf-editable-image, .cbf-editable-link, .cbf-editable-bg-image, .cbf-target-highlight').forEach(function (n) {
      n.classList.remove('cbf-editable', 'cbf-editable-image', 'cbf-editable-link', 'cbf-editable-bg-image', 'cbf-target-highlight');
    });
    clone.querySelectorAll('[data-cbf-overlay-attached], [data-cbf-link-handle-attached], [data-cbf-bg-image-attached], [data-cbf-text-attached]').forEach(function (n) {
      delete n.dataset.cbfOverlayAttached;
      delete n.dataset.cbfLinkHandleAttached;
      delete n.dataset.cbfBgImageAttached;
      delete n.dataset.cbfTextAttached;
      // Пустой class="" остаётся после снятия cbf-классов — убрать.
      if (!n.getAttribute('class')) {
        n.removeAttribute('class');
      }
    });
    return clone;
  }

  /** Walks up from the exact target to the nearest meaningful element. */
  function pickActionElement(root, target) {
    let el = target;
    while (el && el !== root) {
      if (el.matches && el.matches(ELEMENT_PICK_SELECTOR)) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  /**
   * Short label for the element menu header: `<div.rc-card>`. cbf-* classes
   * (the module's own) are hidden.
   */
  function elementMenuLabel(el) {
    const tag = el.tagName.toLowerCase();
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/)
      .filter(function (c) { return c.indexOf('cbf-') !== 0; })
      .slice(0, 2).join('.');
    return '<' + tag + (cls ? '.' + cls : '') + '>';
  }

  /**
   * Nearest meaningful ancestor of an element (used for images: the card /
   * section that wraps them). "Meaningful" = has own non-cbf classes and
   * some text content, so bare image wrappers are skipped.
   */
  function nearestContentWrapper(el, contentDiv) {
    let node = el.parentElement;
    while (node && node !== contentDiv) {
      const classes = (node.getAttribute('class') || '').trim().split(/\s+/).filter(function (c) {
        return c && c.indexOf('cbf-') !== 0;
      });
      if (classes.length && node.textContent.trim().length > 0) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }

  let highlightedTarget = null;
  let activeQuickTarget = null; // { host, el }
  const COPIED_ELEMENT_STORAGE_KEY = 'cbf_copied_element_v1';
  let copiedElementCache = null; // { html: string, label: string }

  function setCopiedElement(el) {
    const clean = cleanElementForOutput(el);
    const payload = {
      html: clean.outerHTML,
      label: elementMenuLabel(el),
    };
    copiedElementCache = payload;
    try {
      window.sessionStorage.setItem(COPIED_ELEMENT_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) { /* ignore storage quota / private mode */ }
  }

  function getCopiedElement() {
    if (copiedElementCache && copiedElementCache.html) {
      return copiedElementCache;
    }
    try {
      const raw = window.sessionStorage.getItem(COPIED_ELEMENT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.html === 'string' && parsed.html.trim() !== '') {
          copiedElementCache = parsed;
          return parsed;
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function clearHighlightTarget() {
    if (highlightedTarget && highlightedTarget.classList) {
      highlightedTarget.classList.remove('cbf-target-highlight');
    }
    highlightedTarget = null;
  }

  function setHighlightTarget(el) {
    if (highlightedTarget === el) {
      return;
    }
    clearHighlightTarget();
    if (el && el.classList) {
      el.classList.add('cbf-target-highlight');
      highlightedTarget = el;
    }
  }

  function hideElementQuickBtn() {
    document.querySelectorAll('.cbf-element-quick-btn').forEach(function (b) {
      b.parentNode && b.parentNode.removeChild(b);
    });
    activeQuickTarget = null;
  }

  function showElementQuickBtn(host, el) {
    if (!state.active || !el || !el.getBoundingClientRect) {
      hideElementQuickBtn();
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hideElementQuickBtn();
      return;
    }
    let btn = document.querySelector('.cbf-element-quick-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cbf-element-quick-btn';
      btn.textContent = '⋮';
      btn.title = Drupal.t('Действия с элементом (копировать / вставить / клонировать / удалить)');
      btn.addEventListener('mouseenter', function () {
        if (activeQuickTarget) {
          setHighlightTarget(activeQuickTarget.el);
        }
      });
      btn.addEventListener('mouseleave', function () {
        if (!document.querySelector('.cbf-element-menu')) {
          clearHighlightTarget();
        }
      });
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (!activeQuickTarget) {
          return;
        }
        const r = btn.getBoundingClientRect();
        openElementMenu(activeQuickTarget.host, activeQuickTarget.el, r.right, r.bottom + 4);
      });
      document.body.appendChild(btn);
    }
    activeQuickTarget = { host: host, el: el };
    btn.style.left = Math.max(4, Math.min(rect.right - 22, window.innerWidth - 30)) + 'px';
    btn.style.top = Math.max(4, Math.min(rect.top - 12, window.innerHeight - 30)) + 'px';
  }

  /** Removes any open element context menu. */
  function closeElementMenu() {
    document.querySelectorAll('.cbf-element-menu').forEach(function (m) {
      m.parentNode && m.parentNode.removeChild(m);
    });
    clearHighlightTarget();
  }

  /**
   * Right-click menu for an arbitrary element inside a block: copy its
   * HTML or clone it in place (the clone lands next to the original and
   * marks the block dirty — save persists it).
   */
  function openElementMenu(host, el, x, y) {
    closeElementMenu();
    setHighlightTarget(el);
    const menu = document.createElement('div');
    menu.className = 'cbf-element-menu';

    const tag = el.tagName.toLowerCase();
    const head = document.createElement('div');
    head.className = 'cbf-element-menu__head';
    head.textContent = elementMenuLabel(el);
    menu.appendChild(head);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'cbf-element-menu__item';
    copyBtn.textContent = Drupal.t('Скопировать код');
    copyBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      copyTextToClipboard(cleanElementForOutput(el).outerHTML).then(function () {
        copyBtn.textContent = Drupal.t('Скопировано ✓');
        setTimeout(closeElementMenu, 700);
      }).catch(function () {
        window.alert(Drupal.t('Не удалось скопировать код в буфер обмена.'));
        closeElementMenu();
      });
    });
    menu.appendChild(copyBtn);

    const copyElBtn = document.createElement('button');
    copyElBtn.type = 'button';
    copyElBtn.className = 'cbf-element-menu__item';
    copyElBtn.textContent = Drupal.t('Скопировать элемент');
    copyElBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      setCopiedElement(el);
      copyElBtn.textContent = Drupal.t('Элемент скопирован ✓');
      setHint(Drupal.t('Элемент скопирован — выберите место и нажмите «Вставить элемент».'));
      setTimeout(closeElementMenu, 600);
    });
    menu.appendChild(copyElBtn);

    const copied = getCopiedElement();
    if (copied) {
      const pasteWrap = document.createElement('div');
      pasteWrap.className = 'cbf-element-menu__paste-wrap';

      const pasteBtn = document.createElement('button');
      pasteBtn.type = 'button';
      pasteBtn.className = 'cbf-element-menu__item cbf-element-menu__item--has-sub';
      pasteBtn.innerHTML = '';
      const pasteLabel = document.createElement('span');
      pasteLabel.textContent = Drupal.t('Вставить элемент');
      const pasteArrow = document.createElement('span');
      pasteArrow.className = 'cbf-element-menu__arrow';
      pasteArrow.textContent = '▸';
      pasteBtn.appendChild(pasteLabel);
      pasteBtn.appendChild(pasteArrow);
      pasteWrap.appendChild(pasteBtn);

      const sub = document.createElement('div');
      sub.className = 'cbf-element-menu__sub';
      sub.hidden = true;

      if (copied.label) {
        const preview = document.createElement('div');
        preview.className = 'cbf-element-menu__sub-note';
        preview.textContent = copied.label;
        sub.appendChild(preview);
      }

      const pasteAt = function (position) {
        const tpl = document.createElement('template');
        tpl.innerHTML = copied.html.trim();
        const node = tpl.content.firstElementChild;
        if (!node) {
          closeElementMenu();
          return;
        }
        el.insertAdjacentElement(position, node);
        closeElementMenu();
        enableEditing(host);
        markDirty(host);
        setHint(Drupal.t('Элемент вставлен — не забудьте «Сохранить».'));
      };

      const beforeBtn = document.createElement('button');
      beforeBtn.type = 'button';
      beforeBtn.className = 'cbf-element-menu__item cbf-element-menu__sub-item';
      beforeBtn.textContent = Drupal.t('↑ Вставить ДО текущего');
      beforeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        pasteAt('beforebegin');
      });
      sub.appendChild(beforeBtn);

      const afterBtn = document.createElement('button');
      afterBtn.type = 'button';
      afterBtn.className = 'cbf-element-menu__item cbf-element-menu__sub-item';
      afterBtn.textContent = Drupal.t('↓ Вставить ПОСЛЕ текущего');
      afterBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        pasteAt('afterend');
      });
      sub.appendChild(afterBtn);

      pasteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        sub.hidden = !sub.hidden;
        pasteArrow.textContent = sub.hidden ? '▸' : '▾';
        // Reposition if expanding pushed the menu past the bottom edge.
        const r = menu.getBoundingClientRect();
        if (r.bottom > window.innerHeight - 8) {
          menu.style.top = Math.max(4, window.innerHeight - r.height - 8) + 'px';
        }
      });

      pasteWrap.appendChild(sub);
      menu.appendChild(pasteWrap);
    }

    // <img> has no meaningful "clone next to itself" in most layouts.
    if (tag !== 'img') {
      const cloneBtn = document.createElement('button');
      cloneBtn.type = 'button';
      cloneBtn.className = 'cbf-element-menu__item';
      cloneBtn.textContent = Drupal.t('Клонировать элемент');
      cloneBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        const dup = cleanElementForOutput(el);
        el.insertAdjacentElement('afterend', dup);
        closeElementMenu();
        enableEditing(host);
        markDirty(host);
        setHint(Drupal.t('Элемент склонирован — не забудьте «Сохранить».'));
      });
      menu.appendChild(cloneBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'cbf-element-menu__item cbf-element-menu__item--danger';
      deleteBtn.textContent = Drupal.t('Удалить элемент');
      deleteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!window.confirm(Drupal.t('Удалить этот элемент? Изменение попадёт в блок — не забудьте «Сохранить».'))) {
          return;
        }
        el.parentNode && el.parentNode.removeChild(el);
        closeElementMenu();
        markDirty(host);
        setHint(Drupal.t('Элемент удалён — не забудьте «Сохранить».'));
      });
      menu.appendChild(deleteBtn);
    }

    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
  }

  /**
   * contextmenu handler (document-level, edit mode only). Right-clicks
   * cross the shadow boundary, so the real target is taken from
   * composedPath() — e.target at this level is the retargeted host.
   */
  function onInlineContextMenu(e) {
    if (!state.active) {
      return;
    }
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (!path.length) {
      return;
    }
    const innermost = path.find(function (n) { return n.nodeType === 1; });
    let contentDiv = null;
    let host = null;
    for (const n of path) {
      if (n.nodeType !== 1 || !n.classList) {
        continue;
      }
      if (!contentDiv && n.classList.contains('cbf-shadow-content')) {
        contentDiv = n;
      }
      if (n.classList.contains('cbf-host')) {
        host = n;
        break;
      }
    }
    if (!host || !contentDiv || !innermost) {
      return;
    }
    // Our own action menus: keep the browser default (they have their own
    // interaction, and copying them makes no sense).
    if (innermost.closest && (innermost.closest('.cbf-block-actions'))) {
      return;
    }
    const el = pickActionElement(contentDiv, innermost);
    if (!el || el === contentDiv) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    openElementMenu(host, el, e.clientX, e.clientY);
  }

  // -- Behaviour --------------------------------------------------------------

  Drupal.behaviors.codeBlockFieldInlineEditor = {
    attach: function (context) {
      // Build the floating toolbar once on the document level.
      if (context === document || context === document.body) {
        const hasInline = document.querySelector('.cbf-host--inline-enabled.cbf-host--mounted');
        if (hasInline && once('cbf-toolbar', 'body').length) {
          buildToolbar();
          // Right-click menu for arbitrary elements inside blocks.
          document.addEventListener('contextmenu', onInlineContextMenu);
          // Close per-block actions dropdowns and the element menu on
          // outside click / Escape.
          document.addEventListener('click', function (e) {
            if (e.target && e.target.closest && (e.target.closest('.cbf-block-actions') || e.target.closest('.cbf-element-quick-btn'))) {
              return;
            }
            closeBlockMenus();
            closeElementMenu();
          });
          document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') {
              closeBlockMenus();
              closeElementMenu();
            }
          });
        }
      }
    },
  };

  // Public API for themers / integrators.
  Drupal.codeBlockField = Drupal.codeBlockField || {};
  Drupal.codeBlockField.activate = function () { if (!state.active) { onToggle(); } };
  Drupal.codeBlockField.deactivate = function () { if (state.active) { onToggle(); } };

  // Bridge: convert the custom `InvokeCommand` callback used by the image
  // picker modal form into a DOM event.
  jQuery(document).on('codeBlockFieldImagePicked', function (e, payload) {
    document.dispatchEvent(new CustomEvent('codeBlockFieldImagePicked', { detail: payload }));
  });

})(Drupal, once);
