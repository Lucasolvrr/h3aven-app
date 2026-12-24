// Injected into the page (isolated world) by background.js: shows the save
// panel as a floating card with rounded corners in the page's top-right
// corner, or closes it if it's already open. The card is an iframe of the
// extension's own popup.html, so the page can't read anything inside it.
//
// The iframe talks back with window.postMessage (checked against its own
// window and origin): h3aven:ready, h3aven:height and h3aven:close.

function togglePanel(src) {
  const ID = 'h3aven-save-panel';
  const existing = document.getElementById(ID);
  if (existing) {
    if (typeof existing.h3avenClose === 'function') existing.h3avenClose();
    else existing.remove();
    return;
  }

  const frame = document.createElement('iframe');
  frame.id = ID;
  frame.src = src;
  frame.title = 'Save to h3aven';
  frame.setAttribute('allowtransparency', 'true');
  Object.assign(frame.style, {
    position: 'fixed',
    top: '16px',
    right: '16px',
    width: '380px',
    height: '480px',
    maxHeight: 'calc(100vh - 32px)',
    margin: '0',
    padding: '0',
    border: '0',
    borderRadius: '18px',
    background: '#181818',
    colorScheme: 'dark',
    boxShadow: '0 24px 64px rgba(0, 0, 0, 0.45), 0 2px 10px rgba(0, 0, 0, 0.3), 0 0 0 1px rgba(255, 255, 255, 0.08)',
    zIndex: '2147483647',
    opacity: '0',
    transform: 'translateY(-6px) scale(0.98)',
    transformOrigin: 'top right',
    transition: 'opacity 140ms ease, transform 180ms cubic-bezier(0.2, 0.7, 0.2, 1)',
  });

  const origin = new URL(src).origin;

  function close() {
    removeEventListener('message', onMessage);
    document.removeEventListener('mousedown', onPageDown, true);
    document.removeEventListener('keydown', onPageKey, true);
    frame.remove();
  }

  function onMessage(event) {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const data = event.data || {};
    if (data.type === 'h3aven:close') close();
    else if (data.type === 'h3aven:height' && Number.isFinite(data.height)) frame.style.height = `${Math.ceil(data.height)}px`;
    else if (data.type === 'h3aven:ready') {
      frame.style.opacity = '1';
      frame.style.transform = 'none';
      frame.focus();
    }
  }

  // A click anywhere on the page (outside the card) closes it, like a popup.
  const onPageDown = (event) => {
    if (event.target !== frame) close();
  };
  // Escape while the page still has focus (the card handles its own).
  const onPageKey = (event) => {
    if (event.key === 'Escape') close();
  };

  frame.h3avenClose = close;
  addEventListener('message', onMessage);
  document.addEventListener('mousedown', onPageDown, true);
  document.addEventListener('keydown', onPageKey, true);
  (document.body || document.documentElement).append(frame);
}
