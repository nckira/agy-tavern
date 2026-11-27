export interface SandboxedCardMessage {
  message_id: number;
  name: string;
  role: string;
  message: string;
}

export interface BuildSrcDocOptions {
  html: string;
  frameId: string;
  variables: Record<string, string>;
  structuredVariables?: Record<string, unknown>;
  globalVariables?: Record<string, string>;
  messages?: SandboxedCardMessage[];
  composerText?: string;
  theme?: 'dark' | 'light';
  proxyBaseUrl?: string;
  proxyToken?: string;
  cardStorage?: Record<string, string>;
}

export function rewriteHostDomAccess(rawHtml: string): string {
  // Redirect SillyTavern/CatGod host DOM & global lookups and opaque-origin Web Storage
  // access to in-iframe shims, leaving window.parent.postMessage untouched.
  return rawHtml
    .replace(/window\.parent\?\.\s*document/g, 'window.__ST_HOST__.document')
    .replace(/window\.parent\.document/g, 'window.__ST_HOST__.document')
    .replace(/window\.top\?\.\s*SillyTavern/g, 'window.__ST_HOST__.SillyTavern')
    .replace(/window\.top\.SillyTavern/g, 'window.__ST_HOST__.SillyTavern')
    .replace(/window\.parent\?\.\s*SillyTavern/g, 'window.__ST_HOST__.SillyTavern')
    .replace(/window\.parent\.SillyTavern/g, 'window.__ST_HOST__.SillyTavern')
    .replace(/window\.top\?\.\s*CatGodOracle/g, 'window.__ST_HOST__.CatGodOracle')
    .replace(/window\.top\.CatGodOracle/g, 'window.__ST_HOST__.CatGodOracle')
    .replace(/window\.top\?\.\s*localStorage/g, 'window.__ST_HOST__.localStorage')
    .replace(/window\.top\.localStorage/g, 'window.__ST_HOST__.localStorage')
    .replace(/window\.parent\?\.\s*HTMLTextAreaElement/g, 'window.__ST_HOST__.HTMLTextAreaElement')
    .replace(/window\.parent\.HTMLTextAreaElement/g, 'window.__ST_HOST__.HTMLTextAreaElement')
    .replace(/window\.parent\?\.\s*Event/g, 'window.__ST_HOST__.Event')
    .replace(/window\.parent\.Event/g, 'window.__ST_HOST__.Event')
    .replace(/window(?:\?\.|\.)\s*(?:parent|top)(?:\?\.|\.)\s*TavernHelper(?![\w$])/g, 'window.TavernHelper')
    .replace(/window(?:\?\.|\.)\s*(?:parent|top)(?:\?\.|\.)\s*Mvu(?![\w$])/g, 'window.Mvu')
    .replace(/window(?:\?\.|\.)\s*(?:parent|top)(?:\?\.|\.)\s*_(?![\w$])/g, 'window._')
    .replace(/window(?:\?\.|\.)\s*(?:parent|top)(?:\?\.|\.)\s*eventOn(?![\w$])/g, 'window.eventOn')
    .replace(/window(?:\?\.|\.)\s*(?:parent|top)(?:\?\.|\.)\s*triggerSlash(?![\w$])/g, 'window.triggerSlash')
    .replace(/window\?\.\s*localStorage/g, 'window.__ST_LOCAL_STORAGE__')
    .replace(/window\.localStorage/g, 'window.__ST_LOCAL_STORAGE__')
    .replace(/window\?\.\s*sessionStorage/g, 'window.__ST_SESSION_STORAGE__')
    .replace(/window\.sessionStorage/g, 'window.__ST_SESSION_STORAGE__')
    .replace(/(?<![.\w$])localStorage(?=\s*(?:\.|\?\.|\[))/g, 'window.__ST_LOCAL_STORAGE__')
    .replace(/(?<![.\w$])sessionStorage(?=\s*(?:\.|\?\.|\[))/g, 'window.__ST_SESSION_STORAGE__');
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value ?? null).replace(/<\//g, '<\\/');
}

/**
 * Builds the complete sandboxed iframe srcDoc HTML with TavernHelper, Mvu, Lodash,
 * virtual Web Storage, event bus, and host postMessage bridge.
 */
export function buildSandboxedSrcDoc(options: BuildSrcDocOptions): string {
  const varsJson = safeJsonForInlineScript(options.variables || {});
  const structuredJson = safeJsonForInlineScript(options.structuredVariables || {});
  const globalVarsJson = safeJsonForInlineScript(options.globalVariables || {});
  const messagesJson = safeJsonForInlineScript(options.messages || []);
  const fidJson = safeJsonForInlineScript(options.frameId);
  const themeJson = safeJsonForInlineScript(options.theme || 'dark');
  const compJson = safeJsonForInlineScript(options.composerText || '');
  const cardStoreJson = safeJsonForInlineScript(options.cardStorage || {});
  const proxyJson = safeJsonForInlineScript({
    baseUrl: options.proxyBaseUrl || '',
    token: options.proxyToken || '',
  });

  let connectSrc = "'none'";
  if (options.proxyBaseUrl) {
    try {
      connectSrc = new URL(options.proxyBaseUrl).origin;
    } catch {
      connectSrc = "'none'";
    }
  }

  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; connect-src ${connectSrc}; frame-src 'none'; form-action 'none';" />`;

  const bootScript = `<script>
(function() {
  var FRAME_ID = ${fidJson};
  var stateVars = ${varsJson};
  var initialStructuredVars = ${structuredJson};
  var globalVarsState = ${globalVarsJson};
  var chatMessages = Array.isArray(${messagesJson}) ? ${messagesJson} : [];
  var hostTheme = ${themeJson};
  var initialCardStore = ${cardStoreJson};
  window.__AGY_PROXY__ = ${proxyJson};

  function postCard(payload) {
    window.parent.postMessage(Object.assign({ source: 'agy-tavern-card', frameId: FRAME_ID }, payload), '*');
  }

  function isPlainObject(val) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
    var proto = Object.getPrototypeOf(val);
    return proto === Object.prototype || proto === null;
  }

  function cloneDeep(value, seen) {
    if (value === null || typeof value !== 'object') return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (value instanceof RegExp) return new RegExp(value.source, value.flags);
    if (!seen) seen = new WeakMap();
    if (seen.has(value)) return seen.get(value);
    if (Array.isArray(value)) {
      var arr = new Array(value.length);
      seen.set(value, arr);
      for (var i = 0; i < value.length; i++) {
        arr[i] = cloneDeep(value[i], seen);
      }
      return arr;
    }
    var out = {};
    seen.set(value, out);
    var keys = Object.keys(value);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      out[k] = cloneDeep(value[k], seen);
    }
    return out;
  }

  function parsePath(path) {
    if (Array.isArray(path)) return path.map(String);
    var str = String(path || '');
    if (!str) return [];
    var parts = [];
    var re = /[^.[\\]]+|\\[([^\\]]*)\\]/g;
    var match;
    while ((match = re.exec(str)) !== null) {
      var token = match[1] !== undefined ? match[1] : match[0];
      if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
        token = token.slice(1, -1);
      }
      parts.push(token);
    }
    return parts;
  }

  function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
  }

  function lodashGet(obj, path, defaultValue) {
    if (obj === null || obj === undefined) return defaultValue;
    var parts = parsePath(path);
    if (parts.length === 0) return obj === undefined ? defaultValue : obj;
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined || typeof cur !== 'object') return defaultValue;
      var k = parts[i];
      if (!(k in cur)) return defaultValue;
      cur = cur[k];
    }
    return cur === undefined ? defaultValue : cur;
  }

  function lodashHas(obj, path) {
    if (obj === null || obj === undefined) return false;
    var parts = parsePath(path);
    if (parts.length === 0) return false;
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined || typeof cur !== 'object') return false;
      var k = parts[i];
      if (!Object.prototype.hasOwnProperty.call(cur, k)) return false;
      cur = cur[k];
    }
    return true;
  }

  function lodashSet(obj, path, value) {
    if (!obj || typeof obj !== 'object') return obj;
    var parts = parsePath(path);
    if (parts.length === 0) return obj;
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var k = parts[i];
      if (!isSafeKey(k)) return obj;
      var nextKey = parts[i + 1];
      var nextIsIndex = /^\\d+$/.test(nextKey);
      if (cur[k] === null || cur[k] === undefined || typeof cur[k] !== 'object') {
        cur[k] = nextIsIndex ? [] : {};
      }
      cur = cur[k];
    }
    var last = parts[parts.length - 1];
    if (isSafeKey(last)) {
      cur[last] = value;
    }
    return obj;
  }

  function lodashUnset(obj, path) {
    if (!obj || typeof obj !== 'object') return false;
    var parts = parsePath(path);
    if (parts.length === 0) return false;
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var k = parts[i];
      if (cur === null || cur === undefined || typeof cur !== 'object' || !(k in cur)) return false;
      cur = cur[k];
    }
    var last = parts[parts.length - 1];
    if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, last)) {
      if (Array.isArray(cur) && /^\\d+$/.test(last)) {
        cur.splice(Number(last), 1);
      } else {
        delete cur[last];
      }
      return true;
    }
    return false;
  }

  function lodashMerge(target) {
    if (!target || typeof target !== 'object') target = {};
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src || typeof src !== 'object') continue;
      var keys = Object.keys(src);
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        if (!isSafeKey(k)) continue;
        var val = src[k];
        if (isPlainObject(val)) {
          if (!isPlainObject(target[k])) target[k] = {};
          lodashMerge(target[k], val);
        } else {
          target[k] = cloneDeep(val);
        }
      }
    }
    return target;
  }

  function lodashIsEqual(a, b, seen) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number' && isNaN(a) && isNaN(b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    if (a instanceof RegExp && b instanceof RegExp) return a.source === b.source && a.flags === b.flags;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (!seen) seen = new WeakMap();
    if (seen.get(a) === b) return true;
    seen.set(a, b);
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) {
        if (!lodashIsEqual(a[i], b[i], seen)) return false;
      }
      return true;
    }
    var keysA = Object.keys(a);
    var keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (var j = 0; j < keysA.length; j++) {
      var k = keysA[j];
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!lodashIsEqual(a[k], b[k], seen)) return false;
    }
    return true;
  }

  function lodashClamp(num, lower, upper) {
    var n = Number(num);
    if (upper === undefined) {
      upper = Number(lower);
      lower = -Infinity;
    } else {
      lower = Number(lower);
      upper = Number(upper);
    }
    if (n < lower) return lower;
    if (n > upper) return upper;
    return n;
  }

  function lodashRandom(lower, upper, floating) {
    if (typeof upper === 'boolean') {
      floating = upper;
      upper = undefined;
    }
    if (lower === undefined && upper === undefined) {
      lower = 0;
      upper = 1;
    } else if (upper === undefined) {
      upper = lower;
      lower = 0;
    }
    if (lower > upper) {
      var tmp = lower;
      lower = upper;
      upper = tmp;
    }
    if (floating || lower % 1 !== 0 || upper % 1 !== 0) {
      return lower + Math.random() * (upper - lower);
    }
    return lower + Math.floor(Math.random() * (upper - lower + 1));
  }

  window._ = {
    get: lodashGet,
    set: lodashSet,
    has: lodashHas,
    unset: lodashUnset,
    assign: Object.assign,
    merge: lodashMerge,
    cloneDeep: function(v) { return cloneDeep(v); },
    isEqual: function(a, b) { return lodashIsEqual(a, b); },
    clamp: lodashClamp,
    random: lodashRandom
  };

  function createVirtualStorage(initialData, persistToHost) {
    var map = Object.assign(Object.create(null), initialData || {});
    var api = {
      getItem: function(k) {
        var key = String(k);
        return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
      },
      setItem: function(k, v) {
        var key = String(k);
        var val = String(v);
        map[key] = val;
        if (persistToHost) postCard({ type: 'cardStorage', op: 'set', key: key, value: val });
      },
      removeItem: function(k) {
        var key = String(k);
        delete map[key];
        if (persistToHost) postCard({ type: 'cardStorage', op: 'remove', key: key });
      },
      clear: function() {
        for (var k in map) {
          if (Object.prototype.hasOwnProperty.call(map, k)) delete map[k];
        }
        if (persistToHost) postCard({ type: 'cardStorage', op: 'clear' });
      },
      key: function(idx) {
        var keys = Object.keys(map);
        return idx >= 0 && idx < keys.length ? keys[idx] : null;
      }
    };
    return new Proxy(api, {
      get: function(target, prop) {
        if (prop === 'length') return Object.keys(map).length;
        if (prop in target) return target[prop];
        return typeof prop === 'string' && Object.prototype.hasOwnProperty.call(map, prop)
          ? map[prop]
          : undefined;
      },
      set: function(target, prop, value) {
        if (typeof prop === 'string') {
          target.setItem(prop, value);
          return true;
        }
        return false;
      },
      deleteProperty: function(target, prop) {
        if (typeof prop === 'string') {
          target.removeItem(prop);
          return true;
        }
        return false;
      },
      ownKeys: function() {
        return Object.keys(map);
      },
      has: function(target, prop) {
        return prop in target || (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(map, prop));
      }
    });
  }

  var virtualLocalStorage = createVirtualStorage(initialCardStore, true);
  var virtualSessionStorage = createVirtualStorage({}, false);
  window.__ST_LOCAL_STORAGE__ = virtualLocalStorage;
  window.__ST_SESSION_STORAGE__ = virtualSessionStorage;

  try { Object.defineProperty(window, 'localStorage', { configurable: true, get: function() { return virtualLocalStorage; } }); } catch (e) {}
  try { Object.defineProperty(Window.prototype, 'localStorage', { configurable: true, get: function() { return virtualLocalStorage; } }); } catch (e) {}
  try { Object.defineProperty(window, 'sessionStorage', { configurable: true, get: function() { return virtualSessionStorage; } }); } catch (e) {}
  try { Object.defineProperty(Window.prototype, 'sessionStorage', { configurable: true, get: function() { return virtualSessionStorage; } }); } catch (e) {}
  try {
    var cookieJar = '';
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: function() { return cookieJar; },
      set: function(v) { cookieJar = String(v || ''); }
    });
  } catch (e) {}

  var virtualTextarea = document.createElement('textarea');
  virtualTextarea.id = 'send_textarea';
  virtualTextarea.value = ${compJson};

  var pendingSyncTimer = 0;
  var optionModeState = { optionMode: 'send', directSend: true };

  function triggerSend() {
    if (pendingSyncTimer) {
      clearTimeout(pendingSyncTimer);
      pendingSyncTimer = 0;
    }
    postCard({ type: 'composerAction', mode: 'send', text: virtualTextarea.value });
  }

  virtualTextarea.addEventListener('change', function() {
    if (pendingSyncTimer) clearTimeout(pendingSyncTimer);
    pendingSyncTimer = setTimeout(function() {
      pendingSyncTimer = 0;
      postCard({ type: 'composerAction', mode: 'replace', text: virtualTextarea.value });
    }, 0);
  });

  var virtualSendBtn = document.createElement('button');
  virtualSendBtn.id = 'send_but';
  virtualSendBtn.type = 'button';
  virtualSendBtn.addEventListener('click', triggerSend);

  window.__ST_HOST__ = {
    CatGodOracle: { theme: hostTheme },
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    Event: window.Event,
    localStorage: {
      getItem: function(k) {
        if (k === 'CatGod_Oracle_UI') return JSON.stringify({ theme: window.__ST_HOST__.CatGodOracle.theme });
        return virtualLocalStorage.getItem(k);
      },
      setItem: function(k, v) { virtualLocalStorage.setItem(k, v); }
    },
    SillyTavern: {
      getContext: function() {
        return {
          extensionSettings: { Astro: optionModeState },
          saveSettingsDebounced: function() {},
          generate: triggerSend
        };
      },
      saveSettingsDebounced: function() {}
    },
    document: {
      getElementById: function(id) {
        if (id === 'send_textarea') return virtualTextarea;
        if (id === 'send_but') return virtualSendBtn;
        return null;
      },
      querySelectorAll: function(sel) {
        if (sel === 'iframe') {
          return [{
            contentWindow: window,
            remove: function() { postCard({ type: 'hideFrame' }); }
          }];
        }
        return [];
      }
    }
  };

  function rollDice(expr) {
    var m = /^\\s*(\\d+)?\\s*d\\s*(\\d+)\\s*([+-]\\s*\\d+)?\\s*$/i.exec(String(expr || ''));
    if (!m) return '0';
    var count = Math.min(100, Math.max(1, parseInt(m[1] || '1', 10)));
    var sides = Math.min(10000, Math.max(1, parseInt(m[2], 10)));
    var mod = m[3] ? parseInt(m[3].replace(/\\s+/g, ''), 10) : 0;
    var total = mod;
    for (var i = 0; i < count; i++) {
      total += Math.floor(Math.random() * sides) + 1;
    }
    return String(total);
  }

  window.TavernBridge = {
    sendReply: function(text) {
      postCard({ type: 'composerAction', mode: 'send', text: String(text || '') });
    },
    getVar: function(key) {
      return stateVars[String(key)] || '';
    },
    setVar: function(key, value) {
      var k = String(key);
      var v = String(value);
      stateVars[k] = v;
      postCard({ type: 'setVar', key: k, value: v });
    },
    roll: function(expr) {
      return rollDice(expr);
    },
    saveCardDraft: function(draft, opts) {
      return new Promise(function(resolve, reject) {
        var requestId = 'draft_' + (++draftRequestSeq) + '_' + Math.random().toString(36).slice(2, 8);
        var timer = setTimeout(function() {
          if (pendingDraftRequests[requestId]) {
            delete pendingDraftRequests[requestId];
            reject(new Error('Card draft save timed out'));
          }
        }, 30000);
        pendingDraftRequests[requestId] = { resolve: resolve, reject: reject, timer: timer };
        postCard({
          type: 'createCardFromDraft',
          requestId: requestId,
          draft: isPlainObject(draft) ? cloneDeep(draft) : {},
          switchToCard: Boolean(opts && opts.switchToCard)
        });
      });
    }
  };

  function collectMirrorKeys(obj, prefix, outMap, depth) {
    if (!isPlainObject(obj) || depth > 8) return;
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!isSafeKey(k) || k === '__mvu_stat_data__') continue;
      var fullPath = prefix ? prefix + '.' + k : k;
      outMap[fullPath] = true;
      if (isPlainObject(obj[k])) {
        collectMirrorKeys(obj[k], fullPath, outMap, depth + 1);
      }
    }
  }

  function buildChatScopeCache(flat, structured) {
    var safeFlat = flat && typeof flat === 'object' ? flat : {};
    var structuredClone = isPlainObject(structured) ? cloneDeep(structured) : {};
    if (!isPlainObject(structuredClone.stat_data)) {
      var rawMvu = safeFlat.__mvu_stat_data__;
      if (typeof rawMvu === 'string' && rawMvu.trim()) {
        try {
          var parsedMvu = JSON.parse(rawMvu);
          if (isPlainObject(parsedMvu) && isPlainObject(parsedMvu.stat_data)) {
            structuredClone.stat_data = parsedMvu.stat_data;
          } else if (isPlainObject(parsedMvu)) {
            structuredClone.stat_data = parsedMvu;
          }
        } catch (e) {}
      }
      if (!isPlainObject(structuredClone.stat_data) && typeof safeFlat.stat_data === 'string' && safeFlat.stat_data.trim()) {
        try {
          var parsedStat = JSON.parse(safeFlat.stat_data);
          if (isPlainObject(parsedStat)) structuredClone.stat_data = parsedStat;
        } catch (e) {}
      }
      if (!isPlainObject(structuredClone.stat_data)) {
        structuredClone.stat_data = {};
      }
    }

    var mirrorKeys = Object.create(null);
    mirrorKeys.__mvu_stat_data__ = true;
    mirrorKeys.stat_data = true;
    collectMirrorKeys(structuredClone.stat_data, '', mirrorKeys, 0);
    collectMirrorKeys(structuredClone.stat_data, 'stat_data', mirrorKeys, 0);
    collectMirrorKeys(structuredClone, '', mirrorKeys, 0);

    var merged = {};
    var flatKeys = Object.keys(safeFlat);
    for (var i = 0; i < flatKeys.length; i++) {
      var fk = flatKeys[i];
      if (!isSafeKey(fk)) continue;
      if (mirrorKeys[fk] || fk.indexOf('stat_data.') === 0) continue;
      if (!Object.prototype.hasOwnProperty.call(structuredClone, fk)) {
        merged[fk] = safeFlat[fk];
      }
    }

    var structKeys = Object.keys(structuredClone);
    for (var j = 0; j < structKeys.length; j++) {
      var sk = structKeys[j];
      if (!isSafeKey(sk) || sk === '__mvu_stat_data__') continue;
      merged[sk] = structuredClone[sk];
    }
    if (!isPlainObject(merged.stat_data)) {
      merged.stat_data = {};
    }
    return merged;
  }

  var variableStores = {
    chat: buildChatScopeCache(stateVars, initialStructuredVars),
    global: Object.assign({}, globalVarsState || {}),
    character: {},
    script: {},
    messages: {}
  };

  function resolveScopeInfo(opt) {
    var scope = opt && opt.type ? String(opt.type) : 'chat';
    if (scope === 'message') {
      var msgKey = opt && opt.message_id !== undefined ? String(opt.message_id) : '__latest__';
      return { scope: 'message', msgKey: msgKey };
    }
    if (scope === 'global' || scope === 'character' || scope === 'script' || scope === 'chat') {
      return { scope: scope, msgKey: '' };
    }
    return { scope: 'chat', msgKey: '' };
  }

  function getStoreRef(info) {
    if (info.scope === 'message') {
      if (!variableStores.messages[info.msgKey]) {
        variableStores.messages[info.msgKey] = cloneDeep(variableStores.chat);
      }
      return variableStores.messages[info.msgKey];
    }
    return variableStores[info.scope];
  }

  function setStoreRef(info, nextObj) {
    var normalized = isPlainObject(nextObj) ? cloneDeep(nextObj) : {};
    delete normalized.__mvu_stat_data__;
    if ((info.scope === 'chat' || info.scope === 'message') && !isPlainObject(normalized.stat_data)) {
      normalized.stat_data = {};
    }
    if (info.scope === 'message') {
      variableStores.messages[info.msgKey] = normalized;
      if (info.msgKey === '__latest__') {
        variableStores.chat = cloneDeep(normalized);
      }
    } else {
      variableStores[info.scope] = normalized;
    }
    return normalized;
  }

  function insertAbsentRecursive(target, patch) {
    if (!isPlainObject(patch)) return target;
    var keys = Object.keys(patch);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!isSafeKey(k)) continue;
      var val = patch[k];
      if (!Object.prototype.hasOwnProperty.call(target, k) || target[k] === undefined) {
        target[k] = cloneDeep(val);
      } else if (isPlainObject(target[k]) && isPlainObject(val)) {
        insertAbsentRecursive(target[k], val);
      }
    }
    return target;
  }

  function notifyHostVars(scope, storeObj) {
    postCard({ type: 'mutateVars', scope: scope, variables: cloneDeep(storeObj) });
  }

  function getVariables(opt) {
    var info = resolveScopeInfo(opt);
    var store = getStoreRef(info);
    var cloned = cloneDeep(store);
    if ((info.scope === 'chat' || info.scope === 'message') && !isPlainObject(cloned.stat_data)) {
      cloned.stat_data = {};
    }
    return cloned;
  }

  function replaceVariables(vars, opt) {
    var info = resolveScopeInfo(opt);
    var next = setStoreRef(info, vars);
    notifyHostVars(info.scope, next);
    return cloneDeep(next);
  }

  function insertOrAssignVariables(patch, opt) {
    var info = resolveScopeInfo(opt);
    var store = cloneDeep(getStoreRef(info));
    if (isPlainObject(patch)) {
      lodashMerge(store, patch);
    }
    var next = setStoreRef(info, store);
    notifyHostVars(info.scope, next);
    return cloneDeep(next);
  }

  function insertVariables(patch, opt) {
    var info = resolveScopeInfo(opt);
    var store = cloneDeep(getStoreRef(info));
    if (isPlainObject(patch)) {
      insertAbsentRecursive(store, patch);
    }
    var next = setStoreRef(info, store);
    notifyHostVars(info.scope, next);
    return cloneDeep(next);
  }

  function updateVariablesWith(updaterFn, opt) {
    var current = getVariables(opt);
    var updated = typeof updaterFn === 'function' ? updaterFn(current) : current;
    return replaceVariables(updated !== undefined ? updated : current, opt);
  }

  function deleteFlatMirrorKeys(store, rawPath) {
    var pathStr = String(rawPath || '').trim();
    if (!pathStr) return false;
    var rel = pathStr.indexOf('stat_data.') === 0 ? pathStr.slice('stat_data.'.length) : pathStr;
    var removed = false;
    var keys = Object.keys(store);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (
        k === pathStr ||
        k === rel ||
        k === 'stat_data.' + rel ||
        k.indexOf(rel + '.') === 0 ||
        k.indexOf('stat_data.' + rel + '.') === 0
      ) {
        delete store[k];
        removed = true;
      }
    }
    return removed;
  }

  function deleteVariable(path, opt) {
    var info = resolveScopeInfo(opt);
    var store = cloneDeep(getStoreRef(info));
    var deleted = lodashUnset(store, path);
    if (isPlainObject(store.stat_data) && String(path).indexOf('stat_data.') !== 0) {
      if (lodashUnset(store.stat_data, path)) deleted = true;
    }
    if (deleteFlatMirrorKeys(store, path)) deleted = true;
    var next = setStoreRef(info, store);
    notifyHostVars(info.scope, next);
    return { variables: cloneDeep(next), delete_occurred: deleted };
  }

  var slashRequestSeq = 0;
  var pendingSlashRequests = Object.create(null);
  var draftRequestSeq = 0;
  var pendingDraftRequests = Object.create(null);

  function triggerSlash(cmd) {
    return new Promise(function(resolve, reject) {
      var requestId = 'slash_' + (++slashRequestSeq) + '_' + Math.random().toString(36).slice(2, 8);
      var timer = setTimeout(function() {
        if (pendingSlashRequests[requestId]) {
          delete pendingSlashRequests[requestId];
          reject(new Error('Slash command timed out: ' + String(cmd || '')));
        }
      }, 30000);
      pendingSlashRequests[requestId] = { resolve: resolve, reject: reject, timer: timer };
      postCard({ type: 'runSlash', requestId: requestId, command: String(cmd || '') });
    });
  }

  function triggerSlashWithResult(cmd) {
    return triggerSlash(cmd);
  }

  function cleanupPendingSlash() {
    for (var reqId in pendingSlashRequests) {
      if (Object.prototype.hasOwnProperty.call(pendingSlashRequests, reqId)) {
        var entry = pendingSlashRequests[reqId];
        clearTimeout(entry.timer);
        delete pendingSlashRequests[reqId];
        entry.reject(new Error('Sandboxed card frame unloaded'));
      }
    }
    for (var dReqId in pendingDraftRequests) {
      if (Object.prototype.hasOwnProperty.call(pendingDraftRequests, dReqId)) {
        var dEntry = pendingDraftRequests[dReqId];
        clearTimeout(dEntry.timer);
        delete pendingDraftRequests[dReqId];
        dEntry.reject(new Error('Sandboxed card frame unloaded'));
      }
    }
  }
  window.addEventListener('pagehide', cleanupPendingSlash);
  window.addEventListener('unload', cleanupPendingSlash);

  function substituteMacros(text) {
    var input = String(text === undefined || text === null ? '' : text);
    if (!input || (input.indexOf('{{') === -1 && !/<(?:user|char|bot)>/i.test(input))) {
      return input;
    }
    var lastUser = '';
    var lastChar = '';
    var lastAny = '';
    var charName = 'Character';
    var userName = 'User';
    for (var i = 0; i < chatMessages.length; i++) {
      var m = chatMessages[i];
      if (!m) continue;
      lastAny = m.message || '';
      if (m.role === 'user') {
        lastUser = m.message || '';
        if (m.name) userName = m.name;
      } else if (m.role === 'assistant') {
        lastChar = m.message || '';
        if (m.name) charName = m.name;
      }
    }
    var now = new Date();
    var out = input
      .replace(/\\{\\{\\/\\/[\\s\\S]*?\\}\\}/g, '')
      .replace(/<user>/gi, userName)
      .replace(/<(?:char|bot)>/gi, charName);

    out = out.replace(/\\{\\{([^{}]+)\\}\\}/g, function(full, rawInner) {
      var inner = String(rawInner || '').trim();
      var lower = inner.toLowerCase();
      if (lower === 'char') return charName;
      if (lower === 'user') return userName;
      if (lower === 'lastmessage') return lastAny;
      if (lower === 'lastusermessage') return lastUser;
      if (lower === 'lastcharmessage') return lastChar;
      if (lower === 'newline') return '\\n';
      if (lower === 'trim') return '';
      if (lower === 'time') return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (lower === 'date') return now.toLocaleDateString();
      if (lower === 'isodate') return now.toISOString().slice(0, 10);
      if (lower === 'isotime') return now.toTimeString().slice(0, 5);
      if (lower.indexOf('roll:') === 0 || lower.indexOf('roll::') === 0) {
        return rollDice(inner.replace(/^roll::?/i, ''));
      }
      if (lower.indexOf('random::') === 0 || lower.indexOf('pick::') === 0) {
        var items = inner.split('::').slice(1);
        return items.length ? items[Math.floor(Math.random() * items.length)] : '';
      }
      if (lower.indexOf('getvar::') === 0) {
        var gk = inner.slice(8).trim();
        var gv = lodashGet(variableStores.chat, gk, undefined);
        if (gv === undefined && isPlainObject(variableStores.chat.stat_data)) {
          gv = lodashGet(variableStores.chat.stat_data, gk, undefined);
        }
        return gv !== undefined ? (typeof gv === 'object' ? JSON.stringify(gv) : String(gv)) : (stateVars[gk] || '');
      }
      if (lower.indexOf('setvar::') === 0) {
        var rest = inner.slice(8);
        var sep = rest.indexOf('::');
        if (sep >= 0) {
          var sk = rest.slice(0, sep).trim();
          var sv = rest.slice(sep + 2);
          stateVars[sk] = sv;
          variableStores.chat[sk] = sv;
          postCard({ type: 'setVar', key: sk, value: sv });
          return '';
        }
      }
      if (lower.indexOf('getglobalvar::') === 0) {
        var ggk = inner.slice(14).trim();
        var ggv = variableStores.global[ggk];
        return ggv !== undefined ? String(ggv) : '';
      }
      if (lower.indexOf('setglobalvar::') === 0) {
        var grest = inner.slice(14);
        var gsep = grest.indexOf('::');
        if (gsep >= 0) {
          var gsk = grest.slice(0, gsep).trim();
          var gsv = grest.slice(gsep + 2);
          variableStores.global[gsk] = gsv;
          notifyHostVars('global', variableStores.global);
          return '';
        }
      }
      return full;
    });
    if (input.indexOf('{{trim}}') !== -1) out = out.trim();
    return out;
  }

  function substitudeMacros(text) {
    return substituteMacros(text);
  }

  function getChatMessages(rangeOrId, opt) {
    var list = chatMessages.slice();
    if (opt && opt.role) {
      list = list.filter(function(m) { return m && m.role === opt.role; });
    }
    if (rangeOrId === undefined || rangeOrId === null || rangeOrId === '') {
      return cloneDeep(list);
    }
    if (typeof rangeOrId === 'number') {
      var idx = rangeOrId < 0 ? list.length + rangeOrId : rangeOrId;
      if (rangeOrId >= 0) {
        var byId = list.filter(function(m) { return m && m.message_id === rangeOrId; });
        if (byId.length > 0) return cloneDeep(byId);
      }
      return idx >= 0 && idx < list.length ? [cloneDeep(list[idx])] : [];
    }
    var rangeStr = String(rangeOrId).trim();
    var rangeMatch = /^(-?\\d+)(?:\\s*-\\s*(-?\\d+))?$/.exec(rangeStr);
    if (!rangeMatch) return cloneDeep(list);
    var startRaw = parseInt(rangeMatch[1], 10);
    var endRaw = rangeMatch[2] !== undefined ? parseInt(rangeMatch[2], 10) : startRaw;
    var startIdx = startRaw < 0 ? Math.max(0, list.length + startRaw) : startRaw;
    var endIdx = endRaw < 0 ? list.length + endRaw : endRaw;
    if (startIdx > endIdx || startIdx >= list.length || endIdx < 0) return [];
    return cloneDeep(list.slice(startIdx, endIdx + 1));
  }

  function setChatMessages(msgs, opt) {
    if (!Array.isArray(msgs)) return cloneDeep(chatMessages);
    for (var i = 0; i < msgs.length; i++) {
      var item = msgs[i];
      if (!item || typeof item !== 'object') continue;
      var updated = false;
      for (var j = 0; j < chatMessages.length; j++) {
        if (chatMessages[j] && chatMessages[j].message_id === item.message_id) {
          chatMessages[j] = Object.assign({}, chatMessages[j], cloneDeep(item));
          updated = true;
          break;
        }
      }
      if (!updated) {
        chatMessages.push(cloneDeep(item));
      }
    }
    postCard({ type: 'setChatMessages', messages: cloneDeep(chatMessages), options: opt || {} });
    eventEmit(tavernEvents.MESSAGE_UPDATED);
    return cloneDeep(chatMessages);
  }

  var tavernEvents = {
    APP_READY: 'app_ready',
    MESSAGE_SENT: 'message_sent',
    MESSAGE_RECEIVED: 'message_received',
    MESSAGE_EDITED: 'message_edited',
    MESSAGE_DELETED: 'message_deleted',
    MESSAGE_SWIPED: 'message_swiped',
    MESSAGE_UPDATED: 'message_updated',
    GENERATION_STARTED: 'generation_started',
    GENERATION_ENDED: 'generation_ended',
    GENERATION_STOPPED: 'generation_stopped',
    CHAT_CHANGED: 'chat_id_changed',
    CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
    USER_MESSAGE_RENDERED: 'user_message_rendered',
    SETTINGS_UPDATED: 'settings_updated',
    WORLDINFO_SETTINGS_UPDATED: 'worldinfo_settings_updated',
    IMPERSONATE_READY: 'impersonate_ready'
  };

  var iframeEvents = {
    MESSAGE_IFRAME_RENDER_STARTED: 'message_iframe_render_started',
    MESSAGE_IFRAME_RENDER_ENDED: 'message_iframe_render_ended',
    GENERATION_STARTED: 'js_generation_started',
    GENERATION_ENDED: 'js_generation_ended'
  };

  var eventListeners = Object.create(null);

  function eventRemoveListener(eventName, listener) {
    var key = String(eventName || '');
    var arr = eventListeners[key];
    if (!arr) return;
    eventListeners[key] = arr.filter(function(fn) { return fn !== listener; });
  }

  function eventOn(eventName, listener) {
    if (typeof listener !== 'function') return { stop: function() {} };
    var key = String(eventName || '');
    if (!eventListeners[key]) eventListeners[key] = [];
    if (eventListeners[key].indexOf(listener) === -1) {
      eventListeners[key].push(listener);
    }
    return {
      stop: function() { eventRemoveListener(key, listener); }
    };
  }

  function eventOnce(eventName, listener) {
    if (typeof listener !== 'function') return { stop: function() {} };
    function wrapped() {
      eventRemoveListener(eventName, wrapped);
      return listener.apply(this, arguments);
    }
    return eventOn(eventName, wrapped);
  }

  function eventEmit(eventName) {
    var key = String(eventName || '');
    var arr = (eventListeners[key] || []).slice();
    var args = Array.prototype.slice.call(arguments, 1);
    for (var i = 0; i < arr.length; i++) {
      try {
        arr[i].apply(null, args);
      } catch (err) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[TavernHelper event listener error]', key, err);
        }
      }
    }
  }

  function getButtonEvent(buttonName) {
    return 'button_' + String(buttonName || '');
  }

  var tavernHelperApi = {
    getTavernHelperVersion: function() { return '4.8.19'; },
    getTavernVersion: function() { return '1.18.0'; },
    getVariables: getVariables,
    replaceVariables: replaceVariables,
    insertOrAssignVariables: insertOrAssignVariables,
    insertVariables: insertVariables,
    updateVariablesWith: updateVariablesWith,
    deleteVariable: deleteVariable,
    triggerSlash: triggerSlash,
    triggerSlashWithResult: triggerSlashWithResult,
    substitudeMacros: substitudeMacros,
    substituteMacros: substituteMacros,
    getChatMessages: getChatMessages,
    setChatMessages: setChatMessages,
    tavern_events: tavernEvents,
    iframe_events: iframeEvents,
    eventOn: eventOn,
    eventOnce: eventOnce,
    eventEmit: eventEmit,
    eventRemoveListener: eventRemoveListener,
    getButtonEvent: getButtonEvent
  };

  window.TavernHelper = tavernHelperApi;
  var globalApiKeys = Object.keys(tavernHelperApi);
  for (var gkIdx = 0; gkIdx < globalApiKeys.length; gkIdx++) {
    var apiKey = globalApiKeys[gkIdx];
    window[apiKey] = tavernHelperApi[apiKey];
  }

  var mvuEvents = {
    BEFORE_MESSAGE_UPDATE: 'mvu_before_message_update',
    COMMAND_PARSED: 'mvu_command_parsed',
    VARIABLE_INITIALIZED: 'mvu_variable_initialized',
    VARIABLE_UPDATE_STARTED: 'mag_variable_update_started',
    SINGLE_VARIABLE_UPDATED: 'mvu_single_variable_updated',
    VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended',
    MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
    MESSAGE_SENT: 'MESSAGE_SENT'
  };

  try {
    if (!window.z && window.parent && window.parent.__AGY_ZOD__) {
      window.z = window.parent.__AGY_ZOD__;
    }
  } catch (e) {}

  if (!window.z) {
    var makeZodFallback = function() {
      var node = {
        safeParse: function(v) { return { success: true, data: v }; },
        parse: function(v) { return v; },
        optional: function() { return node; },
        nullable: function() { return node; },
        default: function() { return node; },
        transform: function() { return node; },
        refine: function() { return node; },
        describe: function() { return node; },
        min: function() { return node; },
        max: function() { return node; }
      };
      return node;
    };
    window.z = {
      string: makeZodFallback,
      number: makeZodFallback,
      boolean: makeZodFallback,
      any: makeZodFallback,
      unknown: makeZodFallback,
      object: makeZodFallback,
      array: makeZodFallback,
      record: makeZodFallback,
      enum: makeZodFallback,
      literal: makeZodFallback,
      union: makeZodFallback
    };
  }

  var registeredSchemas = [];
  var mvuInitEmitted = false;
  function runRegisteredSchemas(emitUpdate) {
    if (registeredSchemas.length === 0) return;
    var current = cloneDeep((variableStores.chat && variableStores.chat.stat_data) || {});
    var beforeJson = JSON.stringify(current);
    for (var i = 0; i < registeredSchemas.length; i++) {
      var schema = registeredSchemas[i];
      if (!schema || typeof schema.safeParse !== 'function') continue;
      try {
        var res = schema.safeParse(current);
        if (res && res.success && res.data && typeof res.data === 'object') {
          current = res.data;
        }
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[MVU Zod schema error]', err);
        }
      }
    }
    var afterJson = JSON.stringify(current);
    if (afterJson !== beforeJson) {
      variableStores.chat.stat_data = cloneDeep(current);
      if (emitUpdate) {
        notifyHostVars('chat', variableStores.chat);
      }
    }
  }

  function registerMvuSchema(schemaOrFactory) {
    var schema = schemaOrFactory;
    if (typeof schemaOrFactory === 'function') {
      try { schema = schemaOrFactory(); } catch (e) { return false; }
    }
    if (!schema || typeof schema.safeParse !== 'function') return false;
    registeredSchemas.push(schema);
    postCard({ type: 'schemaRegistered', count: registeredSchemas.length });
    var statObj = (variableStores.chat && variableStores.chat.stat_data) || {};
    if (Object.keys(statObj).length > 0) {
      runRegisteredSchemas(true);
      if (!mvuInitEmitted) {
        mvuInitEmitted = true;
        eventEmit(mvuEvents.VARIABLE_INITIALIZED, { stat_data: cloneDeep(variableStores.chat.stat_data) });
      }
    }
    return true;
  }

  window.registerMvuSchema = registerMvuSchema;
  window.errorCatched = function(fn) {
    if (typeof fn !== 'function') return fn;
    return function() {
      try {
        var res = fn.apply(this, arguments);
        if (res && typeof res.catch === 'function') {
          return res.catch(function(err) {
            if (typeof console !== 'undefined' && console.error) console.error('[errorCatched]', err);
          });
        }
        return res;
      } catch (err) {
        if (typeof console !== 'undefined' && console.error) console.error('[errorCatched]', err);
      }
    };
  };

  if (!window.$ && !window.jQuery) {
    var createJq = function() {
      function toEls(sel, root) {
        if (!sel) return [];
        if (sel._isJq) return sel._els.slice();
        if (sel instanceof Element || sel === window || sel === document) return [sel];
        if (Array.isArray(sel) || sel instanceof NodeList || sel instanceof HTMLCollection) return Array.from(sel);
        if (typeof sel === 'string') {
          var s = sel.trim();
          if (s.indexOf('<') === 0) {
            var tpl = document.createElement('template');
            tpl.innerHTML = s;
            return Array.from(tpl.content.children);
          }
          try { return Array.from((root || document).querySelectorAll(s)); } catch (e) { return []; }
        }
        return [];
      }
      function wrap(els) {
        var arr = Array.isArray(els) ? els.filter(Boolean) : [];
        var obj = {
          _isJq: true,
          _els: arr,
          length: arr.length,
          get: function(i) { return i === undefined ? arr.slice() : arr[i < 0 ? arr.length + i : i]; },
          eq: function(i) { var idx = i < 0 ? arr.length + i : i; return wrap(arr[idx] ? [arr[idx]] : []); },
          first: function() { return wrap(arr.length ? [arr[0]] : []); },
          last: function() { return wrap(arr.length ? [arr[arr.length - 1]] : []); },
          each: function(fn) { for (var i = 0; i < arr.length; i++) { if (fn.call(arr[i], i, arr[i]) === false) break; } return obj; },
          map: function(fn) { return wrap(arr.map(function(el, i) { return fn.call(el, i, el); }).filter(function(x) { return x !== null && x !== undefined; })); },
          find: function(sel) {
            var out = [];
            for (var i = 0; i < arr.length; i++) { if (arr[i] && arr[i].querySelectorAll) out.push.apply(out, Array.from(arr[i].querySelectorAll(sel))); }
            return wrap(Array.from(new Set(out)));
          },
          children: function(sel) {
            var out = [];
            for (var i = 0; i < arr.length; i++) {
              var ch = Array.from((arr[i] && arr[i].children) || []);
              for (var j = 0; j < ch.length; j++) { if (!sel || (ch[j].matches && ch[j].matches(sel))) out.push(ch[j]); }
            }
            return wrap(out);
          },
          parent: function(sel) {
            var out = [];
            for (var i = 0; i < arr.length; i++) {
              var p = arr[i] && arr[i].parentElement;
              if (p && (!sel || (p.matches && p.matches(sel)))) out.push(p);
            }
            return wrap(Array.from(new Set(out)));
          },
          closest: function(sel) {
            var out = [];
            for (var i = 0; i < arr.length; i++) {
              var c = arr[i] && arr[i].closest ? arr[i].closest(sel) : null;
              if (c) out.push(c);
            }
            return wrap(Array.from(new Set(out)));
          },
          siblings: function(sel) {
            var out = [];
            for (var i = 0; i < arr.length; i++) {
              var p = arr[i] && arr[i].parentElement;
              if (!p) continue;
              var ch = Array.from(p.children);
              for (var j = 0; j < ch.length; j++) { if (ch[j] !== arr[i] && (!sel || (ch[j].matches && ch[j].matches(sel)))) out.push(ch[j]); }
            }
            return wrap(Array.from(new Set(out)));
          },
          text: function(val) {
            if (val === undefined) return arr.map(function(el) { return el.textContent || ''; }).join('');
            for (var i = 0; i < arr.length; i++) arr[i].textContent = String(val);
            return obj;
          },
          html: function(val) {
            if (val === undefined) return arr[0] ? arr[0].innerHTML : '';
            for (var i = 0; i < arr.length; i++) arr[i].innerHTML = String(val);
            return obj;
          },
          val: function(val) {
            if (val === undefined) return arr[0] ? arr[0].value : undefined;
            for (var i = 0; i < arr.length; i++) arr[i].value = val;
            return obj;
          },
          attr: function(name, val) {
            if (typeof name === 'object' && name) {
              var ks = Object.keys(name);
              for (var k = 0; k < ks.length; k++) obj.attr(ks[k], name[ks[k]]);
              return obj;
            }
            if (val === undefined) return arr[0] && arr[0].getAttribute ? arr[0].getAttribute(name) : undefined;
            for (var i = 0; i < arr.length; i++) { if (arr[i].setAttribute) arr[i].setAttribute(name, String(val)); }
            return obj;
          },
          removeAttr: function(name) { for (var i = 0; i < arr.length; i++) { if (arr[i].removeAttribute) arr[i].removeAttribute(name); } return obj; },
          prop: function(name, val) {
            if (val === undefined) return arr[0] ? arr[0][name] : undefined;
            for (var i = 0; i < arr.length; i++) arr[i][name] = val;
            return obj;
          },
          data: function(key, val) {
            if (key === undefined) return arr[0] && arr[0].dataset ? Object.assign({}, arr[0].dataset) : {};
            var attrName = 'data-' + String(key).replace(/[A-Z]/g, function(m) { return '-' + m.toLowerCase(); });
            if (val === undefined) {
              var el = arr[0];
              if (!el) return undefined;
              if (el._jqData && key in el._jqData) return el._jqData[key];
              return el.getAttribute ? el.getAttribute(attrName) : undefined;
            }
            for (var i = 0; i < arr.length; i++) {
              if (!arr[i]._jqData) arr[i]._jqData = {};
              arr[i]._jqData[key] = val;
            }
            return obj;
          },
          addClass: function(cls) {
            var parts = String(cls || '').split(/\\s+/).filter(Boolean);
            for (var i = 0; i < arr.length; i++) { if (arr[i].classList) parts.forEach(function(c) { arr[i].classList.add(c); }); }
            return obj;
          },
          removeClass: function(cls) {
            var parts = String(cls || '').split(/\\s+/).filter(Boolean);
            for (var i = 0; i < arr.length; i++) { if (arr[i].classList) parts.forEach(function(c) { arr[i].classList.remove(c); }); }
            return obj;
          },
          toggleClass: function(cls, force) {
            var parts = String(cls || '').split(/\\s+/).filter(Boolean);
            for (var i = 0; i < arr.length; i++) {
              if (arr[i].classList) parts.forEach(function(c) { force === undefined ? arr[i].classList.toggle(c) : arr[i].classList.toggle(c, Boolean(force)); });
            }
            return obj;
          },
          hasClass: function(cls) { return arr.some(function(el) { return el.classList && el.classList.contains(cls); }); },
          css: function(prop, val) {
            if (typeof prop === 'object' && prop) {
              var ks = Object.keys(prop);
              for (var k = 0; k < ks.length; k++) obj.css(ks[k], prop[ks[k]]);
              return obj;
            }
            if (val === undefined) return arr[0] && arr[0].style ? arr[0].style[prop] : '';
            for (var i = 0; i < arr.length; i++) { if (arr[i].style) arr[i].style[prop] = String(val); }
            return obj;
          },
          show: function() { for (var i = 0; i < arr.length; i++) { if (arr[i].style) arr[i].style.display = ''; } return obj; },
          hide: function() { for (var i = 0; i < arr.length; i++) { if (arr[i].style) arr[i].style.display = 'none'; } return obj; },
          toggle: function(force) { for (var i = 0; i < arr.length; i++) { if (arr[i].style) { var hidden = arr[i].style.display === 'none'; arr[i].style.display = (force !== undefined ? force : hidden) ? '' : 'none'; } } return obj; },
          append: function(c) { var ns = toEls(c); for (var i = 0; i < arr.length; i++) { ns.forEach(function(n, idx) { arr[i].appendChild(idx === 0 && i === 0 ? n : n.cloneNode(true)); }); } return obj; },
          prepend: function(c) { var ns = toEls(c); for (var i = 0; i < arr.length; i++) { ns.forEach(function(n) { arr[i].insertBefore(n.cloneNode(true), arr[i].firstChild); }); } return obj; },
          after: function(c) { var ns = toEls(c); for (var i = 0; i < arr.length; i++) { if (arr[i].parentNode) ns.forEach(function(n) { arr[i].parentNode.insertBefore(n.cloneNode(true), arr[i].nextSibling); }); } return obj; },
          before: function(c) { var ns = toEls(c); for (var i = 0; i < arr.length; i++) { if (arr[i].parentNode) ns.forEach(function(n) { arr[i].parentNode.insertBefore(n.cloneNode(true), arr[i]); }); } return obj; },
          remove: function() { for (var i = 0; i < arr.length; i++) { if (arr[i].parentNode) arr[i].parentNode.removeChild(arr[i]); } return obj; },
          empty: function() { for (var i = 0; i < arr.length; i++) arr[i].innerHTML = ''; return obj; },
          clone: function() { return wrap(arr.map(function(el) { return el.cloneNode(true); })); },
          on: function(evts, selOrFn, fnArg) {
            var fn = typeof selOrFn === 'function' ? selOrFn : fnArg;
            var sel = typeof selOrFn === 'string' ? selOrFn : null;
            if (typeof fn !== 'function') return obj;
            String(evts || '').split(/\\s+/).filter(Boolean).forEach(function(evtName) {
              var baseEvt = evtName.split('.')[0];
              for (var i = 0; i < arr.length; i++) {
                if (!arr[i].addEventListener) continue;
                arr[i].addEventListener(baseEvt, function(e) {
                  if (!sel) return fn.call(arr[i], e);
                  var matched = e.target && e.target.closest ? e.target.closest(sel) : null;
                  if (matched) return fn.call(matched, e);
                });
              }
            });
            return obj;
          },
          off: function() { return obj; },
          one: function(evts, fn) { return obj.on(evts, fn); },
          trigger: function(evt) { for (var i = 0; i < arr.length; i++) { if (arr[i].dispatchEvent) arr[i].dispatchEvent(new Event(evt, { bubbles: true })); } return obj; },
          click: function(fn) { return typeof fn === 'function' ? obj.on('click', fn) : obj.trigger('click'); }
        };
        return obj;
      }
      var jq = function(sel, ctx) {
        if (typeof sel === 'function') {
          if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sel);
          else sel();
          return wrap([document]);
        }
        return wrap(toEls(sel, ctx));
      };
      jq.fn = {};
      jq.each = function(col, fn) {
        if (Array.isArray(col)) { for (var i = 0; i < col.length; i++) { if (fn.call(col[i], i, col[i]) === false) break; } }
        else if (col && typeof col === 'object') { var ks = Object.keys(col); for (var j = 0; j < ks.length; j++) { if (fn.call(col[ks[j]], ks[j], col[ks[j]]) === false) break; } }
        return col;
      };
      jq.extend = Object.assign;
      return jq;
    };
    window.$ = window.jQuery = createJq();
  }

  window.Mvu = {
    events: mvuEvents,
    registerMvuSchema: registerMvuSchema,
    getMvuData: function(opt) {
      return getVariables(opt || { type: 'message' });
    },
    replaceMvuData: function(data, opt) {
      var targetOpt = opt || { type: 'message' };
      eventEmit(mvuEvents.VARIABLE_UPDATE_STARTED, data);
      var updated = replaceVariables(data, targetOpt);
      runRegisteredSchemas(true);
      eventEmit(mvuEvents.VARIABLE_UPDATE_ENDED, updated);
      return updated;
    },
    setMvuVariable: function(mvuData, path, value) {
      var target = (mvuData && typeof mvuData === 'object' && mvuData.stat_data) ? mvuData.stat_data : mvuData;
      if (target && typeof target === 'object') lodashSet(target, path, value);
      return mvuData;
    },
    getRecordFromMvuData: function(mvuData, path) {
      var target = (mvuData && typeof mvuData === 'object' && mvuData.stat_data) ? mvuData.stat_data : mvuData;
      return lodashGet(target, path);
    }
  };

  window.waitGlobalInitialized = function(name) {
    return Promise.resolve(window[name] || window.TavernHelper);
  };

  window.addEventListener('message', function(ev) {
    if (!ev.data) return;
    if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'vars') {
      stateVars = ev.data.variables || {};
      var nextStructured = ev.data.structuredVariables !== undefined ? ev.data.structuredVariables : initialStructuredVars;
      variableStores.chat = buildChatScopeCache(stateVars, nextStructured);
      if (ev.data.globalVariables !== undefined) {
        variableStores.global = Object.assign({}, ev.data.globalVariables || {});
      }
      if (ev.data.structuredVariables !== undefined) {
        initialStructuredVars = ev.data.structuredVariables || {};
      }
      runRegisteredSchemas(true);
    } else if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'messages') {
      chatMessages = Array.isArray(ev.data.messages) ? ev.data.messages : [];
    } else if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'composer') {
      virtualTextarea.value = String(ev.data.text || '');
    } else if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'slashResult') {
      var reqId = ev.data.requestId;
      var pending = pendingSlashRequests[reqId];
      if (pending) {
        clearTimeout(pending.timer);
        delete pendingSlashRequests[reqId];
        if (ev.data.ok === false) {
          pending.reject(new Error(String(ev.data.error || 'Slash execution failed')));
        } else {
          pending.resolve(ev.data.result !== undefined ? ev.data.result : '');
        }
      }
    } else if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'draftSaved') {
      var dReqId = ev.data.requestId;
      var dPending = pendingDraftRequests[dReqId];
      if (dPending) {
        clearTimeout(dPending.timer);
        delete pendingDraftRequests[dReqId];
        if (ev.data.ok === false) {
          dPending.reject(new Error(String(ev.data.error || 'Card draft save failed')));
        } else {
          dPending.resolve(ev.data.result || {});
        }
      }
    } else if (ev.data.type === 'catgod-oracle:theme') {
      window.__ST_HOST__.CatGodOracle.theme = ev.data.theme === 'dark' ? 'dark' : 'light';
    }
  });

  var heightTimer = 0;
  function reportHeight() {
    var bodyH = document.body ? Math.max(document.body.scrollHeight || 0, document.body.offsetHeight || 0) : 0;
    var modalFloor = document.body && document.body.classList && document.body.classList.contains('modal-open') ? 560 : 0;
    var h = Math.max(bodyH, modalFloor);
    if (h > 0) postCard({ type: 'resize', height: h });
  }
  function scheduleHeight() {
    if (heightTimer) cancelAnimationFrame(heightTimer);
    heightTimer = requestAnimationFrame(reportHeight);
  }
  window.addEventListener('load', function() {
    reportHeight();
    if (document.body) {
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(scheduleHeight).observe(document.body);
      }
      if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(scheduleHeight).observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style', 'hidden', 'open']
        });
      }
    }
  });
})();
</script>`.replace(/<\//g, '<\\/');

  // Unescape outer regex replacement only for the closing script tag in our template wrapper
  const cleanBootScript = bootScript.replace(/<\\\/script>/g, '</script>');
  const rewrittenHtml = rewriteHostDomAccess(options.html);

  if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(rewrittenHtml)) {
    const headMatch = /<head(?:\s[^>]*)?>/i.exec(rewrittenHtml);
    if (headMatch && headMatch.index !== undefined) {
      const pos = headMatch.index + headMatch[0].length;
      return `${rewrittenHtml.slice(0, pos)}\n${cspMeta}\n${cleanBootScript}${rewrittenHtml.slice(pos)}`;
    }
    const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(rewrittenHtml);
    if (htmlMatch && htmlMatch.index !== undefined) {
      const pos = htmlMatch.index + htmlMatch[0].length;
      return `${rewrittenHtml.slice(0, pos)}\n<head>${cspMeta}\n${cleanBootScript}</head>${rewrittenHtml.slice(pos)}`;
    }
  }

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
${cspMeta}
<style>
  html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; font-family: system-ui, -apple-system, sans-serif; }
</style>
${cleanBootScript}
</head>
<body>
${rewrittenHtml}
</body>
</html>`;
}

export function isProseBeautifierScript(content: string): boolean {
  if (!content || content.length > 200_000) return false;
  if (/\bregisterMvuSchema\b/.test(content)) return false;
  const stylesMesText =
    /#chat\b[\s\S]{0,80}\.mes_text\b/.test(content) ||
    /\.mes_text(?:\.[a-zA-Z0-9_-]+|\s*\{|\s+[a-zA-Z.#[])/.test(content);
  const touchesDom =
    /\bcreateElement\b|\bMutationObserver\b|\bquerySelector(?:All)?\b|\bgetElementById\b|\$\(/.test(
      content,
    );
  return stylesMesText && touchesDom;
}

export function buildHelperScriptsStageHtml(
  scripts: Array<{ name: string; content: string }>,
): string {
  const scriptTags = scripts
    .map((sc) => {
      const sanitized = sc.content
        .replace(
          /^\s*import\s+(?:[^'"]+\s+from\s+)?['"]https?:\/\/[^'"]+['"]\s*;?\s*$/gm,
          '// [local Mvu/Zod runtime active]',
        )
        .replace(/<\/script>/gi, '<\\/script>');
      const safeName = sc.name.replace(/-->/g, '').replace(/\r?\n/g, ' ');
      return `<script>\n// ${safeName}\n(async function(){\ntry {\n${sanitized}\n} catch (e) { console.error('[HelperScript:' + ${safeJsonForInlineScript(safeName)} + ']', e); }\n})();\n</script>`;
    })
    .join('\n');
  return `<div id="tavern-helper-stage" style="min-height:1px;position:relative;"></div>\n${scriptTags}`;
}

export function buildProseBeautifierSrcDoc(
  renderedHtml: string,
  scripts: Array<{ name: string; content: string }>,
  opts: Omit<BuildSrcDocOptions, 'html'> & { charName?: string; messageId?: number },
): string {
  const mesId = opts.messageId ?? 0;
  const safeChar = String(opts.charName || 'Character')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const scriptTags = scripts
    .map((sc) => {
      const sanitized = sc.content
        .replace(
          /^\s*import\s+(?:[^'"]+\s+from\s+)?['"]https?:\/\/[^'"]+['"]\s*;?\s*$/gm,
          '// [local Mvu/Zod runtime active]',
        )
        .replace(/<\/script>/gi, '<\\/script>');
      const safeName = sc.name.replace(/-->/g, '').replace(/\r?\n/g, ' ');
      return `<script>\n// ${safeName}\n(function(){\ntry {\n${sanitized}\n} catch (e) { console.error('[ProseBeautifier:' + ${safeJsonForInlineScript(safeName)} + ']', e); }\n})();\n</script>`;
    })
    .join('\n');

  const bodyHtml = `<style>
#chat { width: 100%; }
#chat .mes { width: 100%; }
#chat .mes_text { font-size: 14px; line-height: 1.75; color: inherit; word-break: break-word; }
#chat .mes_text p { margin: 0 0 0.75em 0; }
#chat .mes_text p:last-child { margin-bottom: 0; }
</style>
<div id="chat">
  <div class="mes" mesid="${mesId}" is_user="false" ch_name="${safeChar}">
    <div class="mes_block">
      <div class="mes_text">${renderedHtml}</div>
    </div>
  </div>
</div>
${scriptTags}
<script>
window.addEventListener('DOMContentLoaded', function() {
  try {
    if (typeof window.eventEmit === 'function' && window.tavern_events) {
      window.eventEmit(window.tavern_events.CHARACTER_MESSAGE_RENDERED, ${mesId});
    }
  } catch (e) {}
});
</script>`;

  return buildSandboxedSrcDoc({
    ...opts,
    html: bodyHtml,
  });
}
