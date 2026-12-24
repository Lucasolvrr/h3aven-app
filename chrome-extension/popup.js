// Popup: connect once (through the web app), then save the current tab with
// tags and a collection. Plain fetch against Supabase's REST API, so nothing
// has to be bundled. Rows are written the same way web-app/js/data/store.js
// writes them, so a bookmark looks identical wherever it was captured.

function domainOf(input) {
  try {
    return new URL(input).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

// Same canonical form as web-app/js/lib/url.js (duplicate detection relies on it).
const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|gclsrc|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src|ref_url|_hsenc|_hsmi|si|spm)$/i;
function normalizeUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    return String(input || '').trim().toLowerCase();
  }
  const params = [...url.searchParams.entries()].filter(([key]) => !TRACKING_PARAMS.test(key));
  params.sort(([a], [b]) => a.localeCompare(b));
  const query = params.map(([k, v]) => (v ? `${k}=${v}` : k)).join('&');
  return `${domainOf(url)}${url.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
}

function detectSource(url) {
  const host = domainOf(url);
  if (host.includes('youtube.com') || host.includes('youtu.be')) return 'youtube';
  if (host.includes('twitter.com') || host.includes('x.com')) return 'twitter';
  if (host.includes('reddit.com')) return 'reddit';
  return 'site';
}

// The richer type the web app uses to fetch metadata and draw cards.
function detectContentType(url) {
  const host = domainOf(url);
  if (host.includes('youtube.com') || host.includes('youtu.be')) return 'youtube';
  if (host.includes('open.spotify.com')) return 'music';
  if ((host.includes('twitter.com') || host === 'x.com') && /\/status\//.test(url)) return 'tweet';
  if (host.includes('instagram.com')) return 'instagram';
  if (host.includes('reddit.com')) return 'social';
  return 'link';
}

const TYPE_LABELS = { youtube: 'Video', music: 'Music', tweet: 'Post', instagram: 'Instagram', social: 'Post', link: 'Link' };

function parseJwt(token) {
  const payload = token.split('.')[1];
  return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
}

/** The connection is gone for good (revoked, expired, used twice): reconnecting is the only fix. */
class ExpiredError extends Error {}

async function refreshAccessToken(refreshToken) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  } catch {
    throw new Error('Could not reach h3aven. Check your connection.');
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new ExpiredError();
  if (!res.ok) throw new Error('h3aven is not answering right now. Try again in a moment.');
  const data = await res.json();
  // Supabase rotates the refresh token on every use: always keep the new one.
  await chrome.storage.local.set({ refresh_token: data.refresh_token });
  const claims = parseJwt(data.access_token);
  return { accessToken: data.access_token, userId: claims.sub, email: claims.email || data.user?.email || null };
}

function apiHeaders(accessToken, extra = {}) {
  return { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', ...extra };
}

async function getRows(accessToken, path) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: apiHeaders(accessToken) });
  if (!res.ok) throw new Error(`GET ${path} failed`);
  return res.json();
}

/**
 * Existing tags and collections, for suggestions and the picker. Collections
 * only exist after the bookmark-manager migration; without them the picker is
 * hidden and the row is saved without the newer columns, like the app does.
 */
async function loadLibrary(accessToken) {
  const [tags, collections] = await Promise.all([
    getRows(accessToken, 'tags?select=id,name&order=name').catch(() => []),
    Promise.all([
      getRows(accessToken, 'categories?select=id,name,position&order=position'),
      getRows(accessToken, 'subcategories?select=id,name,category_id,position&order=position'),
    ]).catch(() => null),
  ]);
  return { tags, categories: collections?.[0] || [], subcategories: collections?.[1] || [], schemaReady: Boolean(collections) };
}

const NEEDS_ENRICHMENT = new Set(['link', 'social', 'youtube', 'music', 'tweet', 'instagram']);

async function saveLink({ session, library, url, title, favicon, tagNames, collection }) {
  const { accessToken, userId } = session;
  const contentType = detectContentType(url);
  const needsEnrichment = NEEDS_ENRICHMENT.has(contentType);

  const row = {
    url,
    title: title || null,
    favicon_url: favicon || null,
    source: detectSource(url),
    content_type: contentType,
    fetch_status: needsEnrichment ? 'pending' : 'ready',
    metadata: { ...(title ? { title } : {}), captured_via: 'extension' },
  };
  if (library.schemaReady) {
    Object.assign(row, {
      normalized_url: normalizeUrl(url),
      domain: domainOf(url),
      category_id: collection.categoryId,
      subcategory_id: collection.categoryId ? collection.subcategoryId : null,
    });
  }

  const linkRes = await fetch(`${SUPABASE_URL}/rest/v1/links`, {
    method: 'POST',
    headers: apiHeaders(accessToken, { Prefer: 'return=representation' }),
    body: JSON.stringify(row),
  });
  if (!linkRes.ok) throw new Error('Could not save the link.');
  const [linkRow] = await linkRes.json();

  if (tagNames.length) {
    // Reuse tags that already exist (any case), create the rest in one request.
    const byName = new Map(library.tags.map((t) => [t.name.toLowerCase(), t.id]));
    const missing = tagNames.filter((name) => !byName.has(name.toLowerCase()));
    if (missing.length) {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/tags?on_conflict=user_id,name`, {
        method: 'POST',
        headers: apiHeaders(accessToken, { Prefer: 'resolution=merge-duplicates,return=representation' }),
        body: JSON.stringify(missing.map((name) => ({ user_id: userId, name }))),
      });
      if (res.ok) (await res.json()).forEach((t) => byName.set(t.name.toLowerCase(), t.id));
    }
    const pairs = tagNames
      .map((name) => byName.get(name.toLowerCase()))
      .filter(Boolean)
      .map((tag_id) => ({ link_id: linkRow.id, tag_id }));
    if (pairs.length) {
      await fetch(`${SUPABASE_URL}/rest/v1/link_tags`, {
        method: 'POST',
        headers: apiHeaders(accessToken, { Prefer: 'resolution=ignore-duplicates' }),
        body: JSON.stringify(pairs),
      });
    }
  }

  if (needsEnrichment) {
    try {
      await fetch(`${SUPABASE_URL}/functions/v1/fetch-metadata`, {
        method: 'POST',
        headers: apiHeaders(accessToken),
        body: JSON.stringify({ action: 'enrich', linkId: linkRow.id, url, contentType }),
      });
    } catch (err) {
      // Best effort: the row is saved; only the preview image is missing.
      console.error(err);
    }
  }
}

// --- views ------------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showConnect(message) {
  $('form-view').classList.add('hidden');
  $('connect-view').classList.remove('hidden');
  const text = $('connect-text');
  text.textContent = message || 'Connect this extension to your h3aven account. It takes one click.';
  text.classList.toggle('is-error', Boolean(message));
  $('connect-btn').textContent = message ? 'Connect again' : 'Connect to h3aven';
  $('connect-btn').focus();
}

function setStatus(text, kind = '') {
  const status = $('status');
  status.textContent = text;
  status.className = `status${kind ? ` is-${kind}` : ''}`;
}

function setHeading(title) {
  const name = $('save-title-name');
  name.textContent = title || 'this page';
  name.classList.toggle('quoted', Boolean(title));
}

function showPage(tab) {
  const url = tab?.url || '';
  $('title-input').value = tab?.title || '';
  setHeading(tab?.title || '');
  $('page-domain').textContent = domainOf(url) || url;
  $('page-type').textContent = TYPE_LABELS[detectContentType(url)] || 'Link';

  const avatar = $('page-avatar');
  const icon = tab?.favIconUrl;
  if (icon && /^(https?|data):/.test(icon)) {
    const img = el('img');
    img.alt = '';
    img.src = icon;
    img.addEventListener('error', () => {
      img.remove();
      avatar.classList.remove('has-icon');
    });
    avatar.append(img);
    avatar.classList.add('has-icon');
  }
}

// --- tag field ------------------------------------------------------------------------

function createTagField({ onSubmit }) {
  const input = $('tag-input');
  const list = $('chips');
  const menu = $('tag-suggestions');
  let tags = [];
  let known = [];
  let options = [];
  let active = -1;
  let marked = false;

  const clean = (value) => value.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 40);
  const has = (name) => tags.some((t) => t.toLowerCase() === name.toLowerCase());

  function renderChips() {
    list.replaceChildren(
      ...tags.map((name, index) => {
        const chip = el('li', `chip${marked && index === tags.length - 1 ? ' is-marked' : ''}`);
        chip.append(el('span', 'chip-text', name));
        const remove = el('button', 'chip-remove');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove ${name}`);
        remove.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
        remove.addEventListener('click', () => {
          tags.splice(index, 1);
          renderChips();
          input.focus();
        });
        chip.append(remove);
        return chip;
      })
    );
  }

  function add(raw) {
    const name = clean(raw);
    if (!name || has(name)) return;
    // Prefer the spelling of an existing tag.
    tags.push(known.find((t) => t.toLowerCase() === name.toLowerCase()) || name);
    marked = false;
    renderChips();
  }

  function close() {
    menu.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    options = [];
    active = -1;
  }

  function renderMenu() {
    const query = clean(input.value).toLowerCase();
    if (!query) return close();
    const matches = known
      .filter((name) => !has(name))
      .filter((name) => name.toLowerCase().split(/[\s/-]+/).some((word) => word.startsWith(query)) || name.toLowerCase().startsWith(query))
      .slice(0, 6);
    options = matches.map((name) => ({ name, isNew: false }));
    if (!has(query) && !known.some((name) => name.toLowerCase() === query)) options.push({ name: clean(input.value), isNew: true });
    if (!options.length) return close();
    active = 0;
    menu.replaceChildren(
      ...options.map((option, index) => {
        const item = el('li', `option${option.isNew ? ' option-new' : ''}`);
        item.id = `tag-option-${index}`;
        item.setAttribute('role', 'option');
        if (option.isNew) {
          item.append('Create ');
          item.append(el('b', '', `“${option.name}”`));
        } else {
          item.textContent = option.name;
        }
        // mousedown, not click: keeps focus in the field.
        item.addEventListener('mousedown', (event) => {
          event.preventDefault();
          choose(index);
        });
        return item;
      })
    );
    menu.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    highlight();
  }

  function highlight() {
    [...menu.children].forEach((item, index) => {
      item.classList.toggle('is-active', index === active);
      item.setAttribute('aria-selected', String(index === active));
    });
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `tag-option-${active}`);
      menu.children[active]?.scrollIntoView({ block: 'nearest' });
    }
  }

  function choose(index) {
    add(options[index].name);
    input.value = '';
    close();
  }

  input.addEventListener('input', () => {
    marked = false;
    if (input.value.includes(',')) {
      const parts = input.value.split(',');
      input.value = parts.pop();
      parts.forEach(add);
    }
    renderChips();
    renderMenu();
  });

  input.addEventListener('keydown', (event) => {
    const open = !menu.classList.contains('hidden');
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault();
      active = (active + 1) % options.length;
      highlight();
    } else if (event.key === 'ArrowUp' && open) {
      event.preventDefault();
      active = (active - 1 + options.length) % options.length;
      highlight();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open && active >= 0) choose(active);
      else if (input.value.trim()) {
        add(input.value);
        input.value = '';
        close();
      } else onSubmit();
    } else if ((event.key === 'Tab' || event.key === ';') && input.value.trim()) {
      event.preventDefault();
      if (open && active >= 0) choose(active);
      else {
        add(input.value);
        input.value = '';
        close();
      }
    } else if (event.key === 'Backspace' && !input.value && tags.length) {
      if (marked) {
        tags.pop();
        marked = false;
      } else marked = true;
      renderChips();
    } else if (event.key === 'Escape' && (input.value || open)) {
      // Clear first; only a second Escape closes the popup.
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      close();
    }
  });

  input.addEventListener('blur', () => {
    marked = false;
    renderChips();
    close();
  });
  $('chip-field').addEventListener('mousedown', (event) => {
    if (event.target === event.currentTarget) {
      event.preventDefault();
      input.focus();
    }
  });

  return {
    setKnown(names) {
      known = names;
    },
    /** Every tag, including text typed but not yet turned into a chip. */
    values() {
      if (input.value.trim()) {
        add(input.value);
        input.value = '';
      }
      return [...tags];
    },
  };
}

// --- collection picker ----------------------------------------------------------------

const INBOX = { categoryId: null, subcategoryId: null };

// Case- and accent-insensitive, so "referencias" finds "Referências".
const fold = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * Collection picker: a search field (focused on open) over the list of
 * collections and folders. With many folders, typing narrows the list; the
 * arrow keys move through what is left and Enter picks.
 */
function createCollectionPicker() {
  const trigger = $('collection-trigger');
  const menu = $('collection-menu');
  const search = $('collection-search');
  const list = $('collection-options');
  let options = [{ ...INBOX, label: 'Inbox', hint: 'Sort it later from the app' }];
  let selected = 0;
  let visible = [0]; // indexes into options, in display order
  let active = 0; // position in visible

  const CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  function paint() {
    $('collection-label').textContent = options[selected].label;
    $('collection-hint').textContent = options[selected].hint;
  }

  /** Everything when empty (as a tree); otherwise the matches, best first, as a flat list. */
  function filter(query) {
    const q = fold(query.trim());
    if (!q) return options.map((_, index) => index);
    const scored = [];
    options.forEach((option, index) => {
      const name = fold(option.name || option.label);
      const parent = option.subcategoryId ? fold(option.parentName) : '';
      let score = -1;
      if (name.startsWith(q)) score = 0;
      else if (name.split(/[\s/&-]+/).some((word) => word.startsWith(q))) score = 1;
      else if (name.includes(q)) score = 2;
      else if (parent.includes(q)) score = 3; // every folder of a matching collection
      if (score >= 0) scored.push({ index, score });
    });
    return scored.sort((a, b) => a.score - b.score || a.index - b.index).map((entry) => entry.index);
  }

  function render() {
    const query = search.value.trim();
    visible = filter(query);
    const flat = Boolean(query);
    if (!visible.length) {
      list.replaceChildren(el('li', 'option-empty', `No collection or folder matches \u201C${query}\u201D`));
      search.removeAttribute('aria-activedescendant');
      return;
    }
    list.replaceChildren(
      ...visible.map((index, position) => {
        const option = options[index];
        const item = el('li', `option${option.subcategoryId && !flat ? ' option-sub' : ''}`);
        item.id = `collection-option-${position}`;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(index === selected));
        item.append(el('span', 'option-label', option.subcategoryId ? option.name : option.label));
        // In search results a folder shows which collection it belongs to.
        if (flat && option.subcategoryId) item.append(el('span', 'option-parent', option.parentName));
        if (index === selected) {
          const check = el('span', 'option-check');
          check.innerHTML = CHECK;
          item.append(check);
        }
        item.addEventListener('mousedown', (event) => event.preventDefault());
        item.addEventListener('click', () => pick(index));
        return item;
      })
    );
    highlight();
  }

  function highlight() {
    [...list.children].forEach((item, position) => item.classList.toggle('is-active', position === active));
    search.setAttribute('aria-activedescendant', `collection-option-${active}`);
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }

  function open() {
    search.value = '';
    // The menu opens upward; keep the search field inside the popup by giving
    // the list only the room left above the trigger (minus the field itself).
    const room = trigger.getBoundingClientRect().top - 12 - 44;
    list.style.maxHeight = `${Math.max(120, Math.min(228, room))}px`;
    render();
    active = Math.max(0, visible.indexOf(selected));
    highlight();
    menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
    search.setAttribute('aria-expanded', 'true');
    search.focus();
  }

  function close({ focus = true } = {}) {
    menu.classList.add('hidden');
    trigger.setAttribute('aria-expanded', 'false');
    search.setAttribute('aria-expanded', 'false');
    if (focus) trigger.focus();
  }

  function pick(index) {
    selected = index;
    paint();
    close();
    const { categoryId, subcategoryId } = options[index];
    chrome.storage.local.set({ last_collection: { categoryId, subcategoryId } });
  }

  // Keep focus in the search field while pressing the trigger, so its blur
  // doesn't close the menu just before the click toggles it open again.
  trigger.addEventListener('mousedown', (event) => event.preventDefault());
  trigger.addEventListener('click', () => (menu.classList.contains('hidden') ? open() : close()));
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    }
  });

  search.addEventListener('input', () => {
    active = 0;
    render();
  });

  search.addEventListener('keydown', (event) => {
    const { key } = event;
    if (key === 'Enter') {
      event.preventDefault();
      if (visible.length) pick(visible[active]);
      return;
    }
    if (key === 'Escape') {
      // Clear first; a second Escape closes the menu.
      event.preventDefault();
      event.stopPropagation();
      if (search.value) {
        search.value = '';
        active = 0;
        render();
      } else close();
      return;
    }
    if (key === 'Tab') {
      close({ focus: false });
      return;
    }
    if (!visible.length) return;
    if (key === 'ArrowDown') active = (active + 1) % visible.length;
    else if (key === 'ArrowUp') active = (active - 1 + visible.length) % visible.length;
    else return;
    event.preventDefault();
    highlight();
  });

  menu.addEventListener('focusout', (event) => {
    if (!menu.contains(event.relatedTarget)) close({ focus: false });
  });

  return {
    setCollections(categories, subcategories, last) {
      options = [{ ...INBOX, label: 'Inbox', hint: 'Sort it later from the app' }];
      for (const category of categories) {
        options.push({ categoryId: category.id, subcategoryId: null, label: category.name, name: category.name, hint: `Saved to ${category.name}` });
        for (const sub of subcategories.filter((s) => s.category_id === category.id)) {
          options.push({
            categoryId: category.id,
            subcategoryId: sub.id,
            label: `${category.name} / ${sub.name}`,
            name: sub.name,
            parentName: category.name,
            hint: `${category.name} › ${sub.name}`,
          });
        }
      }
      // Reopen where the last bookmark went, if that collection still exists.
      const index = last ? options.findIndex((o) => o.categoryId === last.categoryId && o.subcategoryId === last.subcategoryId) : -1;
      selected = Math.max(0, index);
      paint();
    },
    value() {
      const { categoryId, subcategoryId } = options[selected];
      return { categoryId, subcategoryId };
    },
  };
}

// --- embedded card vs. popup ------------------------------------------------------------
// background.js shows this page inside the current tab (an iframe card, see
// panel-inject.js) and passes the tab in the URL. Opened as a regular popup
// (pages where the card can't be shown), it reads the active tab itself.

const PARAMS = new URLSearchParams(location.search);
const EMBEDDED = PARAMS.get('embed') === '1' && window.parent !== window;

function closePanel() {
  if (EMBEDDED) window.parent.postMessage({ type: 'h3aven:close' }, '*');
  else window.close();
}

async function currentTab() {
  if (EMBEDDED) return { url: PARAMS.get('url') || '', title: PARAMS.get('title') || '', favIconUrl: PARAMS.get('icon') || '' };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

/** Tells the page the card has content, so it fades in and takes focus. */
function announceReady() {
  if (EMBEDDED) window.parent.postMessage({ type: 'h3aven:ready' }, '*');
}

if (EMBEDDED) {
  document.body.classList.add('is-embedded');
  // The card fits its content: report the height whenever it changes.
  new ResizeObserver(() => {
    window.parent.postMessage({ type: 'h3aven:height', height: document.body.getBoundingClientRect().height }, '*');
  }).observe(document.body);
  // Escape that no field used closes the card, as it would a popup.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) closePanel();
  });
}

// --- main -----------------------------------------------------------------------------

$('connect-btn').addEventListener('click', async () => {
  // The app signs the person in (if needed) and hands this extension a session of its own.
  await chrome.tabs.create({ url: `${APP_URL}#/connect` });
  closePanel();
});

$('open-app-btn').addEventListener('click', async () => {
  await chrome.tabs.create({ url: APP_URL });
  closePanel();
});

$('disconnect-btn').addEventListener('click', async () => {
  await chrome.storage.local.remove(['refresh_token', 'email']);
  showConnect();
});

async function main() {
  const { refresh_token: refreshToken, email, last_collection: lastCollection } = await chrome.storage.local.get([
    'refresh_token',
    'email',
    'last_collection',
  ]);
  if (!refreshToken) {
    showConnect();
    announceReady();
    return;
  }

  $('connect-view').classList.add('hidden');
  $('form-view').classList.remove('hidden');
  $('account').textContent = email ? `Saving to ${email}` : 'Connected';

  const tab = await currentTab();
  showPage(tab);
  $('title-input').addEventListener('input', (event) => setHeading(event.target.value.trim()));

  const form = $('save-form');
  const tagField = createTagField({ onSubmit: () => form.requestSubmit() });
  const picker = createCollectionPicker();
  $('save-btn').focus();
  announceReady();

  let session = null;
  let library = { tags: [], categories: [], subcategories: [], schemaReady: false };
  const ready = refreshAccessToken(refreshToken).then(
    async (value) => {
      session = value;
      if (value.email && value.email !== email) {
        chrome.storage.local.set({ email: value.email });
        $('account').textContent = `Saving to ${value.email}`;
      }
      library = await loadLibrary(value.accessToken);
      tagField.setKnown(library.tags.map((t) => t.name));
      picker.setCollections(library.categories, library.subcategories, lastCollection);
      $('collection-section').classList.toggle('hidden', !library.schemaReady);
    },
    async (error) => {
      if (error instanceof ExpiredError) {
        await chrome.storage.local.remove(['refresh_token', 'email']);
        showConnect('This connection has expired. Connect again to keep saving.');
      } else {
        setStatus(error.message, 'error');
      }
    }
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('save-btn');
    if (button.disabled) return;
    button.disabled = true;
    setStatus('Saving…');
    await ready;
    if (!session) {
      button.disabled = false;
      return;
    }
    try {
      await saveLink({
        session,
        library,
        url: tab?.url || '',
        title: $('title-input').value.trim(),
        favicon: /^https?:/.test(tab?.favIconUrl || '') ? tab.favIconUrl : null,
        tagNames: tagField.values(),
        collection: picker.value(),
      });
      setStatus('Saved to h3aven', 'ok');
      setTimeout(closePanel, 800);
    } catch (error) {
      setStatus(error.message, 'error');
      button.disabled = false;
    }
  });
}

main();
