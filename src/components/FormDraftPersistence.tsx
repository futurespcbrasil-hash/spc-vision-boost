import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

type DraftValue = { key: string; value: string; checked?: boolean; kind: 'value' | 'checked' };
type DraftSnapshot = { savedAt: number; values: DraftValue[] };
// v3: snapshots da v2 usavam placeholder/índice como identidade e podiam
// restaurar o rascunho de um registro dentro de outro. Trocar o prefixo
// invalida esses rascunhos antigos em vez de tentar migrá-los.
const PREFIX = 'spc-vision-form-draft-v3';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const SAVE_DEBOUNCE_MS = 400;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const SEARCH_OR_FILTER = /buscar|pesquisar|filtro|search|filter/i;
const SENSITIVE = /password|senha|token|secret|authorization|cartao|cartão|credit.?card|cvv|cvc/;

const isControl = (element: Element): element is Control => {
  if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement || element instanceof HTMLInputElement)) return false;
  if (element instanceof HTMLInputElement) {
    const type = (element.type || 'text').toLowerCase();
    if (['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image', 'search'].includes(type)) return false;
  }
  const identityText = [
    element.name, element.id, element.getAttribute('data-draft-key') || '',
    element.getAttribute('aria-label') || '', element.getAttribute('placeholder') || '',
  ].join(' ');
  // Busca/filtro não é rascunho: restaurar um filtro antigo esconde registros.
  if (SEARCH_OR_FILTER.test(identityText)) return false;
  const sensitiveText = [element.name, element.id, element.autocomplete, element.getAttribute('aria-label') || ''].join(' ').toLowerCase();
  return !SENSITIVE.test(sensitiveText);
};

/**
 * Identidade estável e explícita do campo. Sem data-draft-key/name/id reais
 * o campo NÃO entra no rascunho: placeholder e posição na tela mudam entre
 * registros e foi isso que fez o rascunho de um usuário cair em outro.
 */
const fieldKey = (element: Control): string | null => {
  const label = element.getAttribute('data-draft-key') || element.name || element.id;
  if (!label) return null;
  const base = `${element.tagName.toLowerCase()}:${label}`;
  // Grupos de radio/checkbox compartilham o name; o value desambigua.
  if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
    return `${base}:${element.value}`;
  }
  return base;
};

/**
 * Identidade estável do formulário. Form sem data-draft-key/id/name reais
 * (ex.: diálogo de edição reutilizado para vários registros) não é
 * capturado nem restaurado.
 */
const formIdentity = (form: HTMLFormElement | null): string | null => {
  if (!form) return 'page';
  const label = form.getAttribute('data-draft-key') || form.id || form.getAttribute('name');
  return label ? `form:${label}` : null;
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
    const saveTimers = new Map<string, number>();

    /** Controles com identidade estável e única dentro do escopo. */
    const controlsFor = (form: HTMLFormElement | null): { element: Control; key: string }[] => {
      const root: ParentNode = form || document;
      const candidates = Array.from(root.querySelectorAll('input,textarea,select'))
        .filter((item): item is Control => isControl(item) && (form !== null || !item.closest('form')))
        .map(element => ({ element, key: fieldKey(element) }))
        .filter((item): item is { element: Control; key: string } => item.key !== null);
      // Chave duplicada no mesmo escopo é ambígua (não dá para saber qual
      // campo é qual na restauração): fora do rascunho.
      const counts = new Map<string, number>();
      candidates.forEach(({ key }) => counts.set(key, (counts.get(key) || 0) + 1));
      return candidates.filter(({ key }) => counts.get(key) === 1);
    };

    const saveFormNow = (form: HTMLFormElement | null) => {
      const identity = formIdentity(form);
      if (!identity) return;
      const formKey = keyFor(user.id, route, identity);
      const values = controlsFor(form).map(({ element, key }): DraftValue => {
        if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
          return { key, value: element.value, checked: element.checked, kind: 'checked' };
        }
        return { key, value: element.value, kind: 'value' };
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

    // Debounce: gravar no localStorage a cada tecla travava a digitação em
    // telas grandes. O flush imediato acontece ao esconder/fechar a aba.
    const scheduleSave = (form: HTMLFormElement | null) => {
      const identity = formIdentity(form);
      if (!identity) return;
      const formKey = keyFor(user.id, route, identity);
      const pending = saveTimers.get(formKey);
      if (pending !== undefined) window.clearTimeout(pending);
      saveTimers.set(formKey, window.setTimeout(() => {
        saveTimers.delete(formKey);
        saveFormNow(form);
      }, SAVE_DEBOUNCE_MS));
    };

    const cancelPendingSave = (formKey: string) => {
      const pending = saveTimers.get(formKey);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        saveTimers.delete(formKey);
      }
    };

    const clearSnapshot = (form: HTMLFormElement | null) => {
      const identity = formIdentity(form);
      if (!identity) return;
      const formKey = keyFor(user.id, route, identity);
      cancelPendingSave(formKey);
      try { localStorage.removeItem(formKey); } catch { /* localStorage indisponível */ }
    };

    const restorePending = () => {
      restoreTimer = undefined;
      const restoreScope = (form: HTMLFormElement | null) => {
        const identity = formIdentity(form);
        if (!identity) return;
        const formKey = keyFor(user.id, route, identity);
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
        controlsFor(form).forEach(({ element, key }) => {
          if (restored.has(element)) return;
          const item = saved.get(key);
          if (!item) return;
          if (item.kind === 'checked' && element instanceof HTMLInputElement) {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set?.call(element, !!item.checked);
            element.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (item.kind === 'value' && !(element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type))) {
            // Nunca sobrescrever um campo que já veio preenchido (dado do
            // servidor/registro aberto): rascunho só repõe campo vazio.
            if (element.value !== '' && element.value !== item.value) return;
            setValue(element, item.value);
          }
          restored.add(element);
        });
      };
      Array.from(document.forms).forEach(restoreScope);
      restoreScope(null);
    };

    const scheduleRestore = () => {
      if (restoreTimer !== undefined) window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(restorePending, 300);
    };

    const onEdit = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !isControl(target)) return;
      scheduleSave(target.closest('form'));
    };
    const flushAll = () => {
      Array.from(document.forms).forEach(form => saveFormNow(form));
      saveFormNow(null);
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushAll();
    };
    const onReset = (event: Event) => {
      if (event.target instanceof HTMLFormElement) clearSnapshot(event.target);
    };
    // Submit = intenção de salvar: o rascunho cumpriu o papel e não pode
    // voltar por cima do dado salvo numa visita futura. Telas que salvam
    // sem <form>/submit podem disparar window.dispatchEvent(new Event('muse:draft-clear')).
    const onSubmit = (event: Event) => {
      if (event.target instanceof HTMLFormElement) clearSnapshot(event.target);
    };
    const onDraftClear = (event: Event) => {
      const detail = (event as CustomEvent<{ formKey?: string }>).detail;
      try {
        if (detail?.formKey) {
          cancelPendingSave(detail.formKey);
          localStorage.removeItem(detail.formKey);
          return;
        }
        const routePrefix = `${PREFIX}:${user.id}:${encodeURIComponent(route)}:`;
        Object.keys(localStorage)
          .filter(key => key.startsWith(routePrefix))
          .forEach(key => { cancelPendingSave(key); localStorage.removeItem(key); });
      } catch { /* localStorage indisponível */ }
    };

    document.addEventListener('input', onEdit, true);
    document.addEventListener('change', onEdit, true);
    document.addEventListener('reset', onReset, true);
    document.addEventListener('submit', onSubmit, true);
    window.addEventListener('muse:draft-clear', onDraftClear);
    window.addEventListener('pagehide', flushAll);
    document.addEventListener('visibilitychange', onHide);

    const observer = new MutationObserver(scheduleRestore);
    observer.observe(document.body, { childList: true, subtree: true });
    scheduleRestore();

    return () => {
      document.removeEventListener('input', onEdit, true);
      document.removeEventListener('change', onEdit, true);
      document.removeEventListener('reset', onReset, true);
      document.removeEventListener('submit', onSubmit, true);
      window.removeEventListener('muse:draft-clear', onDraftClear);
      window.removeEventListener('pagehide', flushAll);
      document.removeEventListener('visibilitychange', onHide);
      observer.disconnect();
      if (restoreTimer !== undefined) window.clearTimeout(restoreTimer);
      saveTimers.forEach(timer => window.clearTimeout(timer));
      saveTimers.clear();
    };
  }, [user?.id, location.pathname]);

  return null;
}
