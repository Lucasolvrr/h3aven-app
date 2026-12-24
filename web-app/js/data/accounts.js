// Several accounts in one browser (say, work and personal). Each account keeps
// its own Supabase session under its own storage key, so only one session is
// ever live and tokens never move between keys. Switching sets the active
// account and reloads the page, which boots against that account's session.

import { STORAGE } from '../config.js';
import { readJson, writeJson } from '../lib/dom.js';

// Supabase's own default key: where the session signed in before multiple
// accounts existed lives, so that person stays signed in.
const DEFAULT_SLOT = 'default';

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the app still works with one account.
  }
}

/** [{ slot, id, email, name, avatar }], in the order they were added. */
export function listAccounts() {
  return readJson(STORAGE.accounts, []).filter((account) => account && account.slot && account.email);
}

export const activeSlot = () => read(STORAGE.activeAccount) || DEFAULT_SLOT;

/** The Supabase auth storage key for a slot; undefined keeps Supabase's default. */
export const storageKeyFor = (slot) => (slot === DEFAULT_SLOT ? undefined : `sb-h3aven-${slot}`);

/** Removes a slot's saved session (Supabase keeps a few keys next to the main one). */
function clearSlotSession(slot) {
  const key = storageKeyFor(slot);
  if (!key) return; // the default slot's keys belong to Supabase's own sign-out
  for (const suffix of ['', '-code-verifier', '-user']) write(`${key}${suffix}`, null);
}

/** Records the signed-in user against the active slot (called on every sign-in). */
export function rememberAccount(user, name) {
  const slot = activeSlot();
  const meta = user.user_metadata || {};
  const entry = { slot, id: user.id, email: user.email, name: name || '', avatar: meta.avatar_url || meta.picture || '' };
  const accounts = listAccounts();
  // The same account signed in again under a new slot: keep the new one only.
  for (const other of accounts) if (other.id === user.id && other.slot !== slot) clearSlotSession(other.slot);
  const next = accounts.filter((account) => account.id !== user.id && account.slot !== slot);
  const index = accounts.findIndex((account) => account.slot === slot || account.id === user.id);
  next.splice(index === -1 ? next.length : Math.min(index, next.length), 0, entry);
  writeJson(STORAGE.accounts, next);
}

/** Drops the active account from the list (after it signs out). */
export function forgetActiveAccount() {
  const slot = activeSlot();
  clearSlotSession(slot);
  writeJson(STORAGE.accounts, listAccounts().filter((account) => account.slot !== slot));
}

function reloadInto(slot) {
  write(STORAGE.activeAccount, slot === DEFAULT_SLOT ? null : slot);
  location.replace(`${location.pathname}#/`);
  location.reload();
}

export function switchAccount(slot) {
  if (slot === activeSlot()) return;
  write(STORAGE.addingFrom, null);
  reloadInto(slot);
}

/** Opens a fresh, empty slot and reloads to sign in there. */
export function addAccount() {
  write(STORAGE.addingFrom, activeSlot());
  const slot = typeof crypto.randomUUID === 'function' ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  reloadInto(slot);
}

/** True while the page is waiting for a new account to sign in. */
export const isAddingAccount = () => Boolean(read(STORAGE.addingFrom));

/** The new account signed in: nothing left to undo. */
export const finishAddingAccount = () => write(STORAGE.addingFrom, null);

/** Gave up on adding: forget the empty slot and go back to the account before. */
export function cancelAddingAccount() {
  const from = read(STORAGE.addingFrom);
  write(STORAGE.addingFrom, null);
  clearSlotSession(activeSlot());
  if (from) reloadInto(from);
}
