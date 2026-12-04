import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

type DraftValue = { key: string; value: string; checked?: boolean; kind: 'value' | 'checked' };
type DraftSnapshot = { savedAt: number; values: DraftValue[] };

const STORAGE_PREFIX = 'spc-vision-form-draft-v1';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const eligible = (element: Element): element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  const type = (element.type || 'text').toLowerCase();
  if (['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image'].includes(type)) return false;
  const sensitive = [element.name, element.id, element.autocomplete, element.getAttribute('aria-label') || '']
    .join(' ').toLowerCase();
  if (/password|senha|token|secret|authorization|cartao|cartão|credit.?card|cvv|cvc/.test(sensitive)) return false;
  return true;
};

const fieldIdentity = (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, index: number) => {
  const explicit = element.getAttribute('data-draft-key') || element.name || element.id ||
    element.getAttribute('aria-label') || element.getAttribute('placeholder');
  return explicit ? `${element.tagName.toLowerCase()}:${explicit}#${index}` : `${element.tagName.toLowerCase()}:index-${index}`;
};

const formIdentity = (form: HTMLFormElement | null, forms: HTMLFormElement[]) => {
  if (!form) return 'page-fields';
  const explicit = form.getAttribute('data-draft-key') || form.id || form.getAttribute('name');
  return explicit ? `form:${explicit}` : `form:index-${forms.indexOf(form)}`;
};

const storageKey = (userId: string, route: string, formKey: string) =>
  `${STORAGE_PREFIX}:${userId}:${encodeURIComponent(route)}:${encodeURIComponent(formKey)}`;

const readSnapshot = (key: string): DraftSnapshot | null => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraftSnapshot;
    if (!parsed || !Array.isArray(parsed.values) || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch { return null; }
};

const setNativeValue = (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
};

export default function FormDraftPersistence() {
  const { user } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!user?.id) return;
    const route = `${location.pathname}${location.search}`;
    let restoreTimer: number | undefined;
    let restored = false;

    const getControls = (form: HTMLFormElement | null) => {
      const scope: ParentNode = form || document;
      return Array.from(scope.querySelectorAll('input, textarea, select')).filter((element): element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => eligible(element) && (form !== null || !element.closest('form')));
    };

    const persistForm = (form: HTMLFormElement | null) => {
      const forms = Array.from(document.forms);
      const formKey = formIdentity(form, forms);
      const controls = getControls(form);
      const values: DraftValue[] = controls.map((element, index) => {
        const key = fieldIdentity(element, index);
        if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
          return { key, value: element.value, checked: element.checked, kind: 'checked' };
        }
        return { key, value: element.value, kind: 'value' };
      });
      const key = storageKey(user.id, route, formKey);
      try {
        if (values.some(item => item.kind === 'checked' ? item.checked : item.value !== '')) {
          localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), values } satisfies DraftSnapshot));
        } else {
          localStorage.removeItem(key);
        }
      } catch (error) {
        console.warn('[CRM] Não foi possível salvar o rascunho do formulário:', error);
      }
    };

    const restoreForm = (form: HTMLFormElement | null) => {
      const forms = Array.from(document.forms);
      const formKey = formIdentity(form, forms);
      const snapshot = readSnapshot(storageKey(user.id, route, formKey));
      if (!snapshot) return;
      const controls = getControls(form);
      const values = new Map(snapshot.values.map(item => [item.key, item]));
      controls.forEach((element, index) => {
        const saved = values.get(fieldIdentity(element, index));
        if (!saved) return;
        if (saved.kind === 'checked' && element instanceof HTMLInputElement) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
          setter?.call(element, !!saved.checked);
          element.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (saved.kind === 'value' && !(element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type))) {
          setNativeValue(element, saved.value);
        }
      });
    };

    const restoreAll = () => {
      if (restored) return;
      const forms = Array.from(document.forms);
      if (!forms.length && !document.querySelector('input, textarea, select')) return;
      restored = true;
      forms.forEach(form => restoreForm(form));
      restoreForm(null);
    };

    const scheduleRestore = () => {
      if (restoreTimer) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(restoreAll, 250);
    };

    const onInput = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !eligible(target)) return;
      persistForm(target.closest('form'));
    };
    const onReset = (event: Event) => {
      const form = event.target instanceof HTMLFormElement ? event.target : null;
      if (!form) return;
      const key = storageKey(user.id, route, formIdentity(form, Array.from(document.forms)));
      try { localStorage.removeItem(key); } catch { /* armazenamento indisponível */ }
    };
    const onPageHide = () => {
      const forms = Array.from(document.forms);
      forms.forEach(form => persistForm(form));
      persistForm(null);
    };

    document.addEventListener('input', onInput, true);
    document.addEventListener('change', onInput, true);
    document.addEventListener('reset', onReset, true);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onPageHide);

    const observer = new MutationObserver(scheduleRestore);
    observer.observe(document.body, { childList: true, subtree: true });
    scheduleRestore();

    return () => {
      onPageHide();
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('change', onInput, true);
      document.removeEventListener('reset', onReset, true);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onPageHide);
      observer.disconnect();
      if (restoreTimer) window.clearTimeout(restoreTimer);
    };
  }, [user?.id, location.pathname, location.search]);

  return null;
}
