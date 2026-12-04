import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

type DraftValue = { key: string; value: string; checked?: boolean; kind: 'value' | 'checked' };
type DraftSnapshot = { savedAt: number; values: DraftValue[] };
const PREFIX = 'spc-vision-form-draft-v2';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const isControl = (element: Element): element is Control => {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  const type = (element.type || 'text').toLowerCase();
  if (['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image'].includes(type)) return false;
  const identity = [element.name, element.id, element.autocomplete, element.getAttribute('aria-label') || ''].join(' ').toLowerCase();
  return !/password|senha|token|secret|authorization|cartao|cartão|credit.?card|cvv|cvc/.test(identity);
};

const identity = (element: Control, index: number) => {
  const label = element.getAttribute('data-draft-key') || element.name || element.id ||
    element.getAttribute('aria-label') || element.getAttribute('placeholder');
  return label ? `${element.tagName.toLowerCase()}:${label}#${index}` : `${element.tagName.toLowerCase()}:index-${index}`;
};

const formIdentity = (form: HTMLFormElement | null, forms: HTMLFormElement[]) => {
  if (!form) return 'page';
  const label = form.getAttribute('data-draft-key') || form.id || form.getAttribute('name');
  return label ? `form:${label}` : `form:index-${forms.indexOf(form)}`;
};

const keyFor = (userId: string, route: string, form: string) =>
  `${PREFIX}:${userId}:${encodeURIComponent(route)}:${encodeURIComponent(form)}`;

const setValue = (element: Control, value: string) => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
};

export default function FormDraftPersistence() {
  const { user } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!user?.id) return;
    const route = location.pathname;
    const restored = new WeakSet<Element>();
    let restoreTimer: number | undefined;

    const controlsFor = (form: HTMLFormElement | null): Control[] => {
      const root: ParentNode = form || document;
      return Array.from(root.querySelectorAll('input,textarea,select'))
        .filter((item): item is Control => isControl(item) && (form !== null || !item.closest('form')));
    };

    const saveForm = (form: HTMLFormElement | null) => {
      const forms = Array.from(document.forms);
      const formKey = keyFor(user.id, route, formIdentity(form, forms));
      const values = controlsFor(form).map((element, index): DraftValue => {
        const fieldKey = identity(element, index);
        if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
          return { key: fieldKey, value: element.value, checked: element.checked, kind: 'checked' };
        }
        return { key: fieldKey, value: element.value, kind: 'value' };
      });
      try {
        if (values.some(item => item.kind === 'checked' ? item.checked : item.value !== '')) {
          localStorage.setItem(formKey, JSON.stringify({ savedAt: Date.now(), values } satisfies DraftSnapshot));
        } else {
          localStorage.removeItem(formKey);
        }
      } catch (error) {
        console.warn('[CRM] Falha ao salvar rascunho local:', error);
      }
    };

    const restorePending = () => {
      restoreTimer = undefined;
      const forms = Array.from(document.forms);
      const restoreScope = (form: HTMLFormElement | null) => {
        const formKey = keyFor(user.id, route, formIdentity(form, forms));
        let snapshot: DraftSnapshot | null = null;
        try {
          const raw = localStorage.getItem(formKey);
          if (raw) {
            snapshot = JSON.parse(raw) as DraftSnapshot;
            if (!snapshot || !Array.isArray(snapshot.values) || Date.now() - snapshot.savedAt > MAX_AGE) {
              localStorage.removeItem(formKey);
              snapshot = null;
            }
          }
        } catch { snapshot = null; }
        const saved = new Map((snapshot?.values || []).map(item => [item.key, item]));
        controlsFor(form).forEach((element, index) => {
          if (restored.has(element)) return;
          restored.add(element);
          const item = saved.get(identity(element, index));
          if (!item) return;
          if (item.kind === 'checked' && element instanceof HTMLInputElement) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set?.call(element, !!item.checked);
            element.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (item.kind === 'value' && !(element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type))) {
            setValue(element, item.value);
          }
        });
      };
      forms.forEach(restoreScope);
      restoreScope(null);
    };

    const scheduleRestore = () => {
      if (restoreTimer !== undefined) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(restorePending, 300);
    };

    const onEdit = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !isControl(target)) return;
      saveForm(target.closest('form'));
    };
    const onHide = () => {
      Array.from(document.forms).forEach(form => saveForm(form));
      saveForm(null);
    };
    const onReset = (event: Event) => {
      if (!(event.target instanceof HTMLFormElement)) return;
      const key = keyFor(user.id, route, formIdentity(event.target, Array.from(document.forms)));
      try { localStorage.removeItem(key); } catch { /* localStorage indisponível */ }
    };

    document.addEventListener('input', onEdit, true);
    document.addEventListener('change', onEdit, true);
    document.addEventListener('reset', onReset, true);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);

    const observer = new MutationObserver(scheduleRestore);
    observer.observe(document.body, { childList: true, subtree: true });
    scheduleRestore();

    return () => {
      onHide();
      document.removeEventListener('input', onEdit, true);
      document.removeEventListener('change', onEdit, true);
      document.removeEventListener('reset', onReset, true);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
      observer.disconnect();
      if (restoreTimer !== undefined) window.clearTimeout(restoreTimer);
    };
  }, [user?.id, location.pathname]);

  return null;
}
