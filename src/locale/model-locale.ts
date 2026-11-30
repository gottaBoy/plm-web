import english from './en.json';

export type PlmLanguage = 'zh-CN' | 'en';
const labels: Record<string, string> = english;
export const displayKeys = new Set([
  'caption',
  'text',
  'title',
  'emptyText',
  'tooltip',
  'placeHolder',
  'placeholder',
  'editorPlaceHolder',
  'excelCaption',
  'editItemCaption',
  'lnname',
  'nextCaption',
  'prevCaption',
  'finishCaption',
  'cancelCaption',
  'ruleInfo',
  'confirmMsg',
  'successMsg',
  'realTitle',
]);

const dateFormatKeys = new Set([
  'valueFormat',
  'dateTimeFormat',
  'format',
  'TIMEFMT',
]);

const englishDateFormats = new Map([
  ['YYYY年MM月DD日', 'YYYY-MM-DD'],
  ['YYYY年MM月DD日 HH:mm', 'YYYY-MM-DD HH:mm'],
  ['YYYY年MM月DD日 HH:mm:ss', 'YYYY-MM-DD HH:mm:ss'],
  ['YYYY年MM月DD日 HH时mm分', 'YYYY-MM-DD HH:mm'],
  ['YYYY年MM月DD日 HH时mm分ss秒', 'YYYY-MM-DD HH:mm:ss'],
]);

export function normalizePlmLanguage(
  language: string | null | undefined,
): PlmLanguage {
  return /^en(?:[-_]|$)/i.test(language || '') ? 'en' : 'zh-CN';
}

export function translatePlmLabel(value: string, language: string): string {
  return normalizePlmLanguage(language) === 'en' &&
    Object.prototype.hasOwnProperty.call(labels, value)
    ? labels[value]
    : value;
}

function translatePlmDateFormat(
  value: string,
  language: string,
): string {
  if (normalizePlmLanguage(language) !== 'en') return value;
  return englishDateFormats.get(value) || value;
}

function localizeStaticHtml(content: string, language: string): string {
  if (
    normalizePlmLanguage(language) !== 'en' ||
    !/[\u3400-\u9fff]/u.test(content)
  ) {
    return content;
  }
  const document = new DOMParser().parseFromString(content, 'text/html');
  const walker = document.createTreeWalker(document.body, 4);
  let changed = false;
  let node = walker.nextNode();
  while (node) {
    if (!node.parentElement?.closest('script,style,code,pre,textarea,svg')) {
      const text = node.textContent || '';
      const trimmed = text.trim();
      const translated = translatePlmLabel(trimmed, language);
      if (translated !== trimmed) {
        node.textContent = text.replace(trimmed, translated);
        changed = true;
      }
    }
    node = walker.nextNode();
  }
  return changed ? document.body.innerHTML : content;
}

function localizeStaticSvg(content: string, language: string): string {
  if (
    normalizePlmLanguage(language) !== 'en' ||
    !/[\u3400-\u9fff]/u.test(content) ||
    !/<svg[\s>]/i.test(content) ||
    !/<(?:text|tspan)[\s>]/i.test(content)
  ) {
    return content;
  }
  const document = new DOMParser().parseFromString(content, 'image/svg+xml');
  if (document.querySelector('parsererror')) return content;
  let changed = false;
  const walker = document.createTreeWalker(document.documentElement, 4);
  let node = walker.nextNode();
  while (node) {
    if (node.parentElement?.closest('text,tspan')) {
      const text = node.textContent || '';
      const translated = translatePlmLabel(text.trim(), language);
      if (translated !== text.trim()) {
        node.textContent = text.replace(text.trim(), translated);
        changed = true;
      }
    }
    node = walker.nextNode();
  }
  return changed
    ? new XMLSerializer().serializeToString(document.documentElement)
    : content;
}

/** Translate declared UI metadata, never identifiers, scripts or business records. */
export function localizePlmModel<T>(model: T, language: string): T {
  if (Array.isArray(model)) {
    return model.map(item => localizePlmModel(item, language)) as T;
  }
  if (!model || typeof model !== 'object') return model;
  const result: Record<string, unknown> = {};
  const rawItem = model as Record<string, unknown>;
  Object.entries(model).forEach(([key, value]) => {
    let translated = value;
    if (displayKeys.has(key) && typeof value === 'string') {
      translated = translatePlmLabel(value, language);
    } else if (dateFormatKeys.has(key) && typeof value === 'string') {
      translated = translatePlmDateFormat(value, language);
    } else if (
      key === 'content' &&
      typeof value === 'string' &&
      rawItem.contentType === 'HTML'
    ) {
      translated = localizeStaticHtml(value, language);
    } else if (key === 'rawContent' && typeof value === 'string') {
      translated = localizeStaticSvg(value, language);
    } else if (key === 'appDEFields' && Array.isArray(value)) {
      translated = value.map(field => {
        const localized = localizePlmModel(field, language);
        if (field && typeof field.logicName === 'string') {
          localized.logicName = translatePlmLabel(field.logicName, language);
        }
        return localized;
      });
    } else if (
      key === 'editorParams' &&
      value && typeof value === 'object' && !Array.isArray(value) &&
      rawItem.editorStyle === 'MANAGE' && rawItem.sysPFPluginId === 'manage'
    ) {
      const params = localizePlmModel(value, language) as Record<string, unknown>;
      for (const label of ['toplabel', 'lastlabel']) {
        const labelValue = params[label];
        if (typeof labelValue === 'string') {
          params[label] = translatePlmLabel(labelValue, language);
        }
      }
      translated = params;
    } else if (typeof value === 'object') {
      translated = localizePlmModel(value, language);
    }
    Object.defineProperty(result, key, {
      value: translated,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  });
  return result as T;
}

export function languagePanelItem(login = false): IData {
  return {
    id: 'plm_language_switch',
    itemType: 'RAWITEM',
    itemStyle: 'DEFAULT',
    rawItem: {
      id: 'plm_language_switch',
      predefinedType: 'PLM_LANGUAGE_SWITCH',
    },
    layoutPos: {
      layout: 'FLEX',
      shrink: 0,
      height: 36,
      heightMode: 'PX',
      widthMode: 'FULL',
    },
    sysCss: { cssName: login ? 'plm-language-login' : 'plm-language-sidebar' },
  };
}

export function addPlmLanguageControl<
  T extends { codeName?: string; viewLayoutPanel?: IData },
>(model: T): T {
  const roots = model.viewLayoutPanel?.rootPanelItems;
  if (!Array.isArray(roots)) return model;
  const addAfter = (items: IData[], target: string): boolean => {
    if (items.some(item => item.id === 'plm_language_switch')) return true;
    const index = items.findIndex(item => item.id === target);
    if (index !== -1) {
      items.splice(
        index + 1,
        0,
        languagePanelItem(model.codeName === 'apploginview'),
      );
      return true;
    }
    return items.some(
      item =>
        Array.isArray(item.panelItems) && addAfter(item.panelItems, target),
    );
  };
  if (model.codeName === 'app_index_view') addAfter(roots, 'auth_userinfo');
  if (model.codeName === 'apploginview') addAfter(roots, 'container_4');
  return model;
}
